//! Shell directory layout: where the install resources are read from and where the mutable data lives
//! (models, workspace, WebView2 profile, temp files).
//!
//! Data lives next to the exe whenever it is writable (models weigh tens of GB, and whoever installed
//! the studio into F:\AI does not expect them on C:). The fallback %LOCALAPPDATA%\Art Studio is for
//! install folders that are not writable (Program Files, a read-only share). A portable copy (the
//! `portable.flag` marker next to the exe) has no fallback: an unwritable folder is an explicit error.

use std::fs;
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};

pub const DATA_DIRECTORY_NAME: &str = "Art Studio";
pub const PORTABLE_MARKER: &str = "portable.flag";

/// Bundle resources (`bundle.resources` in tauri.bundle.conf.json): the installer puts them next to the exe.
/// When the data moves to the fallback folder the server looks for them beside the downloaded models,
/// so the shipped files are copied there.
const BUNDLED_RESOURCES: [&str; 2] = ["frontend/dist", "models/engine"];

pub struct Layout {
    /// Корень, который получает `art_server::serve_blocking`: ресурсы, models/, workspace/ и остальные данные.
    pub server_root: PathBuf,
    /// Где лежат профиль WebView2 и (если `redirect_temp`) временные файлы.
    pub state_root: PathBuf,
    /// TEMP/TMP переводятся в `<state_root>/temp`. Только для установленной и портативной раскладок:
    /// dev-запуск и явный ART_STUDIO_ROOT системный TEMP не трогают.
    pub redirect_temp: bool,
    bundled_source: Option<PathBuf>,
}

impl Layout {
    fn installed(data: PathBuf, bundled_source: Option<PathBuf>) -> Self {
        Self {
            server_root: data.clone(),
            state_root: data,
            redirect_temp: true,
            bundled_source,
        }
    }

    pub fn has_bundled_resources_to_stage(&self) -> bool {
        self.bundled_source.is_some()
    }

    pub fn stage_bundled_resources(&self) -> Result<(), String> {
        if let Some(source) = &self.bundled_source {
            stage_bundled_resources(source, &self.server_root)?;
        }
        Ok(())
    }
}

pub fn executable_directory() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Портативной копию делает только маркер, который кладёт скрипт сборки в zip.
pub fn is_portable() -> bool {
    executable_directory().join(PORTABLE_MARKER).is_file()
}

/// Реальная запись и удаление пробного файла: права каталога по атрибутам не определить.
pub fn directory_is_writable(dir: &Path) -> bool {
    fs::create_dir_all(dir)
        .and_then(|()| tempfile::NamedTempFile::new_in(dir))
        .and_then(|probe| probe.close())
        .is_ok()
}

/// Каталог данных при установленной/портативной раскладке. Чистая функция: все входы явные.
pub fn choose_data_directory(
    executable_dir: &Path,
    portable: bool,
    local_app_data: Option<&Path>,
) -> Result<PathBuf, String> {
    if directory_is_writable(executable_dir) {
        return Ok(executable_dir.to_path_buf());
    }
    if portable {
        return Err(format!(
            "Portable copy lives in a folder that cannot be written to: {}\nMove the folder somewhere writable.\n\nПортативная копия лежит в папке без права записи: {}\nПеренесите папку туда, где можно писать.",
            executable_dir.display(),
            executable_dir.display()
        ));
    }
    let Some(base) = local_app_data else {
        return Err(format!(
            "Cannot write next to the program ({}) and %LOCALAPPDATA% is not set.\n\nНельзя писать рядом с программой ({}), а переменная %LOCALAPPDATA% не задана.",
            executable_dir.display(),
            executable_dir.display()
        ));
    };
    let data = base.join(DATA_DIRECTORY_NAME);
    if !directory_is_writable(&data) {
        return Err(format!(
            "Cannot write to {}\n\nНельзя писать в {}",
            data.display(),
            data.display()
        ));
    }
    Ok(data)
}

