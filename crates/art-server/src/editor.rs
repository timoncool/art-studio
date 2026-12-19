//! The full-screen miniPaint editor (4.16.0, MIT) as a downloadable component: its files are pinned to one
//! upstream commit, installed under the data folder on demand (from a local cache first, then the network) with
//! size and SHA-256 checked, and served to its iframe from there.

mod catalogue;
pub(crate) use catalogue::Release;

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use sha2::{Digest, Sha256};

pub(crate) const VERSION: &str = "4.16.0";
const COMMIT: &str = "586e07065b06894077c3474466dc7f46a28af6c6";

#[derive(Debug, Clone, Copy)]
pub(crate) struct Pin {
    pub(crate) path: &'static str,
    pub(crate) bytes: u64,
    pub(crate) sha256: &'static str,
}

pub(crate) const PINS: &[Pin] = &[
    Pin { path: "index.html", bytes: 4786, sha256: "d0b8c1469c2ae3002f6ee2c7a087cdb766ce10c68997f90a1fab457a78366484" },
    Pin { path: "MIT-LICENSE.txt", bytes: 1074, sha256: "92a21f763974d0a691f7738ed8aae674b74ef077ff6341844ad7fadf36999be8" },
    Pin { path: "dist/bundle.js", bytes: 1395233, sha256: "41ab745b05a3d7f31b9e7722d6845ab7b285bc10b66b71cd38b168738f8bfe0f" },
    Pin { path: "dist/543.bundle.js", bytes: 6275, sha256: "ce4b15472e7f3eeb95caef4e9331f7977d0fce288b3dd183a4ead16c5c03f850" },
    Pin { path: "dist/826.bundle.js", bytes: 2916, sha256: "2909219967c32d8d95d3456aa6ca1f414650ef9c92902d22606ca85c23c824fe" },
    Pin { path: "dist/932.bundle.js", bytes: 25188, sha256: "7d930d3aa11d1fdb93cdb899b8c4ec9c0b38eeef80839ef86aded1f74cc0eee8" },
    Pin { path: "dist/4d9c0a1afef994fa383f.wasm", bytes: 3485872, sha256: "d9f2a95164362af48558d176e619becfd49dd97b50b86c679b47100860522b3d" },
    Pin { path: "dist/bundle.js.LICENSE.txt", bytes: 1415, sha256: "6e13924a735d481c2c5ff8e775c246bb7f43d1d13885663e2046d03f347848f7" },
    Pin { path: "dist/932.bundle.js.LICENSE.txt", bytes: 163, sha256: "8c9946dfc859a2bfb26cc541125631cd96e7110fa20a702eb19275c9d1658805" },
    Pin { path: "images/favicon.png", bytes: 4557, sha256: "10f9d4453abcd61027ff3b1887095a51cc07c5be6497b21851c49c73675191c8" },
    Pin { path: "images/favicon.svg", bytes: 1054, sha256: "03d703d539e877fc7a6aa99923ee9305a3368e42bbd874d13ff2c9cebde8166b" },
    Pin { path: "images/logo.png", bytes: 17697, sha256: "cb917a9b862f56411a4ef64bb43167fec466c089444e7f99be6a14bdd770c38d" },
    Pin { path: "images/logo.svg", bytes: 19644, sha256: "a48c2f64509f70b291063a35323eb5bf260147111a28554a3a769c472ce62548" },
    Pin { path: "images/icons/animation.svg", bytes: 1030, sha256: "9ef703d870f240423e90c7ad7a23b8c55dba6b922e9d1b8304584032b28e114c" },
    Pin { path: "images/icons/arrow-down.svg", bytes: 258, sha256: "e69175b7efdbb79915f5a439be6d892b4d42079d609eced9e4478eaee5211174" },
    Pin { path: "images/icons/blur.svg", bytes: 1522, sha256: "7435c5c961c4b6f215ac689ec36ae19dc483fd85b669620ff76d0a738c525bf2" },
    Pin { path: "images/icons/bold.svg", bytes: 491, sha256: "e6d842750cb6850c2ee27e1b5d038cb6ca96102428f4091b93e4c5549e0d3f52" },
    Pin { path: "images/icons/brush.svg", bytes: 2156, sha256: "80be86dbd356a60b4fb1e0a4203230f76d4a23a649ab75423841cbf06711af85" },
    Pin { path: "images/icons/bulge_pinch.svg", bytes: 778, sha256: "448028b946b4337bae70b79151b8d658a581e1996f91d5e3947c8a6a126840c0" },
    Pin { path: "images/icons/clone.svg", bytes: 1752, sha256: "4fa943415cd3bd8102c4ba200c2215da1f93098c3b8c0d360c79e6795ced8f90" },
    Pin { path: "images/icons/crop.svg", bytes: 1183, sha256: "d590d30e69af69917db85acf309c886f3c320106f3a6f4c4f61b10060e906d09" },
    Pin { path: "images/icons/delete.svg", bytes: 719, sha256: "0079b35b9bef597506571c382f20bbfabffebe95fa4151cb3e743fdd5cc1a956" },
    Pin { path: "images/icons/desaturate.svg", bytes: 3833, sha256: "b4081d88176ad44ff5ed5d92bb2a0dec7b4df4787e633449ea104e113c08ab24" },
    Pin { path: "images/icons/erase.svg", bytes: 1055, sha256: "ad5fb3322dcaa69b56496a5a3952b59594b699fbefad0f0983c546c714fb037c" },
    Pin { path: "images/icons/external.png", bytes: 122, sha256: "963dfbe509bdc120d63cedf360444dbdf21bc07a893140054463707e207f98f7" },
    Pin { path: "images/icons/fill.svg", bytes: 1518, sha256: "caf7ac4dd9c08f73f86c120d516bbba4442f20d089f66efe2e4f942ddeeaa8ae" },
    Pin { path: "images/icons/gradient.png", bytes: 265, sha256: "46970c34d16330c00d331530ad80e70d08437e0562e30f500ed07f3461a7afd4" },
    Pin { path: "images/icons/grid.png", bytes: 84, sha256: "bc894cbcd7ed2e435ef168dd287df31ae5073bcdd3179434dc4e6752fb6f373c" },
    Pin { path: "images/icons/italic.svg", bytes: 393, sha256: "505bdebb21f7097ff886eb151fb1426075aa109af11cb86a7b8f6338c6005f12" },
    Pin { path: "images/icons/magic_erase.svg", bytes: 913, sha256: "9bb85309f841b38a2a040a903a367e0279206f26399b5a2eea69c32abb6ea941" },
    Pin { path: "images/icons/media.svg", bytes: 1755, sha256: "175151e56dfd63c0b11cd8d7a9b29463ffca516e42788c4cef1acc5e75fe0c4b" },
    Pin { path: "images/icons/menu.svg", bytes: 797, sha256: "4c9a372f42bc77b8ba5f007d55002017f9641e5cf323df7c81fb0b5fdfe5a5bd" },
    Pin { path: "images/icons/pencil.svg", bytes: 767, sha256: "180a839e176f59de4d87961334f8cf6b6f70fba4c2df66cbfa179ff3c88aee0b" },
    Pin { path: "images/icons/pick_color.svg", bytes: 1887, sha256: "26580a28d09ddee0ed1642f7b578e60777e20fd8cf762600888682282503a1cf" },
    Pin { path: "images/icons/refresh.svg", bytes: 1008, sha256: "697845a5f6bd1bda06b66f1906bc409f431a44c7a163e9e3cd6694bb4298bb75" },
    Pin { path: "images/icons/remove.svg", bytes: 516, sha256: "b8723a4d35569d7ff055715620d8f7628cfc13a07f2550229347a91c92a9fc5d" },
    Pin { path: "images/icons/select.svg", bytes: 1172, sha256: "551f596f569c134ab1c0376cd83d89213e9ef0d3f677341f1edb155770b48f46" },
    Pin { path: "images/icons/selection.svg", bytes: 1689, sha256: "f50291ea0c98a4f7a33e64ea729dd17f48105580ef580c7d6e17336482ffd0ec" },
    Pin { path: "images/icons/shape.svg", bytes: 514, sha256: "ca9057d834e41d5564e220e3c7c07df2d7d263bf5c08852864d0755715af43e6" },
    Pin { path: "images/icons/sharpen.svg", bytes: 867, sha256: "4dc5a230f0a2b06b4a833fcc0206b6552afc639fbdd4af879566816444be4427" },
    Pin { path: "images/icons/strikethrough.svg", bytes: 608, sha256: "75731bcf33d80ba1a00509127661318252d14922d7fb30b0c350016bbde8d7af" },
    Pin { path: "images/icons/text.svg", bytes: 1069, sha256: "73022c1f554995703d9cb488919b60cb0d300e8bc3ef030f5b796853fe71b5e4" },
    Pin { path: "images/icons/underline.svg", bytes: 408, sha256: "01a38ae52c1d02a893b5cc8b2643812b3e36cbe426e5adfc6ddbd59dcd402e06" },
    Pin { path: "images/icons/undo.svg", bytes: 330, sha256: "883295c6cbb809a184620d7bee1fe175609f07194ba1fb8c23f951ca5d3f94e9" },
    Pin { path: "images/icons/view.svg", bytes: 1092, sha256: "a22269e7dbe5f3796e88d1003486199519d9078fad86196f26cbdbe84184a5b2" },
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Status {
    pub(crate) installed: bool,
    pub(crate) version: String,
    pub(crate) bytes: u64,
    pub(crate) missing: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) update: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Installed {
    pub(crate) installed: bool,
    pub(crate) version: String,
    pub(crate) bytes: u64,
    pub(crate) path: String,
    pub(crate) downloaded: usize,
    pub(crate) cached: usize,
    pub(crate) kept: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct EditorError {
    pub(crate) code: &'static str,
    pub(crate) detail: String,
}

impl EditorError {
    pub(crate) fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self { code, detail: detail.into() }
    }
}

pub(crate) struct InstalledFile {
    pub(crate) path: PathBuf,
    pub(crate) mime: &'static str,
}

/// Where the installed editor lives for `root`: `<root>/data/components/editor/minipaint/<version>/`.
#[cfg(test)]
pub(crate) fn dir(root: &Path) -> PathBuf {
    install_dir(root, VERSION)
}

fn install_dir(root: &Path, version: &str) -> PathBuf {
    root.join("data").join("components").join("editor").join("minipaint").join(version)
}

fn join_rel(base: &Path, rel: &str) -> PathBuf {
    let mut path = base.to_path_buf();
    for part in rel.split('/') {
        path.push(part);
    }
    path
}

fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        out.push(DIGITS[(byte >> 4) as usize] as char);
        out.push(DIGITS[(byte & 0x0f) as usize] as char);
    }
    out
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut digest = Sha256::new();
    digest.update(bytes);
    hex(&digest.finalize())
}

