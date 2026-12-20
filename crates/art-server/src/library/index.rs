//! The index of the library: one row per work, rebuilt from the sidecars when lost. What a person marked lives
//! only here and a rescan never rewrites it.

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use art_engine_api::Pixels;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rusqlite::types::{FromSql, Value};
use rusqlite::{ffi, params, params_from_iter, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::exact_duplicates::{ExactDuplicateCursor, ExactDuplicateGroup, ExactDuplicateGroupsPage};
use super::files;
use super::search_expression::MATCH_MEMBERSHIP;
use super::work::{LibraryError, Summary, Work};
use super::{PromptGroup, PromptGroupsPage, PromptSimilarityError, WorksExpression};

const SCHEMA: i32 = 15;
const COLOR_BATCH: usize = 32;
const COLOR_DISCOVERY_BATCH: usize = 128;
pub(super) const FILE: &str = "library.db";
const PENDING_BACKUP: &str = "library.db.backup-pending";

#[derive(Deserialize, Serialize)]
struct PendingBackup {
    schema: i32,
    number: u64,
}

impl PendingBackup {
    fn path(&self, data: &Path) -> PathBuf {
        let Self { schema, number } = self;
        if *number == 1 {
            data.join(format!("{FILE}.schema-{schema}.bak"))
        } else {
            data.join(format!("{FILE}.schema-{schema}-{number}.bak"))
        }
    }
}

pub(super) fn failed(error: rusqlite::Error) -> LibraryError {
    LibraryError::Index(error.to_string())
}

fn version(conn: &Connection) -> Result<i32, LibraryError> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0)).map_err(failed)
}

fn backup_hash(path: &Path) -> Result<blake3::Hash, LibraryError> {
    let file = File::open(path).map_err(|error| super::io(path, error))?;
    let mut hasher = blake3::Hasher::new();
    hasher.update_reader(file).map_err(|error| super::io(path, error))?;
    Ok(hasher.finalize())
}

#[cfg(windows)]
fn persist_backup(mut snapshot: tempfile::TempPath, path: &Path) -> Result<(), tempfile::PathPersistError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, SetFileAttributesW, FILE_ATTRIBUTE_NORMAL, MOVEFILE_WRITE_THROUGH,
    };

    let source: Vec<u16> = snapshot.as_os_str().encode_wide().chain([0]).collect();
    let destination: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // The paths are canonicalized and both NUL-terminated buffers outlive the calls.
    let moved = unsafe {
        SetFileAttributesW(source.as_ptr(), FILE_ATTRIBUTE_NORMAL) != 0
            && MoveFileExW(source.as_ptr(), destination.as_ptr(), MOVEFILE_WRITE_THROUGH) != 0
    };
    if !moved {
        return Err(tempfile::PathPersistError { error: std::io::Error::last_os_error(), path: snapshot });
    }
    snapshot.disable_cleanup(true);
    Ok(())
}

fn backup(data: &Path, source: &Path, schema: i32) -> Result<(), LibraryError> {
    #[cfg(windows)]
    let backup_owned = data.canonicalize().map_err(|error| super::io(data, error))?;
    #[cfg(windows)]
    let backup_directory: &Path = backup_owned.as_path();
    #[cfg(not(windows))]
    let backup_directory: &Path = data;
    let pending_path = backup_directory.join(PENDING_BACKUP);
    let pending: Option<PendingBackup> = match fs::read(&pending_path) {
        Ok(bytes) => Some(serde_json::from_slice(&bytes).map_err(|error| super::io(&pending_path, error))?),
        Err(error) if error.kind() == ErrorKind::NotFound => None,
        Err(error) => return Err(super::io(&pending_path, error)),
    };
    let snapshot = tempfile::NamedTempFile::new_in(backup_directory).map_err(|error| super::io(data, error))?;

    // The migration transaction holds the write lock; the backup must read committed pages, including WAL data.
    let reader = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(failed)?;
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE;
    #[cfg(windows)]
    let destination = Connection::open_with_flags_and_vfs(snapshot.path(), flags, "win32-longpath");
    #[cfg(not(windows))]
    let destination = Connection::open_with_flags(snapshot.path(), flags);
    let destination = destination.map_err(|error| super::io(snapshot.path(), error))?;
    let (step, finish) = unsafe {
        // Both connections stay alive and the destination is never accessed until the backup handle is finished.
        let handle = destination.handle();
        let copy = ffi::sqlite3_backup_init(handle, c"main".as_ptr(), reader.handle(), c"main".as_ptr());
        if copy.is_null() {
            return Err(super::io(snapshot.path(), ffi::Error::new(ffi::sqlite3_extended_errcode(handle))));
        }
        let step = ffi::sqlite3_backup_step(copy, -1);
        let finish = ffi::sqlite3_backup_finish(copy);
        (step, finish)
    };
    if step != ffi::SQLITE_DONE {
        return Err(super::io(snapshot.path(), ffi::Error::new(step)));
    }
    if finish != ffi::SQLITE_OK {
        return Err(super::io(snapshot.path(), ffi::Error::new(finish)));
    }
    let copied_schema = version(&destination).map_err(|error| super::io(snapshot.path(), error))?;
    if copied_schema != schema {
        return Err(super::io(snapshot.path(), format!("expected schema {schema}, copied {copied_schema}")));
    }
    let mode: String = destination
        .query_row("PRAGMA journal_mode=DELETE", [], |row| row.get(0))
        .map_err(|error| super::io(snapshot.path(), error))?;
    if mode != "delete" {
        return Err(super::io(snapshot.path(), format!("backup retained journal mode {mode}")));
    }
    destination.close().map_err(|(_, error)| super::io(snapshot.path(), error))?;
    let reuse = match pending {
        Some(pending) if pending.schema == schema => {
            let path = pending.path(backup_directory.as_ref());
            backup_hash(&path)? == backup_hash(snapshot.path())?
        }
        _ => false,
    };
    if !reuse {
        snapshot.as_file().sync_all().map_err(|error| super::io(snapshot.path(), error))?;
        let mut snapshot = snapshot.into_temp_path();
        let mut pending = PendingBackup { schema, number: 1 };
        loop {
            let path = pending.path(data);
            let destination = pending.path(backup_directory.as_ref());
            #[cfg(windows)]
            let persisted = persist_backup(snapshot, &destination);
            #[cfg(not(windows))]
            let persisted = snapshot.persist_noclobber(destination);
            match persisted {
                Ok(()) => break,
                Err(error)
                    if error.error.kind() == ErrorKind::AlreadyExists
                        && path.symlink_metadata().map_err(|error| super::io(&path, error))?.is_file() =>
                {
                    snapshot = error.path;
                    pending.number += 1;
                }
                Err(error) => return Err(super::io(&path, error.error)),
            }
        }
        let bytes = serde_json::to_vec(&pending).map_err(|error| super::io(&pending_path, error))?;
        crate::platform::fs::write_atomic(&pending_path, &bytes).map_err(LibraryError::Io)?;
    }
    #[cfg(unix)]
    File::open(data).and_then(|directory| directory.sync_all()).map_err(|error| super::io(data, error))?;
    Ok(())
}

fn migrate(conn: &Connection, works: &Path, from: i32) -> Result<(), LibraryError> {
    if from < 1 {
        conn.execute_batch(
            "CREATE TABLE works (
                n INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT NOT NULL UNIQUE,
                created_at INTEGER NOT NULL,
                file TEXT NOT NULL,
                width INTEGER NOT NULL,
                height INTEGER NOT NULL,
                prompt TEXT NOT NULL,
                operation TEXT NOT NULL,
                model TEXT NOT NULL,
                seed INTEGER NOT NULL,
                parent TEXT,
                task TEXT,
                project TEXT,
                favorite INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX works_task ON works(task);
            CREATE INDEX works_project ON works(project);",
        )
        .map_err(failed)?;
    }
    if from < 2 {
        conn.execute_batch("ALTER TABLE works ADD COLUMN disliked INTEGER NOT NULL DEFAULT 0;").map_err(failed)?;
    }
    if from < 3 {
        conn.execute_batch("ALTER TABLE works ADD COLUMN purpose TEXT;").map_err(failed)?;
    }
    if from < 4 {
        create_text_index(conn)?;
    }
    if from < 5 {
        conn.execute_batch(
            "ALTER TABLE works ADD COLUMN recipe_steps INTEGER;
             ALTER TABLE works ADD COLUMN recipe_sampler TEXT;
             ALTER TABLE works ADD COLUMN recipe_cfg REAL;",
        ).map_err(failed)?;
        backfill_recipe_search(conn, works, from < 4)?;
    }
    if from < 6 {
        conn.execute_batch("ALTER TABLE works ADD COLUMN exact_pixel_digest TEXT;").map_err(failed)?;
    }
    if from < 7 {
        conn.execute_batch(
            "CREATE INDEX works_pending_fingerprint_id ON works(id COLLATE BINARY)
                 WHERE exact_pixel_digest IS NULL AND purpose IS NULL;
             CREATE INDEX works_pending_fingerprint_project_id ON works(project, id COLLATE BINARY)
                 WHERE exact_pixel_digest IS NULL AND purpose IS NULL;",
        ).map_err(failed)?;
    }
    if from < 8 {
        conn.execute_batch("ALTER TABLE works ADD COLUMN last_viewed_at INTEGER;").map_err(failed)?;
        for (name, order) in [
            ("rating", SortOrder::Rating),
            ("name", SortOrder::Name),
            ("size", SortOrder::Size),
            ("last_viewed", SortOrder::LastViewed),
        ] {
            conn.execute_batch(&format!(
                "CREATE INDEX works_sort_{name} ON works({} {}, n DESC);",
                order.key(), order.direction(),
            )).map_err(failed)?;
        }
    }
    if from < 9 {
        conn.execute_batch(
            "ALTER TABLE works ADD COLUMN color_palette TEXT;
             ALTER TABLE works ADD COLUMN color_error TEXT;
             CREATE INDEX works_uncolored ON works(n) WHERE color_palette IS NULL;
             CREATE INDEX works_uncolored_project ON works(project, n) WHERE color_palette IS NULL;
             CREATE TABLE color_changes (
                 seq INTEGER PRIMARY KEY AUTOINCREMENT,
                 n INTEGER NOT NULL UNIQUE
             );
             CREATE TABLE color_scopes (
                 scope BLOB PRIMARY KEY,
                 frontier INTEGER NOT NULL DEFAULT 0,
                 discovered INTEGER NOT NULL DEFAULT 0,
                 changes_through INTEGER NOT NULL,
                 retry_after INTEGER NOT NULL DEFAULT 0,
                 pending INTEGER NOT NULL DEFAULT 0,
                 failed INTEGER NOT NULL DEFAULT 0
             ) WITHOUT ROWID;
             CREATE INDEX color_scope_changes ON color_scopes(changes_through);
             CREATE TABLE color_members (
                 scope BLOB NOT NULL,
                 n INTEGER NOT NULL,
                 error TEXT,
                 PRIMARY KEY (scope, n)
             ) WITHOUT ROWID;
             CREATE INDEX color_members_pending ON color_members(scope, n) WHERE error IS NULL;
             CREATE INDEX color_members_failed ON color_members(scope, n) WHERE error IS NOT NULL;
             CREATE TRIGGER color_work_insert AFTER INSERT ON works WHEN new.color_palette IS NULL BEGIN
                 INSERT OR REPLACE INTO color_changes(n) VALUES (new.n);
             END;
             CREATE TRIGGER color_work_delete AFTER DELETE ON works WHEN old.color_palette IS NULL BEGIN
                 INSERT OR REPLACE INTO color_changes(n) VALUES (old.n);
             END;
             CREATE TRIGGER color_work_selectors AFTER UPDATE OF
                 id, file, width, height, created_at, prompt, operation, model, seed, parent, task, project,
                 purpose, favorite, disliked, recipe_steps, recipe_sampler, recipe_cfg, exact_pixel_digest
             ON works WHEN old.color_palette IS NULL OR new.color_palette IS NULL BEGIN
                 INSERT OR REPLACE INTO color_changes(n) VALUES (new.n);
             END;
             CREATE TRIGGER color_work_palette AFTER UPDATE OF color_palette, color_error ON works
             WHEN (old.color_palette IS NULL) <> (new.color_palette IS NULL)
                 OR old.color_error IS NOT new.color_error BEGIN
                 INSERT OR REPLACE INTO color_changes(n) VALUES (new.n);
             END;",
        ).map_err(failed)?;
    }
    if from < 10 {
        let has_detail:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('works') WHERE name='detail')",[],|row|row.get(0)).map_err(failed)?;
        if !has_detail {conn.execute_batch("ALTER TABLE works ADD COLUMN detail INTEGER;").map_err(failed)?;}
        conn.execute_batch("CREATE INDEX IF NOT EXISTS works_detail ON works(coalesce(detail,-1) DESC, n DESC);").map_err(failed)?;
    }
    if from < 11 {
        for (column, ty) in [("kept","INTEGER NOT NULL DEFAULT 0"), ("score","INTEGER"), ("metric_tags","TEXT")] {
            let present: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('works') WHERE name=?1)", [column], |row| row.get(0)).map_err(failed)?;
            if !present { conn.execute_batch(&format!("ALTER TABLE works ADD COLUMN {column} {ty};")).map_err(failed)?; }
        }
        conn.execute_batch("CREATE INDEX IF NOT EXISTS works_score ON works(coalesce(score,-1) DESC, n DESC);").map_err(failed)?;
    }
    if from < 12 {
        let present: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('works') WHERE name='visual_score')", [], |row| row.get(0),
        ).map_err(failed)?;
        if !present {
            conn.execute_batch("ALTER TABLE works ADD COLUMN visual_score INTEGER;").map_err(failed)?;
        }
        if from == 11 {
            backfill_visual_scores(conn, works)?;
        }
        conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS works_visual_score ON works(coalesce(visual_score,-1) DESC, n DESC);
             CREATE TRIGGER IF NOT EXISTS color_work_review AFTER UPDATE OF kept, metric_tags ON works
             WHEN (old.color_palette IS NULL OR new.color_palette IS NULL)
                  AND (old.kept IS NOT new.kept OR old.metric_tags IS NOT new.metric_tags) BEGIN
                 INSERT OR REPLACE INTO color_changes(n) VALUES (new.n);
             END;",
        ).map_err(failed)?;
    }
    if from < 13 {
        for (column, ty) in [("detector_level", "INTEGER"), ("detector_categories", "TEXT")] {
            let present: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('works') WHERE name=?1)", [column], |row| row.get(0)).map_err(failed)?;
            if !present { conn.execute_batch(&format!("ALTER TABLE works ADD COLUMN {column} {ty};")).map_err(failed)?; }
        }
        conn.execute_batch("CREATE INDEX IF NOT EXISTS works_detector_level ON works(coalesce(detector_level,-1) DESC, n DESC);").map_err(failed)?;
    }
    if from < 14 {
        let present: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('works') WHERE name='quality_score')", [], |row| row.get(0)).map_err(failed)?;
        if !present { conn.execute_batch("ALTER TABLE works ADD COLUMN quality_score INTEGER;").map_err(failed)?; }
        conn.execute_batch("CREATE INDEX IF NOT EXISTS works_quality_score ON works(coalesce(quality_score,-1) DESC, n DESC);").map_err(failed)?;
    }
    if from < 15 {
        let present: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('works') WHERE name='artifact_flags')", [], |row| row.get(0)).map_err(failed)?;
        if !present { conn.execute_batch("ALTER TABLE works ADD COLUMN artifact_flags TEXT;").map_err(failed)?; }
        backfill_detector_summary(conn, works)?;
    }
    conn.pragma_update(None, "user_version", SCHEMA).map_err(failed)?;
    Ok(())
}

fn backfill_detector_summary(conn: &Connection, works: &Path) -> Result<(), LibraryError> {
    let mut select = conn.prepare("SELECT id, file FROM works").map_err(failed)?;
    let mut update = conn.prepare("UPDATE works SET detector_level = coalesce(?1, detector_level), detector_categories = coalesce(?2, detector_categories), quality_score = coalesce(?3, quality_score), artifact_flags = coalesce(?5, artifact_flags) WHERE id = ?4").map_err(failed)?;
    let mut rows = select.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let id: String = row.get(0).map_err(failed)?;
        let file: String = row.get(1).map_err(failed)?;
        if !Path::new(&file).components().all(|c| matches!(c, std::path::Component::Normal(_))) { continue; }
        let sidecar = files::sidecar_of(&works.join(&file));
        let Ok(work) = files::read_sidecar(&sidecar) else { continue; };
        if work.id != id || work.file != file { continue; }
        let single = work.metrics.as_ref().and_then(|m| m.detector.as_ref()).or(work.detector.as_ref());
        let map = work.metrics.as_ref().and_then(|m| m.detectors.as_ref()).or(work.detectors.as_ref());
        let reports = super::metrics::detector_reports(single, map);
        if !reports.is_empty() {
            let (level, categories, quality) = super::metrics::detector_summary_over(&reports);
            let mut flags = super::metrics::detector_artifacts_over(&reports);
            if let Some(saved) = work.metrics.as_ref().map(|m| &m.artifacts) {
                flags.extend(saved.iter().cloned());
            }
            flags.retain(|flag| [ "overexposed", "underexposed", "oversaturated", "blurry", "noisy", "artifacts", "low_contrast", "weird" ].contains(&flag.as_str()));
            flags.sort();
            flags.dedup();
            if level.is_some() || categories.is_some() || quality.is_some() || !flags.is_empty() {
                let artifact_json = serde_json::to_string(&flags).ok();
                update.execute(params![level, categories, quality, id, artifact_json]).map_err(failed)?;
            }
        }
    }
    Ok(())
}

