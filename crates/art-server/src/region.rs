//! Editing a region of a picture: the redraw area, the cut with context, and the masked stitch.

mod area;
mod checks;
mod cut;
mod object_edit;
pub(crate) mod pipeline;
mod stitch;
#[cfg(test)]
mod tests;

#[cfg(test)]
use self::cut::plan_cut;
pub(crate) use self::{
    area::{area, blend_weights, extent, grow, AreaSettings, Mask, Weights},
    checks::{untouched_outside, CheckResult},
    cut::{crop, uncrop, Context, Cut},
    stitch::{match_colour, stitch},
};
pub(crate) use pipeline::{enqueue_region, enqueue_region_request, read_selection, run_region, REVIEW_PURPOSE};

use crate::{app::Localize, create::CreateError, library::LibraryError};

use art_engine_api::{Pixels, Timings};
use serde::{ser::SerializeStruct, Deserialize, Serialize, Serializer};
use serde_json::{Map, Value};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RegionOperation {
    Remove,
    Fill,
    Add,
    Replace,
    Edit,
    Extend,
    Refine,
}

impl RegionOperation {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Remove => "remove",
            Self::Fill => "fill",
            Self::Add => "add",
            Self::Replace => "replace",
            Self::Edit => "edit",
            Self::Extend => "extend",
            Self::Refine => "refine",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RegionContext {
    #[default]
    Auto,
    SelectionBounds,
    Whole,
}

impl From<&RegionSettings> for Context {
    fn from(settings: &RegionSettings) -> Self {
        match settings.context {
            RegionContext::Auto => Self::Auto,
            RegionContext::SelectionBounds => Self::SelectionBounds(settings.context_padding.unwrap_or(0)),
            RegionContext::Whole => Self::Whole,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct RegionSettings {
    pub(crate) expansion: u32,
    pub(crate) blend: u32,
    pub(crate) softness: u32,
    pub(crate) context: RegionContext,
    /// Extra visible source pixels around selection bounds, never a larger edit mask.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) context_padding: Option<u32>,
    pub(crate) each_area: bool,
    /// Long side of each model input, not the dimensions of the saved canvas.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) target_long_side: Option<u32>,
}

impl Default for RegionSettings {
    fn default() -> Self {
        let AreaSettings { expansion, blend, softness } = AreaSettings::default();
        Self { expansion, blend, softness, context: RegionContext::default(), context_padding: None, each_area: false, target_long_side: None }
    }
}

impl From<&RegionSettings> for AreaSettings {
    fn from(settings: &RegionSettings) -> Self {
        Self { expansion: settings.expansion, blend: settings.blend, softness: settings.softness }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RegionOptions {
    pub(crate) model: String,
    #[serde(default)]
    pub(crate) prompt: String,
    pub(crate) negative: Option<String>,
    pub(crate) strength: f32,
    pub(crate) steps: Option<u32>,
    pub(crate) seed: Option<u64>,
    pub(crate) guidance: Option<f32>,
    pub(crate) sampler: Option<String>,
    pub(crate) scheduler: Option<String>,
    #[serde(default)]
    pub(crate) loras: Vec<crate::create::LoraRef>,
    #[serde(default)]
    pub(crate) raw: Map<String, Value>,
}

#[derive(Clone, Debug)]
pub(crate) struct RegionSpec {
    pub(crate) operation: RegionOperation,
    pub(crate) settings: RegionSettings,
    pub(crate) options: RegionOptions,
    pub(crate) point: Option<(u32, u32)>,
    pub(crate) ladder_lora: Option<String>,
}

#[derive(Debug, Serialize)]
pub(crate) struct RegionAttempt {
    pub(crate) step: &'static str,
    pub(crate) checks: Vec<CheckResult>,
}

impl Serialize for CheckResult {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut check = serializer.serialize_struct("CheckResult", 4)?;
        check.serialize_field("name", self.name)?;
        check.serialize_field("passed", &self.passed)?;
        check.serialize_field("value", &self.value)?;
        check.serialize_field("limit", &self.limit)?;
        check.end()
    }
}

#[derive(Debug)]
pub(crate) struct RegionRun {
    pub(crate) image: Pixels,
    pub(crate) attempts: Vec<RegionAttempt>,
    pub(crate) recipe: Value,
    pub(crate) origin: crate::library::Origin,
    pub(crate) timings: Timings,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct RegionError {
    pub(crate) code: &'static str,
    pub(crate) detail: String,
    details: Option<Value>,
}

impl RegionError {
    fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self { code, detail: detail.into(), details: None }
    }

    fn details(&self) -> Value {
        self.details.clone().unwrap_or_else(|| serde_json::json!({ "code": self.code }))
    }

    pub(crate) fn invalid(detail: impl Into<String>) -> Self {
        Self::new("region_invalid", detail)
    }

    pub(crate) fn failed(detail: impl Into<String>) -> Self {
        Self::new("region_failed", detail)
    }

    fn empty_selection() -> Self {
        Self::new("region_empty_selection", "The selection has no covered pixels")
    }

    fn size_mismatch(detail: String) -> Self {
        Self::new("region_size_mismatch", detail)
    }

    fn too_small(detail: impl Into<String>) -> Self {
        Self::new("region_too_small", detail)
    }
}

impl std::fmt::Display for RegionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.detail)
    }
}

impl std::error::Error for RegionError {}

impl Localize for RegionError {
    fn localize(&self) -> String {
        match self.code {
            "region_unsupported" => t!("region-unsupported", detail = self.detail.clone()),
            "region_invalid" | "region_empty_selection" | "region_size_mismatch" | "region_too_small" | "region_bad_channels" => {
                t!("region-invalid", detail = self.detail.clone())
            }
            "region_failed" => t!("region-failed", detail = self.detail.clone()),
            _ => self.detail.clone(),
        }
    }
}

impl From<CreateError> for RegionError {
    fn from(error: CreateError) -> Self {
        Self { code: error.code(), detail: error.localize(), details: Some(error.details()) }
    }
}

impl From<LibraryError> for RegionError {
    fn from(error: LibraryError) -> Self {
        CreateError::Library(error).into()
    }
}

fn pixel_count((width, height): (u32, u32)) -> Option<usize> {
    if width == 0 || height == 0 {
        return None;
    }
    (width as usize).checked_mul(height as usize)
}

fn require_size(actual: (u32, u32), expected: (u32, u32)) -> Result<(), RegionError> {
    if actual != expected {
        return Err(RegionError::size_mismatch(format!("Expected {}x{}, got {}x{}", expected.0, expected.1, actual.0, actual.1)));
    }
    Ok(())
}

fn require_rgba(pixels: &Pixels) -> Result<(), RegionError> {
    if pixels.channels != 4 {
        return Err(RegionError::new("region_bad_channels", format!("Expected four RGBA channels, got {}", pixels.channels)));
    }
    let byte_count = pixel_count((pixels.width, pixels.height)).and_then(|count| count.checked_mul(4));
    if byte_count != Some(pixels.data.len()) {
        return Err(RegionError::size_mismatch(format!(
            "{}x{} RGBA does not match {} bytes", pixels.width, pixels.height, pixels.data.len()
        )));
    }
    Ok(())
}
