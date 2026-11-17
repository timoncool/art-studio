use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// An offer put off stays quiet for a week.
pub(crate) const POSTPONE_SECONDS: i64 = 7 * 24 * 3600;

const FILE: &str = "updates.json";

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub(crate) struct Stored {
    /// The version whose "What's new" the person has seen.
    #[serde(default)]
    pub(crate) last_seen_version: Option<String>,
    /// Offer id (`program` or an engine's component id) to the unix second the postponement ends.
    #[serde(default)]
    pub(crate) postponed: BTreeMap<String, i64>,
}

fn path(root: &Path) -> PathBuf {
    root.join(FILE)
}

impl Stored {
    /// The stored state; a file that does not parse is an error, not an empty state.
    pub(crate) fn load(root: &Path) -> Result<Stored, String> {
        match std::fs::read_to_string(path(root)) {
            Ok(text) => serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path(root).display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Stored::default()),
            Err(e) => Err(format!("{}: {e}", path(root).display())),
        }
    }

    pub(crate) fn save(&self, root: &Path) -> Result<(), String> {
        let text = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        crate::platform::fs::write_atomic(&path(root), &text)
    }

    pub(crate) fn is_postponed(&self, id: &str, now: i64) -> bool {
        self.postponed.get(id).is_some_and(|until| *until > now)
    }

    /// The version to show news of: one that is not the last the person saw. None before the first start noted
    /// a version.
    pub(crate) fn whats_new(&self, current: &str) -> Option<String> {
        self.last_seen_version.as_deref().filter(|seen| *seen != current).map(|_| current.to_string())
    }
}