/// The contentless index stores only search terms: the original text lives in the works row and recipe.
/// Contentless-delete lets us replace or remove a document without loading its old recipe.
fn create_text_index(conn: &Connection) -> Result<(), LibraryError> {
    conn.execute_batch(
        "CREATE VIRTUAL TABLE works_text USING fts5(prompt, negative, content='', contentless_delete=1, prefix='2 3');
         CREATE INDEX works_model ON works(model);
         CREATE INDEX works_operation ON works(operation);
         CREATE INDEX works_parent ON works(parent);
         CREATE INDEX works_created_at ON works(created_at);
         CREATE INDEX works_width ON works(width);
         CREATE INDEX works_height ON works(height);
         CREATE INDEX works_favorite ON works(favorite);
         CREATE INDEX works_disliked ON works(disliked);",
    )
    .map_err(failed)
}

// Schema 11 indexed the review tags but only the sidecar carried the visual score.
fn backfill_visual_scores(conn: &Connection, works: &Path) -> Result<(), LibraryError> {
    let mut select = conn.prepare("SELECT id, file FROM works WHERE metric_tags IS NOT NULL").map_err(failed)?;
    let mut update = conn.prepare("UPDATE works SET visual_score = ? WHERE id = ?").map_err(failed)?;
    let mut rows = select.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let id: String = row.get(0).map_err(failed)?;
        let file: String = row.get(1).map_err(failed)?;
        if !Path::new(&file).components().all(|c| matches!(c, std::path::Component::Normal(_))) {
            tracing::warn!("[ERROR] skipping invalid work path while indexing visual score for {id}");
            continue;
        }
        let sidecar = files::sidecar_of(&works.join(&file));
        match files::read_sidecar(&sidecar) {
            Ok(work) if work.id == id && work.file == file => {
                if let Some(score) = work.metrics.as_ref().and_then(|m| m.visual_score()) {
                    update.execute(params![score, id]).map_err(failed)?;
                }
            }
            Ok(_) => tracing::warn!("[ERROR] mismatched visual score sidecar for {id}"),
            Err(e) => tracing::warn!("[ERROR] visual score unavailable for {id}: {e}"),
        }
    }
    Ok(())
}

fn backfill_recipe_search(conn: &Connection, works: &Path, rebuild_text: bool) -> Result<(), LibraryError> {
    let mut select = conn.prepare("SELECT n, file, prompt FROM works").map_err(failed)?;
    let mut update = conn.prepare(
        "UPDATE works SET recipe_steps = ?1, recipe_sampler = ?2, recipe_cfg = ?3 WHERE n = ?4",
    ).map_err(failed)?;
    let mut insert_text = if rebuild_text {
        Some(conn.prepare("INSERT INTO works_text (rowid, prompt, negative) VALUES (?1, ?2, ?3)").map_err(failed)?)
    } else {
        None
    };
    let mut rows = select.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let n: i64 = row.get(0).map_err(failed)?;
        let file: String = row.get(1).map_err(failed)?;
        let prompt: String = row.get(2).map_err(failed)?;
        let sidecar = files::sidecar_of(&works.join(file));
        let work = if sidecar.try_exists().map_err(|error| super::io(&sidecar, error))? {
            Some(files::read_sidecar(&sidecar)?)
        } else {
            tracing::warn!("[ERROR] {}: missing recipe; only the indexed prompt is searchable", sidecar.display());
            None
        };
        let negative = work.as_ref().map(Work::negative_prompt).transpose()?.flatten();
        if let Some(work) = &work {
            let fields = work.recipe_search_fields();
            update.execute(params![fields.steps, fields.sampler, fields.cfg, n]).map_err(failed)?;
        }
        if let Some(insert_text) = &mut insert_text {
            insert_text.execute(params![n, prompt, negative]).map_err(failed)?;
        }
    }
    Ok(())
}

/// Upgrade only the derived tag JSON. Older clients still read image/prompt and
/// drop the version marker when writing, so their changes are checked next time.
fn migrate_studio_tags(conn: &Connection, works: &Path) -> Result<(), LibraryError> {
    let mut select = conn.prepare(
        "SELECT id, file, metric_tags FROM works
         WHERE metric_tags IS NOT NULL
           AND (detector_categories IS NOT NULL OR detector_level IS NOT NULL OR quality_score IS NOT NULL
                OR EXISTS (SELECT 1 FROM detector_vectors v WHERE v.work_id = works.id))
           AND CASE WHEN json_valid(metric_tags) THEN json_type(metric_tags, '$.studio_tags') IS NULL ELSE 0 END"
    ).map_err(failed)?;
    let rows = select.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))
    }).map_err(failed)?.collect::<Result<Vec<_>, _>>().map_err(failed)?;
    if rows.is_empty() { return Ok(()); }
    let tx = conn.unchecked_transaction().map_err(failed)?;
    for (id, file, original) in rows {
        if !Path::new(&file).components().all(|c| matches!(c, Component::Normal(_))) { continue; }
        let path = files::sidecar_of(&works.join(&file));
        let Ok(work) = files::read_sidecar(&path) else { continue; };
        if work.id != id || work.file != file { continue; }
        let Ok(mut tags) = serde_json::from_str::<serde_json::Value>(&original) else { continue; };
        work.migrate_studio_tags(&mut tags);
        tx.execute("UPDATE works SET metric_tags = ?1 WHERE id = ?2 AND metric_tags = ?3",
            params![tags.to_string(), id, original]).map_err(failed)?;
    }
    tx.commit().map_err(failed)
}

/// Opens the index of a data folder. A database of an older schema is copied beside itself before it is
/// migrated; a missing one is built from the sidecars; one of a newer program is refused.
pub(super) fn open(data: &Path, works: &Path) -> Result<Connection, LibraryError> {
    std::fs::create_dir_all(data).map_err(|error| LibraryError::Io(format!("{}: {error}", data.display())))?;
    let path = data.join(FILE);
    let existed = path.is_file();
    let mut conn = Connection::open(&path).map_err(failed)?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(failed)?;
    let mut found = version(&conn)?;
    if found < SCHEMA {
        let transaction = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(failed)?;
        found = version(&transaction)?;
        if found < SCHEMA {
            if found > 0 {
                backup(data, &path, found)?;
            }
            migrate(&transaction, works, found)?;
        }
        transaction.commit().map_err(failed)?;
    }
    if found > SCHEMA {
        return Err(LibraryError::Index(format!("{}: written by a newer version of the program (schema {found})", path.display())));
    }
    let pending_path = data.join(PENDING_BACKUP);
    if let Err(error) = fs::remove_file(&pending_path) {
        if error.kind() != ErrorKind::NotFound {
            return Err(super::io(&pending_path, error));
        }
    }
    conn.pragma_update(None, "journal_mode", "WAL").map_err(failed)?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS detector_vectors (work_id TEXT PRIMARY KEY, vector BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS trashed_works (
        id TEXT PRIMARY KEY, file TEXT NOT NULL, favorite INTEGER NOT NULL, disliked INTEGER NOT NULL, kept INTEGER NOT NULL
    )").map_err(failed)?;
    if existed {
        restore_returned(&conn, works)?;
        migrate_studio_tags(&conn, works)?;
    }
    if !existed {
        let rebuilt = rescan(&conn, works)?;
        if rebuilt > 0 {
            tracing::info!("the library index was rebuilt from {rebuilt} works on disk");
        }
    }
    Ok(conn)
}

/// Opens an existing index with fingerprint maintenance, without migrating or scanning sidecars.
pub(super) fn open_for_maintenance(data: &Path) -> Result<Connection, LibraryError> {
    let conn = Connection::open_with_flags(data.join(FILE), OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(failed)?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(failed)?;
    if !(8..=SCHEMA).contains(&version(&conn)?) {
        return Err(LibraryError::Index("maintenance requires a current library index".into()));
    }
    Ok(conn)
}

/// Writes a work's row, keeping what the person marked on a row that is already there.
pub(super) fn upsert(
    conn: &Connection,
    work: &Work,
    exact_pixel_digest: Option<&str>,
    image: Option<&Pixels>,
) -> Result<(), LibraryError> {
    let tx = conn.unchecked_transaction().map_err(failed)?;
    upsert_row(&tx, work, exact_pixel_digest, image)?;
    tx.commit().map_err(failed)
}

fn upsert_row(transaction: &Connection, work: &Work, exact_pixel_digest: Option<&str>, image: Option<&Pixels>) -> Result<(), LibraryError> {
    let negative = work.negative_prompt()?;
    let fields = work.recipe_search_fields();
    let palette = image.map(color_palette).transpose()?;
    let artifact_flags = work.metrics.as_ref().and_then(|m| m.artifact_flags());
    let n: i64 = transaction.query_row(
        "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, parent, task, project, purpose,
            recipe_steps, recipe_sampler, recipe_cfg, exact_pixel_digest, color_palette, detail, score, metric_tags, visual_score, artifact_flags)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)
         ON CONFLICT(id) DO UPDATE SET created_at = ?2, file = ?3, width = ?4, height = ?5, prompt = ?6, operation = ?7,
            model = ?8, seed = ?9, parent = ?10, task = ?11, project = ?12, purpose = ?13,
            recipe_steps = ?14, recipe_sampler = ?15, recipe_cfg = ?16, exact_pixel_digest = ?17, detail = ?19, score = ?20, metric_tags = ?21, visual_score = ?22, artifact_flags = ?23,
            color_palette = CASE WHEN ?18 IS NULL AND file = ?3 AND width = ?4 AND height = ?5 THEN color_palette ELSE ?18 END,
            color_error = CASE WHEN ?18 IS NULL AND file = ?3 AND width = ?4 AND height = ?5 THEN color_error END
         RETURNING n",
        params![
            work.id,
            work.created_at as i64,
            work.file,
            work.width,
            work.height,
            work.prompt,
            work.operation,
            work.origin.model,
            work.origin.seed as i64,
            work.parent.as_ref().map(|parent| parent.work.as_str()),
            work.task,
            work.project,
            work.purpose,
            fields.steps,
            fields.sampler,
            fields.cfg,
            exact_pixel_digest,
            palette, work.metrics.as_ref().map(|m|m.detail),
            work.metrics.as_ref().and_then(|m|m.score),
            work.metrics.as_ref().map(|m| m.indexed_tags()),
            work.metrics.as_ref().and_then(|m| m.visual_score()),
            artifact_flags,
        ],
        |row| row.get(0),
    )
    .map_err(failed)?;
    let single = work.metrics.as_ref().and_then(|m| m.detector.as_ref()).or(work.detector.as_ref());
    let map = work.metrics.as_ref().and_then(|m| m.detectors.as_ref()).or(work.detectors.as_ref());
    let reports = super::metrics::detector_reports(single, map);
    if !reports.is_empty() {
        super::metrics::index_reports(transaction, &work.id, work.metrics.as_ref(), &reports)?;
    }
    transaction.execute("INSERT OR REPLACE INTO works_text (rowid, prompt, negative) VALUES (?1, ?2, ?3)", params![n, work.prompt, negative]).map_err(failed)?;
    Ok(())
}

/// Reads every sidecar under the works folder into the index. A sidecar that does not read is named in the log
/// and left as it is.
pub(super) fn rescan(conn: &Connection, works: &Path) -> Result<usize, LibraryError> {
    let mut read = Vec::new();
    for path in files::sidecars(works)? {
        match files::read_indexable_sidecar(&path) {
            Ok(work) => read.push(work),
            Err(error) => tracing::warn!("[ERROR] a work is not in the index: {error}"),
        }
    }
    read.sort_by(|(a, _), (b, _)| (a.created_at, &a.file).cmp(&(b.created_at, &b.file)));
    for (work, digest) in &read {
        upsert(conn, work, digest.as_deref(), None)?;
    }
    Ok(read.len())
}

pub(super) fn file_of(conn: &Connection, id: &str) -> Result<Option<String>, LibraryError> {
    conn.query_row("SELECT file FROM works WHERE id = ?1", [id], |row| row.get(0)).optional().map_err(failed)
}

