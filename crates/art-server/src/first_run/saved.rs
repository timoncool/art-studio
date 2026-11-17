//! What the first run keeps on the data folder: whether it was passed and how, the low-memory choice, and the
//! "do not ask again" consents. Each is a small JSON file written whole and renamed into place.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::setup::DlError;

/// How the first run was left.
pub(crate) const HOW: &[&str] = &["installed", "look_around", "cloud", "mixed", "own_models"];

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Saved {
    pub(crate) passed: bool,
    pub(crate) how: Option<String>,
    pub(crate) low_memory: bool,
}

fn state_file(root: &Path) -> PathBuf {
    root.join("first-run.json")
}

fn consents_file(root: &Path) -> PathBuf {
    root.join("consents.json")
}

fn unreadable(file: &Path, detail: impl std::fmt::Display) -> DlError {
    DlError::new("first_run_unreadable", t!("first-run-unreadable", file = file.display().to_string(), detail = detail.to_string()))
}

fn read<T: for<'de> Deserialize<'de> + Default>(file: &Path) -> Result<T, DlError> {
    match std::fs::read_to_string(file) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| unreadable(file, e)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(unreadable(file, e)),
    }
}

fn write<T: Serialize>(file: &Path, value: &T) -> Result<(), DlError> {
    let text = serde_json::to_vec_pretty(value).map_err(|e| unreadable(file, e))?;
    let partial = file.with_extension("tmp");
    std::fs::write(&partial, text).and_then(|_| std::fs::rename(&partial, file)).map_err(|e| unreadable(file, e))
}

pub(crate) fn load(root: &Path) -> Result<Saved, DlError> {
    read(&state_file(root))
}

pub(crate) fn store(root: &Path, saved: &Saved) -> Result<(), DlError> {
    write(&state_file(root), saved)
}

pub(crate) fn consents(root: &Path) -> Result<BTreeMap<String, bool>, DlError> {
    read(&consents_file(root))
}

pub(crate) fn store_consents(root: &Path, given: &BTreeMap<String, bool>) -> Result<(), DlError> {
    write(&consents_file(root), given)
}
