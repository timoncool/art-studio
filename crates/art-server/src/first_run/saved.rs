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

fn unwritable(file: &Path, detail: impl std::fmt::Display) -> DlError {
    DlError::new("first_run_unwritable", t!("first-run-unwritable", file = file.display().to_string(), detail = detail.to_string()))
}

fn read<T: for<'de> Deserialize<'de> + Default>(file: &Path) -> Result<T, DlError> {
    match std::fs::read_to_string(file) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| unreadable(file, e)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(unreadable(file, e)),
    }
}

/// One change of the first run's files at a time in this process: the window and an agent may change them at once.
static CHANGING: std::sync::Mutex<()> = std::sync::Mutex::new(());
static WRITES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn changing() -> std::sync::MutexGuard<'static, ()> {
    // the lock guards no data of its own, so a writer that panicked leaves nothing half-done behind it
    CHANGING.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn write<T: Serialize>(file: &Path, value: &T) -> Result<(), DlError> {
    let text = serde_json::to_vec_pretty(value).map_err(|e| unwritable(file, e))?;
    let name = file.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let n = WRITES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let partial = file.with_file_name(format!("{name}.{}.{n}.tmp", std::process::id()));
    std::fs::write(&partial, text).and_then(|_| std::fs::rename(&partial, file)).map_err(|e| unwritable(file, e))
}

fn change<T: Serialize + for<'de> Deserialize<'de> + Default>(file: &Path, edit: impl FnOnce(&mut T)) -> Result<T, DlError> {
    let _held = changing();
    let mut value: T = read(file)?;
    edit(&mut value);
    write(file, &value)?;
    Ok(value)
}

pub(crate) fn load(root: &Path) -> Result<Saved, DlError> {
    read(&state_file(root))
}

/// Reads, changes and writes the first run's record as one step.
pub(crate) fn update(root: &Path, edit: impl FnOnce(&mut Saved)) -> Result<Saved, DlError> {
    change(&state_file(root), edit)
}

pub(crate) fn consents(root: &Path) -> Result<BTreeMap<String, bool>, DlError> {
    read(&consents_file(root))
}

/// Reads, changes and writes the consents as one step.
pub(crate) fn update_consents(root: &Path, edit: impl FnOnce(&mut BTreeMap<String, bool>)) -> Result<BTreeMap<String, bool>, DlError> {
    change(&consents_file(root), edit)
}
