use super::model::{Broken, NAME_MAX};
use crate::app::Localize;

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum ProjectError {
    NotFound(String),
    Broken { pid: String, why: Broken },
    NameEmpty,
    NameLong,
    BadSettings,
    BoardNotFound(String),
    BoardOrder,
    Busy(String),
    Exists,
    RestoreGone(String),
    RestoreFailed(String),
    /// The project was saved by someone else after the state this change was made on; the revision it is at.
    Changed(u64),
    Io(String),
    History(Broken),
}

impl ProjectError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            ProjectError::NotFound(_) => "project_not_found",
            ProjectError::Broken { why, .. } | ProjectError::History(why) => why.code,
            ProjectError::NameEmpty => "project_name_empty",
            ProjectError::NameLong => "project_name_long",
            ProjectError::BadSettings => "project_bad_settings",
            ProjectError::BoardNotFound(_) => "board_not_found",
            ProjectError::BoardOrder => "board_order_mismatch",
            ProjectError::Busy(_) => "project_busy",
            ProjectError::Exists => "project_exists",
            ProjectError::RestoreGone(_) => "project_restore_gone",
            ProjectError::RestoreFailed(_) => "project_restore_failed",
            ProjectError::Changed(_) => crate::app::PROJECT_CHANGED,
            ProjectError::Io(_) => "project_io",
        }
    }
}

/// The words of a project that does not open, in the language of the window.
pub(crate) fn broken_words(why: &Broken) -> String {
    let (path, error) = (why.path.clone(), why.error.clone());
    match why.code {
        "project_file_missing" => t!("project-broken-file-missing", path = path),
        "project_unreadable" => t!("project-broken-unreadable", path = path, error = error),
        "project_bad_json" => t!("project-broken-bad-json", path = path, error = error),
        "project_unknown_version" => t!("project-broken-unknown-version", path = path, version = error),
        _ => t!("project-history-broken", path = path, error = error),
    }
}

impl Localize for ProjectError {
    fn localize(&self) -> String {
        match self {
            ProjectError::NotFound(pid) => t!("project-not-found", pid = pid.clone()),
            ProjectError::Broken { why, .. } | ProjectError::History(why) => broken_words(why),
            ProjectError::NameEmpty => t!("project-name-empty"),
            ProjectError::NameLong => t!("project-name-long", max = NAME_MAX.to_string()),
            ProjectError::BadSettings => t!("project-bad-settings"),
            ProjectError::BoardNotFound(id) => t!("project-board-not-found", id = id.clone()),
            ProjectError::BoardOrder => t!("project-board-order"),
            ProjectError::Busy(name) => t!("project-busy", name = name.clone()),
            ProjectError::Exists => t!("project-exists"),
            ProjectError::RestoreGone(pid) => t!("project-restore-gone", pid = pid.clone()),
            ProjectError::RestoreFailed(error) => t!("project-restore-failed", error = error.clone()),
            ProjectError::Changed(revision) => t!("project-changed", revision = revision.to_string()),
            ProjectError::Io(error) => t!("project-io", error = error.clone()),
        }
    }
}