/// What the person marked a work with: (liked, disliked, kept).
pub(super) fn marks(conn: &Connection, id: &str) -> Result<(bool, bool, bool), LibraryError> {
    conn.query_row("SELECT favorite, disliked, kept FROM works WHERE id = ?1", [id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).map_err(failed)
}

/// Sets the marks that are given and leaves the others. Liking takes a dislike away and the other way round.
pub(super) fn set_marks(conn: &Connection, id: &str, favorite: Option<bool>, disliked: Option<bool>, kept: Option<bool>) -> Result<(), LibraryError> {
    let tx = conn.unchecked_transaction().map_err(failed)?;
    if let Some(kept) = kept {
        conn.execute("UPDATE works SET kept = ?2, favorite = CASE WHEN ?2 THEN 0 ELSE favorite END, disliked = CASE WHEN ?2 THEN 0 ELSE disliked END WHERE id = ?1", params![id, kept]).map_err(failed)?;
    }
    if let Some(favorite) = favorite {
        conn.execute("UPDATE works SET favorite = ?2, kept = CASE WHEN ?2 THEN 0 ELSE kept END, disliked = CASE WHEN ?2 THEN 0 ELSE disliked END WHERE id = ?1", params![id, favorite]).map_err(failed)?;
    }
    if let Some(disliked) = disliked {
        conn.execute("UPDATE works SET disliked = ?2, kept = CASE WHEN ?2 THEN 0 ELSE kept END, favorite = CASE WHEN ?2 THEN 0 ELSE favorite END WHERE id = ?1", params![id, disliked]).map_err(failed)?;
    }
    tx.commit().map_err(failed)
}

pub(super) fn mark_viewed(conn: &Connection, id: &str, viewed_at: i64) -> Result<(), LibraryError> {
    let updated = conn.execute(
        "UPDATE works SET last_viewed_at = max(coalesce(last_viewed_at, ?2), ?2) WHERE id = ?1",
        params![id, viewed_at],
    ).map_err(failed)?;
    if updated == 0 {
        return Err(LibraryError::NotFound(id.to_owned()));
    }
    Ok(())
}

/// A later generation can reuse the name of a trashed image. Leave that tombstone
/// pending while the sidecar belongs to the currently indexed occupant.
fn matches_returned_work(conn: &Connection, id: &str, file: &str, found_id: &str, found_file: &str) -> Result<bool, LibraryError> {
    if file == found_file {
        if id == found_id {
            return Ok(true);
        }
        if file_of(conn, found_id)?.as_deref() == Some(file) {
            return Ok(false);
        }
    }
    Err(LibraryError::Io("restored sidecar does not match the removed work".into()))
}

/// Only check paths removed through the library, not every file in a large collection.
/// A partial OS restore is left pending until both files with the same work ID are back.
fn restore_returned(conn: &Connection, works: &Path) -> Result<(), LibraryError> {
    let mut statement = conn.prepare("SELECT id, file FROM trashed_works").map_err(failed)?;
    let candidates = statement.query_map([], |row| Ok((row.get::<_,String>(0)?, row.get::<_,String>(1)?)))
        .map_err(failed)?.collect::<Result<Vec<_>, _>>().map_err(failed)?;
    for (id, file) in candidates {
        if !Path::new(&file).components().all(|part| matches!(part, Component::Normal(_))) {
            continue;
        }
        let image = works.join(&file);
        let sidecar = files::sidecar_of(&image);
        if !image.is_file() || !sidecar.is_file() { continue; }
        let restore = || -> Result<(), LibraryError> {
            let root = works.canonicalize().map_err(|e| super::io(works, e))?;
            for path in [&image, &sidecar] {
                if !path.canonicalize().map_err(|e| super::io(path, e))?.starts_with(&root) {
                    return Err(LibraryError::Io("restored path outside works".into()));
                }
            }
            let (work, digest) = files::read_indexable_sidecar(&sidecar)?;
            if !matches_returned_work(conn, &id, &file, &work.id, &work.file)? {
                return Ok(());
            }
            let source = File::open(&image).map_err(|e| super::io(&image, e))?;
            let (pixels, _, _) = files::read_managed(source, &id)?;
            if (pixels.width, pixels.height) != (work.width, work.height) {
                return Err(LibraryError::Io("restored dimensions do not match the sidecar".into()));
            }
            let tx = conn.unchecked_transaction().map_err(failed)?;
            if file_of(&tx, &id)?.is_none() {
                upsert_row(&tx, &work, digest.as_deref(), Some(&pixels))?;
                tx.execute("UPDATE works SET (favorite, disliked, kept) =
                    (SELECT favorite, disliked, kept FROM trashed_works WHERE id=?1) WHERE id=?1", [&id]).map_err(failed)?;
            }
            tx.execute("DELETE FROM trashed_works WHERE id=?1", [&id]).map_err(failed)?;
            tx.commit().map_err(failed)
        };
        if let Err(error) = restore() {
            tracing::warn!("[ERROR] Could not index restored work {id}: {error}");
        }
    }
    Ok(())
}

#[cfg(test)]
pub(super) fn remove(conn: &Connection, id: &str) -> Result<(), LibraryError> {
    remove_row(conn, id, false)
}

pub(super) fn remove_trashed(conn: &Connection, id: &str) -> Result<(), LibraryError> {
    remove_row(conn, id, true)
}

fn remove_row(conn: &Connection, id: &str, trashed: bool) -> Result<(), LibraryError> {
    let transaction = conn.unchecked_transaction().map_err(failed)?;
    if trashed {
        transaction.execute("INSERT OR REPLACE INTO trashed_works SELECT id,file,favorite,disliked,kept FROM works WHERE id=?1", [id]).map_err(failed)?;
    }
    transaction.execute("DELETE FROM works_text WHERE rowid = (SELECT n FROM works WHERE id = ?1)", [id]).map_err(failed)?;
    transaction.execute("DELETE FROM works WHERE id = ?1", [id]).map_err(failed)?;
    transaction.commit().map_err(failed)
}

/// Which works a list shows.
#[derive(Clone, Default)]
pub(crate) struct Query {
    /// At most this many works per page.
    pub(crate) limit: u32,
    /// Only works older than this cursor: the `next` of the page before.
    pub(crate) before: Option<i64>,
    pub(crate) task: Option<String>,
    pub(crate) project: Option<String>,
    pub(crate) text: Option<String>,
    pub(crate) expression: Option<WorksExpression>,
    pub(crate) prompt_exact: Option<String>,
    pub(crate) model: Vec<String>,
    pub(crate) operation: Vec<String>,
    pub(crate) favorite: Option<bool>,
    pub(crate) disliked: Option<bool>,
    pub(crate) kept: Option<bool>,
    pub(crate) metric_tag: Option<String>,
    pub(crate) prompt_tag: Option<String>,
    pub(crate) artifact: Option<String>,
    pub(crate) detector_level: Option<u8>,
    pub(crate) detector_category: Option<String>,
    pub(crate) min_detector_level: Option<u8>,
    pub(crate) max_quality: Option<u8>,
    pub(crate) min_quality: Option<u8>,
    pub(crate) max_technical_score: Option<u8>,
    pub(crate) min_technical_score: Option<u8>,
    pub(crate) max_visual_score: Option<u8>,
    pub(crate) min_visual_score: Option<u8>,
    pub(crate) since: Option<i64>,
    pub(crate) until: Option<i64>,
    pub(crate) seed: Option<u64>,
    pub(crate) size: Option<SizeFilter>,
    pub(crate) steps: Option<(u32, u32)>,
    pub(crate) sampler: Option<String>,
    pub(crate) cfg: Option<f64>,
    pub(crate) min_width: Option<u32>,
    pub(crate) min_height: Option<u32>,
    pub(crate) parent: Option<String>,
    pub(crate) purpose: Option<String>,
    /// Also the works the program made for its own sake (style previews).
    pub(crate) with_purposes: bool,
    pub(crate) color: Option<ColorFilter>,
}

impl std::fmt::Debug for Query {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Duplicate v1 tokens hash the original Debug fields in this exact order.
        let mut query = formatter.debug_struct("Query");
        query.field("limit", &self.limit)
            .field("before", &self.before)
            .field("task", &self.task)
            .field("project", &self.project)
            .field("text", &self.text)
            .field("expression", &self.expression)
            .field("prompt_exact", &self.prompt_exact)
            .field("model", &self.model)
            .field("operation", &self.operation)
            .field("favorite", &self.favorite)
            .field("disliked", &self.disliked)
            .field("since", &self.since)
            .field("until", &self.until)
            .field("seed", &self.seed)
            .field("size", &self.size)
            .field("steps", &self.steps)
            .field("sampler", &self.sampler)
            .field("cfg", &self.cfg)
            .field("min_width", &self.min_width)
            .field("min_height", &self.min_height)
            .field("parent", &self.parent)
            .field("purpose", &self.purpose)
            .field("with_purposes", &self.with_purposes);
        if let Some(color) = &self.color {
            query.field("color", color);
        }
        if let Some(kept) = self.kept { query.field("kept", &kept); }
        if let Some(tag) = &self.metric_tag { query.field("metric_tag", tag); }
        if let Some(tag) = &self.prompt_tag { query.field("prompt_tag", tag); }
        if let Some(artifact) = &self.artifact { query.field("artifact", artifact); }
        if let Some(level) = self.detector_level { query.field("detector_level", &level); }
        if let Some(category) = &self.detector_category { query.field("detector_category", category); }
        if let Some(level) = self.min_detector_level { query.field("min_detector_level", &level); }
        if let Some(max) = self.max_quality { query.field("max_quality", &max); }
        if let Some(min) = self.min_quality { query.field("min_quality", &min); }
        if let Some(max) = self.max_technical_score { query.field("max_technical_score", &max); }
        if let Some(min) = self.min_technical_score { query.field("min_technical_score", &min); }
        if let Some(max) = self.max_visual_score { query.field("max_visual_score", &max); }
        if let Some(min) = self.min_visual_score { query.field("min_visual_score", &min); }
        query.finish()
    }
}

#[derive(Clone)]
pub(crate) struct ColorFilter {
    pub(crate) rgb: Vec<[u8; 3]>,
    pub(crate) distance: u8,
}

// Keep existing single-color duplicate cursors valid (see Query::fmt).
impl std::fmt::Debug for ColorFilter {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut filter = formatter.debug_struct("ColorFilter");
        if let [only] = self.rgb.as_slice() {
            filter.field("rgb", only);
        } else {
            filter.field("rgb", &self.rgb);
        }
        filter.field("distance", &self.distance).finish()
    }
}

#[derive(Debug, Serialize)]
pub(crate) struct ColorIndexing {
    complete: bool,
    pub(crate) scope_complete: bool,
    pub(crate) pending: Option<u64>,
    failed: Option<u64>,
    examined: usize,
    errors: Vec<ColorIndexError>,
}

#[derive(Debug, Serialize)]
struct ColorIndexError {
    id: String,
    code: String,
    retryable: bool,
}

fn color_palette(image: &Pixels) -> Result<String, LibraryError> {
    let mut bins = vec![[0u64; 4]; 4096];
    for pixel in image.data.chunks_exact(usize::from(image.channels)) {
        let (rgb, alpha) = match pixel {
            [gray] => ([*gray; 3], 255),
            [red, green, blue] => ([*red, *green, *blue], 255),
            [red, green, blue, alpha] => ([*red, *green, *blue], *alpha),
            _ => return Err(LibraryError::Image("unsupported palette pixel format".into())),
        };
        if alpha == 0 {
            continue;
        }
        let [red, green, blue] = rgb.map(|channel| usize::from(channel >> 4));
        let bin = &mut bins[(red << 8) | (green << 4) | blue];
        let weight = u64::from(alpha);
        bin[0] += weight;
        for (sum, channel) in bin[1..].iter_mut().zip(rgb) {
            *sum += weight * u64::from(channel);
        }
    }
    let mut occupied: Vec<_> = bins.into_iter().enumerate().filter(|(_, bin)| bin[0] != 0).collect();
    occupied.sort_unstable_by_key(|(key, bin)| (Reverse(bin[0]), *key));
    let colors: Vec<_> = occupied.into_iter().take(5).map(|(_, [weight, red, green, blue])| {
        [red, green, blue].map(|sum| sum as f64 / weight as f64)
    }).collect();
    serde_json::to_string(&colors).map_err(|error| LibraryError::Index(error.to_string()))
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum SizeFilter {
    Dimensions(u32, u32),
    Ratio(u32, u32),
    Landscape,
    Portrait,
    Square,
}

pub(crate) enum RandomPagingError {
    InvalidCursor,
    Mismatch,
    Library(LibraryError),
}

type RandomKey = (u64, Reverse<i64>);

#[derive(Clone, Debug)]
pub(crate) struct RandomOrder {
    seed: u32,
    scope: [u8; 32],
    after: Option<RandomKey>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[repr(u8)]
pub(crate) enum SortOrder {
    Date = 2,
    Rating = 3,
    Name = 4,
    Size = 5,
    LastViewed = 6,
    Detail = 7,
    Score = 8,
    VisualScore = 9,
    DetectorLevel = 10,
    Quality = 11,
}

impl SortOrder {
    fn key(self) -> &'static str {
        match self {
            Self::Date => "created_at",
            Self::Rating => "CASE WHEN favorite THEN 2 WHEN disliked THEN 0 ELSE 1 END",
            // Paths use '/'; JSON quoting keeps filename characters inside the string.
            Self::Name => r#"json_extract('[' || replace(json_quote(file), '/', '","') || ']', '$[#-1]') COLLATE BINARY"#,
            // Shift the unsigned area into signed order without overflowing an intermediate.
            Self::Size => "((width * (height >> 1) + ((width * (height & 1)) >> 1)) - 4611686018427387904) * 2 + (width & height & 1)",
            Self::Score => "coalesce(score,-1)",
            Self::VisualScore => "coalesce(visual_score,-1)",
            Self::DetectorLevel => "coalesce(detector_level,-1)",
            Self::Quality => "coalesce(quality_score,-1)",
            Self::Detail => "coalesce(detail,-1)",
            Self::LastViewed => "coalesce(last_viewed_at, -1)",
        }
    }

    fn direction(self) -> &'static str {
        match self {
            Self::Name => "ASC",
            _ => "DESC",
        }
    }
}

const RANDOM_CURSOR_VERSION: u8 = 1;
const FIXED_CURSOR_BYTES: usize = 49;

enum CursorKey {
    Random(u64),
    Sorted(SortOrder, Value),
}

struct Cursor {
    scope: [u8; 32],
    key: CursorKey,
    n: i64,
}

impl Cursor {
    fn decode(token: &str, fixed_version: Option<u8>) -> Option<Self> {
        if fixed_version.is_some() && token.len() != (FIXED_CURSOR_BYTES * 4).div_ceil(3) {
            return None;
        }
        let bytes = URL_SAFE_NO_PAD.decode(token).ok()?;
        let (&version, body) = bytes.split_first()?;
        if fixed_version.is_some_and(|expected| version != expected) {
            return None;
        }
        let (scope, boundary) = body.split_first_chunk::<32>()?;
        let (key, n) = boundary.split_last_chunk::<8>()?;
        let integer = || Some(i64::from_be_bytes(key.try_into().ok()?));
        let key = match version {
            RANDOM_CURSOR_VERSION => CursorKey::Random(u64::from_be_bytes(key.try_into().ok()?)),
            2 => CursorKey::Sorted(SortOrder::Date, integer()?.into()),
            3 => CursorKey::Sorted(SortOrder::Rating, match integer()? {
                rating @ 0..=2 => rating.into(),
                _ => return None,
            }),
            4 => CursorKey::Sorted(SortOrder::Name, std::str::from_utf8(key).ok()?.to_owned().into()),
            5 => CursorKey::Sorted(SortOrder::Size, integer()?.into()),
            9 => CursorKey::Sorted(SortOrder::VisualScore, match integer()? { x @ -1..=100 => x.into(), _ => return None }),
            10 => CursorKey::Sorted(SortOrder::DetectorLevel, match integer()? { x @ -1..=3 => x.into(), _ => return None }),
            11 => CursorKey::Sorted(SortOrder::Quality, match integer()? { x @ -1..=100 => x.into(), _ => return None }),
            8 => CursorKey::Sorted(SortOrder::Score, match integer()? { x @ -1..=100 => x.into(), _ => return None }),
            7 => CursorKey::Sorted(SortOrder::Detail, match integer()? { x @ -1..=100 => x.into(), _ => return None }),
            6 => CursorKey::Sorted(SortOrder::LastViewed, match integer()? {
                viewed_at @ -1..=i64::MAX => viewed_at.into(),
                _ => return None,
            }),
            _ => return None,
        };
        Some(Self { scope: *scope, key, n: i64::from_be_bytes(*n) })
    }

    fn encode(version: u8, scope: [u8; 32], key: &[u8], n: i64) -> String {
        let mut bytes = Vec::with_capacity(41 + key.len());
        bytes.push(version);
        bytes.extend(scope);
        bytes.extend_from_slice(key);
        bytes.extend(n.to_be_bytes());
        URL_SAFE_NO_PAD.encode(bytes)
    }
}

impl RandomOrder {
    pub(crate) fn for_query(query: &Query, seed: u32, cursor: Option<&str>) -> Result<Self, RandomPagingError> {
        let decoded = cursor.map(|token| {
            let Some(Cursor { scope, key: CursorKey::Random(rank), n }) =
                Cursor::decode(token, Some(RANDOM_CURSOR_VERSION))
            else {
                return Err(RandomPagingError::InvalidCursor);
            };
            Ok((scope, (rank, Reverse(n))))
        }).transpose()?;
        let scope = query.paging_scope(Some(seed)).map_err(RandomPagingError::Library)?;
        if decoded.as_ref().is_some_and(|(prior_scope, _)| *prior_scope != scope) {
            return Err(RandomPagingError::Mismatch);
        }
        Ok(Self { seed, scope, after: decoded.map(|(_, key)| key) })
    }

    fn cursor(&self, (rank, Reverse(n)): RandomKey) -> String {
        Cursor::encode(RANDOM_CURSOR_VERSION, self.scope, &rank.to_be_bytes(), n)
    }
}

impl Query {
    fn paging_scope(&self, mode: impl Serialize) -> Result<[u8; 32], LibraryError> {
        let mut normalized = self.clone();
        normalized.model.sort_unstable();
        normalized.model.dedup();
        normalized.operation.sort_unstable();
        normalized.operation.dedup();
        if let Some(SizeFilter::Ratio(width, height)) = normalized.size {
            let (mut divisor, mut remainder) = (width, height);
            while remainder != 0 {
                (divisor, remainder) = (remainder, divisor % remainder);
            }
            if divisor > 1 {
                normalized.size = Some(SizeFilter::Ratio(width / divisor, height / divisor));
            }
        }
        let (clause, values) = conditions(&normalized, None, None)?;
        let binding = serialize_scope(mode, &clause, &values)?;
        Ok(Sha256::digest(binding).into())
    }

    pub(crate) fn parse_steps_filter(value: &str) -> Option<(u32, u32)> {
        fn positive(text: &str) -> Option<u32> {
            if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            text.parse::<u32>().ok().filter(|&steps| steps > 0)
        }
        if let Some((min, max)) = value.split_once('-') {
            let (min, max) = (positive(min)?, positive(max)?);
            (min <= max).then_some((min, max))
        } else {
            let steps = positive(value)?;
            Some((steps, steps))
        }
    }

    pub(crate) fn parse_sampler_filter(value: &str) -> Option<String> {
        super::work::valid_recipe_sampler(value).then(|| value.to_owned())
    }

    pub(crate) fn parse_cfg_filter(value: &str) -> Option<f64> {
        // Parse the same decimal grammar as the JSON number in the sidecar, including its exponent.
        if !value.as_bytes().first().is_some_and(u8::is_ascii_digit) || value.trim() != value {
            return None;
        }
        let number = serde_json::from_str::<serde_json::Number>(value).ok()?.as_f64()?;
        if !super::work::valid_recipe_cfg(number) {
            return None;
        }
        // Parse into f32 directly so decimal input is rounded once, to Recipe.guidance precision.
        value.parse::<f32>().ok().map(f64::from)
    }

