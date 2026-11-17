//! What the settings say about the network: the mode without it (nothing is asked of any address) and the limit
//! of the speed downloads share. Every exit to the network asks `ensure_online` first; the downloads' read loops
//! ask `reserve` after each block.

mod missing;
mod pace;
mod resolver;

use std::path::Path;

pub(crate) use missing::report;
pub(crate) use pace::{apply_limit, reserve};
pub(crate) use resolver::{follow, Offline};
#[cfg(test)]
pub(crate) use resolver::following;

/// The mode the clients follow and the limit of the downloads are the process's: a test that sets them holds this.
#[cfg(test)]
pub(crate) static TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

use crate::engines::selection::load_selection;
use crate::setup::DlError;

/// The setting that holds the mode: `on` or `off`.
pub(crate) const OFFLINE_KEY: &str = "offline";
/// The setting that holds the speed limit of downloads in kilobytes per second; `0` or absent is no limit.
pub(crate) const LIMIT_KEY: &str = "download_limit_kbps";

/// Whether the mode without the network is on.
pub(crate) fn offline(models_root: &Path) -> bool {
    load_selection(models_root).get(OFFLINE_KEY).and_then(serde_json::Value::as_str).map(str::trim) == Some("on")
}

/// The speed limit of downloads in kilobytes per second, `0` for none.
pub(crate) fn limit_kbps(models_root: &Path) -> u64 {
    load_selection(models_root).get(LIMIT_KEY).and_then(serde_json::Value::as_str).and_then(|value| value.trim().parse().ok()).unwrap_or(0)
}

/// Refuses with `offline` when the mode without the network is on; the one question every exit asks before it
/// opens a connection.
pub(crate) fn ensure_online(models_root: &Path) -> Result<(), DlError> {
    if offline(models_root) {
        return Err(DlError::new("offline", t!("network-offline")));
    }
    Ok(())
}

#[cfg(test)]
mod tests;
