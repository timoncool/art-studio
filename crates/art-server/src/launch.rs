//! Where the program was started from. A program run from inside an archive or from a temporary folder is not
//! installed: its data would be lost with the folder and its updates could not replace it, so it stops with words.

use std::path::{Component, Path, PathBuf};

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Place {
    Normal,
    /// A folder the system clears: the temporary folder, or macOS's translocation.
    Temp,
    /// The folder an archive program unpacks into while its window is open.
    Archive,
}

#[derive(Clone, Debug, Serialize)]
pub struct Verdict {
    pub place: Place,
    pub path: String,
}

/// Names the unpacking tools give their folders: Windows' own zip folder (`Temp1_name.zip`), 7-Zip, WinRAR, and
/// the ones of other archive programs.
fn archive_folder(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let windows_zip = lower.strip_prefix("temp").is_some_and(|rest| rest.split_once('_').is_some_and(|(n, tail)| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) && !tail.is_empty()));
    windows_zip || lower.starts_with("7zo") || lower.starts_with("rar$") || lower.starts_with("wz") && lower[2..].chars().all(|c| c.is_ascii_digit()) && lower.len() > 2 || lower.starts_with("bz") && lower.contains(".tmp")
}

fn under(path: &Path, base: &Path) -> bool {
    let has_folder = base.components().enumerate().any(|(index, component)| {
        let Component::Normal(name) = component else { return false };
        index != 0 || !matches!(name.as_encoded_bytes(), [b'A'..=b'Z' | b'a'..=b'z', b':'])
    });
    has_folder && path.starts_with(base)
}

/// Where `exe` stands. `temp_dirs` are the system's temporary folders; the check reads only the path, so it
/// works on any computer for any path.
pub fn classify(exe: &Path, temp_dirs: &[PathBuf]) -> Place {
    let names: Vec<String> = exe.components().filter_map(|c| if let Component::Normal(n) = c { Some(n.to_string_lossy().into_owned()) } else { None }).collect();
    if names.iter().any(|n| n.eq_ignore_ascii_case("AppTranslocation")) {
        return Place::Temp;
    }
    // an AppImage is mounted under the temporary folder by design
    if names.iter().any(|n| n.starts_with(".mount_")) {
        return Place::Normal;
    }
    let inside_temp = temp_dirs.iter().any(|base| under(exe, base));
    if !inside_temp {
        return Place::Normal;
    }
    if names.iter().any(|n| archive_folder(n)) {
        Place::Archive
    } else {
        Place::Temp
    }
}

/// The temporary folders of this computer.
pub fn system_temp_dirs() -> Vec<PathBuf> {
    let mut all = vec![std::env::temp_dir()];
    for name in ["TEMP", "TMP", "TMPDIR"] {
        if let Some(path) = std::env::var_os(name).map(PathBuf::from) {
            all.push(path);
        }
    }
    if cfg!(unix) {
        all.push(PathBuf::from("/tmp"));
        all.push(PathBuf::from("/var/tmp"));
    }
    all.retain(|path| !path.as_os_str().is_empty());
    all.dedup();
    all
}

/// Where this process was started from. The program's path and the temporary folders are compared in one form
/// (canonical), so a path that cannot be made canonical is an error; a temporary folder that does not exist holds
/// nothing and is left out.
pub fn verdict() -> Result<Verdict, String> {
    let exe = std::env::current_exe().map_err(|e| format!("the program's own path is unknown: {e}"))?;
    let exe = std::fs::canonicalize(&exe).map_err(|e| format!("the program's own path {} cannot be read: {e}", exe.display()))?;
    let mut temps = Vec::new();
    for path in system_temp_dirs() {
        match std::fs::canonicalize(&path) {
            Ok(path) => temps.push(path),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("the temporary folder {} cannot be read: {e}", path.display())),
        }
    }
    Ok(Verdict { place: classify(&exe, &temps), path: exe.display().to_string() })
}

/// The words a person reads when the program is run from the wrong place, in the language the window last used;
/// `None` for a program that stands where it should. An unreadable path is an error, not a pass.
pub fn refusal(repo_root: &Path) -> Result<Option<String>, String> {
    let verdict = verdict()?;
    if verdict.place == Place::Normal {
        return Ok(None);
    }
    if let Ok(code) = std::fs::read_to_string(repo_root.join(crate::app::UI_LANG_FILE)) {
        if let Err(e) = crate::i18n::set_language(code.trim()) {
            tracing::warn!("the saved window language is not used for the launch notice: {e}");
        }
    }
    Ok(Some(match verdict.place {
        Place::Archive => t!("launch-archive", path = verdict.path),
        _ => t!("launch-temp", path = verdict.path),
    }))
}

#[cfg(test)]
mod tests;