fn present_with_size(path: &Path, pin: &Pin) -> bool {
    std::fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() == pin.bytes)
}

fn valid_file(path: &Path, pin: &Pin) -> bool {
    present_with_size(path, pin)
        && crate::setup::sha256_file(path, &|| false).ok().flatten().is_some_and(|sha| sha == pin.sha256)
}

/// The folders searched for the editor's files before the network: the app's resources, the data cache, a
/// window build that still carries the vendored copy, and resources next to the running executable.
fn cache_roots(root: &Path, version: &str) -> Vec<PathBuf> {
    let mut roots = vec![
        root.join("resources").join("editor").join("minipaint").join(version),
        root.join("resources").join("editor").join(version),
        root.join("resources").join("editor"),
        root.join("data").join("editor-cache").join("minipaint").join(version),
        root.join("data").join("editor-cache").join(version),
        root.join("frontend").join("public").join("minipaint"),
        root.join("frontend").join("dist").join("minipaint"),
    ];
    if let Some(exe_dir) = std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf)) {
        roots.push(exe_dir.join("resources").join("editor").join("minipaint").join(version));
        roots.push(exe_dir.join("resources").join("editor").join(version));
        roots.push(exe_dir.join("resources").join("editor"));
    }
    roots
}

fn status_in(target: &Path, version: &str, pins: &[Pin]) -> Status {
    let mut missing = Vec::new();
    let mut bytes = 0u64;
    for pin in pins {
        if present_with_size(&join_rel(target, pin.path), pin) {
            bytes += pin.bytes;
        } else {
            missing.push(pin.path.to_string());
        }
    }
    Status { installed: missing.is_empty(), version: version.to_string(), bytes, missing, update: None }
}

