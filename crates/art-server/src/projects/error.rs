use super::model::{Broken, NAME_MAX};
use crate::app::Localize;
use crate::library::LibraryError;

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
    /// A picture of the library could not be read or brought in.
    Works(LibraryError),
    /// The path given is not a full path of a file (import) or of a file or folder to write into (export).
    BadPath(String),
    /// The file is not a zip that can be read at all.
    ArchiveUnreadable { path: String, error: String },
    /// The file is a zip, but not a project of this program, or damaged, or of a newer format.
    ArchiveInvalid(String),
    /// The file an export would write exists already.
    ExportExists(String),
}

impl From<crate::jobs::ProjectAdmissionError> for ProjectError {
    fn from(error: crate::jobs::ProjectAdmissionError) -> Self {
        use crate::jobs::ProjectAdmissionError;

        match error {
            ProjectAdmissionError::NotFound(pid) => Self::NotFound(pid),
            ProjectAdmissionError::Io(detail) => Self::Io(detail),
        }
    }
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
            ProjectError::Works(error) => error.code(),
            ProjectError::BadPath(_) => "project_path_bad",
            ProjectError::ArchiveUnreadable { .. } => "project_archive_unreadable",
            ProjectError::ArchiveInvalid(_) => "project_archive_invalid",
            ProjectError::ExportExists(_) => "project_export_exists",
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
            ProjectError::Works(error) => error.localize(),
            ProjectError::BadPath(path) => t!("project-path-bad", path = path.clone()),
            ProjectError::ArchiveUnreadable { path, error } => t!("project-archive-unreadable", path = path.clone(), error = error.clone()),
            ProjectError::ArchiveInvalid(error) => t!("project-archive-invalid", error = error.clone()),
            ProjectError::ExportExists(path) => t!("project-export-exists", path = path.clone()),
        }
    }
}
