//! A local conversation belongs to a generated work, not a window or an open document.
//! Keep it outside the rebuildable search index and never rewrite generation metadata.
use super::Library;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Change {
    Read,
    Append {
        revision: u64,
        question: String,
        answer: String,
    },
    Clear {
        revision: u64,
    },
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Pair {
    question: String,
    answer: String,
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct History {
    pub(crate) revision: u64,
    pub(crate) pairs: Vec<Pair>,
}

#[derive(Debug)]
pub(crate) enum Error {
    Missing,
    Conflict,
    Invalid,
    Storage,
}

impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        Self::Storage
    }
}

impl Library {
    pub(crate) fn work_chat(&self, id: &str, change: Change) -> Result<History, Error> {
        let guard = self.index().map_err(|_| Error::Storage)?;
        self.image_of(guard.as_ref().expect("opened above"), id)
            .map_err(|_| Error::Missing)?;
        let mut conn = Connection::open(self.data.join("work-chats.sqlite3"))?;
        conn.busy_timeout(std::time::Duration::from_millis(300))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS chats (
            work_id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, pairs TEXT NOT NULL
        )",
        )?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let row: Option<(u64, String)> = tx
            .query_row(
                "SELECT revision, pairs FROM chats WHERE work_id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let mut history = match row {
            None => History::default(),
            Some((revision, text)) => History {
                revision,
                pairs: serde_json::from_str(&text).map_err(|_| Error::Storage)?,
            },
        };
        match change {
            Change::Read => return Ok(history),
            Change::Append { revision, .. } | Change::Clear { revision }
                if revision != history.revision =>
            {
                return Err(Error::Conflict)
            }
            Change::Clear { .. } => history.pairs.clear(),
            Change::Append {
                question, answer, ..
            } => {
                if question.trim().is_empty()
                    || answer.trim().is_empty()
                    || question.len() > 16384
                    || answer.len() > 65536
                {
                    return Err(Error::Invalid);
                }
                history.pairs.push(Pair { question, answer });
                if history.pairs.len() > 100 {
                    return Err(Error::Invalid);
                }
            }
        }
        // Keep an empty revision after clear so a late reply cannot resurrect the chat.
        history.revision = history.revision.checked_add(1).ok_or(Error::Storage)?;
        let text = serde_json::to_string(&history.pairs).map_err(|_| Error::Storage)?;
        tx.execute(
            "INSERT INTO chats VALUES (?1, ?2, ?3)
            ON CONFLICT(work_id) DO UPDATE SET revision=excluded.revision, pairs=excluded.pairs",
            params![id, history.revision, text],
        )?;
        tx.commit()?;
        Ok(history)
    }
}