fn same_contents(src: &Path, dst: &Path) -> io::Result<bool> {
    let dest_meta = match fs::metadata(dst) {
        Ok(meta) => meta,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    if fs::metadata(src)?.len() != dest_meta.len() {
        return Ok(false);
    }
    let mut source = BufReader::new(fs::File::open(src)?);
    let mut dest = BufReader::new(fs::File::open(dst)?);
    loop {
        let left = source.fill_buf()?;
        let right = dest.fill_buf()?;
        let n = left.len().min(right.len());
        if n == 0 {
            return Ok(left.is_empty() && right.is_empty());
        }
        if left[..n] != right[..n] {
            return Ok(false);
        }
        source.consume(n);
        dest.consume(n);
    }
}

#[cfg(windows)]
fn extended_windows_path(path: &Path) -> io::Result<PathBuf> {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::{Component, Prefix};

    // Unlike canonicalize, absolute normalizes the spelling without opening the path or its ancestors.
    let absolute = std::path::absolute(path)?;
    let (prefix, skip) = match absolute.components().next() {
        Some(Component::Prefix(component)) => match component.kind() {
            Prefix::Disk(_) => (r"\\?\", 0),
            Prefix::UNC(..) => (r"\\?\UNC\", 2),
            _ => return Ok(absolute),
        },
        _ => return Ok(absolute),
    };
    let wide: Vec<u16> = prefix
        .encode_utf16()
        .chain(absolute.as_os_str().encode_wide().skip(skip))
        .collect();
    Ok(OsString::from_wide(&wide).into())
}

/// Packaged files may have reproducible timestamps that predate the user's last upgrade.
fn copy_tree_if_changed(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("{}: {e}", dst.display()))?;
    let entries = fs::read_dir(src).map_err(|e| format!("{}: {e}", src.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("{}: {e}", src.display()))?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        let meta = entry.metadata().map_err(|e| format!("{}: {e}", from.display()))?;
        if meta.is_dir() {
            copy_tree_if_changed(&from, &to)?;
            continue;
        }
        if !same_contents(&from, &to)
            .map_err(|e| format!("{} <-> {}: {e}", from.display(), to.display()))?
        {
            let staged = tempfile::NamedTempFile::new_in(dst)
                .map_err(|e| format!("{}: {e}", dst.display()))?
                .into_temp_path();
            fs::copy(&from, &staged)
                .map_err(|e| format!("{} -> {}: {e}", from.display(), to.display()))?;
            staged.persist(&to).map_err(|e| format!("{}: {e}", to.display()))?;
        }
    }
    Ok(())
}

/// Переносит поставляемые ресурсы из каталога установки в каталог данных (запасной путь).
fn stage_bundled_resources(executable_dir: &Path, data_dir: &Path) -> Result<(), String> {
    // tempfile's Windows persist passes both paths to Win32 as supplied.
    #[cfg(windows)]
    let data_dir = &extended_windows_path(data_dir)
        .map_err(|e| format!("{}: {e}", data_dir.display()))?;
    for rel in BUNDLED_RESOURCES {
        let src = executable_dir.join(rel);
        if !src.is_dir() {
            continue;
        }
        copy_tree_if_changed(&src, &data_dir.join(rel))?;
    }
    Ok(())
}

fn installed_layout(executable_dir: &Path) -> bool {
    executable_dir.join("frontend").join("dist").is_dir()
}

/// Пакет только для чтения: Linux (deb и AppImage) — exe в usr/bin, ресурсы бандла в usr/lib/<productName>;
/// macOS (.app) — exe в Contents/MacOS, ресурсы в Contents/Resources.
fn package_resources(executable_dir: &Path) -> Option<PathBuf> {
    let resources = if cfg!(target_os = "linux") {
        executable_dir.parent()?.join("lib").join(DATA_DIRECTORY_NAME)
    } else if cfg!(target_os = "macos") {
        executable_dir.parent()?.join("Resources")
    } else {
        return None;
    };
    installed_layout(&resources).then_some(resources)
}

/// Данные пакета: на Linux $XDG_DATA_HOME/art-studio, иначе ~/.local/share/art-studio; на macOS
/// ~/Library/Application Support/Art Studio.
fn package_data_directory() -> Result<PathBuf, String> {
    if !cfg!(target_os = "macos") {
        if let Some(root) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
            return Ok(PathBuf::from(root).join("art-studio"));
        }
    }
    let home = std::env::var_os("HOME").filter(|v| !v.is_empty()).map(PathBuf::from).ok_or_else(|| {
        "Neither XDG_DATA_HOME nor HOME is set: there is nowhere to keep the models.\n\nНе заданы ни XDG_DATA_HOME, ни HOME: моделям негде лежать.".to_string()
    })?;
    Ok(if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support").join(DATA_DIRECTORY_NAME)
    } else {
        home.join(".local").join("share").join("art-studio")
    })
}

