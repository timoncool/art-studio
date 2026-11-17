//! The index of the library: one row per work, rebuilt from the sidecars when lost. What a person marked lives
//! only here and a rescan never rewrites it.

use std::path::Path;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};

use super::files;
use super::work::{LibraryError, Summary, Work};

const SCHEMA: i32 = 3;
pub(super) const FILE: &str = "library.db";

fn failed(error: rusqlite::Error) -> LibraryError {
    LibraryError::Index(error.to_string())
}

fn version(conn: &Connection) -> Result<i32, LibraryError> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0)).map_err(failed)
}

fn connect(path: &Path) -> Result<Connection, LibraryError> {
    let conn = Connection::open(path).map_err(failed)?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(failed)?;
    conn.pragma_update(None, "journal_mode", "WAL").map_err(failed)?;
    Ok(conn)
}

fn migrate(conn: &Connection, from: i32) -> Result<(), LibraryError> {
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
    conn.pragma_update(None, "user_version", SCHEMA).map_err(failed)
}

/// Opens the index of a data folder. A database of an older schema is copied beside itself before it is
/// migrated; a missing one is built from the sidecars; one of a newer program is refused.
pub(super) fn open(data: &Path, works: &Path) -> Result<Connection, LibraryError> {
    std::fs::create_dir_all(data).map_err(|error| LibraryError::Io(format!("{}: {error}", data.display())))?;
    let path = data.join(FILE);
    let existed = path.is_file();
    let mut conn = connect(&path)?;
    let found = version(&conn)?;
    if found > SCHEMA {
        return Err(LibraryError::Index(format!("{}: written by a newer version of the program (schema {found})", path.display())));
    }
    if found < SCHEMA {
        if existed && found > 0 {
            conn.pragma_update(None, "wal_checkpoint", "TRUNCATE").map_err(failed)?;
            drop(conn);
            let copy = data.join(format!("{FILE}.schema-{found}.bak"));
            std::fs::copy(&path, &copy).map_err(|error| LibraryError::Io(format!("{}: {error}", copy.display())))?;
            conn = connect(&path)?;
        }
        migrate(&conn, found)?;
    }
    if !existed {
        let rebuilt = rescan(&conn, works)?;
        if rebuilt > 0 {
            tracing::info!("the library index was rebuilt from {rebuilt} works on disk");
        }
    }
    Ok(conn)
}

/// Writes a work's row, keeping what the person marked on a row that is already there.
pub(super) fn upsert(conn: &Connection, work: &Work) -> Result<(), LibraryError> {
    conn.execute(
        "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, parent, task, project, purpose)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
         ON CONFLICT(id) DO UPDATE SET created_at = ?2, file = ?3, width = ?4, height = ?5, prompt = ?6, operation = ?7,
            model = ?8, seed = ?9, parent = ?10, task = ?11, project = ?12, purpose = ?13",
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
        ],
    )
    .map_err(failed)?;
    Ok(())
}

/// Reads every sidecar under the works folder into the index. A sidecar that does not read is named in the log
/// and left as it is.
pub(super) fn rescan(conn: &Connection, works: &Path) -> Result<usize, LibraryError> {
    let mut read = Vec::new();
    for path in files::sidecars(works)? {
        match files::read_sidecar(&path) {
            Ok(work) => read.push(work),
            Err(error) => tracing::warn!("[ERROR] a work is not in the index: {error}"),
        }
    }
    read.sort_by(|a, b| (a.created_at, &a.file).cmp(&(b.created_at, &b.file)));
    for work in &read {
        upsert(conn, work)?;
    }
    Ok(read.len())
}

pub(super) fn file_of(conn: &Connection, id: &str) -> Result<Option<String>, LibraryError> {
    conn.query_row("SELECT file FROM works WHERE id = ?1", [id], |row| row.get(0)).optional().map_err(failed)
}

/// What the person marked a work with: (liked, disliked).
pub(super) fn marks(conn: &Connection, id: &str) -> Result<(bool, bool), LibraryError> {
    conn.query_row("SELECT favorite, disliked FROM works WHERE id = ?1", [id], |row| Ok((row.get(0)?, row.get(1)?))).map_err(failed)
}

/// Sets the marks that are given and leaves the others. Liking takes a dislike away and the other way round.
pub(super) fn set_marks(conn: &Connection, id: &str, favorite: Option<bool>, disliked: Option<bool>) -> Result<(), LibraryError> {
    if let Some(favorite) = favorite {
        conn.execute("UPDATE works SET favorite = ?2, disliked = CASE WHEN ?2 THEN 0 ELSE disliked END WHERE id = ?1", params![id, favorite]).map_err(failed)?;
    }
    if let Some(disliked) = disliked {
        conn.execute("UPDATE works SET disliked = ?2, favorite = CASE WHEN ?2 THEN 0 ELSE favorite END WHERE id = ?1", params![id, disliked]).map_err(failed)?;
    }
    Ok(())
}

pub(super) fn remove(conn: &Connection, id: &str) -> Result<(), LibraryError> {
    conn.execute("DELETE FROM works WHERE id = ?1", [id]).map_err(failed)?;
    Ok(())
}

/// Which works a list shows.
#[derive(Clone, Debug, Default)]
pub(crate) struct Query {
    /// At most this many, newest first.
    pub(crate) limit: u32,
    /// Only works older than this cursor: the `next` of the page before.
    pub(crate) before: Option<i64>,
    pub(crate) task: Option<String>,
    pub(crate) project: Option<String>,
    /// Also the works the program made for its own sake (style previews).
    pub(crate) with_purposes: bool,
}

pub(super) fn list(conn: &Connection, query: &Query) -> Result<(Vec<Summary>, Option<i64>), LibraryError> {
    let mut statement = conn
        .prepare(
            "SELECT n, id, created_at, width, height, prompt, operation, model, seed, parent, task, project, favorite, disliked, purpose FROM works
             WHERE (?1 IS NULL OR n < ?1) AND (?2 IS NULL OR task = ?2) AND (?3 IS NULL OR project = ?3)
               AND (?5 OR purpose IS NULL)
             ORDER BY n DESC LIMIT ?4",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![query.before, query.task, query.project, query.limit + 1, query.with_purposes], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                Summary {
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
                },
            ))
        })
        .map_err(failed)?;
    let mut found = rows.collect::<Result<Vec<_>, _>>().map_err(failed)?;
    let more = found.len() > query.limit as usize;
    found.truncate(query.limit as usize);
    let next = if more { found.last().map(|(n, _)| *n) } else { None };
    Ok((found.into_iter().map(|(_, summary)| summary).collect(), next))
}