/// GET /editor/status: whether every pinned file is installed (by exact size), the bytes present and the
/// relative paths that are still missing.
pub(crate) fn status(root: &Path) -> Status {
    catalogue::available(root, crate::families::doc().minipaint.as_ref()).0
}

fn find_cached(roots: &[PathBuf], pin: &Pin) -> Option<Vec<u8>> {
    for root in roots {
        let candidate = join_rel(root, pin.path);
        if !present_with_size(&candidate, pin) {
            continue;
        }
        let Ok(body) = std::fs::read(&candidate) else { continue };
        if body.len() as u64 == pin.bytes && sha256_hex(&body) == pin.sha256 {
            return Some(body);
        }
    }
    None
}

fn write_editor_file(dest: &Path, body: &[u8], rel: &str) -> Result<(), EditorError> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|error| {
            EditorError::new("io", t!("editor-write-failed", path = rel.to_string(), detail = format!("{}: {error}", parent.display())))
        })?;
    }
    crate::platform::fs::write_atomic(dest, body)
        .map_err(|error| EditorError::new("io", t!("editor-write-failed", path = rel.to_string(), detail = error)))
}

fn download(commit: &str, pin: &Pin) -> Result<Vec<u8>, EditorError> {
    let url = format!("https://raw.githubusercontent.com/viliusle/miniPaint/{commit}/{}", pin.path);
    let failed = |detail: String| EditorError::new("download_failed", t!("editor-download-failed", url = url.clone(), detail = detail));
    let agent = crate::setup::dl_agent().map_err(|error| failed(error.detail))?;
    let response = agent.get(&url).call().map_err(|error| failed(error.to_string()))?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(failed(format!("HTTP {status}")));
    }
    let mut body = Vec::with_capacity(pin.bytes as usize);
    response
        .into_body()
        .into_reader()
        .take(pin.bytes.saturating_add(1))
        .read_to_end(&mut body)
        .map_err(|error| failed(error.to_string()))?;
    Ok(body)
}

