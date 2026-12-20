//! Detector presets: what to run, which label site to use, and output limits.
//! Presets are data (JSON), shipped with the engine and replaceable by a signed
//! catalogue update without rebuilding Art Studio.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Limits {
    #[serde(default = "default_tags")]
    pub max_tags: usize,
    #[serde(default = "default_boxes")]
    pub max_boxes: usize,
}

fn default_tags() -> usize { 24 }
fn default_boxes() -> usize { 32 }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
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

/// One user-defined label scored against the image by the MobileCLIP2 text encoder.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CustomLabel {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Text prompt encoded by the text model, e.g. "a photo of a sheep".
    pub prompt: String,
    /// Extra phrasings averaged with `prompt` as one text embedding (CLIP prompt ensembling).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alternatives: Vec<String>,
    /// Minimum cosine similarity between the image and prompt embeddings.
    #[serde(default = "default_custom_threshold")]
    pub threshold: f32,
}

/// A facet of custom labels, e.g. "animals" with sheep/dog/cat or "colors" with white/black/red.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LabelSet {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// true keeps every label above its threshold; false keeps only the best one.
    #[serde(default = "yes")]
    pub multi: bool,
    /// Maximum labels emitted from a multi-label set; None keeps every label above threshold.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_labels: Option<usize>,
    pub labels: Vec<CustomLabel>,
}

fn default_custom_threshold() -> f32 { 0.1 }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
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
    /// User-defined label facets scored by text prompts, added to the detector tags.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub label_sets: Vec<LabelSet>,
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
            label_sets: Vec::new(),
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
        if preset.label_sets.len() > 32 {
            return Err("at most 32 label sets are allowed".into());
        }
        let mut set_ids = Vec::new();
        for set in &preset.label_sets {
            if !custom_part_id(&set.id) {
                return Err(format!("invalid label set id: {}", set.id));
            }
            if set_ids.contains(&set.id) {
                return Err(format!("duplicate label set id: {}", set.id));
            }
            set_ids.push(set.id.clone());
            if set.labels.is_empty() || set.labels.len() > 256 {
                return Err(format!("label set {} must have 1..256 labels", set.id));
            }
            if set.max_labels.is_some_and(|max| max == 0 || max > 256) {
                return Err(format!("label set {} max_labels must be 1..256", set.id));
            }
            let mut label_ids = Vec::new();
            for label in &set.labels {
                if !custom_part_id(&label.id) {
                    return Err(format!("invalid label id in {}: {}", set.id, label.id));
                }
                if label_ids.contains(&label.id) {
                    return Err(format!("duplicate label id in {}: {}", set.id, label.id));
                }
                label_ids.push(label.id.clone());
                let prompt = label.prompt.trim();
                if prompt.is_empty() || prompt.len() > 240 || prompt.contains('\0') {
                    return Err(format!("label {}/{} needs a prompt up to 240 bytes", set.id, label.id));
                }
                if label.alternatives.len() > 8 {
                    return Err(format!("label {}/{} has more than 8 alternatives", set.id, label.id));
                }
                for alternative in &label.alternatives {
                    let alternative = alternative.trim();
                    if alternative.is_empty() || alternative.len() > 240 || alternative.contains('\0') {
                        return Err(format!("label {}/{} has an empty or oversized alternative prompt", set.id, label.id));
                    }
                }
                if !(label.threshold.is_finite() && (0.0..=1.0).contains(&label.threshold)) {
                    return Err(format!("label {}/{} threshold must be in [0, 1]", set.id, label.id));
                }
            }
        }
        Ok(preset)
    }
}

