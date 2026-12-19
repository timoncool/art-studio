//! Detector presets: what to run, which label site to use, and output limits.
//! Presets are data (JSON), shipped with the engine and replaceable by a signed
//! catalogue update without rebuilding Art Studio.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Limits {
    #[serde(default = "default_tags")]
    pub max_tags: usize,
    #[serde(default = "default_boxes")]
    pub max_boxes: usize,
}

fn default_tags() -> usize { 24 }
fn default_boxes() -> usize { 32 }

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Checks {
    #[serde(default = "yes")]
    pub levels: bool,
    #[serde(default = "yes")]
    pub categories: bool,
    #[serde(default = "yes")]
    pub tags: bool,
    #[serde(default = "yes")]
    pub signals: bool,
    #[serde(default = "yes")]
    pub embedding: bool,
    #[serde(default = "yes")]
    pub boxes: bool,
    #[serde(default = "yes")]
    pub quality: bool,
}

fn yes() -> bool { true }

impl Default for Checks {
    fn default() -> Self {
        Self { levels: true, categories: true, tags: true, signals: true, embedding: true, boxes: true, quality: true }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Preset {
    pub id: String,
    pub title: String,
    #[serde(default = "one")]
    pub version: u32,
    #[serde(default)]
    pub site: Option<String>,
    #[serde(default)]
    pub checks: Checks,
    #[serde(default)]
    pub limits: Limits,
    /// Lower than 1 shows more facet tags; 1 keeps the calibrated package thresholds.
    #[serde(default = "unit_scale")]
    pub tag_threshold_scale: f32,
}

fn one() -> u32 { 1 }
fn unit_scale() -> f32 { 1.0 }

impl Default for Limits {
    fn default() -> Self { Self { max_tags: default_tags(), max_boxes: default_boxes() } }
}

impl Preset {
    pub fn builtin_library() -> Self {
        Self {
            id: "library".into(),
            title: "Library".into(),
            version: 1,
            site: None,
            checks: Checks::default(),
            limits: Limits::default(),
            tag_threshold_scale: 1.0,
        }
    }

    pub fn parse(text: &str) -> Result<Self, String> {
        let preset: Preset = serde_json::from_str(text).map_err(|e| e.to_string())?;
        if preset.id.trim().is_empty() || preset.title.trim().is_empty() {
            return Err("preset id and title are required".into());
        }
        if !(preset.tag_threshold_scale > 0.0 && preset.tag_threshold_scale <= 1.0) {
            return Err("tag_threshold_scale must be in (0, 1]".into());
        }
        Ok(preset)
    }
}

/// A preset pack installed on disk: `index.json` names files and their SHA-256; every install
/// keeps the previous file as `<file>.previous` so `rollback` restores it.
pub struct PresetStore {
    dir: std::path::PathBuf,
}

impl PresetStore {
    pub fn new(dir: impl Into<std::path::PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    pub fn load(&self, id: &str) -> Result<Preset, String> {
        let index: serde_json::Value = serde_json::from_slice(
            &std::fs::read(self.dir.join("index.json")).map_err(|e| e.to_string())?
        ).map_err(|e| e.to_string())?;
        let entries = index["presets"].as_array().ok_or("presets index is invalid")?;
        let entry = entries.iter().find(|e| e["id"].as_str() == Some(id)).ok_or("preset not found")?;
        let file = entry["file"].as_str().ok_or("preset file is missing")?;
        let expected = entry["sha256"].as_str().ok_or("preset sha256 is missing")?;
        let bytes = std::fs::read(self.dir.join(file)).map_err(|e| e.to_string())?;
        verify_sha256(&bytes, expected)?;
        Preset::parse(std::str::from_utf8(&bytes).map_err(|e| e.to_string())?)
    }

    pub fn install(&self, file: &str, bytes: &[u8], expected_sha256: &str) -> Result<(), String> {
        if file.is_empty() || file.contains('/') || file.contains('\\') || file.contains("..") {
            return Err("invalid preset file name".into());
        }
        verify_sha256(bytes, expected_sha256)?;
        let path = self.dir.join(file);
        if path.exists() {
            std::fs::copy(&path, self.dir.join(format!("{file}.previous"))).map_err(|e| e.to_string())?;
        }
        crate::presets::write_atomic(&path, bytes)
    }

    pub fn rollback(&self, file: &str) -> Result<(), String> {
        let previous = self.dir.join(format!("{file}.previous"));
        if !previous.exists() { return Err("no previous preset to roll back to".into()); }
        std::fs::rename(&previous, self.dir.join(file)).map_err(|e| e.to_string())
    }
}

fn verify_sha256(bytes: &[u8], expected: &str) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    let actual = hex::encode(Sha256::digest(bytes));
    if actual.eq_ignore_ascii_case(expected.trim()) { Ok(()) } else { Err("preset sha256 mismatch".into()) }
}

fn write_atomic(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(tmp, path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod store_tests {
    use super::*;
    use sha2::{Digest, Sha256};

    #[test]
    fn install_verifies_hash_and_rolls_back_previous_preset() {
        let dir = std::env::temp_dir().join(format!("art_detector_presets_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = PresetStore::new(&dir);
        let v1 = br#"{"id":"rich","title":"Rich","tag_threshold_scale":0.5}"#;
        let v2 = br#"{"id":"rich","title":"Rich","tag_threshold_scale":0.25}"#;
        let sha1 = hex::encode(Sha256::digest(v1));
        let sha2 = hex::encode(Sha256::digest(v2));
        assert!(store.install("rich.json", v1, "00").is_err(), "wrong hash must be refused");
        store.install("rich.json", v1, &sha1).unwrap();
        store.install("rich.json", v2, &sha2).unwrap();
        let index = |sha: &str| std::fs::write(dir.join("index.json"), format!(r#"{{"presets":[{{"id":"rich","file":"rich.json","sha256":"{sha}"}}]}}"#)).unwrap();
        index(&sha2);
        assert_eq!(store.load("rich").unwrap().tag_threshold_scale, 0.25);
        store.rollback("rich.json").unwrap();
        index(&sha1);
        assert_eq!(store.load("rich").unwrap().tag_threshold_scale, 0.5);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