    pub(crate) fn parse_size_filter(value: &str) -> Option<SizeFilter> {
        fn side(text: &str) -> Option<u32> {
            if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            text.parse::<u32>().ok().filter(|size| (1..=16_384).contains(size))
        }
        match value {
            "landscape" => Some(SizeFilter::Landscape),
            "portrait" => Some(SizeFilter::Portrait),
            "square" => Some(SizeFilter::Square),
            _ => {
                if let Some((width, height)) = value.split_once('x') {
                    Some(SizeFilter::Dimensions(side(width)?, side(height)?))
                } else {
                    let (width, height) = value.split_once(':')?;
                    Some(SizeFilter::Ratio(side(width)?, side(height)?))
                }
            }
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Facets {
    pub(crate) total: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) semantic_ready: Option<bool>,
    pub(crate) model: Vec<Count<String>>,
    pub(crate) operation: Vec<Count<String>>,
    pub(crate) project: Vec<Count<Option<String>>>,
    pub(crate) favorite: Vec<Count<bool>>,
    pub(crate) disliked: Vec<Count<bool>>,
    pub(crate) detector_levels: Vec<Count<i64>>,
    pub(crate) detector_categories: Vec<Count<String>>,
    pub(crate) metric_tags: Vec<Count<String>>,
    pub(crate) artifacts: Vec<Count<String>>,
    pub(crate) palette: Vec<PaletteColor>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct PaletteColor {
    pub(crate) hex: String,
    pub(crate) count: u64,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Count<T> {
    pub(crate) value: T,
    pub(crate) count: u64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Facet {
    Model,
    Operation,
    Project,
    Favorite,
    Disliked,
    DetectorLevel,
    DetectorCategory,
    MetricTag,
    Artifact,
}

impl Facet {
    fn column(self) -> &'static str {
        match self {
            Self::Model => "model",
            Self::Operation => "operation",
            Self::Project => "project",
            Self::Favorite => "favorite",
            Self::Disliked => "disliked",
            Self::DetectorLevel => "detector_level",
            Self::DetectorCategory => "detector_categories",
            Self::MetricTag => "metric_tags",
            Self::Artifact => "artifact_flags",
        }
    }
}

fn conditions(query: &Query, except: Option<Facet>, before: Option<i64>) -> Result<(String, Vec<Value>), LibraryError> {
    let mut clauses = Vec::new();
    let mut values = Vec::new();
    if let Some(purpose) = &query.purpose {
        clauses.push("purpose = ?");
        values.push(purpose.clone().into());
    } else if !query.with_purposes {
        clauses.push("purpose IS NULL");
    }
    if let Some(expression) = &query.expression {
        clauses.push(expression.0.predicate.as_str());
        values.extend(expression.0.matches.iter().cloned().map(Value::from));
    } else if let Some(text) = query.text.as_deref().filter(|text| !text.trim().is_empty()) {
        let mut words: Vec<_> = text.split(|character: char| !character.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .map(|word| format!("\"{word}\""))
            .collect();
        if let Some(last) = words.last_mut() {
            last.push('*');
            clauses.push(MATCH_MEMBERSHIP);
            values.push(words.join(" AND ").into());
        } else {
            clauses.push("0");
        }
    }
    for (facet, clause, selected) in [
        (Facet::Model, "model IN (SELECT value FROM json_each(?))", &query.model),
        (Facet::Operation, "operation IN (SELECT value FROM json_each(?))", &query.operation),
    ] {
        if except != Some(facet) && !selected.is_empty() {
            clauses.push(clause);
            values.push(serde_json::to_string(selected).map_err(|error| LibraryError::Index(error.to_string()))?.into());
        }
    }
    for (facet, clause, value) in [
        (None, "kept = ?", query.kept.map(Value::from)),
        (Some(Facet::MetricTag), "EXISTS (SELECT 1 FROM json_each(works.metric_tags, '$.image') WHERE value = ?)", query.metric_tag.clone().map(Value::from)),
        (None, "EXISTS (SELECT 1 FROM json_each(works.metric_tags, '$.prompt') WHERE value = ?)", query.prompt_tag.clone().map(Value::from)),
        (Some(Facet::DetectorLevel), "detector_level = ?", query.detector_level.map(|level| Value::from(i64::from(level)))),
        (Some(Facet::DetectorCategory), "EXISTS (SELECT 1 FROM json_each(works.detector_categories) WHERE value = ?)", query.detector_category.clone().map(Value::from)),
        (Some(Facet::Artifact), "EXISTS (SELECT 1 FROM json_each(works.artifact_flags) WHERE value = ?)", query.artifact.clone().map(Value::from)),
        (None, "detector_level IS NOT NULL AND detector_level >= ?", query.min_detector_level.map(|level| Value::from(i64::from(level)))),
        (None, "quality_score IS NOT NULL AND quality_score <= ?", query.max_quality.map(|value| Value::from(i64::from(value)))),
        (None, "quality_score IS NOT NULL AND quality_score >= ?", query.min_quality.map(|value| Value::from(i64::from(value)))),
        (None, "score IS NOT NULL AND score <= ?", query.max_technical_score.map(|value| Value::from(i64::from(value)))),
        (None, "score IS NOT NULL AND score >= ?", query.min_technical_score.map(|value| Value::from(i64::from(value)))),
        (None, "visual_score IS NOT NULL AND visual_score <= ?", query.max_visual_score.map(|value| Value::from(i64::from(value)))),
        (None, "visual_score IS NOT NULL AND visual_score >= ?", query.min_visual_score.map(|value| Value::from(i64::from(value)))),
        (Some(Facet::Project), "project = ?", query.project.clone().map(Value::from)),
        (Some(Facet::Favorite), "favorite = ?", query.favorite.map(Value::from)),
        (Some(Facet::Disliked), "disliked = ?", query.disliked.map(Value::from)),
        (None, "n < ?", before.map(Value::from)),
        (None, "task = ?", query.task.clone().map(Value::from)),
        (None, "works.prompt COLLATE BINARY = ?", query.prompt_exact.clone().map(Value::from)),
        (None, "parent = ?", query.parent.clone().map(Value::from)),
        (None, "created_at >= ?", query.since.map(Value::from)),
        (None, "created_at <= ?", query.until.map(Value::from)),
        // The index stores a seed's u64 bits in a signed SQLite INTEGER.
        (None, "seed = ?", query.seed.map(|seed| Value::from(seed as i64))),
        (None, "width >= ?", query.min_width.map(Value::from)),
        (None, "height >= ?", query.min_height.map(Value::from)),
        (None, "recipe_sampler = ?", query.sampler.clone().map(Value::from)),
        (None, "recipe_cfg = ?", query.cfg.map(Value::from)),
    ] {
        if let Some(value) = value.filter(|_| {
            facet.is_none() || facet != except || (facet == Some(Facet::Project) && query.color.is_some())
        }) {
            clauses.push(clause);
            values.push(value);
        }
    }
    if let Some((min, max)) = query.steps {
        clauses.push("recipe_steps BETWEEN ? AND ?");
        values.extend([Value::from(min), Value::from(max)]);
    }
    if let Some(size) = query.size {
        match size {
            SizeFilter::Dimensions(width, height) => {
                clauses.push("width = ? AND height = ?");
                values.extend([Value::from(width), Value::from(height)]);
            }
            SizeFilter::Ratio(width, height) => {
                // Indexed dimensions are u32; the bounded factors keep both products INTEGER.
                clauses.push("width > 0 AND height > 0 AND width * ? = height * ?");
                values.extend([Value::from(height), Value::from(width)]);
            }
            SizeFilter::Landscape => clauses.push("width > height"),
            SizeFilter::Portrait => clauses.push("width < height"),
            SizeFilter::Square => clauses.push("width = height"),
        }
    }
    // AND one correlated EXISTS per target: every color must occur in this work.
    // Filtering here applies to counts, facets and cursors before LIMIT.
    if let Some(ColorFilter { rgb, distance }) = &query.color {
        // The serialized SQL also participates in the seeded pagination signature.
        const MATCH_SWATCH: &str =
            "EXISTS (SELECT 1 FROM json_each(color_palette) AS swatch
             CROSS JOIN (SELECT ? AS red, ? AS green, ? AS blue) AS target
             WHERE ((swatch.value ->> 0) - red) * ((swatch.value ->> 0) - red)
                 + ((swatch.value ->> 1) - green) * ((swatch.value ->> 1) - green)
                 + ((swatch.value ->> 2) - blue) * ((swatch.value ->> 2) - blue) <= ?)";
        for &[red, green, blue] in rgb {
            clauses.push(MATCH_SWATCH);
            values.extend([red, green, blue].map(|channel| Value::from(i64::from(channel))));
            values.push(i64::from(*distance).pow(2).into());
        }
    }
    let where_clause = if clauses.is_empty() { String::new() } else { format!(" WHERE {}", clauses.join(" AND ")) };
    Ok((where_clause, values))
}

struct ColorPreparation {
    frontier: i64,
    discovered: bool,
    changes_through: i64,
    retry_after: i64,
    pending: u64,
    failed: u64,
}

fn serialize_scope(mode: impl Serialize, clause: &str, values: &[Value]) -> Result<Vec<u8>, LibraryError> {
    let bindings: Vec<serde_json::Value> = values.iter().map(|value| match value {
        Value::Integer(value) => (*value).into(),
        Value::Real(value) => (*value).into(),
        Value::Text(value) => value.as_str().into(),
        _ => unreachable!("work filters bind only integers, reals and text"),
    }).collect();
    serde_json::to_vec(&(mode, clause, bindings)).map_err(|error| LibraryError::Index(error.to_string()))
}

impl ColorPreparation {
    fn refresh_member(
        &mut self,
        conn: &Connection,
        scope: &[u8],
        n: i64,
        membership_sql: &str,
        bindings: &mut Vec<Value>,
    ) -> Result<(), LibraryError> {
        bindings.push(n.into());
        let error: Option<Option<String>> = conn.prepare_cached(membership_sql).map_err(failed)?
            .query_row(params_from_iter(bindings.iter()), |row| row.get(0))
            .optional().map_err(failed)?;
        bindings.pop();
        let previous: Option<Option<String>> = conn.prepare_cached(
            "SELECT error FROM color_members WHERE scope = ?1 AND n = ?2"
        ).map_err(failed)?.query_row(params![scope, n], |row| row.get(0)).optional().map_err(failed)?;

        if previous == error {
            return Ok(());
        }
        match previous {
            Some(None) => self.pending -= 1,
            Some(Some(_)) => self.failed -= 1,
            None => {}
        }
        match error {
            Some(error) => {
                if error.is_some() {
                    self.failed += 1;
                } else {
                    self.pending += 1;
                }
                conn.prepare_cached(
                    "INSERT INTO color_members(scope, n, error) VALUES (?1, ?2, ?3)
                     ON CONFLICT(scope, n) DO UPDATE SET error = excluded.error"
                ).map_err(failed)?.execute(params![scope, n, error]).map_err(failed)?;
            }
            None => {
                conn.prepare_cached("DELETE FROM color_members WHERE scope = ?1 AND n = ?2")
                    .map_err(failed)?.execute(params![scope, n]).map_err(failed)?;
            }
        }
        Ok(())
    }
}

fn uncolored_scope(query: &Query, with_facets: bool, duplicates: bool) -> Result<(String, Vec<Value>), LibraryError> {
    let mut query = Query { color: None, ..query.clone() };
    query.model.sort_unstable();
    query.model.dedup();
    query.operation.sort_unstable();
    query.operation.dedup();
    let mut facets = vec![None];
    if with_facets {
        facets.extend([
            (Facet::Model, !query.model.is_empty()),
            (Facet::Operation, !query.operation.is_empty()),
            (Facet::Favorite, query.favorite.is_some()),
            (Facet::Disliked, query.disliked.is_some()),
        ].into_iter().filter_map(|(facet, selected)| selected.then_some(Some(facet))));
    }
    let mut alternatives = Vec::new();
    let mut bindings = Vec::new();
    for facet in facets {
        let (clause, values) = conditions(&query, facet, None)?;
        let Some(predicate) = clause.strip_prefix(" WHERE ") else {
            alternatives.clear();
            bindings.clear();
            break;
        };
        // FTS must seek this candidate's rowid, not materialize the matching posting list.
        alternatives.push(format!("({})", predicate.replace(
            MATCH_MEMBERSHIP,
            "EXISTS (SELECT 1 FROM works_text WHERE rowid = works.n AND works_text MATCH ?)",
        )));
        bindings.extend(values);
    }
    let mut sql = "SELECT color_error FROM works WHERE color_palette IS NULL".to_string();
    if duplicates {
        sql.push_str(" AND purpose IS NULL AND exact_pixel_digest IS NOT NULL");
    }
    if !alternatives.is_empty() {
        sql.push_str(&format!(" AND ({})", alternatives.join(" OR ")));
    }
    sql.push_str(" AND works.n = ?");
    Ok((sql, bindings))
}

fn color_change_tail(conn: &Connection) -> Result<i64, LibraryError> {
    conn.query_row("SELECT coalesce(max(seq), 0) FROM color_changes", [], |row| row.get(0))
        .map_err(failed)
}

pub(super) fn advance_color_index(
    conn: &Connection,
    works: &Path,
    query: &Query,
    with_facets: bool,
    duplicates: bool,
) -> Result<Option<ColorIndexing>, LibraryError> {
    let candidates_sql = match query.project {
        Some(_) => "SELECT n FROM works INDEXED BY works_uncolored_project
                    WHERE project = ?2 AND n > ?1 AND color_palette IS NULL ORDER BY n LIMIT ?3",
        None => "SELECT n FROM works INDEXED BY works_uncolored
                 WHERE n > ?1 AND ?2 IS NULL AND color_palette IS NULL ORDER BY n LIMIT ?3",
    };
    let (membership_sql, mut bindings) = uncolored_scope(query, with_facets, duplicates)?;
    let scope_data = serialize_scope(&query.project, &membership_sql, &bindings)?;
    let scope = blake3::hash(&scope_data);
    let scope: &[u8] = scope.as_bytes();

    conn.execute(
        "INSERT OR IGNORE INTO color_scopes(scope, changes_through) VALUES (?1, ?2)",
        params![scope, color_change_tail(conn)?],
    ).map_err(failed)?;
    let mut preparation = conn.query_row(
        "SELECT frontier, discovered, changes_through, retry_after, pending, failed FROM color_scopes WHERE scope = ?1",
        [scope], |row| Ok(ColorPreparation {
            frontier: row.get(0)?, discovered: row.get(1)?, changes_through: row.get(2)?,
            retry_after: row.get(3)?, pending: row.get(4)?, failed: row.get(5)?,
        }),
    ).map_err(failed)?;

    // A change records the latest state of one work. Each scope reconciles only its already visited keys.
    let changes = {
        let mut statement = conn.prepare_cached(
            "SELECT seq, n FROM color_changes WHERE seq > ?1 ORDER BY seq LIMIT ?2"
        ).map_err(failed)?;
        let rows = statement.query_map(params![preparation.changes_through, COLOR_DISCOVERY_BATCH + 1], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        }).map_err(failed)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(failed)?
    };
    let caught_up = changes.len() <= COLOR_DISCOVERY_BATCH;
    for (seq, n) in changes.into_iter().take(COLOR_DISCOVERY_BATCH) {
        if preparation.discovered || n <= preparation.frontier {
            preparation.refresh_member(conn, scope, n, &membership_sql, &mut bindings)?;
        }
        preparation.changes_through = seq;
    }

    let mut examined = 0;
    let mut errors = Vec::new();
    if caught_up {
        if !preparation.discovered {
            // The LIMIT is on the index walk, before any sparse model, text, or facet test.
            let mut statement = conn.prepare_cached(candidates_sql).map_err(failed)?;
            let candidates = statement.query_map(
                params![preparation.frontier, query.project, COLOR_DISCOVERY_BATCH + 1],
                |row| row.get::<_, i64>(0),
            ).map_err(failed)?.collect::<Result<Vec<_>, _>>().map_err(failed)?;
            preparation.discovered = candidates.len() <= COLOR_DISCOVERY_BATCH;
            for n in candidates.into_iter().take(COLOR_DISCOVERY_BATCH) {
                preparation.refresh_member(conn, scope, n, &membership_sql, &mut bindings)?;
                preparation.frontier = n;
            }
        }

        let mut pending = conn.prepare_cached(
            "SELECT n FROM color_members INDEXED BY color_members_pending
             WHERE scope = ?1 AND error IS NULL ORDER BY n LIMIT ?2"
        ).map_err(failed)?;
        let mut candidates = pending.query_map(params![scope, COLOR_BATCH], |row| row.get::<_, i64>(0))
            .map_err(failed)?.collect::<Result<Vec<_>, _>>().map_err(failed)?;
        let retry_budget = COLOR_BATCH - candidates.len();
        if preparation.discovered && retry_budget > 0 && preparation.failed > 0 {
            let mut retry = conn.prepare_cached(
                "SELECT n FROM color_members INDEXED BY color_members_failed
                 WHERE scope = ?1 AND n > ?2 AND error IS NOT NULL ORDER BY n LIMIT ?3"
            ).map_err(failed)?;
            let retries = retry.query_map(params![scope, preparation.retry_after, retry_budget + 1], |row| {
                row.get::<_, i64>(0)
            }).map_err(failed)?.collect::<Result<Vec<_>, _>>().map_err(failed)?;
            preparation.retry_after = if retries.len() > retry_budget { retries[retry_budget - 1] } else { 0 };
            candidates.extend(retries.into_iter().take(retry_budget));
        }
        examined = candidates.len();
        for n in candidates {
            if let Some(error) = index_work_color(conn, works, n)? {
                errors.push(error);
            }
            preparation.refresh_member(conn, scope, n, &membership_sql, &mut bindings)?;
        }
        if examined > 0 {
            // The same transaction already applied these palette changes to this scope.
            preparation.changes_through = preparation.changes_through.max(color_change_tail(conn)?);
        }
    }

    conn.execute(
        "UPDATE color_scopes SET frontier = ?2, discovered = ?3, changes_through = ?4,
             retry_after = ?5, pending = ?6, failed = ?7 WHERE scope = ?1",
        params![scope, preparation.frontier, preparation.discovered, preparation.changes_through,
            preparation.retry_after, preparation.pending, preparation.failed],
    ).map_err(failed)?;
    conn.execute(
        "DELETE FROM color_changes WHERE seq IN (
             SELECT seq FROM color_changes WHERE seq <= (SELECT min(changes_through) FROM color_scopes)
             ORDER BY seq LIMIT ?1
         )",
        [COLOR_DISCOVERY_BATCH],
    ).map_err(failed)?;

    let scope_complete = caught_up && preparation.discovered;
    if scope_complete && preparation.pending == 0 && preparation.failed == 0 {
        return Ok(None);
    }
    if caught_up && errors.len() < COLOR_BATCH && preparation.failed > 0 {
        let mut statement = conn.prepare_cached(
            "SELECT works.id, member.error
             FROM color_members AS member INDEXED BY color_members_failed
             CROSS JOIN works ON works.n = member.n
             WHERE member.scope = ?1 AND member.error IS NOT NULL ORDER BY member.n LIMIT ?2"
        ).map_err(failed)?;
        let rows = statement.query_map(params![scope, COLOR_BATCH], |row| {
            Ok(ColorIndexError { id: row.get(0)?, code: row.get(1)?, retryable: true })
        }).map_err(failed)?;
        for error in rows {
            let error = error.map_err(failed)?;
            if !errors.iter().any(|reported| reported.id == error.id) {
                errors.push(error);
                if errors.len() == COLOR_BATCH {
                    break;
                }
            }
        }
    }
    Ok(Some(ColorIndexing {
        complete: false, scope_complete, pending: scope_complete.then_some(preparation.pending),
        failed: scope_complete.then_some(preparation.failed), examined, errors,
    }))
}

fn index_work_color(conn: &Connection, works: &Path, n: i64) -> Result<Option<ColorIndexError>, LibraryError> {
    let (id, file, width, height): (String, String, u32, u32) = conn.prepare_cached(
        "SELECT id, file, width, height FROM works WHERE n = ?1"
    ).map_err(failed)?.query_row([n], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .map_err(failed)?;
    let (palette, error) = match color_pixels(works, &id, &file, (width, height)) {
        Ok(image) => (Some(color_palette(&image)?), None),
        Err(error) => (None, Some(error.code())),
    };
    conn.prepare_cached("UPDATE works SET color_palette = ?1, color_error = ?2 WHERE n = ?3")
        .map_err(failed)?.execute(params![palette, error, n]).map_err(failed)?;
    Ok(error.map(|code| ColorIndexError { id, code: code.to_owned(), retryable: true }))
}

fn color_pixels(works: &Path, id: &str, file: &str, size: (u32, u32)) -> Result<Pixels, LibraryError> {
    let relative = Path::new(file);
    if relative.as_os_str().is_empty() || !relative.components().all(|part| matches!(part, Component::Normal(_))) {
        return Err(LibraryError::NotPicture("invalid managed image path".into()));
    }
    let missing_or_io = |error: std::io::Error| match error.kind() {
        ErrorKind::NotFound => LibraryError::FileMissing(id.to_owned()),
        _ => LibraryError::Io(error.to_string()),
    };
    let root = works.canonicalize().map_err(missing_or_io)?;
    let path = root.join(relative).canonicalize().map_err(missing_or_io)?;
    if !path.starts_with(&root) || !path.is_file() {
        return Err(LibraryError::NotPicture("invalid managed image path".into()));
    }
    let image = files::decode_managed_png(File::open(path).map_err(missing_or_io)?, id)?;
    if (image.width, image.height) != size {
        return Err(LibraryError::NotPicture("managed image dimensions do not match the index".into()));
    }
    Ok(image)
}

fn counts<T: FromSql>(conn: &Connection, query: &Query, facet: Facet) -> Result<Vec<Count<T>>, LibraryError> {
    let (conditions, values) = conditions(query, Some(facet), None)?;
    let column = facet.column();
    let mut statement = conn
        .prepare_cached(&format!("SELECT {column}, COUNT(*) FROM works{conditions} GROUP BY {column} ORDER BY {column}"))
        .map_err(failed)?;
    let rows = statement.query_map(params_from_iter(values), |row| Ok(Count { value: row.get(0)?, count: row.get(1)? })).map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

#[cfg(test)]
fn facets(conn: &Connection, query: &Query) -> Result<Facets, LibraryError> {
    cached_facets(conn, query, &Default::default())
}

pub(super) fn cached_facets(conn: &Connection, query: &Query, cache: &PaletteCache) -> Result<Facets, LibraryError> {
    let (base_conditions, base_values) = conditions(query, None, None)?;
    let total = conn
        .prepare_cached(&format!("SELECT COUNT(*) FROM works{base_conditions}"))
        .map_err(failed)?
        .query_row(params_from_iter(base_values), |row| row.get(0))
        .map_err(failed)?;
    let extra = |except: Facet, clause: &str| -> Result<(String, Vec<Value>), LibraryError> {
        let (filtered, values) = conditions(query, Some(except), None)?;
        let where_clause = if filtered.is_empty() { format!(" WHERE {clause}") } else { format!("{filtered} AND {clause}") };
        Ok((where_clause, values))
    };
    let (level_where, level_values) = extra(Facet::DetectorLevel, "detector_level IS NOT NULL")?;
    let level_rows = conn
        .prepare_cached(&format!("SELECT detector_level, COUNT(*) FROM works{level_where} GROUP BY detector_level ORDER BY detector_level"))
        .map_err(failed)?
        .query_map(params_from_iter(level_values), |row| Ok(Count { value: row.get(0)?, count: row.get(1)? }))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    let (category_where, category_values) = extra(Facet::DetectorCategory, "je.value IS NOT NULL")?;
    let category_rows = conn
        .prepare_cached(&format!("SELECT je.value, COUNT(*) FROM works, json_each(works.detector_categories) AS je{category_where} GROUP BY je.value ORDER BY COUNT(*) DESC"))
        .map_err(failed)?
        .query_map(params_from_iter(category_values), |row| Ok(Count { value: row.get(0)?, count: row.get(1)? }))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    let (tag_where, tag_values) = extra(Facet::MetricTag, "je.value IS NOT NULL")?;
    let tag_rows = conn
        .prepare_cached(&format!("SELECT je.value, COUNT(*) FROM works, json_each(works.metric_tags, '$.image') AS je{tag_where} GROUP BY je.value ORDER BY COUNT(*) DESC, je.value LIMIT 60"))
        .map_err(failed)?
        .query_map(params_from_iter(tag_values), |row| Ok(Count { value: row.get(0)?, count: row.get(1)? }))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    let (artifact_where, artifact_values) = extra(Facet::Artifact, "je.value IS NOT NULL")?;
    let artifact_rows = conn
        .prepare_cached(&format!("SELECT je.value, COUNT(*) FROM works, json_each(works.artifact_flags) AS je{artifact_where} GROUP BY je.value ORDER BY COUNT(*) DESC, je.value LIMIT 20"))
        .map_err(failed)?
        .query_map(params_from_iter(artifact_values), |row| Ok(Count { value: row.get(0)?, count: row.get(1)? }))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    // A lexical miss may have visual matches. Test only this user's filtered
    // scope; neither expose a count of other projects nor load an encoder here.
    let semantic_ready = if total == 0 && query.text.as_deref().is_some_and(|text| text.chars().any(char::is_alphanumeric))
        && query.expression.is_none() && query.prompt_exact.is_none()
    {
        let scope = Query { text: None, ..query.clone() };
        let (predicate, values) = conditions(&scope, None, None)?;
        let joiner = if predicate.is_empty() { " WHERE " } else { " AND " };
        let sql = format!("SELECT EXISTS(SELECT 1 FROM works{predicate}{joiner}EXISTS (SELECT 1 FROM detector_vectors v WHERE v.work_id = works.id AND length(v.vector) = 2048))");
        let indexed: bool = conn.query_row(&sql, params_from_iter(values), |row| row.get(0)).map_err(failed)?;
        indexed.then_some(true)
    } else { None };
    Ok(Facets {
        total,
        semantic_ready,
        model: counts(conn, query, Facet::Model)?,
        operation: counts(conn, query, Facet::Operation)?,
        project: counts(conn, query, Facet::Project)?,
        favorite: counts(conn, query, Facet::Favorite)?,
        disliked: counts(conn, query, Facet::Disliked)?,
        detector_levels: level_rows,
        detector_categories: category_rows,
        metric_tags: tag_rows,
        artifacts: artifact_rows,
        palette: popular_palette(conn, query, cache)?,
    })
}

const PALETTE_LIMIT: usize = 16;
const PALETTE_MERGE_DISTANCE_SQ: f32 = 0.12 * 0.12;

#[allow(clippy::excessive_precision, reason = "keep the published Oklab coefficients verbatim")]
fn rgb_to_oklab(rgb: [f32; 3]) -> [f32; 3] {
    fn linear(channel: f32) -> f32 {
        let c = channel / 255.0;
        if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
    }
    let (r, g, b) = (linear(rgb[0]), linear(rgb[1]), linear(rgb[2]));
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ]
}

fn lab_distance_sq(a: [f32; 3], b: [f32; 3]) -> f32 {
    (a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)
}

struct PaletteCenter {
    rgb: [f32; 3],
    lab: [f32; 3],
    weight: f32,
    count: u64,
}

// One entry per open library. SQLite tracks local writes and external commits separately.
#[derive(Default)]
pub(super) struct PaletteCache(std::sync::Mutex<Option<PaletteSnapshot>>);

struct PaletteSnapshot {
    version: (u64, i64),
    predicate: String,
    bindings: Vec<Value>,
    colors: Vec<PaletteColor>,
}

/// Popular colors of the works under the current filters, ignoring the color filter itself. Each picture's five
/// stored palette colors are weighted by rank, similar colors are merged by OKLab distance, and the result keeps
/// at most 16 colors ordered by how many pictures contain them.
fn popular_palette(conn: &Connection, query: &Query, cache: &PaletteCache) -> Result<Vec<PaletteColor>, LibraryError> {
    let mut base = query.clone();
    base.color = None;
    let (where_clause, values) = conditions(&base, None, None)?;
    let external: i64 = conn.query_row("PRAGMA main.data_version", [], |row| row.get(0)).map_err(failed)?;
    let version = (conn.total_changes(), external);
    let mut snapshot = cache.0.lock().unwrap_or_else(|err| err.into_inner());
    if let Some(hit) = snapshot.as_ref() {
        if hit.version == version && hit.predicate == where_clause && hit.bindings == values {
            return Ok(hit.colors.clone());
        }
    }
    let colors = compute_palette(conn, &where_clause, &values)?;
    *snapshot = Some(PaletteSnapshot { version, predicate: where_clause, bindings: values, colors: colors.clone() });
    Ok(colors)
}

fn compute_palette(conn: &Connection, where_clause: &str, values: &[Value]) -> Result<Vec<PaletteColor>, LibraryError> {
    let filter = if where_clause.is_empty() { " WHERE color_palette IS NOT NULL".to_string() }
        else { format!("{where_clause} AND color_palette IS NOT NULL") };
    let mut statement = conn.prepare_cached(&format!("SELECT color_palette FROM works{filter}")).map_err(failed)?;
    let mut rows = statement.query(params_from_iter(values)).map_err(failed)?;
    let mut works: Vec<Vec<[f32; 3]>> = Vec::new();
    while let Some(row) = rows.next().map_err(failed)? {
        let text: String = row.get(0).map_err(failed)?;
        let Ok(swatches) = serde_json::from_str::<Vec<[f64; 3]>>(&text) else { continue; };
        let colors: Vec<[f32; 3]> = swatches.into_iter().filter_map(|[r, g, b]| {
            (r.is_finite() && g.is_finite() && b.is_finite()).then_some([r as f32, g as f32, b as f32])
        }).collect();
        if !colors.is_empty() { works.push(colors); }
    }
    let mut bins: HashMap<u32, ([f32; 3], f32)> = HashMap::new();
    for colors in &works {
        for (index, color) in colors.iter().enumerate() {
            let weight = (colors.len().saturating_sub(index)).max(1) as f32;
            let key = color.map(|channel| (channel.clamp(0.0, 255.0) / 255.0 * 15.0).round() as u32)
                .into_iter().fold(0u32, |key, part| (key << 4) | part);
            let entry = bins.entry(key).or_insert(([0.0; 3], 0.0));
            for channel in 0..3 { entry.0[channel] += color[channel] * weight; }
            entry.1 += weight;
        }
    }
    let mut bins: Vec<(u32, [f32; 3], f32)> = bins.into_iter().map(|(key, (sum, weight))| {
        (key, sum.map(|channel| channel / weight), weight)
    }).collect();
    bins.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
    let mut centers: Vec<PaletteCenter> = Vec::new();
    for (_, rgb, weight) in bins {
        let lab = rgb_to_oklab(rgb);
        let nearest = centers.iter().enumerate().map(|(index, center)| (index, lab_distance_sq(lab, center.lab)))
            .min_by(|a, b| a.1.total_cmp(&b.1));
        match nearest {
            Some((index, distance)) if distance < PALETTE_MERGE_DISTANCE_SQ || centers.len() >= PALETTE_LIMIT => {
                let center = &mut centers[index];
                let total = center.weight + weight;
                for channel in 0..3 { center.rgb[channel] = (center.rgb[channel] * center.weight + rgb[channel] * weight) / total; }
                center.lab = rgb_to_oklab(center.rgb);
                center.weight = total;
            }
            _ => centers.push(PaletteCenter { rgb, lab, weight, count: 0 }),
        }
    }
    for colors in &works {
        let mut seen = [false; PALETTE_LIMIT];
        for color in colors {
            let lab = rgb_to_oklab(*color);
            let Some((index, _)) = centers.iter().enumerate().map(|(index, center)| (index, lab_distance_sq(lab, center.lab)))
                .min_by(|a, b| a.1.total_cmp(&b.1)) else { continue; };
            if !seen[index] { seen[index] = true; centers[index].count += 1; }
        }
    }
    centers.sort_by(|a, b| b.count.cmp(&a.count).then(b.weight.total_cmp(&a.weight)));
    Ok(centers.into_iter().filter(|center| center.count > 0).map(|center| PaletteColor {
        hex: format!("#{:02x}{:02x}{:02x}",
            center.rgb[0].clamp(0.0, 255.0).round() as u8,
            center.rgb[1].clamp(0.0, 255.0).round() as u8,
            center.rgb[2].clamp(0.0, 255.0).round() as u8),
        count: center.count,
    }).collect())
}

const MAX_SIMILARITY_CANDIDATES: usize = 50_000;
const MAX_SIMILARITY_PROMPT_BYTES: usize = 16 * 1024 * 1024;

fn prompt_group_source(query: &Query) -> Result<(String, Vec<Value>), LibraryError> {
    // SQLite trims only ASCII space by default. Match Rust's Unicode White_Space rule.
    const WHITESPACE: &str = concat!(
        "\t\n\u{000B}\u{000C}\r \u{0085}\u{00A0}\u{1680}",
        "\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200A}",
        "\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}",
    );
    let (conditions, mut values) = conditions(query, None, None)?;
    values.push(WHITESPACE.to_owned().into());
    Ok((format!("FROM (SELECT prompt FROM works{conditions}) WHERE trim(prompt, ?) <> ''"), values))
}

pub(super) fn exact_duplicate_groups(
    conn: &Connection,
    query: &Query,
    after: Option<&ExactDuplicateCursor>,
) -> Result<ExactDuplicateGroupsPage, LibraryError> {
    let (conditions, mut values) = conditions(query, None, None)?;
    // Seek past the tuple even if its group has since disappeared. SQLite sorts NULL first.
    let seek = match after {
        Some(ExactDuplicateCursor { project: Some(project), digest }) => {
            values.extend([project.clone().into(), project.clone().into(), digest.clone().into()]);
            "AND (project COLLATE BINARY > ? OR (project COLLATE BINARY = ? AND exact_pixel_digest COLLATE BINARY > ?))"
        }
        Some(ExactDuplicateCursor { project: None, digest }) => {
            values.push(digest.clone().into());
            "AND (project IS NOT NULL OR exact_pixel_digest COLLATE BINARY > ?)"
        }
        None => "",
    };
    let limit = query.limit.clamp(1, 100) as usize;
    values.push((limit as i64 + 1).into());
    // A works row is unique by ID. Count only eligible rows inside each project and digest.
    let mut statement = conn.prepare_cached(&format!(
        "WITH filtered AS (
            SELECT id, project, purpose, exact_pixel_digest, favorite, kept, disliked, detector_level FROM works{conditions}
         )
         SELECT project, exact_pixel_digest,
                json_group_array(id ORDER BY favorite DESC, kept DESC, disliked ASC, id COLLATE BINARY),
                count(*) FILTER (WHERE favorite OR kept), max(detector_level)
         FROM filtered
         WHERE purpose IS NULL AND exact_pixel_digest IS NOT NULL {seek}
         GROUP BY project COLLATE BINARY, exact_pixel_digest COLLATE BINARY
         HAVING count(*) > 1
         ORDER BY project COLLATE BINARY, exact_pixel_digest COLLATE BINARY
         LIMIT ?"
    )).map_err(failed)?;
    let mut rows = statement.query(params_from_iter(values)).map_err(failed)?;
    let mut groups = Vec::new();
    while let Some(row) = rows.next().map_err(failed)? {
        if groups.len() == limit {
            return Ok(ExactDuplicateGroupsPage { groups, has_more: true });
        }
        let ids: String = row.get(2).map_err(failed)?;
        let work_ids: Vec<String> = serde_json::from_str(&ids).map_err(|error| LibraryError::Index(error.to_string()))?;
        let protected_count: usize = row.get(3).map_err(failed)?;
        let protected_ids = work_ids.iter().take(protected_count).cloned().collect();
        groups.push(ExactDuplicateGroup {
            protected_ids,
            detector_level: row.get(4).map_err(failed)?,
            project: row.get(0).map_err(failed)?,
            digest: row.get(1).map_err(failed)?,
            work_ids,
        });
    }
    Ok(ExactDuplicateGroupsPage { groups, has_more: false })
}

pub(super) fn prompt_groups(
    conn: &Connection,
    query: &Query,
    after: Option<&PromptGroup>,
) -> Result<PromptGroupsPage, LibraryError> {
    let (source, mut values) = prompt_group_source(query)?;
    let cursor = if let Some(after) = after {
        values.extend([
            Value::from(after.count),
            Value::from(after.count),
            Value::from(after.prompt.clone()),
        ]);
        "HAVING uses < ? OR (uses = ? AND prompt COLLATE BINARY > ?)"
    } else {
        ""
    };
    let limit = query.limit.clamp(1, 100);
    values.push((i64::from(limit) + 1).into());
    let mut statement = conn.prepare_cached(&format!(
        "SELECT prompt, count(*) AS uses
         {source}
         GROUP BY prompt COLLATE BINARY
         {cursor}
         ORDER BY uses DESC, prompt COLLATE BINARY ASC
         LIMIT ?"
    )).map_err(failed)?;
    let rows = statement.query_map(params_from_iter(values), |row| {
        Ok(PromptGroup { prompt: row.get(0)?, count: row.get(1)? })
    }).map_err(failed)?;
    let mut prompts = rows.collect::<Result<Vec<_>, _>>().map_err(failed)?;
    let more = prompts.len() > limit as usize;
    prompts.truncate(limit as usize);
    let next = if more { prompts.last().cloned() } else { None };
    Ok(PromptGroupsPage { prompts, next })
}

pub(super) fn prompt_similarity_candidates(
    conn: &Connection,
    query: &Query,
    anchor: &str,
) -> Result<Vec<PromptGroup>, PromptSimilarityError> {
    let (source, mut values) = prompt_group_source(query)?;
    values.push(anchor.to_owned().into());
    values.push((MAX_SIMILARITY_CANDIDATES as i64 + 1).into());
    let mut statement = conn.prepare_cached(&format!(
        "SELECT prompt, count(*) {source}
         AND prompt COLLATE BINARY <> ?
         GROUP BY prompt COLLATE BINARY
         LIMIT ?"
    )).map_err(failed)?;
    let mut rows = statement.query(params_from_iter(values)).map_err(failed)?;
    let mut candidates = Vec::new();
    let mut remaining_bytes = MAX_SIMILARITY_PROMPT_BYTES;
    while let Some(row) = rows.next().map_err(failed)? {
        if candidates.len() == MAX_SIMILARITY_CANDIDATES {
            return Err(PromptSimilarityError::TooBroad);
        }
        // Check the borrowed SQLite text before copying a potentially oversized prompt.
        let prompt = row.get_ref(0).map_err(failed)?.as_str()
            .map_err(|error| LibraryError::Index(error.to_string()))?;
        remaining_bytes = remaining_bytes.checked_sub(prompt.len()).ok_or(PromptSimilarityError::TooBroad)?;
        candidates.push(PromptGroup { prompt: prompt.to_owned(), count: row.get(1).map_err(failed)? });
    }
    Ok(candidates)
}

const SUMMARY_COLUMNS: &str =
    "n, id, created_at, width, height, prompt, operation, model, seed, parent, task, project, favorite, disliked, purpose, kept, score, visual_score, detector_level, detector_categories, quality_score, file";

/// Managed paths are exactly folder/filename. Never expose an imported host
/// path, even if a Windows index is read on Unix (or vice versa).
fn summary_folder(file: &str) -> Option<String> {
    let mut parts = file.split(['/', '\\']);
    let (folder, name) = (parts.next()?, parts.next()?);
    if parts.next().is_some() || [folder, name].iter().any(|part| {
        matches!(part.trim(), "" | "." | "..") || part.contains(':') || part.chars().any(char::is_control)
    }) {
        return None;
    }
    Some(folder.to_owned())
}

fn summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<Summary> {
    Ok(Summary {
        folder: summary_folder(&row.get::<_, String>(21)?),
        n: row.get(0)?,
        id: row.get(1)?,
        created_at: row.get::<_, i64>(2)? as u64,
        width: row.get(3)?,
        height: row.get(4)?,
        prompt: row.get(5)?,
        operation: row.get(6)?,
        model: row.get(7)?,
        seed: row.get::<_, i64>(8)? as u64,
        parent: row.get(9)?,
        task: row.get(10)?,
        project: row.get(11)?,
        favorite: row.get(12)?,
        disliked: row.get(13)?,
        purpose: row.get(14)?,
        kept: row.get(15)?,
        score: row.get(16)?,
        visual_score: row.get(17)?,
        detector_level: row.get::<_, Option<i64>>(18)?.and_then(|level| u8::try_from(level).ok().filter(|level| *level <= 3)),
        detector_categories: row.get::<_, Option<String>>(19)?.and_then(|text| serde_json::from_str(&text).ok()),
        quality_score: row.get::<_, Option<i64>>(20)?.and_then(|score| u8::try_from(score).ok().filter(|score| *score <= 100)),
    })
}

pub(super) fn semantic_list(conn: &Connection, query: &Query, target: &[f32], limit: usize) -> Result<Vec<Summary>, LibraryError> {
    let norm = target.iter().map(|value| value * value).sum::<f32>().sqrt();
    if norm <= 0.0 || !norm.is_finite() || target.is_empty() {
        return Ok(Vec::new());
    }
    let (conditions, values) = conditions(query, None, None)?;
    let mut statement = conn.prepare(&format!(
        "SELECT works.n, v.vector FROM works JOIN detector_vectors v ON v.work_id = works.id{conditions}"
    )).map_err(failed)?;
    let mut ranked: Vec<(i64, f32)> = Vec::new();
    let rows = statement.query_map(params_from_iter(values), |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?))
    }).map_err(failed)?;
    for row in rows {
        let (n, blob) = row.map_err(failed)?;
        let vector: Vec<f32> = blob.as_chunks::<4>().0.iter().map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        let candidate_len = vector.len();
        if candidate_len != target.len() { continue; }
        let other_norm = vector.iter().map(|value| value * value).sum::<f32>().sqrt();
        if other_norm <= 0.0 { continue; }
        let dot: f32 = vector.iter().zip(target).map(|(a, b)| a * b).sum();
        ranked.push((n, dot / (other_norm * norm)));
    }
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
    ranked.truncate(limit);
    let mut load = conn.prepare_cached(&format!("SELECT {SUMMARY_COLUMNS} FROM works WHERE n = ?")).map_err(failed)?;
    ranked.into_iter().map(|(n, _)| load.query_row([n], summary)).collect::<Result<Vec<_>, _>>().map_err(failed)
}

