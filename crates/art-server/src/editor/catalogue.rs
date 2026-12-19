//! The optional editor release is part of the authenticated families document. It cannot redirect
//! downloads to another host or place executable content into the models or application folders.
use super::{install_dir, status_in, valid_file, Pin, Status, COMMIT, PINS, VERSION};
use serde::{Deserialize, Serialize};
use std::{borrow::Cow, collections::HashSet, path::Path};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Release {
    version: String,
    commit: String,
    files: Vec<Asset>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Asset {
    path: String,
    bytes: u64,
    sha256: String,
}

fn digest(s: &str, size: usize) -> bool {
    s.len() == size && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn version(s: &str) -> Option<[u32; 3]> {
    let mut parts = s.split('.');
    let mut result = [0; 3];
    for part in &mut result {
        let digits = parts.next()?;
        *part = digits.parse().ok()?;
        if part.to_string() != digits {
            return None;
        }
    }
    parts.next().is_none().then_some(result)
}

fn allowed(path: &str) -> bool {
    if matches!(path, "index.html" | "MIT-LICENSE.txt") {
        return true;
    }
    let Some((folder, ext)) = path.rsplit_once('.') else { return false };
    if !(folder.starts_with("images/") && matches!(ext, "jpg" | "jpeg" | "svg" | "png" | "gif" | "webp")
        || folder.starts_with("dist/") && matches!(ext, "js" | "wasm" | "css" | "txt" | "json"))
    {
        return false;
    }
    path.len() <= 140 && path.split('/').all(|part| {
        let stem = part.split('.').next().unwrap_or_default().to_ascii_uppercase();
        !stem.is_empty() && !part.ends_with('.') && !matches!(stem.as_str(), "AUX" | "CON" | "NUL" | "PRN")
            && !(stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.as_bytes()[3].is_ascii_digit())
            && part.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    })
}

impl Release {
    pub(crate) fn validate(&self) -> Result<(), &'static str> {
        if version(&self.version).is_none() || !digest(&self.commit, 40) || self.files.len() > 512 {
            return Err("invalid version, revision or file count");
        }
        let mut names = HashSet::new();
        for asset in &self.files {
            if !allowed(&asset.path) || !names.insert(asset.path.to_ascii_lowercase())
                || !(1..=64 * 1024 * 1024).contains(&asset.bytes) || !digest(&asset.sha256, 64)
            {
                return Err("invalid editor file");
            }
        }
        for required in ["index.html", "dist/bundle.js", "MIT-LICENSE.txt"] {
            if !self.files.iter().any(|asset| asset.path == required) {
                return Err("incomplete editor release");
            }
        }
        Ok(())
    }
}

pub(super) struct Package {
    pub(super) version: &'static str,
    pub(super) commit: &'static str,
    pub(super) pins: Cow<'static, [Pin]>,
}

pub(super) fn package(release: Option<&'static Release>) -> Package {
    if let Some(release) = release.filter(|r| version(&r.version) > version(VERSION)) {
        let pins = release.files.iter().map(|f| Pin {
            path: f.path.as_str(), bytes: f.bytes, sha256: f.sha256.as_str(),
        }).collect();
        return Package { version: &release.version, commit: &release.commit, pins: Cow::Owned(pins) };
    }
    Package { version: VERSION, commit: COMMIT, pins: Cow::Borrowed(PINS) }
}

pub(super) fn available(root: &Path, release: Option<&'static Release>) -> (Status, Package) {
    let pack = package(release);
    let target = install_dir(root, pack.version);
    let mut status = status_in(&target, pack.version, &pack.pins);
    if pack.version != VERSION {
        if status.installed {
            for pin in pack.pins.iter() {
                if !valid_file(&target.join(pin.path), pin) {
                    status.installed = false;
                    status.bytes -= pin.bytes;
                    status.missing.push(pin.path.to_string());
                }
            }
        }
        if !status.installed {
            let mut embedded = status_in(&install_dir(root, VERSION), VERSION, PINS);
            if embedded.installed {
                embedded.update = Some(pack.version.to_owned());
                return (embedded, package(None));
            }
        }
    }
    (status, pack)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::editor::{install_with, sha256_hex};

    fn release() -> Release {
        Release {
            version: "4.20.0".into(),
            commit: "c".repeat(40),
            files: ["index.html", "dist/bundle.js", "MIT-LICENSE.txt"].into_iter()
                .map(|path| Asset { path: path.to_owned(), bytes: path.len() as u64, sha256: sha256_hex(path.as_bytes()) }).collect(),
        }
    }

    #[test]
    fn untrusted_paths_and_incomplete_pins_are_refused() {
        for path in ["dist/../x.js", "images/NUL.svg", "dist/a.js:ads.js", "dist/a.exe", "index.html", "dist/BUNDLE.js"] {
            let mut entry = release();
            let mut more = entry.files[0].clone();
            more.path = path.into();
            entry.files.push(more);
            assert!(entry.validate().is_err());
        }
        let mut entry = release();
        entry.files[1].sha256.clear();
        assert!(entry.validate().is_err());
        entry = release();
        entry.version = "../4.20.0".into();
        assert!(entry.validate().is_err());
    }

    #[test]
    fn a_new_release_installs_in_isolation_and_detects_same_size_damage() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let entry: &'static Release = Box::leak(Box::new(release()));
        entry.validate().unwrap();
        let pack = package(Some(entry));
        assert_eq!(pack.version, "4.20.0");
        assert!(!available(root, Some(entry)).0.installed);
        install_with(root, pack.version, &pack.pins, &[], false, &|pin| Ok(pin.path.as_bytes().to_vec())).unwrap();
        assert!(available(root, Some(entry)).0.installed);
        assert!(!available(root, None).0.installed);
        std::fs::write(install_dir(root, pack.version).join("index.html"), b"0123456789").unwrap();
        assert_eq!(available(root, Some(entry)).0.missing, ["index.html"]);
        assert_eq!(package(None).version, VERSION);
    }
}
