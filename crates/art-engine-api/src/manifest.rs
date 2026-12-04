use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// What an engine is and what it can do on this computer. Data, not code: the window builds its controls from
/// it and the service checks a request against it before anything runs.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct EngineManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    /// The pinned revision of the engine's source, where it has one.
    pub pin: Option<String>,
    pub about: About,
    pub place: Place,
    pub backends: Vec<Backend>,
    pub families: Vec<Family>,
}

impl EngineManifest {
    pub fn family(&self, id: &str) -> Option<&Family> {
        self.families.iter().find(|family| family.id == id)
    }

    /// The first backend that works on this computer.
    pub fn usable_backend(&self) -> Option<&Backend> {
        self.backends.iter().find(|backend| backend.unavailable.is_none())
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct About {
    pub author: String,
    pub publisher: String,
    pub license: String,
    pub url: String,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Place {
    Local,
    Cloud,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Backend {
    pub id: BackendId,
    /// Why this backend does not work on this computer; `None` means it does.
    pub unavailable: Option<Unavailable>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum BackendId {
    Cuda13,
    Cuda12,
    Vulkan,
    Metal,
    Cpu,
    Remote,
    /// Pictures computed without a model: the test adapter.
    Synthetic,
}

/// A reason as a code the window translates, with the detail the code is about.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Unavailable {
    pub code: String,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Family {
    pub id: String,
    pub name: String,
    pub caps: Capabilities,
    pub defaults: Defaults,
    pub size: SizeRule,
    pub params: Vec<ParamSpec>,
}

/// What a model family can do through this engine. The zero value can do nothing: a family's description names
/// what it can and ends with `..Default::default()`, so a new capability is one line and never on by accident.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Capabilities {
    pub create: bool,
    pub refine: bool,
    /// The strongest a refine may redraw its source, from 0 to 1; `None` lets it go to 1. A refine asked above it
    /// is refused, never run weaker than asked.
    pub max_refine_strength: Option<f32>,
    /// An opt-in second pass for an existing image, not a default applied to requests.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hires_profile: Option<HiresProfile>,
    pub mask: MaskSupport,
    /// How many separately prompted masks a fill may use in one run; zero means unsupported.
    #[serde(default)]
    pub max_region_conditions: u8,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub sketch_fill: bool,
    pub edit_by_words: bool,
    /// How many reference pictures a request may carry.
    pub references: u8,
    /// The family accepts a separate exact RGB target on an edit.
    #[serde(default)]
    pub exact_colour: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_reference: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_mask: Option<String>,
    pub control: Vec<ControlKind>,
    pub lora: bool,
    #[serde(default)]
    pub embeddings: bool,
    pub negative_prompt: bool,
    pub preview: bool,
    pub cancel: bool,
    pub upscale: bool,
    pub tiled_decode: bool,
    pub step_cache: bool,
    pub text_generation: bool,
}

impl Capabilities {
    pub fn with_hires_profile(mut self, scale: f64, denoise: f64, steps: u32) -> Self {
        self.hires_profile = Some(HiresProfile { scale, denoise, steps });
        self
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
pub struct HiresProfile {
    pub scale: f64,
    pub denoise: f64,
    pub steps: u32,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MaskSupport {
    /// The family takes no mask: the program redraws a region by cut and stitch over it.
    #[default]
    None,
    Native,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum ControlKind {
    Depth,
    Pose,
    Lines,
    Edges,
    Color,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Defaults {
    pub width: u32,
    pub height: u32,
    pub steps: u32,
    pub guidance: Option<f32>,
    pub sampler: Option<String>,
    pub scheduler: Option<String>,
}

/// The sizes a family accepts.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct SizeRule {
    pub min_side: u32,
    pub max_side: u32,
    /// Both sides are multiples of this.
    pub multiple: u32,
    pub max_pixels: u64,
}

impl SizeRule {
    /// The nearest accepted size to `width` x `height`, keeping the proportion as closely as the rule allows.
    pub fn nearest(&self, width: u32, height: u32) -> (u32, u32) {
        let multiple = self.multiple.max(1);
        let snap = |side: f64| -> u32 {
            let snapped = ((side / multiple as f64).round() as u32).max(1) * multiple;
            snapped.clamp(self.min_side.max(multiple), self.max_side.max(multiple))
        };
        let (mut w, mut h) = (width.max(1) as f64, height.max(1) as f64);
        if self.max_pixels > 0 && w * h > self.max_pixels as f64 {
            let scale = (self.max_pixels as f64 / (w * h)).sqrt();
            w *= scale;
            h *= scale;
        }
        let (mut w, mut h) = (snap(w), snap(h));
        while self.max_pixels > 0 && (w as u64) * (h as u64) > self.max_pixels && (w > multiple || h > multiple) {
            if w >= h {
                w -= multiple;
            } else {
                h -= multiple;
            }
        }
        (w, h)
    }

    pub fn accepts(&self, width: u32, height: u32) -> bool {
        let multiple = self.multiple.max(1);
        width >= self.min_side
            && height >= self.min_side
            && width <= self.max_side
            && height <= self.max_side
            && width.is_multiple_of(multiple)
            && height.is_multiple_of(multiple)
            && (self.max_pixels == 0 || (width as u64) * (height as u64) <= self.max_pixels)
    }
}

/// One setting of a family beyond the normalised ones: the window draws a control for it, the request carries
/// its value in `raw` under `key`.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(from = "ParamWire", into = "ParamWire")]
pub struct ParamSpec {
    pub key: String,
    pub kind: ParamKind,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub step: Option<f64>,
    pub default: Value,
    pub choices: Vec<String>,
}

impl PartialEq for ParamSpec {
    fn eq(&self, other: &Self) -> bool {
        self.key == other.key
            && self.kind == other.kind
            && self.options() == other.options()
            && self.min == other.min
            && self.max == other.max
            && self.step == other.step
            && self.default == other.default
            && self.choices == other.choices
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParamKind {
    Int,
    Float,
    Bool,
    Choice,
    Text,
    MultiSelect,
    Color,
    Palette,
    Rectangle,
    Area,
    #[serde(skip)]
    Configured(Box<(ParamKind, ParamOptions)>),
}

impl ParamKind {
    fn base(&self) -> &Self {
        match self {
            Self::Configured(configured) => configured.0.base(),
            kind => kind,
        }
    }
}

impl PartialEq for ParamKind {
    fn eq(&self, other: &Self) -> bool {
        std::mem::discriminant(self.base()) == std::mem::discriminant(other.base())
    }
}

impl Eq for ParamKind {}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ParamOptions {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub label: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub hint: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible_if: Option<ParamPredicate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled_if: Option<ParamPredicate>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub required: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ParamPredicate {
    pub key: String,
    pub equals: PredicateValue,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub enum PredicateValue {
    Bool(bool),
    Number(serde_json::Number),
    Text(String),
    Null,
}

impl PredicateValue {
    pub(crate) fn matches(&self, value: &Value) -> bool {
        match self {
            Self::Bool(expected) => value.as_bool() == Some(*expected),
            Self::Number(expected) => value.is_number() && value.as_f64() == expected.as_f64(),
            Self::Text(expected) => value.as_str() == Some(expected.as_str()),
            Self::Null => value.is_null(),
        }
    }
}

impl ParamSpec {
    pub fn kind(&self) -> &ParamKind {
        self.kind.base()
    }

    pub fn options(&self) -> Option<&ParamOptions> {
        match &self.kind {
            ParamKind::Configured(configured) => Some(&configured.1),
            _ => None,
        }
    }
}

// Keep Rust's existing struct literals valid and put the optional metadata beside the kind on the wire.
#[derive(Clone, Serialize, Deserialize)]
struct ParamWire {
    key: String,
    kind: ParamKind,
    min: Option<f64>,
    max: Option<f64>,
    step: Option<f64>,
    #[serde(default)]
    default: Value,
    #[serde(default)]
    choices: Vec<String>,
    #[serde(flatten)]
    options: ParamOptions,
}

impl From<ParamWire> for ParamSpec {
    fn from(wire: ParamWire) -> Self {
        let ParamWire { key, kind, min, max, step, default, choices, options } = wire;
        let kind = if options == ParamOptions::default() { kind } else { ParamKind::Configured(Box::new((kind, options))) };
        Self { key, kind, min, max, step, default, choices }
    }
}

impl From<ParamSpec> for ParamWire {
    fn from(spec: ParamSpec) -> Self {
        let ParamSpec { key, kind, min, max, step, default, choices } = spec;
        let (kind, options) = match kind {
            ParamKind::Configured(configured) => *configured,
            kind => (kind, ParamOptions::default()),
        };
        Self { key, kind, min, max, step, default, choices, options }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_capability_nobody_named_is_off() {
        let caps = Capabilities::default();
        assert!(!caps.create && !caps.refine && !caps.edit_by_words && !caps.lora && !caps.preview && !caps.cancel && !caps.upscale);
        assert_eq!(caps.mask, MaskSupport::None);
        assert_eq!(caps.references, 0);
        assert!(!caps.exact_colour);
        assert!(caps.control.is_empty());
        let mut legacy = serde_json::to_value(&caps).unwrap();
        assert_eq!(legacy.as_object_mut().unwrap().remove("embeddings"), Some(Value::Bool(false)));
        assert_eq!(serde_json::from_value::<Capabilities>(legacy).unwrap(), caps);
    }

    #[test]
    fn exact_colour_is_off_in_a_manifest_without_the_capability() {
        let mut caps = serde_json::to_value(Capabilities::default()).unwrap();
        caps.as_object_mut().unwrap().remove("exact_colour");
        assert!(!serde_json::from_value::<Capabilities>(caps).unwrap().exact_colour);
    }

    #[test]
    fn sketch_fill_is_opt_in_on_the_manifest_wire() {
        let mut wire = serde_json::to_value(Capabilities::default()).unwrap();
        assert!(wire.get("sketch_fill").is_none());
        assert!(!serde_json::from_value::<Capabilities>(wire.clone()).unwrap().sketch_fill);

        wire["sketch_fill"] = true.into();
        let caps = serde_json::from_value::<Capabilities>(wire.clone()).unwrap();
        assert!(caps.sketch_fill);
        assert_eq!(serde_json::to_value(caps).unwrap(), wire);
    }

    #[test]
    fn hires_profile_is_optional_on_the_wire() {
        let caps = Capabilities::default();
        let legacy = serde_json::to_value(&caps).unwrap();
        assert!(legacy.get("hires_profile").is_none());
        assert_eq!(serde_json::from_value::<Capabilities>(legacy).unwrap(), caps);

        let caps = caps.with_hires_profile(1.5, 0.5, 8);
        let published = serde_json::to_value(&caps).unwrap();
        assert_eq!(published["hires_profile"], serde_json::json!({ "scale": 1.5, "denoise": 0.5, "steps": 8 }));
        assert_eq!(serde_json::from_value::<Capabilities>(published).unwrap(), caps);
    }

    #[test]
    fn region_conditions_default_to_unsupported_in_old_manifests() {
        let caps = Capabilities { max_region_conditions: 2, ..Default::default() };
        let mut wire = serde_json::to_value(&caps).unwrap();
        assert_eq!(wire["max_region_conditions"], 2);
        assert_eq!(serde_json::from_value::<Capabilities>(wire.clone()).unwrap(), caps);
        wire.as_object_mut().unwrap().remove("max_region_conditions");
        let legacy = serde_json::from_value::<Capabilities>(wire).unwrap();
        assert_eq!(legacy.max_region_conditions, 0);
    }

    #[test]
    fn the_nearest_size_is_one_the_rule_accepts() {
        let rule = SizeRule { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 2048 * 2048 };
        for (width, height) in [(1024, 1024), (1000, 700), (5000, 3000), (10, 10), (2048, 2048), (1921, 1081)] {
            let (w, h) = rule.nearest(width, height);
            assert!(rule.accepts(w, h), "{width}x{height} -> {w}x{h}");
        }
        assert_eq!(rule.nearest(1024, 1024), (1024, 1024));
        let tight = SizeRule { min_side: 64, max_side: 4096, multiple: 64, max_pixels: 1024 * 1024 };
        let (w, h) = tight.nearest(4000, 2000);
        assert!(tight.accepts(w, h), "{w}x{h}");
        assert!(w > h);
    }
}