pub(super) fn list_random(
    conn: &Connection,
    query: &Query,
    order: &RandomOrder,
) -> Result<(Vec<Summary>, Option<String>), LibraryError> {
    let (conditions, values) = conditions(query, None, None)?;
    let limit = query.limit as usize;
    let mut heap = BinaryHeap::new();
    let mut prefix = Sha256::new();
    prefix.update(order.seed.to_be_bytes());
    {
        let mut scan = conn.prepare(&format!("SELECT id, n FROM works{conditions}")).map_err(failed)?;
        let mut rows = scan.query(params_from_iter(values)).map_err(failed)?;
        while let Some(row) = rows.next().map_err(failed)? {
            let id = row.get_ref(0).map_err(failed)?.as_str()
                .map_err(|error| LibraryError::Index(error.to_string()))?;
            let mut digest = prefix.clone();
            digest.update(id.as_bytes());
            let rank = u64::from_be_bytes(digest.finalize()[..8].try_into().expect("8-byte rank prefix"));
            let key = (rank, Reverse(row.get::<_, i64>(1).map_err(failed)?));
            if order.after.is_some_and(|after| key <= after) {
                continue;
            }
            if heap.len() <= limit {
                heap.push(key);
            } else if let Some(mut worst) = heap.peek_mut() {
                if key < *worst {
                    *worst = key;
                }
            }
        }
    }
    let more = heap.len() > limit;
    let mut ranked = heap.into_sorted_vec();
    ranked.truncate(limit);
    let next_cursor = if more { ranked.last().map(|&key| order.cursor(key)) } else { None };
    let works = {
        let mut load = conn.prepare_cached(&format!("SELECT {SUMMARY_COLUMNS} FROM works WHERE n = ?"))
            .map_err(failed)?;
        ranked.into_iter().map(|(_, Reverse(n))| load.query_row([n], summary))
            .collect::<Result<Vec<_>, _>>().map_err(failed)?
    };
    Ok((works, next_cursor))
}

