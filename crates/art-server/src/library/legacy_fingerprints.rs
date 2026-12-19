use std::fs::{self, File, FileTimes};
use std::io::Write;
use std::num::NonZeroU16;
use std::path::{Component, Path, PathBuf};

use rusqlite::{Connection, TransactionBehavior, params, params_from_iter, types::Value as SqlValue};
use serde_json::Value;

use super::{
    Library, LibraryError, Work, exact_duplicate_fingerprint::fingerprint_samples, files, index, io,
};

#[derive(Debug)]
pub(crate) struct LegacyFingerprintPage {
    pub(crate) examined: usize,
    pub(crate) updated: usize,
    pub(crate) skipped: usize,
    pub(crate) next: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct LegacyFingerprintReadiness {
    pub(crate) remaining: u16,
    pub(crate) has_more: bool,
}

struct Candidate {
    row: i64,
    id: String,
    file: String,
    created_at: i64,
    width: u32,
    height: u32,
}

const PENDING_ALL: &str = "works INDEXED BY works_pending_fingerprint_id
    WHERE exact_pixel_digest IS NULL AND purpose IS NULL";
const PENDING_PROJECT: &str = "works INDEXED BY works_pending_fingerprint_project_id
    WHERE exact_pixel_digest IS NULL AND purpose IS NULL AND project = ?";

fn readiness_query(project: Option<&str>, max: NonZeroU16) -> (String, Vec<SqlValue>) {
    let (source, mut bindings) = pending_scope(project);
    bindings.push((i64::from(max.get()) + 1).into());
    (format!("SELECT COUNT(*) FROM (SELECT 1 FROM {source} LIMIT ?)"), bindings)
}

fn page_query(project: Option<&str>, max: NonZeroU16, after: Option<&str>) -> (String, Vec<SqlValue>) {
    let (source, mut bindings) = pending_scope(project);
    bindings.extend([
        after.unwrap_or("").to_owned().into(),
        (i64::from(max.get()) + 1).into(),
    ]);
    (
        format!("SELECT n, id, file, created_at, width, height FROM {source}
                 AND id COLLATE BINARY > ? ORDER BY id COLLATE BINARY LIMIT ?"),
        bindings,
    )
}

fn pending_scope(project: Option<&str>) -> (&'static str, Vec<SqlValue>) {
    match project {
        Some(project) => (PENDING_PROJECT, vec![project.to_owned().into()]),
        None => (PENDING_ALL, Vec::new()),
    }
}

impl Library {
    /// Counts up to the limit in the same project scope as exact duplicate groups.
    pub(crate) fn legacy_fingerprint_readiness(
        &self,
        project: Option<&str>,
        max: NonZeroU16,
    ) -> Result<LegacyFingerprintReadiness, LibraryError> {
        self.with_current_index(|conn| {
            let (sql, bindings) = readiness_query(project, max);
            let count: u32 = conn
                .query_row(&sql, params_from_iter(bindings), |row| row.get(0))
                .map_err(index::failed)?;
            Ok(LegacyFingerprintReadiness {
                remaining: count.min(u32::from(max.get())) as u16,
                has_more: count > u32::from(max.get()),
            })
        })
    }

    /// Run one explicitly requested page against the current index and managed works.
    /// Advance with the last examined ID, even when some rows could not be updated.
    pub(crate) fn backfill_legacy_fingerprints(
        &self,
        project: Option<&str>,
        max: NonZeroU16,
        after: Option<&str>,
    ) -> Result<LegacyFingerprintPage, LibraryError> {
        self.with_current_index(|conn| self.backfill_page(conn, project, max, after))
    }

    fn backfill_page(
        &self,
        conn: &Connection,
        project: Option<&str>,
        max: NonZeroU16,
        after: Option<&str>,
    ) -> Result<LegacyFingerprintPage, LibraryError> {
        let mut page = LegacyFingerprintPage {
            examined: 0,
            updated: 0,
            skipped: 0,
            next: None,
        };
        let mut candidates = {
            let (sql, bindings) = page_query(project, max, after);
            let mut query = conn.prepare(&sql).map_err(index::failed)?;
            let rows = query
                .query_map(
                    params_from_iter(bindings),
                    |row| {
                        Ok(Candidate {
                            row: row.get(0)?,
                            id: row.get(1)?,
                            file: row.get(2)?,
                            created_at: row.get(3)?,
                            width: row.get(4)?,
                            height: row.get(5)?,
                        })
                    },
                )
                .map_err(index::failed)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(index::failed)?
        };
        let max = usize::from(max.get());
        if candidates.len() > max {
            candidates.truncate(max);
            page.next = candidates.last().map(|work| work.id.clone());
        }
        for candidate in candidates {
            page.examined += 1;
            let updated = match self.backfill_candidate(conn, project, &candidate) {
                Ok(updated) => updated,
                Err(LibraryError::Index(error)) => return Err(LibraryError::Index(error)),
                Err(error) => {
                    tracing::warn!("legacy fingerprint skipped for {}: {error:?}", candidate.id);
                    false
                }
            };
            if updated {
                page.updated += 1;
            } else {
                page.skipped += 1;
            }
        }
        Ok(page)
    }

    fn with_current_index<T>(
        &self,
        action: impl FnOnce(&Connection) -> Result<T, LibraryError>,
    ) -> Result<T, LibraryError> {
        let guard = self
            .index
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let reopened;
        let conn = match guard.as_ref() {
            Some(conn) => conn,
            None => {
                reopened = index::open_for_maintenance(&self.data)?;
                &reopened
            }
        };
        action(conn)
    }

    fn backfill_candidate(
        &self,
        conn: &Connection,
        project: Option<&str>,
        candidate: &Candidate,
    ) -> Result<bool, LibraryError> {
        let Some(image) = managed_image(&self.data, &candidate.file) else {
            return Ok(false);
        };
        let sidecar = files::sidecar_of(&image);
        if !managed_file(&sidecar) {
            return Ok(false);
        }
        let sidecar_times = fs::metadata(&sidecar).map_err(|error| io(&sidecar, error))?;
        let bytes = fs::read(&sidecar).map_err(|error| io(&sidecar, error))?;
        let mut document: Value =
            serde_json::from_slice(&bytes).map_err(|error| io(&sidecar, error))?;
        let work: Work =
            serde_json::from_value(document.clone()).map_err(|error| io(&sidecar, error))?;
        if work.id != candidate.id
            || work.file != candidate.file
            || work.created_at as i64 != candidate.created_at
            || (work.width, work.height) != (candidate.width, candidate.height)
        {
            return Ok(false);
        }

        let file = File::open(&image).map_err(|error| io(&image, error))?;
        let before = file.metadata().map_err(|error| io(&image, error))?;
        let pixels = files::decode_managed_png(file, &candidate.id)?;
        if (pixels.width, pixels.height) != (candidate.width, candidate.height) {
            return Ok(false);
        }
        let Some(digest) =
            fingerprint_samples(pixels.width, pixels.height, pixels.channels, &pixels.data)
        else {
            return Ok(false);
        };

        let transaction =
            rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
                .map_err(index::failed)?;
        let changed = transaction
            .execute(
                "UPDATE works SET exact_pixel_digest = ?1
             WHERE n = ?2 AND id = ?3 AND file = ?4 AND created_at = ?5
               AND width = ?6 AND height = ?7 AND exact_pixel_digest IS NULL AND purpose IS NULL
               AND (?8 IS NULL OR project = ?8)",
                params![
                    digest,
                    candidate.row,
                    candidate.id,
                    candidate.file,
                    candidate.created_at,
                    candidate.width,
                    candidate.height,
                    project
                ],
            )
            .map_err(index::failed)?;
        if changed == 0 || !managed_file(&image) || !managed_file(&sidecar) {
            return Ok(false);
        }
        let current = fs::metadata(&image).map_err(|error| io(&image, error))?;
        if current.len() != before.len() || current.modified().ok() != before.modified().ok() {
            return Ok(false);
        }

        if fs::read(&sidecar).map_err(|error| io(&sidecar, error))? != bytes {
            return Ok(false);
        }

        if document["exact_pixel_digest"].as_str() != Some(digest.as_str()) {
            document["exact_pixel_digest"] = Value::String(digest);
            let updated =
                serde_json::to_vec_pretty(&document).map_err(|error| io(&sidecar, error))?;
            let mut times = FileTimes::new();
            if let Ok(modified) = sidecar_times.modified() {
                times = times.set_modified(modified);
            }
            if let Ok(accessed) = sidecar_times.accessed() {
                times = times.set_accessed(accessed);
            }
            crate::platform::fs::write_atomic_with(&sidecar, |file| {
                file.write_all(&updated)?;
                if let Err(error) = file.set_times(times) {
                    tracing::warn!("could not preserve sidecar timestamps: {error}");
                }
                Ok(())
            })
            .map_err(LibraryError::Io)?;
        }
        // The sidecar is authoritative if SQLite cannot commit. A retry can index the same digest.
        transaction.commit().map_err(index::failed)?;
        Ok(true)
    }
}

fn managed_image(data: &Path, relative: &str) -> Option<PathBuf> {
    let relative = Path::new(relative);
    let mut parts = relative.components();
    let (Some(Component::Normal(day)), Some(Component::Normal(file)), None) =
        (parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    chrono::NaiveDate::parse_from_str(day.to_str()?, "%Y-%m-%d").ok()?;
    if !matches!(Path::new(file).extension()?.to_str()?, "png" | "webp" | "jph" | "jxl") {
        return None;
    }
    let image = data.canonicalize().ok()?.join("works").join(day).join(file);
    managed_file(&image).then_some(image)
}

fn managed_file(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|metadata| metadata.is_file())
        && path.canonicalize().is_ok_and(|resolved| resolved == path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::new_work;

    fn mark_legacy(library: &Library, work: &Work) -> (PathBuf, Vec<u8>, String) {
        let image = library.image(&work.id).unwrap();
        let sidecar = files::sidecar_of(&image);
        let mut document: Value = serde_json::from_slice(&fs::read(&sidecar).unwrap()).unwrap();
        let digest = document
            .as_object_mut()
            .unwrap()
            .remove("exact_pixel_digest")
            .unwrap();
        document["future_metadata"] = serde_json::json!({"keep": true});
        let old = serde_json::to_vec_pretty(&document).unwrap();
        fs::write(&sidecar, &old).unwrap();
        library
            .index()
            .unwrap()
            .as_ref()
            .unwrap()
            .execute(
                "UPDATE works SET exact_pixel_digest = NULL WHERE id = ?1",
                [&work.id],
            )
            .unwrap();
        (image, old, digest.as_str().unwrap().to_owned())
    }

    fn digest(library: &Library, id: &str) -> Option<String> {
        library
            .index()
            .unwrap()
            .as_ref()
            .unwrap()
            .query_row(
                "SELECT exact_pixel_digest FROM works WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .unwrap()
    }

    #[test]
    fn fingerprints_only_requested_pages_and_preserves_work_files() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let library = Library::new(data.clone());
        let mut works = [
            library.add(new_work("first", 1)).unwrap(),
            library.add(new_work("second", 2)).unwrap(),
        ];
        works.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        let (image, _, first_digest) = mark_legacy(&library, &works[0]);
        let (_, _, second_digest) = mark_legacy(&library, &works[1]);
        let image_bytes = fs::read(&image).unwrap();
        let before = fs::metadata(&image).unwrap().modified().unwrap();
        let sidecar = files::sidecar_of(&image);
        let sidecar_modified = fs::metadata(&sidecar).unwrap().modified().unwrap();
        library.mark(&works[0].id, Some(true), None).unwrap();
        drop(library);

        let library = Library::new(data);
        let limit = NonZeroU16::MIN;
        let first = library
            .backfill_legacy_fingerprints(None, limit, None)
            .unwrap();
        assert_eq!((first.examined, first.updated, first.skipped), (1, 1, 0));
        assert_eq!(first.next.as_ref(), Some(&works[0].id));
        assert_eq!(digest(&library, &works[0].id), Some(first_digest.clone()));
        assert_eq!(digest(&library, &works[1].id), None);
        let document: Value = serde_json::from_slice(&fs::read(&sidecar).unwrap()).unwrap();
        assert_eq!(document["exact_pixel_digest"], first_digest);
        assert_eq!(document["future_metadata"]["keep"], true);
        let shown = library.get(&works[0].id).unwrap();
        assert!(shown.favorite);
        assert_eq!(shown.work.created_at, works[0].created_at);
        assert_eq!(fs::read(&image).unwrap(), image_bytes);
        assert_eq!(fs::metadata(&image).unwrap().modified().unwrap(), before);
        assert_eq!(
            fs::metadata(&sidecar).unwrap().modified().unwrap(),
            sidecar_modified
        );

        let second = library
            .backfill_legacy_fingerprints(None, limit, first.next.as_deref())
            .unwrap();
        assert_eq!(
            (second.examined, second.updated, second.skipped, second.next),
            (1, 1, 0, None)
        );
        assert_eq!(digest(&library, &works[1].id), Some(second_digest));
        assert_eq!(
            library
                .backfill_legacy_fingerprints(None, limit, None)
                .unwrap()
                .examined,
            0
        );
    }

    #[test]
    fn skips_missing_corrupt_and_replaced_images_without_rewriting_sidecars() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let missing = library.add(new_work("deleted image", 1)).unwrap();
        let corrupt = library.add(new_work("corrupt image", 2)).unwrap();
        let replaced = library.add(new_work("replaced image", 3)).unwrap();
        let replacement = library.add(new_work("unrelated image", 4)).unwrap();
        let (missing_image, missing_old, _) = mark_legacy(&library, &missing);
        let (corrupt_image, corrupt_old, _) = mark_legacy(&library, &corrupt);
        let (replaced_image, replaced_old, _) = mark_legacy(&library, &replaced);
        fs::remove_file(&missing_image).unwrap();
        fs::write(&corrupt_image, b"truncated png").unwrap();
        fs::copy(library.image(&replacement.id).unwrap(), &replaced_image).unwrap();

        let page = library
            .backfill_legacy_fingerprints(None, NonZeroU16::new(4).unwrap(), None)
            .unwrap();
        assert_eq!(
            (page.examined, page.updated, page.skipped, page.next),
            (3, 0, 3, None)
        );
        for (work, image, sidecar) in [
            (missing, missing_image, missing_old),
            (corrupt, corrupt_image, corrupt_old),
            (replaced, replaced_image, replaced_old),
        ] {
            assert_eq!(digest(&library, &work.id), None);
            assert_eq!(fs::read(files::sidecar_of(&image)).unwrap(), sidecar);
        }
    }

    #[test]
    fn rebuilt_index_resumes_partial_backfill_without_reopening_applied_image() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let library = Library::new(data.clone());
        let mut works = [
            library.add(new_work("first", 1)).unwrap(),
            library.add(new_work("second", 2)).unwrap(),
        ];
        works.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        let (applied, _, first_digest) = mark_legacy(&library, &works[0]);
        let (_, _, second_digest) = mark_legacy(&library, &works[1]);

        let limit = NonZeroU16::MIN;
        let first_page = library
            .backfill_legacy_fingerprints(None, limit, None)
            .unwrap();
        assert_eq!(first_page.updated, 1);
        assert_eq!(first_page.next.as_ref(), Some(&works[0].id));
        let updated_sidecar = fs::read(files::sidecar_of(&applied)).unwrap();
        drop(library);

        fs::remove_file(&applied).unwrap();
        fs::remove_file(data.join(index::FILE)).unwrap();
        let restarted = Library::new(data);
        // Normal index recovery reconstructs the digest from the sidecar alone.
        assert_eq!(digest(&restarted, &works[0].id), Some(first_digest));
        assert_eq!(digest(&restarted, &works[1].id), None);
        let remaining = restarted
            .backfill_legacy_fingerprints(None, limit, None)
            .unwrap();
        assert_eq!(
            (
                remaining.examined,
                remaining.updated,
                remaining.skipped,
                remaining.next
            ),
            (1, 1, 0, None)
        );
        assert_eq!(digest(&restarted, &works[1].id), Some(second_digest));
        assert_eq!(
            fs::read(files::sidecar_of(&applied)).unwrap(),
            updated_sidecar
        );
    }

    #[test]
    fn readiness_counts_only_unfingerprinted_ordinary_works_in_the_project_scope() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        for (project, purpose, legacy) in [
            (Some("a"), None, true),
            (Some("a"), None, true),
            (Some("a"), Some("style_preview"), true),
            (Some("a"), None, false),
            (Some("b"), None, true),
            (Some("A"), None, true),
            (None, None, true),
        ] {
            let mut new = new_work("shadow work", 3);
            new.project = project.map(str::to_owned);
            new.purpose = purpose.map(str::to_owned);
            let work = library.add(new).unwrap();
            if legacy {
                let (image, _, _) = mark_legacy(&library, &work);
                fs::remove_file(files::sidecar_of(&image)).unwrap();
                fs::remove_file(image).unwrap();
            }
        }
        let count = |project, max| {
            library
                .legacy_fingerprint_readiness(project, NonZeroU16::new(max).unwrap())
                .unwrap()
        };
        assert_eq!(
            count(Some("a"), 1),
            LegacyFingerprintReadiness {
                remaining: 1,
                has_more: true
            }
        );
        assert_eq!(
            count(Some("a"), 2),
            LegacyFingerprintReadiness {
                remaining: 2,
                has_more: false
            }
        );
        assert_eq!(
            count(Some("b"), 9),
            LegacyFingerprintReadiness {
                remaining: 1,
                has_more: false
            }
        );
        assert_eq!(
            count(Some("A"), 9),
            LegacyFingerprintReadiness {
                remaining: 1,
                has_more: false
            }
        );
        assert_eq!(
            count(Some("absent"), 9),
            LegacyFingerprintReadiness {
                remaining: 0,
                has_more: false
            }
        );
        assert_eq!(
            count(None, 9),
            LegacyFingerprintReadiness {
                remaining: 5,
                has_more: false
            }
        );
    }