/// POST /editor/install: writes every pinned file that is not already installed and valid (by size and
/// SHA-256), taking it from `cache_roots` when a valid copy is there and otherwise from the network unless
/// `offline` is on. Idempotent: a second call keeps the files already there and downloads nothing.
pub(crate) fn install(root: &Path, offline: bool) -> Result<Installed, EditorError> {
    static SERIAL: Mutex<()> = Mutex::new(());
    let _serial = SERIAL.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let pack = catalogue::package(crate::families::doc().minipaint.as_ref());
    let mut cache = cache_roots(root, pack.version);
    if pack.version != VERSION {
        cache.push(install_dir(root, VERSION));
    }
    install_with(root, pack.version, &pack.pins, &cache, offline, &|pin| download(pack.commit, pin))
}

fn install_with(
    root: &Path,
    version: &str,
    pins: &[Pin],
    cache_roots: &[PathBuf],
    offline: bool,
    fetch: &dyn Fn(&Pin) -> Result<Vec<u8>, EditorError>,
) -> Result<Installed, EditorError> {
    let target = install_dir(root, version);
    let (mut downloaded, mut cached, mut kept, mut bytes) = (0usize, 0usize, 0usize, 0u64);
    for pin in pins {
        let dest = join_rel(&target, pin.path);
        if valid_file(&dest, pin) {
            kept += 1;
            bytes += pin.bytes;
            continue;
        }
        if let Some(body) = find_cached(cache_roots, pin) {
            write_editor_file(&dest, &body, pin.path)?;
            cached += 1;
            bytes += pin.bytes;
            continue;
        }
        if offline {
            return Err(EditorError::new("offline", t!("editor-offline")));
        }
        let body = fetch(pin)?;
        let actual_sha = sha256_hex(&body);
        if body.len() as u64 != pin.bytes || actual_sha != pin.sha256 {
            return Err(EditorError::new(
                "checksum_mismatch",
                t!(
                    "editor-checksum-mismatch",
                    path = pin.path.to_string(),
                    detail = format!(
                        "got {} bytes and SHA-256 {actual_sha}, expected {} bytes and SHA-256 {}",
                        body.len(),
                        pin.bytes,
                        pin.sha256
                    )
                ),
            ));
        }
        write_editor_file(&dest, &body, pin.path)?;
        downloaded += 1;
        bytes += pin.bytes;
    }
    Ok(Installed {
        installed: true,
        version: version.to_string(),
        bytes,
        path: target.display().to_string(),
        downloaded,
        cached,
        kept,
    })
}

/// One path relative to the editor folder: no parent or current segments, no separators other than `/`, no
/// drive or control characters, and no name Windows would trim or alias.
fn safe_rel(requested: &str) -> Option<PathBuf> {
    if requested.is_empty() || requested.contains('\\') || requested.contains(':') || requested.contains('\0') {
        return None;
    }
    let mut out = PathBuf::new();
    for part in requested.split('/') {
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.starts_with('.')
            || part.ends_with('.')
            || part.ends_with(' ')
            || part.chars().any(char::is_control)
        {
            return None;
        }
        out.push(part);
    }
    Some(out)
}