pub(super) fn list_sorted(
    conn: &Connection,
    query: &Query,
    order: SortOrder,
    cursor: Option<&str>,
    date_cursor_only: bool,
) -> Result<(Vec<Summary>, Option<String>), super::DatePagingError> {
    use super::DatePagingError;

    if query.before.is_some() {
        return Err(DatePagingError::Mismatch);
    }
    // The existing date scope encodes its mode as null.
    let scope = match order {
        SortOrder::Date => query.paging_scope(None::<u32>)?,
        _ => query.paging_scope(order)?,
    };
    let (mut clause, mut values) = conditions(query, None, None)?;
    let key = order.key();
    let direction = order.direction();
    if let Some(token) = cursor {
        let fixed_version = date_cursor_only.then_some(SortOrder::Date as u8);
        let cursor = Cursor::decode(token, fixed_version).ok_or(DatePagingError::InvalidCursor)?;
        let CursorKey::Sorted(prior_order, boundary) = cursor.key else {
            return Err(DatePagingError::Mismatch);
        };
        if prior_order != order || cursor.scope != scope {
            return Err(DatePagingError::Mismatch);
        }
        clause.push_str(if clause.is_empty() { " WHERE " } else { " AND " });
        if order == SortOrder::Name {
            clause.push_str(&format!("({key} > ? OR ({key} = ? AND n < ?))"));
            values.push(boundary.clone());
        } else {
            clause.push_str(&format!("({key}, n) < (?, ?)"));
        }
        values.extend([boundary, cursor.n.into()]);
    }
    values.push((i64::from(query.limit) + 1).into());
    let mut statement = conn
        .prepare_cached(&format!(
            "SELECT {SUMMARY_COLUMNS}, {key} AS sort_key FROM works{clause}
             ORDER BY sort_key {direction}, n DESC LIMIT ?"
        ))
        .map_err(failed)?;
    let rows = statement.query_map(params_from_iter(values), |row| {
        Ok((summary(row)?, row.get::<_, Value>("sort_key")?))
    }).map_err(failed)?;
    let mut rows = rows.collect::<Result<Vec<_>, _>>().map_err(failed)?;
    let more = rows.len() > query.limit as usize;
    rows.truncate(query.limit as usize);
    let next = if let Some((work, key)) = rows.last().filter(|_| more) {
        let token = match key {
            Value::Integer(key) => Cursor::encode(order as u8, scope, &key.to_be_bytes(), work.n),
            Value::Text(key) => Cursor::encode(order as u8, scope, key.as_bytes(), work.n),
            _ => return Err(LibraryError::Index("invalid work sort key".into()).into()),
        };
        Some(token)
    } else {
        None
    };
    let works = rows.into_iter().map(|(work, _)| work).collect();
    Ok((works, next))
}