pub fn resolve() -> Result<Layout, String> {
    let exe_dir = executable_directory();

    if let Ok(root) = std::env::var("ART_STUDIO_ROOT") {
        return Ok(Layout {
            server_root: PathBuf::from(root),
            state_root: exe_dir,
            redirect_temp: false,
            bundled_source: None,
        });
    }

    if installed_layout(&exe_dir) {
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
        let data = choose_data_directory(&exe_dir, is_portable(), local.as_deref())?;
        let bundled_source = (data != exe_dir).then_some(exe_dir);
        return Ok(Layout::installed(data, bundled_source));
    }

    if let Some(resources) = package_resources(&exe_dir) {
        let data = package_data_directory()?;
        if !directory_is_writable(&data) {
            return Err(format!("Cannot write to {}\n\nНельзя писать в {}", data.display(), data.display()));
        }
        return Ok(Layout::installed(data, Some(resources)));
    }

    // Dev: exe в …/desktop/src-tauri/target/<profile>/. Поднимаемся до каталога с crates/.
    let mut d = exe_dir.as_path();
    for _ in 0..6 {
        if d.join("crates").is_dir() && d.join("frontend").is_dir() {
            return Ok(Layout {
                server_root: d.to_path_buf(),
                state_root: exe_dir,
                redirect_temp: false,
                bundled_source: None,
            });
        }
        match d.parent() {
            Some(p) => d = p,
            None => break,
        }
    }
    Ok(Layout {
        server_root: exe_dir.clone(),
        state_root: exe_dir,
        redirect_temp: false,
        bundled_source: None,
    })
}

/// Вызывать ДО старта потоков и Tauri: set_var небезопасен при параллельном чтении окружения.
pub fn apply_environment(layout: &Layout) -> Result<(), String> {
    if layout.redirect_temp {
        let temp = layout.state_root.join("temp");
        fs::create_dir_all(&temp).map_err(|e| format!("{}: {e}", temp.display()))?;
        for var in ["TEMP", "TMP"] {
            std::env::set_var(var, &temp);
        }
    }
    if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
        std::env::set_var(
            "WEBVIEW2_USER_DATA_FOLDER",
            layout.state_root.join("webview-data"),
        );
    }
    Ok(())
}

/// Фатальная ошибка старта: окно Tauri ещё не создано, поэтому системный MessageBox.
#[cfg(windows)]
pub fn fatal(message: &str) -> ! {
    use std::os::windows::ffi::OsStrExt;
    extern "system" {
        fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, kind: u32) -> i32;
    }
    let wide = |s: &str| -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain(Some(0)).collect()
    };
    eprintln!("[ERROR] {message}");
    let text = wide(message);
    let caption = wide("Art Studio");
    unsafe {
        MessageBoxW(0, text.as_ptr(), caption.as_ptr(), 0x10);
    }
    std::process::exit(1);
}