fn custom_part_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64
        && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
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
        self.load_version(id, "")
    }

    /// Read a verified previous revision without replacing unrelated files on disk.
    pub fn load_previous(&self, id: &str) -> Result<Preset, String> {
        self.load_version(id, ".previous")
    }

    fn load_version(&self, id: &str, suffix: &str) -> Result<Preset, String> {
        let index: serde_json::Value = serde_json::from_slice(
            &std::fs::read(self.dir.join(format!("index.json{suffix}"))).map_err(|e| e.to_string())?
        ).map_err(|e| e.to_string())?;
        let entries = index["presets"].as_array().ok_or("presets index is invalid")?;
        let entry = entries.iter().find(|e| e["id"].as_str() == Some(id)).ok_or("preset not found")?;
        let file = entry["file"].as_str().ok_or("preset file is missing")?;
        let expected = entry["sha256"].as_str().ok_or("preset sha256 is missing")?;
        if file.is_empty() || file.contains(['/', '\\', ':']) || !file.ends_with(".json") {
            return Err("invalid signed preset filename".into());
        }
        let path = self.dir.join(format!("{file}{suffix}"));
        let bytes = if !suffix.is_empty() && !path.exists() {
            // Unchanged pack members have no backup; the old index hash must still match.
            std::fs::read(self.dir.join(file))
        } else {
            std::fs::read(path)
        }.map_err(|e| e.to_string())?;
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

    pub fn save_custom(&self, id: &str, preset: &Preset) -> Result<(), String> {
        if !custom_id(id) {
            return Err("custom preset id must start with user- and use lowercase letters, digits, dots, dashes or underscores".into());
        }
        if preset.id != id {
            return Err("preset id does not match".into());
        }
        let text = serde_json::to_vec_pretty(preset).map_err(|e| e.to_string())?;
        Preset::parse(std::str::from_utf8(&text).map_err(|e| e.to_string())?)?;
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let file = format!("{id}.json");
        let path = self.dir.join(&file);
        if path.exists() {
            std::fs::copy(&path, self.dir.join(format!("{file}.previous"))).map_err(|e| e.to_string())?;
        }
        write_atomic(&path, &text)
    }

    pub fn load_custom(&self, id: &str) -> Result<Preset, String> {
        if !custom_id(id) {
            return Err("not a custom preset id".into());
        }
        let bytes = std::fs::read(self.dir.join(format!("{id}.json"))).map_err(|e| e.to_string())?;
        let preset = Preset::parse(std::str::from_utf8(&bytes).map_err(|e| e.to_string())?)?;
        if preset.id != id {
            return Err("custom preset id does not match its file".into());
        }
        Ok(preset)
    }

    pub fn custom_presets(&self) -> Vec<Preset> {
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return Vec::new(); };
        let mut presets: Vec<Preset> = entries.filter_map(Result::ok)
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                let id = name.strip_suffix(".json")?;
                if !custom_id(id) { return None; }
                self.load_custom(id).ok()
            })
            .collect();
        presets.sort_by(|a, b| a.id.cmp(&b.id));
        presets
    }

    pub fn has_previous(&self) -> bool {
        std::fs::read_dir(&self.dir).ok().is_some_and(|entries| entries.filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".previous")))
    }

    /// Restores every `<file>.previous` (the signed pack and changed custom presets) in one step.
    pub fn rollback_pack(&self) -> Result<usize, String> {
        let entries = std::fs::read_dir(&self.dir).map_err(|e| e.to_string())?;
        let mut restored = 0;
        for entry in entries.filter_map(Result::ok) {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(target) = name.strip_suffix(".previous") else { continue; };
            if target.is_empty() || target.contains(['/', '\\']) || target.contains("..") { continue; }
            let previous = entry.path();
            if !previous.is_file() { continue; }
            let bytes = std::fs::read(&previous).map_err(|e| e.to_string())?;
            write_atomic(&self.dir.join(target), &bytes)?;
            std::fs::remove_file(&previous).map_err(|e| e.to_string())?;
            restored += 1;
        }
        if restored == 0 {
            return Err("no previous preset to roll back to".into());
        }
        Ok(restored)
    }
}

fn custom_id(id: &str) -> bool {
    id.strip_prefix("user-").is_some_and(|rest| !rest.is_empty() && rest.len() <= 48
        && rest.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'_' | b'-' | b'.')))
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
        index(&sha1);
        std::fs::copy(dir.join("index.json"), dir.join("index.json.previous")).unwrap();
        index(&sha2);
        assert_eq!(store.load_previous("rich").unwrap().tag_threshold_scale, 0.5);
        assert!(store.load_previous("unknown").is_err());
        assert_eq!(store.load("rich").unwrap().tag_threshold_scale, 0.25);
        store.rollback("rich.json").unwrap();
        index(&sha1);
        assert_eq!(store.load("rich").unwrap().tag_threshold_scale, 0.5);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn custom_presets_round_trip_and_the_whole_pack_rolls_back() {
        let dir = std::env::temp_dir().join(format!("art_detector_presets_custom_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = PresetStore::new(&dir);
        let mut preset = Preset::builtin_library();
        preset.id = "user-my-clean".into();
        preset.title = "My clean".into();
        preset.tag_threshold_scale = 0.5;
        assert!(store.save_custom("bad-id", &preset).is_err());
        store.save_custom("user-my-clean", &preset).unwrap();
        assert_eq!(store.load_custom("user-my-clean").unwrap().tag_threshold_scale, 0.5);
        assert_eq!(store.custom_presets().iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["user-my-clean"]);
        let v1 = br#"{"id":"rich","title":"Rich","tag_threshold_scale":0.5}"#;
        let v2 = br#"{"id":"rich","title":"Rich","tag_threshold_scale":0.25}"#;
        store.install("rich.json", v1, &hex::encode(Sha256::digest(v1))).unwrap();
        store.install("rich.json", v2, &hex::encode(Sha256::digest(v2))).unwrap();
        assert!(store.has_previous());
        preset.tag_threshold_scale = 0.25;
        store.save_custom("user-my-clean", &preset).unwrap();
        assert_eq!(store.rollback_pack().unwrap(), 2);
        assert!(!store.has_previous());
        assert_eq!(store.load_custom("user-my-clean").unwrap().tag_threshold_scale, 0.5);
        assert!(store.rollback_pack().is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