    #[test]
    fn legacy_fingerprint_queries_seek_only_pending_ordinary_works() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path();
        let works = data.join("works");
        let conn = index::open(data, &works).unwrap();
        conn.execute_batch(
            "DROP TRIGGER color_work_insert;
             DROP TRIGGER color_work_delete;
             DROP TRIGGER color_work_selectors;
             DROP TRIGGER color_work_palette;
             DROP TRIGGER color_work_review;
             DROP TABLE color_changes;
             DROP TABLE color_scopes;
             DROP TABLE color_members;
             DROP INDEX works_uncolored;
             DROP INDEX works_uncolored_project;
             ALTER TABLE works DROP COLUMN color_palette;
             ALTER TABLE works DROP COLUMN color_error;
             DROP INDEX works_pending_fingerprint_id;
             DROP INDEX works_pending_fingerprint_project_id;
             DROP INDEX works_sort_rating;
             DROP INDEX works_sort_name;
             DROP INDEX works_sort_size;
             DROP INDEX works_sort_last_viewed;
             ALTER TABLE works DROP COLUMN last_viewed_at;
             PRAGMA user_version = 6;
             WITH RECURSIVE numbers(n) AS (
                 VALUES (1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 3000
             )
             INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed,
                                project, exact_pixel_digest)
             SELECT printf('A%04d', n), 1, 'missing.png', 8, 8, '', 'create', 'mock', 1,
                    CASE WHEN n % 2 = 0 THEN 'x' ELSE 'y' END, 'done'
             FROM numbers;
             INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed,
                                project, purpose)
             VALUES ('a', 1, 'missing.png', 8, 8, '', 'create', 'mock', 1, 'x', NULL),
                    ('B', 1, 'missing.png', 8, 8, '', 'create', 'mock', 1, 'x', NULL),
                    ('c', 1, 'missing.png', 8, 8, '', 'create', 'mock', 1, 'y', NULL),
                    ('b', 1, 'missing.png', 8, 8, '', 'create', 'mock', 1, 'y', 'private');",
        ).unwrap();
        let query = index::Query { limit: 1, project: Some("x".into()), ..Default::default() };
        let (first, cursor) = index::list_sorted(&conn, &query, index::SortOrder::Date, None, true).unwrap();
        assert_eq!(first[0].id, "B");
        let cursor = cursor.unwrap();
        drop(conn);

        let library = Library::new(data.to_path_buf());
        let limit = NonZeroU16::MIN;
        let backup = data.join(format!("{}.schema-6.bak", index::FILE));
        assert!(library.legacy_fingerprint_readiness(None, limit).is_err());
        assert!(!backup.exists());
        let conn = index::open(data, &works).unwrap();
        let backup = Connection::open_with_flags(backup, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert_eq!(backup.pragma_query_value(None, "user_version", |row| row.get::<_, i32>(0)).unwrap(), 6);
        assert_eq!(conn.pragma_query_value(None, "user_version", |row| row.get::<_, i32>(0)).unwrap(), 15);
        let (second, _) = index::list_sorted(&conn, &query, index::SortOrder::Date, Some(&cursor), true).unwrap();
        assert_eq!(second[0].id, "a");

        for (project, ids) in [
            (None, &["B", "a", "c"][..]),
            (Some("x"), &["B", "a"][..]),
            (Some("y"), &["c"][..]),
            (Some("absent"), &[][..]),
        ] {
            let expected_index = if project.is_some() {
                "works_pending_fingerprint_project_id"
            } else {
                "works_pending_fingerprint_id"
            };
            for (sql, bindings) in [readiness_query(project, limit), page_query(project, limit, Some("B"))] {
                let mut statement = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
                let plan = statement.query_map(params_from_iter(bindings), |row| row.get::<_, String>(3))
                    .unwrap().collect::<Result<Vec<_>, _>>().unwrap();
                assert!(plan.iter().any(|step| step.contains(expected_index)), "{plan:?}");
                assert!(!plan.iter().any(|step| step.contains("TEMP B-TREE")), "{plan:?}");
                if sql.starts_with("SELECT n,") {
                    assert!(plan.iter().any(|step| step.contains("id>?")), "{plan:?}");
                }
            }
            assert_eq!(
                library.legacy_fingerprint_readiness(project, limit).unwrap(),
                LegacyFingerprintReadiness {
                    remaining: u16::from(!ids.is_empty()),
                    has_more: ids.len() > 1,
                }
            );
            let mut after = None;
            for (position, &id) in ids.iter().enumerate() {
                let page = library.backfill_legacy_fingerprints(project, limit, after).unwrap();
                assert_eq!((page.examined, page.updated, page.skipped), (1, 0, 1));
                assert_eq!(page.next.as_deref(), (position + 1 < ids.len()).then_some(id));
                after = Some(id);
            }
            let end = library.backfill_legacy_fingerprints(project, limit, after).unwrap();
            assert_eq!((end.examined, end.next), (0, None));
        }
        assert!(!works.exists());
    }

    #[test]
    fn maintenance_requires_an_existing_index() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let library = Library::new(data.clone());
        assert!(
            library
                .backfill_legacy_fingerprints(None, NonZeroU16::MIN, None)
                .is_err()
        );
        assert!(!data.exists());
    }
}
