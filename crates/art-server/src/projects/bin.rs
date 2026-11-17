use std::path::Path;

use super::error::ProjectError;

/// Where a deleted project goes. The program's is the system's recycle bin; a test passes its own.
pub(crate) trait Bin: Send + Sync {
    fn discard(&self, dir: &Path) -> Result<(), ProjectError>;
    /// Puts back the project folder deleted last from `dir`.
    fn restore(&self, dir: &Path) -> Result<(), ProjectError>;
}

pub(super) struct SystemBin;

/// A bin that is a folder of a test: the system's recycle bin stays untouched.
#[cfg(test)]
pub(crate) struct FolderBin(pub(crate) std::path::PathBuf);

#[cfg(test)]
impl Bin for FolderBin {
    fn discard(&self, dir: &Path) -> Result<(), ProjectError> {
        std::fs::create_dir_all(&self.0).map_err(|error| ProjectError::Io(error.to_string()))?;
        std::fs::rename(dir, self.0.join(dir.file_name().expect("a folder"))).map_err(|error| ProjectError::Io(error.to_string()))
    }

    fn restore(&self, dir: &Path) -> Result<(), ProjectError> {
        let pid = dir.file_name().expect("a folder").to_string_lossy().into_owned();
        std::fs::rename(self.0.join(&pid), dir).map_err(|_| ProjectError::RestoreGone(pid))
    }
}

impl Bin for SystemBin {
    fn discard(&self, dir: &Path) -> Result<(), ProjectError> {
        trash::delete(dir).map_err(|error| ProjectError::Io(format!("{}: {error}", dir.display())))
    }

    #[cfg(not(target_os = "macos"))]
    fn restore(&self, dir: &Path) -> Result<(), ProjectError> {
        let pid = dir.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        let item = trash::os_limited::list()
            .map_err(|error| ProjectError::RestoreFailed(error.to_string()))?
            .into_iter()
            .filter(|item| item.original_path() == dir)
            .max_by_key(|item| item.time_deleted)
            .ok_or(ProjectError::RestoreGone(pid))?;
        trash::os_limited::restore_all([item]).map_err(|error| ProjectError::RestoreFailed(error.to_string()))
    }

    #[cfg(target_os = "macos")]
    fn restore(&self, _dir: &Path) -> Result<(), ProjectError> {
        Err(ProjectError::RestoreFailed(t!("project-restore-finder")))
    }
}