pub(super) fn list(conn: &Connection, query: &Query) -> Result<(Vec<Summary>, Option<i64>), LibraryError> {
    let (conditions, mut values) = conditions(query, None, query.before)?;
    values.push((i64::from(query.limit) + 1).into());
    let mut statement = conn
        .prepare_cached(&format!(
            "SELECT {SUMMARY_COLUMNS} FROM works{conditions} ORDER BY n DESC LIMIT ?"
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map(params_from_iter(values), summary)
        .map_err(failed)?;
    let mut found = rows.collect::<Result<Vec<_>, _>>().map_err(failed)?;
    let more = found.len() > query.limit as usize;
    found.truncate(query.limit as usize);
    let next = if more { found.last().map(|summary| summary.n) } else { None };
    Ok((found, next))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn color_preparation_bounds_vm_steps_for_dense_and_sparse_scopes() {
        use std::ffi::c_void;

        unsafe extern "C" fn profile(
            _event: u32,
            context: *mut c_void,
            statement: *mut c_void,
            _elapsed: *mut c_void,
        ) -> i32 {
            let statement = statement.cast::<ffi::sqlite3_stmt>();
            // The callback is installed only while the connection and counters are both alive.
            unsafe {
                let counters = &mut *context.cast::<[u64; 2]>();
                let bucket = if ffi::sqlite3_stmt_readonly(statement) != 0 { 0 } else { 1 };
                counters[bucket] += ffi::sqlite3_stmt_status(statement, ffi::SQLITE_STMTSTATUS_VM_STEP, 1) as u64;
            }
            0
        }

        for selector in ["dense", "model", "text", "expression"] {
            let mut baseline = [0; 2];
            for size in [256usize, 4096] {
                let root = tempfile::tempdir().unwrap();
                let works = root.path().join("works");
                let mut conn = open(root.path(), &works).unwrap();
                conn.execute(
                    "WITH RECURSIVE rows(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM rows WHERE n < ?1)
                     INSERT INTO works(id, created_at, file, width, height, prompt, operation, model, seed, project)
                     SELECT printf('row%04d', n), n, 'missing.png', 1, 1,
                            CASE WHEN n = ?1 THEN 'needle' ELSE 'hay' END, 'create',
                            CASE WHEN n = ?1 THEN 'rare' ELSE 'common' END, 0, 'local' FROM rows",
                    [size],
                ).unwrap();
                conn.execute("INSERT INTO works_text(rowid, prompt) SELECT n, prompt FROM works", []).unwrap();
                let mut query = Query {
                    color: Some(ColorFilter { rgb: vec![[255, 0, 0]], distance: 0 }),
                    project: Some("local".into()),
                    ..Query::default()
                };
                match selector {
                    "model" => query.model.push("rare".into()),
                    "text" => query.text = Some("needle".into()),
                    "expression" => query.expression = WorksExpression::parse("(needle | absent) -hay").unwrap(),
                    _ => {}
                }

                for request in 0..size.div_ceil(COLOR_DISCOVERY_BATCH) {
                    let mut steps = [0u64; 2];
                    let status = unsafe {
                        ffi::sqlite3_trace_v2(conn.handle(), ffi::SQLITE_TRACE_PROFILE,
                            Some(profile), (&mut steps as *mut [u64; 2]).cast())
                    };
                    assert_eq!(status, ffi::SQLITE_OK);
                    let result = (|| {
                        let transaction = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(failed)?;
                        let result = advance_color_index(&transaction, &works, &query, false, false)?;
                        transaction.commit().map_err(failed)?;
                        Ok::<_, LibraryError>(result)
                    })();
                    let status = unsafe { ffi::sqlite3_trace_v2(conn.handle(), 0, None, std::ptr::null_mut()) };
                    assert_eq!(status, ffi::SQLITE_OK);
                    let progress = result.unwrap().unwrap();
                    assert!(steps[0] > 0 && steps[1] > 0, "{selector}, {size}, {steps:?}");
                    assert!(steps[0] < 20_000 && steps[1] < 22_000, "{selector}, {size}, {steps:?}");
                    assert!(progress.examined <= COLOR_BATCH);
                    if request == 0 {
                        assert!(!progress.scope_complete);
                        assert_eq!((progress.pending, progress.failed), (None, None));
                        if size == 256 {
                            baseline = steps;
                        } else {
                            for (large, small) in steps.into_iter().zip(baseline) {
                                assert!(large <= small + 1_500, "{selector}, {baseline:?}, {steps:?}");
                            }
                        }
                    }
                    if selector == "dense" {
                        assert_eq!(progress.examined, 32);
                        break;
                    }
                    if progress.scope_complete {
                        assert_eq!((progress.pending, progress.failed, progress.examined), (Some(0), Some(1), 1));
                        assert_eq!(progress.errors.len(), 1);
                        assert_eq!(progress.errors[0].id, format!("row{size:04}"));
                    } else {
                        assert!(progress.errors.is_empty());
                        assert_eq!(progress.examined, 0);
                    }
                    assert_eq!(progress.scope_complete, request + 1 == size.div_ceil(COLOR_DISCOVERY_BATCH));
                }
            }
        }
    }

    #[test]
    fn trash_restore_distinguishes_reused_names_from_unrelated_sidecars() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE works(id TEXT PRIMARY KEY, file TEXT NOT NULL);
            INSERT INTO works VALUES ('new','cat.png'), ('other','sky.png');").unwrap();
        let check = |id, file| matches_returned_work(&conn, "old", "cat.png", id, file);
        assert!(check("old", "cat.png").unwrap());
        assert!(!check("new", "cat.png").unwrap());
        assert!(check("unknown", "cat.png").is_err());
        assert!(check("other", "cat.png").is_err());
        assert!(check("new", "sky.png").is_err());
        assert!(check("old", "sky.png").is_err());
    }

    fn schema_one(path: &Path) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE works (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
                file TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, prompt TEXT NOT NULL, operation TEXT NOT NULL,
                model TEXT NOT NULL, seed INTEGER NOT NULL, parent TEXT, task TEXT, project TEXT, favorite INTEGER NOT NULL DEFAULT 0);
             INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed)
                VALUES ('first', 1, 'day/0001-kite.png', 8, 8, 'kite', 'create', 'mock', 5);
             PRAGMA user_version = 1;",
        )
        .unwrap();
    }

    fn assert_schema_one(path: &Path, sentinel: &str) {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert_eq!(version(&conn).unwrap(), 1);
        assert_eq!(conn.query_row("SELECT id FROM works", [], |row| row.get::<_, String>(0)).unwrap(), sentinel);
    }

    #[test]
    fn prompt_group_limit_caps_at_one_hundred_without_losing_the_last_boundary() {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute_batch(
            "WITH RECURSIVE sequence(n) AS (
                VALUES (1) UNION ALL SELECT n + 1 FROM sequence WHERE n < 101
             )
             INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed)
             SELECT printf('%03d', n), 1, 'file.png', 8, 8, printf('prompt %03d', n), 'create', 'mock', 1
             FROM sequence",
        ).unwrap();
        let query = Query { limit: 200, ..Default::default() };
        let first = prompt_groups(&conn, &query, None).unwrap();
        assert_eq!(first.prompts.len(), 100);
        let next = first.next.unwrap();
        assert_eq!(next.prompt, "prompt 100");
        assert_eq!(next.count, 1);
        let last = prompt_groups(&conn, &query, Some(&next)).unwrap();
        assert_eq!(last.prompts, [super::super::PromptGroup { prompt: "prompt 101".into(), count: 1 }]);
        assert!(last.next.is_none());
    }

    #[test]
    fn prompt_similarity_scan_refuses_more_than_fifty_thousand_filtered_groups() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE works(prompt TEXT, purpose TEXT);
             WITH RECURSIVE sequence(n) AS (
                 VALUES (1) UNION ALL SELECT n + 1 FROM sequence WHERE n < 50000
             )
             INSERT INTO works (prompt) SELECT printf('prompt %05d', n) FROM sequence;
             INSERT INTO works (prompt, purpose) VALUES
                 ('prompt 00001', NULL), ('excluded preview', 'style_preview'),
                 ('anchor', NULL), ('   ', NULL);",
        ).unwrap();
        let query = Query::default();
        let accepted = prompt_similarity_candidates(&conn, &query, "anchor").unwrap();
        assert_eq!(accepted.len(), 50_000);
        assert_eq!(accepted.iter().find(|group| group.prompt == "prompt 00001").unwrap().count, 2);

        conn.execute("INSERT INTO works (prompt) VALUES ('extra group')", []).unwrap();
        assert!(matches!(
            prompt_similarity_candidates(&conn, &query, "anchor"),
            Err(PromptSimilarityError::TooBroad)
        ));
    }

    #[test]
    fn prompt_similarity_scan_counts_utf8_bytes_before_copying_prompt_text() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE works(prompt TEXT, purpose TEXT)").unwrap();
        let prompt = "é".repeat(MAX_SIMILARITY_PROMPT_BYTES / 2);
        conn.execute("INSERT INTO works (prompt) VALUES (?)", [&prompt]).unwrap();
        let query = Query::default();
        let accepted = prompt_similarity_candidates(&conn, &query, "anchor").unwrap();
        assert_eq!(accepted.len(), 1);
        assert_eq!(accepted[0].prompt.len(), MAX_SIMILARITY_PROMPT_BYTES);
        drop(accepted);

        conn.execute("INSERT INTO works (prompt) VALUES ('x')", []).unwrap();
        assert!(matches!(
            prompt_similarity_candidates(&conn, &query, "anchor"),
            Err(PromptSimilarityError::TooBroad)
        ));
    }

    #[test]
    fn seed_and_size_filters_use_fields_already_present_in_old_works() {
        let root = tempfile::tempdir().unwrap();
        schema_one(&root.path().join(FILE));
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        let query = Query {
            limit: 60, seed: Some(5), size: Query::parse_size_filter("1:1"), ..Default::default()
        };
        let works = list(&conn, &query).unwrap().0;
        assert_eq!(works.len(), 1);
        assert_eq!(works[0].id, "first");
        assert_eq!(facets(&conn, &query).unwrap().total, 1);
        assert_eq!(version(&conn).unwrap(), SCHEMA);
    }

    fn write_recipe_sidecar(works: &Path, id: &str, file: &str, recipe: serde_json::Value) {
        let work = Work {
            metrics: None,
            detector: None,
            detectors: None,
            id: id.into(),
            created_at: 1,
            file: file.into(),
            width: 8,
            height: 8,
            prompt: "kite".into(),
            recipe,
            operation: "create".into(),
            origin: crate::library::tests::new_work("kite", 5).origin,
            timings: Default::default(),
            parent: None,
            task: None,
            project: None,
            purpose: None,
        };
        let path = files::sidecar_of(&works.join(file));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, serde_json::to_vec(&work).unwrap()).unwrap();
    }

    fn schema_four(path: &Path) {
        schema_one(path);
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "ALTER TABLE works ADD COLUMN disliked INTEGER NOT NULL DEFAULT 0;
             ALTER TABLE works ADD COLUMN purpose TEXT;
             INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed)
                VALUES ('second', 2, 'day/0002-kite.png', 8, 8, 'kite', 'create', 'mock', 5),
                       ('missing', 3, 'day/0003-kite.png', 8, 8, 'kite', 'create', 'mock', 5);
             PRAGMA user_version = 4;",
        ).unwrap();
        create_text_index(&conn).unwrap();
        conn.execute_batch("INSERT INTO works_text (rowid, prompt) SELECT n, 'old index token' FROM works").unwrap();
    }

    #[test]
    fn recipe_filter_domains_preserve_engine_precision_and_utf8_byte_limits() {
        assert_eq!(Query::parse_steps_filter("4294967295"), Some((u32::MAX, u32::MAX)));
        assert_eq!(Query::parse_steps_filter("1-4294967295"), Some((1, u32::MAX)));
        let sampler = "é".repeat(64);
        assert_eq!(Query::parse_sampler_filter(&sampler), Some(sampler.clone()));
        assert_eq!(Query::parse_sampler_filter(&(sampler + "x")), None);
        assert_eq!(Query::parse_cfg_filter("0"), Some(0.0));
        assert_eq!(Query::parse_cfg_filter("7.5"), Some(7.5));
        assert_eq!(Query::parse_cfg_filter("0.3"), Some(f64::from(0.3_f32)));
        assert_eq!(Query::parse_cfg_filter("3e-1"), Query::parse_cfg_filter("0.3"));
        assert_eq!(Query::parse_cfg_filter("3.40282347e38"), None);
    }

    #[test]
    fn schema_four_backfills_recipe_fields_without_replacing_fts_and_rescan_updates_them() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path();
        let works = data.join("works");
        schema_four(&data.join(FILE));
        let neighbor = f32::from_bits(0.3_f32.to_bits() + 1);
        write_recipe_sidecar(&works, "first", "day/0001-kite.png",
            json!({"steps":20, "sampler":"ehr's", "guidance":0.3_f32}));
        write_recipe_sidecar(&works, "second", "day/0002-kite.png",
            json!({"steps":32, "sampler":"heun", "guidance":neighbor}));
        let conn = open(data, &works).unwrap();
        assert_eq!(version(&conn).unwrap(), SCHEMA);
        let ids = |query: &Query| {
            list(&conn, query).unwrap().0.into_iter().map(|work| work.id).collect::<Vec<_>>()
        };
        let base = Query { limit: 60, ..Default::default() };
        assert_eq!(ids(&base), ["missing", "second", "first"]);
        assert_eq!(ids(&Query { text: Some("old index token".into()), ..base.clone() }).len(), 3);
        let first = Query {
            steps: Query::parse_steps_filter("20-32"),
            sampler: Query::parse_sampler_filter("ehr's"),
            cfg: Query::parse_cfg_filter("0.3"),
            ..base.clone()
        };
        assert_eq!(first.cfg, Some(f64::from(0.3_f32)));
        assert_eq!(first.cfg, Query::parse_cfg_filter("0.30000001192092896"));
        assert_eq!(ids(&first), ["first"]);
        assert_eq!(ids(&Query { cfg: Query::parse_cfg_filter(&neighbor.to_string()), ..base.clone() }), ["second"]);
        assert_eq!(facets(&conn, &first).unwrap().total, 1);

        write_recipe_sidecar(&works, "first", "day/0001-kite.png",
            json!({"steps":0, "sampler":"", "guidance":3.5e38_f64}));
        write_recipe_sidecar(&works, "second", "day/0002-kite.png",
            json!({"steps":40, "sampler":"heun", "guidance":7.5}));
        assert_eq!(rescan(&conn, &works).unwrap(), 2);
        assert_eq!(ids(&first), Vec::<String>::new());
        let cleared: (Option<u32>, Option<String>, Option<f64>) = conn.query_row(
            "SELECT recipe_steps, recipe_sampler, recipe_cfg FROM works WHERE id = 'first'",
            [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).unwrap();
        assert_eq!(cleared, (None, None, None));
        assert_eq!(ids(&Query { steps: Some((40, 40)), cfg: Query::parse_cfg_filter("7.5"), ..base.clone() }), ["second"]);
        assert_eq!(ids(&base).len(), 3);
    }

    #[test]
    fn schema_four_recipe_backfill_rolls_back_and_preserves_backup_on_unreadable_sidecar() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path();
        let db = data.join(FILE);
        let works = data.join("works");
        schema_four(&db);
        write_recipe_sidecar(&works, "first", "day/0001-kite.png", json!({"steps":20}));
        let broken = works.join("day/0002-kite.json");
        fs::write(&broken, "{").unwrap();

        assert!(open(data, &works).unwrap_err().detail().contains(&broken.display().to_string()));
        for path in [db, data.join(format!("{FILE}.schema-4.bak"))] {
            let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
            assert_eq!(version(&conn).unwrap(), 4);
            assert!(conn.prepare("SELECT recipe_steps FROM works").is_err());
            let count: i64 = conn.query_row(
                "SELECT count(*) FROM works_text WHERE works_text MATCH 'old'", [], |row| row.get(0),
            ).unwrap();
            assert_eq!(count, 3);
        }
        fs::remove_file(&broken).unwrap();
        let conn = open(data, &works).unwrap();
        let ids = list(&conn, &Query { limit: 60, steps: Some((20, 20)), ..Default::default() }).unwrap().0;
        assert_eq!(ids.len(), 1);
        assert_eq!(ids[0].id, "first");
        assert!(!data.join(format!("{FILE}.schema-4-2.bak")).exists());
    }

    #[test]
    fn migration_and_rescan_preserve_monotonic_view_marks() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path();
        let works = data.join("works");
        schema_one(&data.join(FILE));
        write_recipe_sidecar(&works, "first", "day/0001-kite.png", json!({}));
        let conn = open(data, &works).unwrap();
        assert_eq!(version(&conn).unwrap(), SCHEMA);
        assert_schema_one(&data.join(format!("{FILE}.schema-1.bak")), "first");
        let viewed_at = |id: &str| conn.query_row(
            "SELECT last_viewed_at FROM works WHERE id = ?", [id], |row| row.get::<_, Option<i64>>(0),
        ).unwrap();
        assert_eq!(viewed_at("first"), None);
        mark_viewed(&conn, "first", 10).unwrap();
        mark_viewed(&conn, "first", 20).unwrap();
        mark_viewed(&conn, "first", 15).unwrap();
        assert_eq!(viewed_at("first"), Some(20));

        write_recipe_sidecar(&works, "second", "day/0002-kite.png", json!({}));
        assert_eq!(rescan(&conn, &works).unwrap(), 2);
        assert_eq!(viewed_at("first"), Some(20));
        assert_eq!(viewed_at("second"), None);
    }

    #[test]
    fn schema_one_builds_both_text_and_recipe_search_from_sidecar() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path();
        let works = data.join("works");
        schema_one(&data.join(FILE));
        write_recipe_sidecar(&works, "first", "day/0001-kite.png",
            json!({"steps":20, "sampler":"euler", "guidance":7.5, "negative":"glare"}));
        let conn = open(data, &works).unwrap();
        let query = Query {
            limit: 60, text: Some("glare".into()), steps: Some((20, 20)), cfg: Query::parse_cfg_filter("7.5"),
            sampler: Some("euler".into()), ..Default::default()
        };
        let works = list(&conn, &query).unwrap().0;
        assert_eq!(version(&conn).unwrap(), SCHEMA);
        assert_eq!(works.len(), 1);
        assert_eq!(works[0].id, "first");
        assert_schema_one(&data.join(format!("{FILE}.schema-1.bak")), "first");
    }

    #[test]
    fn repeated_migrations_keep_each_snapshot_of_the_same_schema() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(FILE);
        let works = root.path().join("works");
        let first = root.path().join(format!("{FILE}.schema-1.bak"));
        let second = root.path().join(format!("{FILE}.schema-1-2.bak"));

        schema_one(&path);
        assert_eq!(version(&open(root.path(), &works).unwrap()).unwrap(), SCHEMA);
        assert_schema_one(&first, "first");

        std::fs::copy(&first, &path).unwrap();
        let restored = Connection::open(&path).unwrap();
        restored.pragma_update(None, "journal_mode", "WAL").unwrap();
        restored.execute("UPDATE works SET id = 'second'", []).unwrap();
        assert!(root.path().join(format!("{FILE}-wal")).metadata().unwrap().len() > 32);
        assert_eq!(version(&open(root.path(), &works).unwrap()).unwrap(), SCHEMA);
        assert_schema_one(&first, "first");
        assert_schema_one(&second, "second");
        let snapshot = Connection::open_with_flags(&second, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let mode: String = snapshot.pragma_query_value(None, "journal_mode", |row| row.get(0)).unwrap();
        assert_eq!(mode, "delete");
    }

    #[test]
    fn failed_migration_retries_reuse_only_the_matching_pending_backup() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path();
        let source = data.join(FILE);
        let works = data.join("works");
        let recipe = works.join("day/0001-kite.json");
        fs::create_dir_all(recipe.parent().unwrap()).unwrap();
        fs::write(&recipe, "{").unwrap();
        schema_one(&source);
        let first = data.join(format!("{FILE}.schema-1.bak"));
        let second = data.join(format!("{FILE}.schema-1-2.bak"));
        let third = data.join(format!("{FILE}.schema-1-3.bak"));

        for _ in 0..2 {
            assert!(open(data, &works).unwrap_err().detail().contains(&recipe.display().to_string()));
            assert_schema_one(&source, "first");
            assert_schema_one(&first, "first");
            assert!(!second.exists());
        }

        let old = Connection::open(&source).unwrap();
        old.pragma_update(None, "journal_mode", "WAL").unwrap();
        old.execute("UPDATE works SET id = 'second'", []).unwrap();
        for _ in 0..2 {
            assert!(open(data, &works).unwrap_err().detail().contains(&recipe.display().to_string()));
            assert_schema_one(&first, "first");
            assert_schema_one(&second, "second");
            assert!(!third.exists());
        }
        fs::remove_file(&recipe).unwrap();
        assert_eq!(version(&open(data, &works).unwrap()).unwrap(), SCHEMA);
        assert!(!third.exists());
        drop(old);

        fs::copy(&second, &source).unwrap();
        assert_eq!(version(&open(data, &works).unwrap()).unwrap(), SCHEMA);
        assert_schema_one(&second, "second");
        assert_schema_one(&third, "second");
    }

    #[cfg(windows)]
    #[test]
    fn a_backup_name_beyond_max_path_can_be_published() {
        use std::os::windows::ffi::OsStrExt;

        let root = tempfile::tempdir().unwrap();
        let root_len = root.path().as_os_str().encode_wide().count();
        let data = root.path().join("d".repeat(239 - root_len));
        let source = data.join(FILE);
        let backup = data.join(format!("{FILE}.schema-1.bak"));
        assert!(source.as_os_str().encode_wide().count() < 260);
        assert!(backup.as_os_str().encode_wide().count() > 260);
        std::fs::create_dir(&data).unwrap();
        schema_one(&source);

        assert_eq!(version(&open(&data, &data.join("works")).unwrap()).unwrap(), SCHEMA);
        let restored = root.path().join(FILE);
        std::fs::copy(&backup, &restored).unwrap();
        assert_schema_one(&restored, "first");
    }

    // APFS on macOS rejects non-UTF-8 filenames at the filesystem layer with EILSEQ.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_non_utf8_data_directory_can_be_backed_up_and_migrated() {
        use std::ffi::OsStr;
        use std::os::unix::ffi::OsStrExt;

        let root = tempfile::tempdir().unwrap();
        let data = root.path().join(OsStr::from_bytes(b"data-\xff"));
        std::fs::create_dir(&data).unwrap();
        schema_one(&data.join(FILE));

        assert_eq!(version(&open(&data, &data.join("works")).unwrap()).unwrap(), SCHEMA);
        assert_schema_one(&data.join(format!("{FILE}.schema-1.bak")), "first");
    }

    #[test]
    fn a_refused_backup_destination_leaves_the_old_index_untouched() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(FILE);
        let refused = root.path().join(format!("{FILE}.schema-1.bak"));
        schema_one(&path);
        let before = std::fs::read(&path).unwrap();
        std::fs::create_dir(&refused).unwrap();

        let result = open(root.path(), &root.path().join("works"));
        assert!(matches!(result, Err(LibraryError::Io(message)) if message.contains(&refused.display().to_string())));
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_schema_one(&path, "first");
    }

    #[test]
    fn summary_exposes_only_a_managed_folder_not_a_path() {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute_batch(
            "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed)
             VALUES ('a', 500, 'Море/1234-slug.jph', 640, 480, 'sea', 'edit', 'alpha', 1);",
        ).unwrap();
        let query = Query { limit: 1, ..Default::default() };
        let page = || serde_json::to_value(list(&conn, &query).unwrap().0).unwrap();
        let first = page();
        assert_eq!(first[0]["folder"], "Море");
        assert!(first[0].get("file").is_none());
        assert_eq!(summary_folder(r"2026-12-22\1234-test.png").as_deref(), Some("2026-12-22"));
        for invalid in ["a.png", "/private/a.png", "/a.png", "C:/a.png", r"C:\a.png",
            r"\\host\share\a.png", "../a.png", "./a.png", "folder/..", "dir/sub/a.png", "dir/"] {
            conn.execute("UPDATE works SET file = ? WHERE id = 'a'", [invalid]).unwrap();
            assert!(page()[0].get("folder").is_none(), "{invalid}");
        }
    }

    #[test]
    fn indexed_page_cursors_serialize_and_survive_boundary_deletion() {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute_batch(
            "INSERT INTO works (n, id, created_at, file, width, height, prompt, operation, model, seed)
             VALUES (3, 'a', 500, 'a.png', 640, 480, 'cat', 'edit', 'alpha', 1),
                    (8, 'b', 300, 'b.png', 640, 480, 'cat', 'edit', 'alpha', 2),
                    (12, 'c', 100, 'c.png', 640, 480, 'cat', 'edit', 'alpha', 3),
                    (19, 'd', 100, 'd.png', 640, 480, 'cat', 'edit', 'alpha', 4);",
        ).unwrap();
        let mut query = Query { limit: 2, ..Default::default() };
        let cursors = |rows: &[Summary]| rows.iter().map(|row| row.n).collect::<Vec<_>>();
        let (head, next) = list(&conn, &query).unwrap();
        assert_eq!(cursors(&head), [19, 12]);
        assert_eq!(serde_json::to_value(&head).unwrap()[1]["n"], json!(12));
        assert_eq!(next, Some(12));

        remove(&conn, "c").unwrap();
        let (refreshed, refreshed_next) = list(&conn, &query).unwrap();
        assert_eq!(cursors(&refreshed), [19, 8]);
        assert_eq!(refreshed_next, Some(8));
        query.before = next;
        let (tail, next) = list(&conn, &query).unwrap();
        assert_eq!(cursors(&tail), [8, 3]);
        assert_eq!(next, None);
    }

    #[test]
    fn library_search_filters_and_pages() {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute_batch(
            "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, parent, task, project, favorite, disliked, purpose)
             VALUES ('a', 100, 'a.png', 640, 480, 'cat dog', 'edit', 'alpha', 1, 'p1', 't1', 'x', 1, 0, NULL),
                    ('b', 200, 'b.png', 800, 640, 'cat', 'create', 'alpha', 2, 'p2', 't1', 'y', 0, 1, NULL),
                    ('c', 300, 'c.png', 1024, 384, 'dog', 'edit', 'beta', 3, 'p1', 't2', 'x', 0, 0, NULL),
                    ('d', 400, 'd.png', 320, 1024, 'cat OR', 'create', 'beta', 4, NULL, 't2', NULL, 0, 0, NULL),
                    ('e', 500, 'e.png', 2048, 2048, 'cat dog', 'create', 'alpha', 5, 'p1', 't1', 'x', 0, 0, NULL),
                    ('f', 600, 'f.png', 2048, 2048, 'cat dog', 'create', 'alpha', 6, 'p1', 't1', 'x', 0, 0, 'style_preview');
             INSERT INTO works_text (rowid, prompt, negative)
             SELECT n, prompt, CASE id WHEN 'b' THEN 'dog' WHEN 'c' THEN 'kitten' END FROM works;",
        )
        .unwrap();
        let seeds = |query: &Query| list(&conn, query).unwrap().0.into_iter().map(|work| work.seed).collect::<Vec<_>>();
        let base = Query { limit: 60, ..Default::default() };
        for (text, expected) in [
            ("cat dog", vec![5, 2, 1]),
            ("cat", vec![5, 4, 2, 1]),
            ("kit", vec![3]),
            ("\"(cat) dog\"", vec![5, 2, 1]),
            ("cat OR", vec![4]),
            ("cat OR dog", vec![]),
            ("\"(", vec![]),
        ] {
            assert_eq!(seeds(&Query { text: Some(text.into()), ..base.clone() }), expected, "{text}");
        }
        for (query, expected) in [
            (Query { model: vec!["beta".into(), "unused".into()], ..base.clone() }, vec![4, 3]),
            (Query { operation: vec!["edit".into(), "unused".into()], ..base.clone() }, vec![3, 1]),
            (Query { favorite: Some(true), ..base.clone() }, vec![1]),
            (Query { favorite: Some(false), ..base.clone() }, vec![5, 4, 3, 2]),
            (Query { disliked: Some(true), ..base.clone() }, vec![2]),
            (Query { disliked: Some(false), ..base.clone() }, vec![5, 4, 3, 1]),
            (Query { since: Some(300), ..base.clone() }, vec![5, 4, 3]),
            (Query { until: Some(300), ..base.clone() }, vec![3, 2, 1]),
            (Query { min_width: Some(800), ..base.clone() }, vec![5, 3, 2]),
            (Query { min_height: Some(640), ..base.clone() }, vec![5, 4, 2]),
            (Query { parent: Some("p1".into()), ..base.clone() }, vec![5, 3, 1]),
            (Query { project: Some("x".into()), ..base.clone() }, vec![5, 3, 1]),
            (Query { task: Some("t1".into()), ..base.clone() }, vec![5, 2, 1]),
        ] {
            assert_eq!(seeds(&query), expected, "{query:?}");
        }
        let mut query = Query {
            limit: 1,
            text: Some("cat dog".into()),
            model: vec!["alpha".into(), "beta".into()],
            operation: vec!["create".into(), "edit".into()],
            disliked: Some(false),
            since: Some(100),
            until: Some(500),
            min_width: Some(640),
            min_height: Some(480),
            project: Some("x".into()),
            parent: Some("p1".into()),
            task: Some("t1".into()),
            ..Default::default()
        };
        let (first, next) = list(&conn, &query).unwrap();
        assert_eq!(first[0].seed, 5);
        query.before = Some(next.unwrap());
        let (last, next) = list(&conn, &query).unwrap();
        assert_eq!(last.iter().map(|work| work.seed).collect::<Vec<_>>(), [1]);
        assert_eq!(next, None);
    }

    #[test]
    fn automatic_semantic_readiness_requires_a_plain_miss_and_a_scoped_vector() {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute_batch(
            "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, project)
                VALUES ('a', 100, 'a.png', 640, 480, 'cat', 'create', 'm', 1, 'one');
             INSERT INTO works_text (rowid, prompt) SELECT n, prompt FROM works;",
        ).unwrap();
        let query = Query { limit: 60, text: Some("dog".into()), project: Some("one".into()), ..Default::default() };
        let ready = |q: &Query| facets(&conn, q).unwrap().semantic_ready;
        assert_eq!(ready(&query), None);
        conn.execute_batch("INSERT INTO detector_vectors (work_id, vector) VALUES ('a', zeroblob(2048));").unwrap();
        assert_eq!(ready(&query), Some(true));
        assert_eq!(ready(&Query { project: Some("two".into()), ..query.clone() }), None);
        assert_eq!(ready(&Query { text: Some("cat".into()), ..query.clone() }), None);
        assert_eq!(ready(&Query { prompt_exact: Some("dog".into()), ..query }), None);
    }

    #[test]
    fn detector_score_filters_and_facets_ignore_their_own_filter() {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute_batch(
            "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, detector_level, detector_categories, metric_tags, quality_score, score, visual_score)
             VALUES ('a', 100, 'a.png', 640, 480, 'p', 'create', 'm', 1, 0, '[\"blood\"]', '{\"image\":[\"forest\",\"dark\"],\"prompt\":[]}', 20, 30, 40),
                    ('b', 100, 'b.png', 640, 480, 'p', 'create', 'm', 2, 2, '[\"blood\",\"celebrity\"]', '{\"image\":[\"forest\"],\"prompt\":[]}', 50, 70, 80),
                    ('c', 100, 'c.png', 640, 480, 'p', 'create', 'm', 3, 3, '[\"blood\"]', '{\"image\":[\"city\"],\"prompt\":[]}', 90, 90, 90);",
        ).unwrap();
        let base = Query { limit: 60, ..Default::default() };
        let seeds = |query: &Query| list(&conn, query).unwrap().0.into_iter().map(|work| work.seed).collect::<Vec<_>>();
        assert_eq!(seeds(&Query { max_quality: Some(35), ..base.clone() }), vec![1]);
        assert_eq!(seeds(&Query { max_technical_score: Some(40), ..base.clone() }), vec![1]);
        assert_eq!(seeds(&Query { max_visual_score: Some(40), ..base.clone() }), vec![1]);
        assert_eq!(seeds(&Query { min_quality: Some(60), ..base.clone() }), vec![3]);
        assert_eq!(seeds(&Query { min_quality: Some(20), max_quality: Some(50), ..base.clone() }), vec![2, 1]);
        assert_eq!(seeds(&Query { min_technical_score: Some(70), max_technical_score: Some(70), ..base.clone() }), vec![2]);
        assert_eq!(seeds(&Query { min_visual_score: Some(80), max_visual_score: Some(80), ..base.clone() }), vec![2]);
        assert_eq!(seeds(&Query { min_detector_level: Some(2), ..base.clone() }), vec![3, 2]);
        let levels = facets(&conn, &Query { detector_category: Some("blood".into()), ..base.clone() }).unwrap();
        assert_eq!(levels.detector_levels.iter().map(|count| (count.value, count.count)).collect::<Vec<_>>(), [(0, 1), (2, 1), (3, 1)]);
        let categories = facets(&conn, &Query { detector_level: Some(3), ..base.clone() }).unwrap();
        assert_eq!(categories.detector_categories.iter().map(|count| count.value.as_str()).collect::<Vec<_>>(), ["blood"]);
        let tags = facets(&conn, &Query { metric_tag: Some("forest".into()), ..base.clone() }).unwrap();
        assert_eq!(tags.metric_tags.iter().map(|count| (count.value.as_str(), count.count)).collect::<Vec<_>>(), [("forest", 2), ("city", 1), ("dark", 1)]);
    }

    #[test]
    fn library_facets_omit_only_their_own_filter() {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute_batch(
            "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, project, favorite, disliked, task, purpose)
             VALUES ('a', 100, 'a.png', 640, 480, 'cat', 'edit', 'alpha', 1, 'x', 0, 0, 't1', NULL),
                    ('b', 100, 'b.png', 640, 480, 'cat', 'edit', 'alpha', 2, 'x', 0, 0, 't1', NULL),
                    ('c', 100, 'c.png', 640, 480, 'cat', 'edit', 'beta', 3, 'x', 0, 0, 't1', NULL),
                    ('d', 100, 'd.png', 640, 480, 'cat', 'refine', 'alpha', 4, 'x', 0, 0, 't1', NULL),
                    ('e', 100, 'e.png', 640, 480, 'cat', 'edit', 'alpha', 5, NULL, 0, 0, 't1', NULL),
                    ('f', 100, 'f.png', 640, 480, 'cat', 'edit', 'alpha', 6, 'x', 1, 0, 't1', NULL),
                    ('g', 100, 'g.png', 640, 480, 'cat', 'edit', 'alpha', 7, 'x', 0, 1, 't1', NULL),
                    ('h', 100, 'h.png', 640, 480, 'cat', 'edit', 'alpha', 8, 'x', 0, 0, 't2', NULL),
                    ('i', 100, 'i.png', 640, 480, 'dog', 'edit', 'alpha', 9, 'x', 0, 0, 't1', NULL),
                    ('j', 100, 'j.png', 640, 480, 'cat', 'edit', 'alpha', 10, 'x', 0, 0, 't1', 'style_preview');
             INSERT INTO works_text (rowid, prompt) SELECT n, prompt FROM works;",
        )
        .unwrap();
        let query = Query {
            limit: 1,
            before: Some(1),
            text: Some("cat".into()),
            model: vec!["alpha".into()],
            operation: vec!["edit".into()],
            project: Some("x".into()),
            favorite: Some(false),
            disliked: Some(false),
            task: Some("t1".into()),
            ..Default::default()
        };
        assert!(list(&conn, &query).unwrap().0.is_empty());
        assert_eq!(
            serde_json::to_value(facets(&conn, &query).unwrap()).unwrap(),
            json!({
                "total": 2,
                "model": [{ "value": "alpha", "count": 2 }, { "value": "beta", "count": 1 }],
                "operation": [{ "value": "edit", "count": 2 }, { "value": "refine", "count": 1 }],
                "project": [{ "value": null, "count": 1 }, { "value": "x", "count": 2 }],
                "favorite": [{ "value": false, "count": 2 }, { "value": true, "count": 1 }],
                "disliked": [{ "value": false, "count": 2 }, { "value": true, "count": 1 }],
                "detector_levels": [],
                "detector_categories": [],
                "metric_tags": [],
                "artifacts": [],
                "palette": [],
            })
        );
    }

    #[test]
    fn palette_suggestions_merge_colors_and_rank_by_works() {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute_batch(
            "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, color_palette)
             VALUES ('a', 1, 'a.png', 64, 64, 'p', 'create', 'm', 1, '[[255,0,0],[0,0,255]]'),
                    ('b', 2, 'b.png', 64, 64, 'p', 'create', 'm', 2, '[[255,0,0]]'),
                    ('c', 3, 'c.png', 64, 64, 'p', 'create', 'm', 3, '[[0,0,255]]'),
                    ('d', 4, 'd.png', 64, 64, 'p', 'create', 'm', 4, NULL);",
        ).unwrap();
        let query = Query { limit: 60, color: Some(ColorFilter { rgb: vec![[0, 0, 255]], distance: 0 }), ..Default::default() };
        let palette = facets(&conn, &query).unwrap().palette;
        assert_eq!(palette.len(), 2);
        assert_eq!(palette[0].hex, "#ff0000");
        assert_eq!(palette[0].count, 2);
        assert_eq!(palette[1].hex, "#0000ff");
        assert_eq!(palette[1].count, 2);

        let cache = PaletteCache::default();
        let base = Query { limit: 12, ..Default::default() };
        let first = popular_palette(&conn, &base, &cache).unwrap();
        let data = cache.0.lock().unwrap().as_ref().unwrap().colors.as_ptr();
        let same = popular_palette(&conn, &query, &cache).unwrap();
        assert_eq!(same[0].count, first[0].count);
        assert_eq!(data, cache.0.lock().unwrap().as_ref().unwrap().colors.as_ptr());
        let other = Query { prompt_exact: Some("unrelated".into()), ..base.clone() };
        assert!(popular_palette(&conn, &other, &cache).unwrap().is_empty());
        assert_eq!(popular_palette(&conn, &base, &cache).unwrap().len(), 2);
        conn.execute("DELETE FROM works WHERE id = 'b'", []).unwrap();
        let changed = popular_palette(&conn, &base, &cache).unwrap();
        assert_eq!(changed[0].hex, "#0000ff");
        assert_eq!(changed[1].count, 1);
    }

    fn assert_fast_search(size: u32) {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute(
            "WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < ?1)
             INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, project, favorite)
             SELECT n, n, n || '.png', 640, 480,
                    CASE WHEN n % 5 = 0 THEN 'storm lantern' ELSE 'blue sky' END,
                    CASE WHEN n % 2 = 0 THEN 'create' ELSE 'edit' END,
                    CASE WHEN n % 3 = 0 THEN 'alpha' ELSE 'beta' END, n, 'project-' || (n % 7), n % 4 = 0
             FROM numbers",
            [size],
        )
        .unwrap();
        conn.execute("INSERT INTO works_text (rowid, prompt) SELECT n, prompt FROM works", []).unwrap();
        let query = Query { limit: 60, text: Some("storm lan".into()), model: vec!["alpha".into()], favorite: Some(true), ..Default::default() };
        let start = std::time::Instant::now();
        let (works, _) = list(&conn, &query).unwrap();
        let facets = facets(&conn, &query).unwrap();
        let elapsed = start.elapsed();
        assert_eq!(works.len(), (size / 60).min(query.limit) as usize);
        assert_eq!(facets.total, u64::from(size / 60));
        assert!(elapsed < Duration::from_millis(100), "{size} works: {elapsed:?}");
    }

    #[test]
    fn library_search_and_facets_on_5000_works() {
        assert_fast_search(5_000);
    }

    #[test]
    #[ignore = "run with the release profile on an idle machine for stable large-library timings"]
    fn mixed_library_scroll_100000() {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute(
            "WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM ids WHERE i < 100000)
             INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed)
             SELECT i, i, i || CASE i % 3 WHEN 0 THEN '.jph' WHEN 1 THEN '.jxl' ELSE '.webp' END,
                    1024, 1024, 'test', 'create', 'mock', i FROM ids", [],
        ).unwrap();
        let mut query = Query { limit: 60, ..Default::default() };
        let mut remaining = 100_000;
        let mut times = Vec::new();
        loop {
            let start = std::time::Instant::now();
            let (page, next) = list(&conn, &query).unwrap();
            times.push(start.elapsed());
            for row in page {
                assert_eq!(row.n, remaining);
                remaining -= 1;
            }
            if next.is_none() { break; }
            query.before = next;
        }
        assert_eq!(remaining, 0);
        times.sort_unstable();
        eprintln!("index only: {} pages, p50 {:?}, p95 {:?}, max {:?}", times.len(), times[times.len()/2], times[times.len()*95/100], times.last().unwrap());
    }

    #[test]
    #[ignore = "run with the release profile on an idle machine for stable large-library timings"]
    fn library_search_and_facets_on_50000_works() {
        assert_fast_search(50_000);
    }
}