/// The content type of an editor file, by its extension.
pub(crate) fn mime_of(path: &Path) -> &'static str {
    let extension = path.extension().and_then(|value| value.to_str()).map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("json") => "application/json",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// The installed file behind a request path: refused with `not_installed` until the editor is complete, with
/// `path_invalid` for traversal or another name outside the editor folder, and with `file_missing` for a file
/// that is not there.
pub(crate) fn installed_file(root: &Path, requested: &str) -> Result<InstalledFile, EditorError> {
    // Relative links must keep using the same version for the lifetime of the iframe.
    let release = crate::families::doc().minipaint.as_ref();
    let (pack, requested) = match requested.split_once('/') {
        Some((folder, rest)) if folder.starts_with('@') => {
            let version = &folder[1..];
            let pack = catalogue::package(if version == VERSION { None } else { release });
            if version != pack.version {
                return Err(EditorError::new("not_installed", t!("editor-not-installed")));
            }
            (pack, rest)
        }
        _ => (catalogue::available(root, release).1, requested),
    };
    let target = install_dir(root, pack.version);
    if !status_in(&target, pack.version, &pack.pins).installed {
        return Err(EditorError::new("not_installed", t!("editor-not-installed")));
    }
    let rel = safe_rel(requested).ok_or_else(|| EditorError::new("path_invalid", t!("editor-path-invalid", path = requested.to_string())))?;
    let pin = pack.pins.iter().find(|pin| pin.path == requested)
        .ok_or_else(|| EditorError::new("file_missing", t!("editor-file-missing", path = requested.to_string())))?;
    let root_canon = target.canonicalize().map_err(|_| EditorError::new("not_installed", t!("editor-not-installed")))?;
    let candidate = target.join(rel);
    let canonical = candidate.canonicalize().map_err(|_| EditorError::new("file_missing", t!("editor-file-missing", path = requested.to_string())))?;
    if !canonical.starts_with(&root_canon) || !canonical.is_file() {
        return Err(EditorError::new("path_invalid", t!("editor-path-invalid", path = requested.to_string())));
    }
    if pack.version != VERSION && !valid_file(&canonical, pin) {
        return Err(EditorError::new("not_installed", t!("editor-not-installed")));
    }
    let mime = mime_of(&canonical);
    Ok(InstalledFile { path: canonical, mime })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const INDEX: Pin = Pin {
        path: "index.html",
        bytes: 15,
        sha256: "439bd67a54736a501fd6957b973d77cb2947dd9775a68206cef0a9ff3f56abc7",
    };
    const ICON: Pin = Pin {
        path: "images/icons/a.svg",
        bytes: 12,
        sha256: "0aafb3298f8f5afd708a79e660945ac69ca189c582c653f86de6f88042a3d67c",
    };

    #[test]
    fn status_reports_missing_files_and_bytes_before_and_after_install() {
        let root = tempfile::tempdir().unwrap();
        let cache = root.path().join("cache");
        std::fs::create_dir_all(cache.join("images/icons")).unwrap();
        std::fs::write(cache.join("index.html"), b"<h1>editor</h1>").unwrap();
        let pins = [INDEX, ICON];
        let before = status_in(&install_dir(root.path(), "4.16.0"), "4.16.0", &pins);
        assert!(!before.installed);
        assert_eq!(before.bytes, 0);
        assert_eq!(before.missing, vec!["index.html".to_string(), "images/icons/a.svg".to_string()]);
        assert_eq!(before.version, "4.16.0");

        let fetched = AtomicUsize::new(0);
        let fetch = |pin: &Pin| -> Result<Vec<u8>, EditorError> {
            fetched.fetch_add(1, Ordering::SeqCst);
            assert_eq!(pin.path, "images/icons/a.svg");
            Ok(b"<svg>a</svg>".to_vec())
        };
        let installed = install_with(root.path(), "4.16.0", &pins, &[cache], false, &fetch).unwrap();
        assert!(installed.installed);
        assert_eq!((installed.downloaded, installed.cached, installed.kept), (1, 1, 0));
        assert_eq!(installed.bytes, 27);
        assert_eq!(installed.path, install_dir(root.path(), "4.16.0").display().to_string());
        assert_eq!(fetched.load(Ordering::SeqCst), 1);
        assert_eq!(std::fs::read(install_dir(root.path(), "4.16.0").join("images/icons/a.svg")).unwrap(), b"<svg>a</svg>");
        assert_eq!(std::fs::read(install_dir(root.path(), "4.16.0").join("index.html")).unwrap(), b"<h1>editor</h1>");

        let after = status_in(&install_dir(root.path(), "4.16.0"), "4.16.0", &pins);
        assert!(after.installed);
        assert_eq!(after.bytes, 27);
        assert!(after.missing.is_empty());

        let again = install_with(root.path(), "4.16.0", &pins, &[], false, &|_pin: &Pin| -> Result<Vec<u8>, EditorError> {
            panic!("an installed file is kept without a fetch")
        })
        .unwrap();
        assert_eq!((again.downloaded, again.cached, again.kept), (0, 0, 2));
        assert_eq!(fetched.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_file_of_the_wrong_size_or_hash_is_refused_without_leaving_it_installed() {
        let root = tempfile::tempdir().unwrap();
        let wrong = |_pin: &Pin| -> Result<Vec<u8>, EditorError> { Ok(b"wrong".to_vec()) };
        let error = install_with(root.path(), "4.16.0", &[INDEX], &[], false, &wrong).unwrap_err();
        assert_eq!(error.code, "checksum_mismatch");
        assert!(error.detail.contains("index.html"));
        assert!(!install_dir(root.path(), "4.16.0").join("index.html").exists());
        assert!(!status_in(&install_dir(root.path(), "4.16.0"), "4.16.0", &[INDEX]).installed);
    }

    #[test]
    fn offline_mode_refuses_when_no_cache_has_the_files() {
        let root = tempfile::tempdir().unwrap();
        let error = install_with(root.path(), "4.16.0", &[INDEX], &[], true, &|_pin: &Pin| -> Result<Vec<u8>, EditorError> {
            panic!("offline mode must not fetch")
        })
        .unwrap_err();
        assert_eq!(error.code, "offline");
        assert!(!error.detail.is_empty());
        assert!(!install_dir(root.path(), "4.16.0").join("index.html").exists());
    }

    #[test]
    fn a_network_failure_keeps_its_code_and_detail() {
        let root = tempfile::tempdir().unwrap();
        let error = install_with(root.path(), "4.16.0", &[INDEX], &[], false, &|_pin: &Pin| {
            Err(EditorError::new("download_failed", "no route to host"))
        })
        .unwrap_err();
        assert_eq!((error.code, error.detail.as_str()), ("download_failed", "no route to host"));
    }

    #[test]
    fn only_plain_relative_paths_inside_the_editor_are_served() {
        assert_eq!(safe_rel("index.html"), Some(PathBuf::from("index.html")));
        assert_eq!(safe_rel("images/icons/a.svg"), Some(PathBuf::from("images/icons/a.svg")));
        for bad in ["", "../out.log", "a/../../out.log", "a//b", "a/./b", "a\\b", "C:/windows/win.ini", "a/..", "a/b.", "a/b ", ".hidden", "a/\0b"] {
            assert_eq!(safe_rel(bad), None, "{bad:?}");
        }
        assert_eq!(mime_of(Path::new("index.html")), "text/html; charset=utf-8");
        assert_eq!(mime_of(Path::new("dist/bundle.js")), "text/javascript; charset=utf-8");
        assert_eq!(mime_of(Path::new("x.wasm")), "application/wasm");
        assert_eq!(mime_of(Path::new("x.css")), "text/css; charset=utf-8");
        assert_eq!(mime_of(Path::new("images/logo.svg")), "image/svg+xml");
        assert_eq!(mime_of(Path::new("images/favicon.png")), "image/png");
        assert_eq!(mime_of(Path::new("MIT-LICENSE.txt")), "text/plain; charset=utf-8");
    }

    #[test]
    fn the_file_lookup_refuses_traversal_and_missing_files() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(installed_file(root.path(), "index.html").err().unwrap().code, "not_installed");
        let target = dir(root.path());
        for pin in PINS {
            let path = join_rel(&target, pin.path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::File::create(&path).unwrap().set_len(pin.bytes).unwrap();
        }
        assert_eq!(installed_file(root.path(), "index.html").unwrap().mime, "text/html; charset=utf-8");
        assert_eq!(installed_file(root.path(), &format!("@{VERSION}/index.html")).unwrap().mime, "text/html; charset=utf-8");
        assert_eq!(installed_file(root.path(), "@9.9.9/index.html").err().unwrap().code, "not_installed");
        assert_eq!(installed_file(root.path(), "../out.log").err().unwrap().code, "path_invalid");
        assert_eq!(installed_file(root.path(), "not-there.txt").err().unwrap().code, "file_missing");
    }
}
