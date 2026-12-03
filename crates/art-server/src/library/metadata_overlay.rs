use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use super::{io, Library, LibraryError, Work};

const FILE: &str = "library-metadata.db";

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct MetadataOverlay {
    pub(crate) revision: i64,
    pub(crate) prompt_override: Option<String>,
}

pub(crate) enum PromptEdit<'a> {
    Unchanged,
    Set(&'a str),
    Clear,
}

#[derive(Debug)]
pub(crate) enum MetadataOverlayError {
    Conflict { current_revision: i64 },
    Library(LibraryError),
}

fn open(data: &Path) -> Result<Connection, LibraryError> {
    std::fs::create_dir_all(data).map_err(|error| io(data, error))?;
    let path = data.join(FILE);
    let conn = Connection::open(&path).map_err(|error| io(&path, error))?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS metadata_overlays (
            work_id TEXT NOT NULL PRIMARY KEY,
            revision INTEGER NOT NULL CHECK (revision > 0),
            prompt_override TEXT
        )",
    ).map_err(|error| io(&path, error))?;
    Ok(conn)
}

fn read(conn: &Connection, work: &Work) -> rusqlite::Result<MetadataOverlay> {
    let stored = conn.query_row(
        "SELECT revision, prompt_override FROM metadata_overlays WHERE work_id = ?1",
        [&work.id],
        |row| Ok(MetadataOverlay { revision: row.get(0)?, prompt_override: row.get(1)? }),
    ).optional()?;
    Ok(stored.unwrap_or_default())
}

impl Library {
    pub(crate) fn metadata_overlay(&self, work: &Work) -> Result<MetadataOverlay, LibraryError> {
        let guard = self.index()?;
        self.image_of(guard.as_ref().expect("opened above"), &work.id)?;
        let conn = open(&self.data)?;
        read(&conn, work).map_err(|error| io(&self.data.join(FILE), error))
    }

    pub(crate) fn update_metadata_overlay(
        &self,
        work: &Work,
        expected_revision: i64,
        edit: PromptEdit<'_>,
    ) -> Result<MetadataOverlay, MetadataOverlayError> {
        // Hold the index lock through commit so trash cannot remove the work after validation.
        let guard = self.index().map_err(MetadataOverlayError::Library)?;
        self.image_of(guard.as_ref().expect("opened above"), &work.id)
            .map_err(MetadataOverlayError::Library)?;
        let mut conn = open(&self.data).map_err(MetadataOverlayError::Library)?;
        let path = self.data.join(FILE);
        let storage_error = |error| MetadataOverlayError::Library(io(&path, error));
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(storage_error)?;
        let mut current = read(&tx, work).map_err(storage_error)?;
        if current.revision != expected_revision {
            return Err(MetadataOverlayError::Conflict { current_revision: current.revision });
        }

        let prompt_override = match edit {
            PromptEdit::Unchanged => current.prompt_override.as_deref(),
            PromptEdit::Set(prompt) => Some(prompt),
            PromptEdit::Clear => None,
        };
        if prompt_override != current.prompt_override.as_deref() {
            current.revision = current.revision.checked_add(1).ok_or_else(|| {
                MetadataOverlayError::Library(io(&path, "metadata overlay revision exhausted"))
            })?;
            // Keep the row on clear so an old revision cannot become valid again.
            tx.execute(
                "INSERT INTO metadata_overlays (work_id, revision, prompt_override) VALUES (?1, ?2, ?3)
                 ON CONFLICT (work_id) DO UPDATE SET
                    revision = excluded.revision, prompt_override = excluded.prompt_override",
                params![work.id, current.revision, prompt_override],
            ).map_err(storage_error)?;
            current.prompt_override = prompt_override.map(str::to_owned);
        }
        tx.commit().map_err(storage_error)?;
        Ok(current)
    }
}