#[cfg(not(windows))]
pub fn fatal(message: &str) -> ! {
    eprintln!("[ERROR] {message}");
    std::process::exit(1);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("art-layout-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn writable_directory_is_kept() {
        let exe = scratch("writable");
        fs::write(exe.join(".write-probe"), b"already here").unwrap();
        let chosen = choose_data_directory(&exe, false, None).unwrap();
        assert_eq!(chosen, exe);
        assert_eq!(fs::read(exe.join(".write-probe")).unwrap(), b"already here");
        assert_eq!(fs::read_dir(&exe).unwrap().count(), 1);
        let _ = fs::remove_dir_all(&exe);
    }

    #[test]
    fn unwritable_directory_falls_back_to_local_app_data() {
        let base = scratch("fallback");
        let blocker = base.join("blocker");
        fs::write(&blocker, b"file, not a directory").unwrap();
        let exe = blocker.join("app");
        let local = base.join("local");
        let chosen = choose_data_directory(&exe, false, Some(&local)).unwrap();
        assert_eq!(chosen, local.join(DATA_DIRECTORY_NAME));
        assert!(chosen.is_dir());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn portable_never_leaves_its_folder() {
        let base = scratch("portable");
        let blocker = base.join("blocker");
        fs::write(&blocker, b"x").unwrap();
        let exe = blocker.join("app");
        let local = base.join("local");
        assert!(choose_data_directory(&exe, true, Some(&local)).is_err());
        assert!(!local.exists());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn missing_local_app_data_is_an_error() {
        let base = scratch("nolocal");
        let blocker = base.join("blocker");
        fs::write(&blocker, b"x").unwrap();
        assert!(choose_data_directory(&blocker.join("app"), false, None).is_err());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn bundled_resources_are_copied_and_refreshed() {
        let base = scratch("stage");
        let exe = base.join("exe");
        let data = base.join("data");
        fs::create_dir_all(exe.join("models/engine")).unwrap();
        fs::create_dir_all(exe.join("frontend/dist")).unwrap();
        fs::write(exe.join("models/engine/VCRUNTIME140.dll"), b"one").unwrap();
        fs::write(exe.join("frontend/dist/index.html"), b"page").unwrap();

        stage_bundled_resources(&exe, &data).unwrap();
        assert_eq!(fs::read(data.join("models/engine/VCRUNTIME140.dll")).unwrap(), b"one");
        assert_eq!(fs::read(data.join("frontend/dist/index.html")).unwrap(), b"page");

        // downloaded file next to bundled ones survives
        fs::write(data.join("models/engine/engine.dll"), b"downloaded").unwrap();
        fs::write(exe.join("models/engine/VCRUNTIME140.dll"), b"second").unwrap();
        let index = exe.join("frontend/dist/index.html");
        fs::write(&index, b"next").unwrap();
        fs::File::options().write(true).open(index).unwrap()
            .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000)).unwrap();
        stage_bundled_resources(&exe, &data).unwrap();
        assert_eq!(fs::read(data.join("frontend/dist/index.html")).unwrap(), b"next");
        assert_eq!(fs::read(data.join("models/engine/VCRUNTIME140.dll")).unwrap(), b"second");
        assert_eq!(fs::read(data.join("models/engine/engine.dll")).unwrap(), b"downloaded");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn only_the_service_owner_publishes_bundled_resources_before_bootstrap() {
        use art_server::service::{claim_port, Claim, Running};
        use std::time::Duration;

        let base = tempfile::tempdir().unwrap();
        let data = base.path().join("data");
        let current = base.path().join("current");
        let older = base.path().join("older");
        let frontend = "frontend/dist";
        let index = data.join(frontend).join("index.html");
        for (root, contents) in [(&data, b"prev"), (&current, b"next"), (&older, b"old!")] {
            fs::create_dir_all(root.join(frontend)).unwrap();
            fs::write(root.join(frontend).join("index.html"), contents).unwrap();
        }
        let unchanged = data.join(frontend).join("unchanged.js");
        fs::write(current.join(frontend).join("unchanged.js"), b"same").unwrap();
        fs::write(&unchanged, b"same").unwrap();
        fs::File::options()
            .write(true)
            .open(&unchanged)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH + Duration::from_secs(1_000_000_000))
            .unwrap();
        let unchanged_mtime = fs::metadata(&unchanged).unwrap().modified().unwrap();

        let owner = Layout::installed(data.clone(), Some(current));
        assert_eq!(fs::read(&index).unwrap(), b"prev");
        let Claim::Bound(listener) = claim_port(0, Duration::ZERO).unwrap() else {
            panic!("fixture could not claim an ephemeral port");
        };
        let port = listener.local_addr().unwrap().port();
        let mut owner_listener = None;
        crate::with_service_claim(&owner, port, Claim::Bound(listener), |listener| {
            assert_eq!(fs::read(&index).unwrap(), b"next");
            owner_listener = Some(listener);
            Ok(())
        })
        .unwrap();
        assert!(owner_listener.is_some());
        assert_eq!(fs::metadata(&unchanged).unwrap().modified().unwrap(), unchanged_mtime);

        let secondary = Layout::installed(data.clone(), Some(older));
        let existing = Claim::AlreadyRunning(Running {
            version: "fixture".into(),
            service_executable: "fixture".into(),
            repo_root: data.display().to_string(),
            port: Some(port),
        });
        crate::with_service_claim(&secondary, port, existing, |_| {
            panic!("secondary started a service");
        })
        .unwrap();
        assert_eq!(fs::read(index).unwrap(), b"next");
    }

    #[cfg(windows)]
    #[test]
    fn windows_staging_paths_are_extended_without_opening_the_share() {
        let unc = Path::new(r"\\nonexistent.invalid\share\restricted\..\data");
        let extended_unc = Path::new(r"\\?\UNC\nonexistent.invalid\share\data");
        assert_eq!(extended_windows_path(unc).unwrap().as_os_str(), extended_unc.as_os_str());
        assert_eq!(extended_windows_path(extended_unc).unwrap().as_os_str(), extended_unc.as_os_str());

        let disk = Path::new(r"C:\not-created\..\data");
        assert_eq!(extended_windows_path(disk).unwrap().as_os_str(), r"\\?\C:\data");
    }

    #[cfg(windows)]
    #[test]
    fn bundled_resources_persist_at_windows_long_paths() {
        use std::os::windows::ffi::OsStrExt;
        use std::path::{Component, Prefix};

        let base = tempfile::tempdir().unwrap();
        let exe = base.path().join("exe");
        let data = base.path().join("data");
        let nested = Path::new("frontend/dist").join("a".repeat(130)).join("b".repeat(130));
        let source = exe.join(&nested).join("index.html");
        let destination = data.join(&nested).join("index.html");
        assert!(destination.as_os_str().encode_wide().count() > 260);
        fs::create_dir_all(source.parent().unwrap()).unwrap();
        fs::write(&source, b"before").unwrap();
        stage_bundled_resources(&exe, &data).unwrap();
        assert_eq!(fs::read(&destination).unwrap(), b"before");

        let canonical_data = fs::canonicalize(&data).unwrap();
        assert!(matches!(
            canonical_data.components().next(),
            Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::VerbatimDisk(_) | Prefix::VerbatimUNC(..))
        ));
        fs::write(&source, b"update").unwrap();
        stage_bundled_resources(&exe, &canonical_data).unwrap();
        assert_eq!(fs::read(&destination).unwrap(), b"update");
    }

    #[cfg(windows)]
    #[test]
    fn staging_replaces_a_write_only_file_of_different_length() {
        use std::ffi::c_void;
        use std::io::Write;
        use std::os::windows::ffi::OsStrExt;
        use std::os::windows::io::{FromRawHandle, RawHandle};

        #[repr(C)]
        struct SecurityAttributes {
            length: u32,
            descriptor: *mut c_void,
            inherit_handle: i32,
        }

        #[link(name = "advapi32")]
        extern "system" {
            fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
                string_descriptor: *const u16,
                revision: u32,
                descriptor: *mut *mut c_void,
                descriptor_size: *mut u32,
            ) -> i32;
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn CreateFileW(
                path: *const u16,
                access: u32,
                share_mode: u32,
                security: *const SecurityAttributes,
                disposition: u32,
                flags: u32,
                template: RawHandle,
            ) -> RawHandle;
            fn LocalFree(memory: *mut c_void) -> *mut c_void;
        }

        let base = tempfile::tempdir().unwrap();
        let exe = base.path().join("exe");
        let data = base.path().join("data");
        let relative = "frontend/dist/index.html";
        let source = exe.join(relative);
        let destination = data.join(relative);
        for path in [&source, &destination] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
        }
        fs::write(&source, b"updated").unwrap();

        // Deny FILE_READ_DATA while allowing writes, attribute queries, and deletion.
        let acl: Vec<u16> = "D:(D;;0x00000001;;;WD)(A;;0x00130196;;;WD)"
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let path: Vec<u16> = extended_windows_path(&destination)
            .unwrap()
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        let mut descriptor = std::ptr::null_mut();
        let converted = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                acl.as_ptr(),
                1,
                &mut descriptor,
                std::ptr::null_mut(),
            )
        };
        assert_ne!(converted, 0, "{}", io::Error::last_os_error());
        let security = SecurityAttributes {
            length: std::mem::size_of::<SecurityAttributes>() as u32,
            descriptor,
            inherit_handle: 0,
        };
        const GENERIC_WRITE: u32 = 0x4000_0000;
        const CREATE_NEW: u32 = 1;
        const FILE_ATTRIBUTE_NORMAL: u32 = 0x80;
        let handle = unsafe {
            CreateFileW(
                path.as_ptr(),
                GENERIC_WRITE,
                0,
                &security,
                CREATE_NEW,
                FILE_ATTRIBUTE_NORMAL,
                std::ptr::null_mut(),
            )
        };
        let error = io::Error::last_os_error();
        unsafe { LocalFree(descriptor) };
        assert_ne!(handle as isize, -1, "{error}");
        let mut stale = unsafe { fs::File::from_raw_handle(handle) };
        stale.write_all(b"old").unwrap();
        drop(stale);
        assert_eq!(fs::File::open(&destination).unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(fs::metadata(&destination).unwrap().len(), 3);

        stage_bundled_resources(&exe, &data).unwrap();
        assert_eq!(fs::read(destination).unwrap(), b"updated");
    }
}
