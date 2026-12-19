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
}

fn yes() -> bool { true }

impl Default for Checks {
    fn default() -> Self {
        Self { levels: true, categories: true, tags: true, signals: true, embedding: true, boxes: true }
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
