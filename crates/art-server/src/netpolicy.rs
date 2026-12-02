//! What the settings say about the network: the mode without it (nothing is asked of any address) and the limit
//! of the speed downloads share. Every exit to the network asks `ensure_online` first; the downloads' read loops
//! ask `reserve` after each block.

mod missing;
mod pace;
mod resolver;

use std::cell::Cell;
use std::fmt::Display;
use std::future::{poll_fn, Future};
use std::panic::{catch_unwind, resume_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};
use std::task::Poll;

use tokio::sync::watch;

pub(crate) use missing::report;
pub(crate) use pace::{apply_limit, reserve};
pub(crate) use resolver::{following, Offline};

static WENT_OFFLINE: LazyLock<watch::Sender<()>> = LazyLock::new(|| watch::channel(()).0);

struct UpdateCancellation {
    models_root: PathBuf,
    went_offline: watch::Receiver<()>,
}

impl UpdateCancellation {
    fn cancelled(&self) -> bool {
        offline(&self.models_root) || self.went_offline.has_changed().expect("static offline sender")
    }
}

struct InstallCancelled;

thread_local! {
    static INSTALL_CANCELLATION: Cell<Option<Arc<UpdateCancellation>>> = const { Cell::new(None) };
}

pub(crate) fn follow(models_root: &Path) {
    WENT_OFFLINE.send_if_modified(|_| {
        resolver::follow(models_root);
        following()
    });
}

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

impl crate::AppState {
    /// Vetoes the Windows updater launch if the session went offline while the installer was being prepared.
    /// Must run inside a poll of the operation passed to `download_and_install_update`.
    pub fn commit_update_install() {
        let cancellation = INSTALL_CANCELLATION.with(|pending| pending.take().expect("installer launch outside the update attempt"));
        if cancellation.cancelled() {
            // The plugin's pre-exit hook cannot return an error. Unwind only to the enclosing install call.
            resume_unwind(Box::new(InstallCancelled));
        }
    }

    /// Runs the desktop updater, dropping a pending operation if the session goes offline.
    /// Returns true only if the installer accepted the downloaded package.
    pub async fn download_and_install_update<E: Display>(
        repo_root: &Path,
        update: impl Future<Output = Result<(), E>>,
    ) -> bool {
        let mut went_offline = WENT_OFFLINE.subscribe();
        let cancellation = Arc::new(UpdateCancellation {
            models_root: crate::app::models_root(repo_root),
            went_offline: went_offline.clone(),
        });
        let run_update = async {
            let mut update = std::pin::pin!(update);
            poll_fn(|cx| {
                // The installer hook runs on the polling thread, which can change after any Pending.
                let result = INSTALL_CANCELLATION.with(|pending| {
                    assert!(pending.replace(Some(Arc::clone(&cancellation))).is_none());
                    let result = catch_unwind(AssertUnwindSafe(|| update.as_mut().poll(cx)));
                    pending.set(None);
                    result
                });
                match result {
                    Ok(poll) => poll.map(Some),
                    Err(reason) if reason.is::<InstallCancelled>() => Poll::Ready(None),
                    Err(reason) => resume_unwind(reason),
                }
            }).await
        };
        let result = tokio::select! {
            biased;
            _ = async {
                if !cancellation.cancelled() {
                    went_offline.changed().await.expect("static offline sender");
                }
            } => None,
            result = run_update => result,
        };
        match result {
            Some(Ok(())) => true,
            Some(Err(error)) if !cancellation.cancelled() => {
                crate::updates::report_failure("install_failed", &error.to_string());
                false
            }
            _ => {
                crate::updates::report_failure("offline", &t!("network-offline"));
                false
            }
        }
    }
}

#[cfg(test)]
mod tests;
