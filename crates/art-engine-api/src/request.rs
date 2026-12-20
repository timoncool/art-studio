use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::manifest::ControlKind;
use crate::pixels::Pixels;

/// One picture to make, in the program's own terms. The engine gets ready inputs - pixels and file paths -
/// and never reads the program's library, catalogue or settings.
///
/// `raw` carries the settings only this engine knows, by the keys of its [`crate::ParamSpec`]s: a recipe keeps
/// both kinds, the normalised ones to search and move between models, the raw ones to repeat a picture exactly.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Request {
    pub family: String,
    pub operation: Operation,
    pub prompt: String,
    pub negative: Option<String>,
    pub width: u32,
    pub height: u32,
    pub steps: u32,
    pub seed: u64,
    pub guidance: Option<f32>,
    pub sampler: Option<String>,
    pub scheduler: Option<String>,
    pub source: Option<Source>,
    pub mask: Option<Mask>,
    /// Separately prompted masks for one fill, used instead of `mask`.
    pub region_conditions: Vec<RegionCondition>,
    /// A fill conditioned by a color sketch, independently of the mask and references.
    pub sketch_hint: Option<SketchHint>,
    pub references: Vec<Reference>,
    pub exact_colour: Option<ExactColour>,
    pub control: Vec<Control>,
    pub loras: Vec<Lora>,
    /// Content IDs in LoRA order, when resolved by the asset library. Paths can be renamed.
    #[serde(default)]
    pub lora_ids: Vec<String>,
    /// Resolved textual inversion inputs as (file path, prompt token).
    pub embeddings: Vec<(PathBuf, String)>,
    pub upscale: Option<Upscale>,
    /// A preview every this many steps; 0 asks for none.
    pub preview_every: u32,
    pub raw: Map<String, Value>,
}

impl Request {
    pub fn new(family: impl Into<String>, operation: Operation, prompt: impl Into<String>, width: u32, height: u32, steps: u32, seed: u64) -> Self {
        Request {
            family: family.into(),
            operation,
            prompt: prompt.into(),
            negative: None,
            width,
            height,
            steps,
            seed,
            guidance: None,
            sampler: None,
            scheduler: None,
            source: None,
            mask: None,
            region_conditions: Vec::new(),
            sketch_hint: None,
            references: Vec::new(),
            exact_colour: None,
            control: Vec::new(),
            loras: Vec::new(),
            lora_ids: Vec::new(),
            embeddings: Vec::new(),
            upscale: None,
            preview_every: 0,
            raw: Map::new(),
        }
    }

    pub fn add_region_condition(&mut self, mask: Mask, prompt: impl Into<String>) {
        self.region_conditions.push(RegionCondition { mask, prompt: prompt.into() });
    }

    /// A missing image still requests sketch conditioning, but lacks its required input.
    pub fn set_sketch_hint(&mut self, image: Option<Pixels>) {
        self.sketch_hint = Some(SketchHint { image });
    }

    pub fn set_selection_colour(&mut self, rgb: [u8; 3]) {
        self.exact_colour = Some(ExactColour::Selection(rgb));
    }

    pub fn set_background_colour(&mut self, rgb: [u8; 3]) {
        self.exact_colour = Some(ExactColour::Background(rgb));
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "target", content = "rgb", rename_all = "snake_case")]
pub enum ExactColour {
    Selection([u8; 3]),
    Background([u8; 3]),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    /// A picture from the prompt alone.
    Create,
    /// A picture from `source`, changed by `source.strength`.
    Refine,
    /// The masked regions of `source` redrawn.
    Fill,
    /// `source` changed by the prompt's words, with `references`.
    Edit,
    /// `source` enlarged by `upscale`.
    Upscale,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Source {
    pub image: Pixels,
    /// 0 keeps the source, 1 ignores it.
    pub strength: f32,
}

/// One byte per pixel of the source: 255 is redrawn, 0 is kept.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Mask {
    pub image: Pixels,
}

/// One mask and its own prompt in a regional fill.
///
/// ```
/// use art_engine_api::{Operation, RegionCondition, Request};
///
/// fn prompts(regions: &[RegionCondition]) -> Vec<&str> {
///     regions.iter().map(|region| region.prompt.as_str()).collect()
/// }
///
/// let request = Request::new("adapter-family", Operation::Fill, "garden", 64, 64, 4, 1);
/// assert!(prompts(&request.region_conditions).is_empty());
/// ```
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RegionCondition {
    pub mask: Mask,
    pub prompt: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SketchHint {
    /// RGB8 pixels aligned to the separate L8 fill mask.
    pub image: Option<Pixels>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Reference {
    pub image: Pixels,
    pub weight: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Control {
    pub kind: ControlKind,
    pub image: Pixels,
    pub strength: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Lora {
    pub path: PathBuf,
    pub weight: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Upscale {
    pub factor: u32,
    /// The upscaler's weights; `None` asks for the engine's plain resampling.
    pub model: Option<PathBuf>,
}
