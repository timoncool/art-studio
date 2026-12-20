//! A recipe: what a person asked for, enough to repeat it. It names works and inputs of the library by their
//! ids, never a path of this computer.

use std::path::PathBuf;

use art_engine_api::{validate, EngineError, Family, Lora, Mask, Operation, Pixels, Reference, Request, SizeRule, Source, Upscale};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{CreateError, Deps};
use crate::assets::{AssetError, Assets};
use crate::engines::Engines;
use crate::library::{read_pixels, Library};
use crate::models::{self, Resolved};

/// The most pictures one press of the button makes.
pub(crate) const MAX_COUNT: u32 = 64;
/// Seeds stay whole numbers a window's script holds exactly.
const SEED_SPACE: u64 = 1 << 53;
const DEFAULT_STRENGTH: f32 = 0.6;
const SOURCE_PIXEL_CAP: u64 = 2048 * 2048;
const CANVAS_EXTEND_MAX_SIDE: u32 = 8192;
const CANVAS_EXTEND_MAX_PIXELS: u64 = 16 * 1024 * 1024;
const DEFAULT_LORA_WEIGHT: f32 = 0.75;
const LORA_WEIGHTS: std::ops::RangeInclusive<f32> = -4.0..=4.0;

/// What the program does with a picture. `Extend` is the program's own: the source is put on a larger canvas
/// and the engine fills the new edges.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Op {
    #[default]
    Create,
    Refine,
    Fill,
    Edit,
    Upscale,
    Extend,
}

impl Op {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Op::Create => "create",
            Op::Refine => "refine",
            Op::Fill => "fill",
            Op::Edit => "edit",
            Op::Upscale => "upscale",
            Op::Extend => "extend",
        }
    }

    /// What the engine is asked for.
    fn of_engine(self) -> Operation {
        match self {
            Op::Create => Operation::Create,
            Op::Refine => Operation::Refine,
            Op::Fill | Op::Extend => Operation::Fill,
            Op::Edit => Operation::Edit,
            Op::Upscale => Operation::Upscale,
        }
    }
}

fn one() -> u32 {
    1
}

fn is_one(count: &u32) -> bool {
    *count == 1
}

fn is_create(operation: &Op) -> bool {
    *operation == Op::Create
}

/// A field that is absent is filled from the model's own defaults when the recipe is prepared; a prepared
/// recipe has every one of them and is what a work keeps.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Recipe {
    pub(crate) model: String,
    #[serde(default, skip_serializing_if = "is_create")]
    pub(crate) operation: Op,
    #[serde(default)]
    pub(crate) prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) negative: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) steps: Option<u32>,
    /// Absent asks for a new seed; the pictures of one task take the seeds that follow it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) seed: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) guidance: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) sampler: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) scheduler: Option<String>,
    #[serde(default = "one", alias = "batch_count", skip_serializing_if = "is_one")]
    pub(crate) count: u32,
    #[serde(default = "one", skip_serializing_if = "is_one")]
    pub(crate) batch_size: u32,
    /// Submission preference only. The resolved recipe stores concrete group dimensions instead.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) auto_batch: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) seed_mode: Option<SeedMode>,
    #[serde(default = "one", skip_serializing_if = "is_one")]
    pub(crate) loopback_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) source: Option<SourceRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) mask: Option<PictureRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) upscale: Option<UpscaleAsk>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) extend: Option<Sides>,
    /// Depth of original pixels retained for the one-sided outpaint pass.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) extend_context: Option<u32>,
    /// Pictures the model looks at while it follows the words: a person, a thing, a style.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) references: Vec<PictureRef>,
    /// LoRAs by the ids of their assets, never by a path: a recipe repeated without one of them is refused.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) loras: Vec<LoraRef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) embeddings: Vec<EmbeddingRef>,
    /// Settings only this model's engine knows, by the keys of its manifest.
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub(crate) raw: Map<String, Value>,
    /// Ids of styles that wrap the prompt when the pictures are queued, the first innermost.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) styles: Vec<String>,
    /// `random` makes each picture's text from its seed; `all` takes the ways the prompt can be written in order.
    #[serde(default, skip_serializing_if = "Ways::is_random")]
    pub(crate) variants: Ways,
    /// The positive prompt as typed, without comments, when it differs from what ran or styles were applied.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) template: Option<String>,
    /// The typed Avoid when it differs from the effective negative. An empty string marks a known empty input.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) negative_template: Option<String>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SeedMode { Random, Up, Locked }

// OpenRouter may advertise seed support without numeric bounds. Seedream
// rejects 53-bit seeds. Only narrow generated values, never supplied seeds.
fn automatic_seed(model: &str, entropy: u64) -> u64 {
    if model.starts_with("cloud:openrouter:") {
        entropy % (1 << 31)
    } else {
        entropy % SEED_SPACE
    }
}

pub(crate) fn new_model_seed(model: &str) -> u64 {
    automatic_seed(model, new_seed())
}

impl Recipe {
    /// Random draws are reproducible from the stored series seed, including in a queue export.
    pub(super) fn seed_groups(&self, first: u64, count: u32) -> Vec<Vec<u64>> {
        use sha2::{Digest, Sha256};
        let mut used = std::collections::HashSet::new();
        let mut counter = 0u64;
        (0..count).map(|group| (0..self.batch_size).map(|slot| {
            let index = group * self.batch_size + slot;
            match self.seed_mode {
                Some(SeedMode::Locked) => first,
                Some(SeedMode::Random) => loop {
                    let seed = if counter == 0 { first } else {
                        let digest = Sha256::new().chain_update(first.to_le_bytes()).chain_update(counter.to_le_bytes()).finalize();
                        automatic_seed(&self.model, u64::from_le_bytes(digest[..8].try_into().unwrap()))
                    };
                    counter += 1;
                    if used.insert(seed) { break seed; }
                },
                _ => seed_of(first, index),
            }
        }).collect()).collect()
    }

    /// Either template marks both prompts as final for exact repetition.
    pub(super) fn has_final_text(&self) -> bool {
        self.template.is_some() || self.negative_template.is_some()
    }

    pub(super) fn unit_count(&self) -> u32 {
        self.count.max(self.loopback_count)
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Ways {
    #[default]
    Random,
    All,
}

impl Ways {
    fn is_random(&self) -> bool {
        *self == Ways::Random
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct LoraRef {
    /// The asset's id.
    pub(crate) asset: String,
    /// From -4 to 4; absent is 0.75.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) weight: Option<f32>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct EmbeddingRef {
    pub(crate) asset: String,
    pub(crate) token: String,
}

/// A LoRA of a prepared recipe as the plan's answer shows it.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub(crate) struct LoraNote {
    #[serde(skip)]
    also_fits: &'static [&'static str],
    pub(crate) asset: String,
    pub(crate) name: String,
    pub(crate) weight: f32,
    /// The LoRA's family; none when nothing says which model it was trained for.
    pub(crate) family: Option<String>,
    /// False for a LoRA allowed without knowing its family: it may not fit the model.
    pub(crate) family_known: bool,
}

/// A picture of the library: a work, or an input handed to the operation. Exactly one of them.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct PictureRef {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) work: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) input: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct SourceRef {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) work: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) input: Option<String>,
    /// The work an input was made from: the parent of the result.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) of: Option<String>,
    /// Restore the uploaded canvas rectangle after Extend generates its margins.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) preserve_alpha: bool,
    /// 0 keeps the source, 1 ignores it; absent is 0.6.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) strength: Option<f32>,
}

impl SourceRef {
    /// The work the result descends from.
    pub(crate) fn parent(&self) -> Option<&str> {
        self.work.as_deref().or(self.of.as_deref())
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct UpscaleAsk {
    pub(crate) factor: u32,
}

/// Pixels added on each side of the source.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Sides {
    #[serde(default)]
    pub(crate) left: u32,
    #[serde(default)]
    pub(crate) right: u32,
    #[serde(default)]
    pub(crate) top: u32,
    #[serde(default)]
    pub(crate) bottom: u32,
}

/// A recipe checked against its model, with every absent field filled.
#[derive(Clone, Debug)]
pub(crate) struct Prepared {
    pub(crate) recipe: Recipe,
    pub(crate) model: Resolved,
    /// The files of the recipe's LoRAs with their weights, in the recipe's order.
    pub(crate) loras: Vec<Lora>,
    pub(crate) lora_notes: Vec<LoraNote>,
    pub(crate) embeddings: Vec<(PathBuf, String)>,
    edit_source_size: Option<(u32, u32)>,
    reference_sizes: Vec<(u32, u32)>,
    /// Why the program makes the picture when the person did not ask for it; never part of the recipe.
    pub(crate) purpose: Option<String>,
    pub(crate) payment: Option<crate::app::cloud_generation::Permit>,
}

fn bad(field: &str, detail: &str) -> CreateError {
    CreateError::Engine(EngineError::BadRequest { field: field.to_string(), detail: detail.to_string() })
}

pub(crate) fn new_seed() -> u64 {
    (uuid::Uuid::new_v4().as_u128() as u64) % SEED_SPACE
}

/// The seed of the picture `index` of a task whose first seed is `first`.
pub(crate) fn seed_of(first: u64, index: u32) -> u64 {
    (first % SEED_SPACE + index as u64) % SEED_SPACE
}

fn file_of(library: &Library, field: &str, work: Option<&str>, input: Option<&str>) -> Result<PathBuf, CreateError> {
    match (work, input) {
        (Some(work), None) => Ok(library.image(work)?),
        (None, Some(input)) => Ok(library.input(input)?),
        _ => Err(bad(field, "exactly one of work and input")),
    }
}

fn size_of(path: &std::path::Path) -> Result<(u32, u32), CreateError> {
    crate::library::dimensions(path).map_err(|error| CreateError::Library(crate::library::LibraryError::Image(format!("{}: {error}", path.display()))))
}

fn alpha_extend_path(recipe: &Recipe, library: &Library) -> Result<Option<PathBuf>, CreateError> {
    let Some(source) = recipe.source.as_ref().filter(|source| source.preserve_alpha) else {
        return Ok(None);
    };
    if recipe.operation != Op::Extend {
        return Err(bad("source.preserve_alpha", "only extend preserves source alpha"));
    }
    let (None, Some(input), Some(parent)) = (source.work.as_deref(), source.input.as_deref(), source.of.as_deref()) else {
        return Err(bad("source", "preserve_alpha requires input and of"));
    };
    let path = library.input(input)?;
    library.image(parent)?;
    if path.extension().and_then(|ext| ext.to_str()) != Some("png") {
        return Err(bad("source.input", "an alpha-preserving extension requires a PNG"));
    }
    Ok(Some(path))
}

fn extend_size((width, height): (u32, u32), sides: Sides) -> Result<(u32, u32), CreateError> {
    let add = |side: u32, before: u32, after: u32| {
        side.checked_add(before)
            .and_then(|total| total.checked_add(after))
            .ok_or_else(|| bad("extend", "expanded dimensions overflow"))
    };
    Ok((add(width, sides.left, sides.right)?, add(height, sides.top, sides.bottom)?))
}

fn check_alpha_extend_target(recipe: &Recipe, (width, height): (u32, u32)) -> Result<(), CreateError> {
    if (recipe.width, recipe.height) != (Some(width), Some(height)) {
        return Err(bad("size", "width and height must equal the input size plus the extend margins"));
    }
    if width > CANVAS_EXTEND_MAX_SIDE || height > CANVAS_EXTEND_MAX_SIDE ||
        u64::from(width) * u64::from(height) > CANVAS_EXTEND_MAX_PIXELS {
        return Err(bad("size", "expanded canvas exceeds the supported size"));
    }
    Ok(())
}

/// Fit both sides together before snapping to the engine's grid.
fn source_default_size(rule: &SizeRule, width: u32, height: u32) -> (u32, u32) {
    let max_pixels = if rule.max_pixels == 0 { SOURCE_PIXEL_CAP } else { rule.max_pixels.min(SOURCE_PIXEL_CAP) };
    let pixels = (u64::from(width) * u64::from(height)).max(1);
    let scale = (max_pixels as f64 / pixels as f64).sqrt()
        .min(rule.max_side as f64 / width.max(height).max(1) as f64)
        .min(1.0);
    SizeRule { max_pixels, ..rule.clone() }.nearest((f64::from(width) * scale).round() as u32, (f64::from(height) * scale).round() as u32)
}

/// The request as the engine will get it, with one-pixel stand-ins for the pictures: enough to check every
/// field against the family without reading a file.
fn shape(recipe: &Recipe, family: &Family) -> Request {
    let mut request = Request::new(
        family.id.clone(),
        recipe.operation.of_engine(),
        recipe.prompt.clone(),
        recipe.width.unwrap_or(0),
        recipe.height.unwrap_or(0),
        recipe.steps.unwrap_or(0),
        recipe.seed.unwrap_or(0),
    );
    request.negative = recipe.negative.clone();
    request.guidance = recipe.guidance;
    request.sampler = recipe.sampler.clone();
    request.scheduler = recipe.scheduler.clone();
    let extending = recipe.operation == Op::Extend;
    request.source = recipe.source.as_ref().map(|source| Source {
        image: Pixels::filled(1, 1, 3, 0),
        strength: if extending {
            // A full-strength flow pass starts with pure noise, so even the
            // unmasked edge is invisible on the first prediction.
            if family.id == "krea2-turbo" { 0.50 } else { 0.80 }
        } else { source.strength.unwrap_or(DEFAULT_STRENGTH) },
    });
    request.mask = (recipe.mask.is_some() || extending).then(|| Mask { image: Pixels::filled(1, 1, 1, 0) });
    request.upscale = recipe.upscale.map(|upscale| Upscale { factor: upscale.factor, model: None });
    request.references = recipe.references.iter().map(|_| Reference { image: Pixels::filled(1, 1, 3, 0), weight: 1.0 }).collect();
    request.preview_every = u32::from(family.caps.preview);
    request.raw = recipe.raw.clone();
    request
}

/// The files of the recipe's LoRAs; a weight left out is filled.
fn loras_of(asked_loras: &mut [LoraRef], assets: &Assets) -> Result<(Vec<Lora>, Vec<LoraNote>), CreateError> {
    let (mut files, mut notes) = (Vec::new(), Vec::new());
    for asked in asked_loras {
        let weight = *asked.weight.get_or_insert(DEFAULT_LORA_WEIGHT);
        if !LORA_WEIGHTS.contains(&weight) {
            return Err(bad("loras", "a weight from -4 to 4"));
        }
        let asset = assets.get(&asked.asset).map_err(|error| match error {
            AssetError::NotFound(id) => CreateError::LoraNotInstalled(id),
            other => CreateError::Assets(other),
        })?;
        if asset.kind != crate::catalog::Kind::Lora {
            return Err(bad("loras", "the asset is not a LoRA"));
        }
        files.push(Lora { path: assets.file(&asset), weight });
        notes.push(LoraNote { also_fits: asset.also_fits, asset: asset.id, name: asset.name, weight, family_known: asset.family.is_some(), family: asset.family });
    }
    Ok((files, notes))
}

fn check_raw(raw: &Map<String, Value>, family: &Family) -> Result<(), CreateError> {
    if let Some(unknown) = raw.keys().find(|key| !family.params.iter().any(|param| &param.key == *key)) {
        return Err(CreateError::UnknownSetting(unknown.clone()));
    }
    Ok(())
}

fn prepare_settings(
    request: &mut Request,
    family: &Family,
    assets: &Assets,
    loras: &mut [LoraRef],
    embeddings: &[EmbeddingRef],
) -> Result<Vec<LoraNote>, CreateError> {
    request.guidance = request.guidance.or(family.defaults.guidance);
    request.sampler = request.sampler.take().or_else(|| family.defaults.sampler.clone());
    request.scheduler = request.scheduler.take().or_else(|| family.defaults.scheduler.clone());
    let (files, notes) = loras_of(loras, assets)?;
    request.lora_ids = notes.iter().map(|note| note.asset.clone()).collect();
    request.loras = files;
    for asked in embeddings {
        let asset = assets.get(&asked.asset).map_err(|error| match error {
            AssetError::NotFound(id) => CreateError::EmbeddingNotInstalled(id),
            other => CreateError::Assets(other),
        })?;
        if asset.kind != crate::catalog::Kind::Embedding {
            return Err(bad("embeddings", &format!("asset {} is not an embedding", asked.asset)));
        }
        if let Some(asset_family) = asset.family.as_deref().filter(|id| *id != family.id.as_str()) {
            return Err(bad("embeddings", &format!("asset {} is for {asset_family}, not {}", asked.asset, family.id)));
        }
        request.embeddings.push((assets.file(&asset), asked.token.clone()));
    }
    validate(family, request).map_err(|error| match error {
        EngineError::Unsupported { family, feature } if feature == "lora" => CreateError::LoraUnsupported { family },
        other => CreateError::Engine(other),
    })?;
    if let Some((note, lora_family)) = notes.iter().filter(|note| !note.also_fits.contains(&family.id.as_str()))
        .find_map(|note| Some((note, note.family.clone().filter(|lora_family| *lora_family != family.id)?))) {
        return Err(CreateError::LoraWrongFamily { asset: note.asset.clone(), name: note.name.clone(), lora_family, model_family: family.id.clone() });
    }
    Ok(notes)
}

pub(crate) fn prepare_canvas_request(deps: &Deps, model_id: &str, request: &mut Request, loras: &[(String, Option<f32>)]) -> Result<Resolved, CreateError> {
    let model = models::resolve(&deps.engines, model_id).ok_or_else(|| CreateError::UnknownModel(model_id.to_owned()))?;
    check_raw(&request.raw, &model.family)?;
    let mut asked: Vec<_> = loras.iter().map(|(asset, weight)| LoraRef { asset: asset.clone(), weight: *weight }).collect();
    prepare_settings(request, &model.family, &deps.assets, &mut asked, &[])?;
    if let Some((asked, _)) = asked.iter().zip(&request.loras).find(|(_, lora)| !lora.path.is_file()) {
        return Err(CreateError::LoraNotInstalled(asked.asset.clone()));
    }
    Ok(model)
}

/// Checks a recipe against its model and fills what it left out.
pub(crate) fn prepare(recipe: Recipe, library: &Library, engines: &Engines, assets: &Assets) -> Result<Prepared, CreateError> {
    let model = models::resolve(engines, &recipe.model).ok_or_else(|| CreateError::UnknownModel(recipe.model.clone()))?;
    let prepared = prepare_for(recipe, model, library, assets)?;
    if prepared.recipe.batch_size > 1 && prepared.recipe.batch_size > engines.batch_limit(&prepared.model.model.engine, &planned(&prepared)) {
        return Err(CreateError::Engine(EngineError::Unsupported { family: prepared.model.family.id.clone(), feature: "batch_size".into() }));
    }
    Ok(prepared)
}

fn prepare_for(mut recipe: Recipe, model: Resolved, library: &Library, assets: &Assets) -> Result<Prepared, CreateError> {
    let family = &model.family;
    if !(1..=MAX_COUNT).contains(&recipe.batch_size) {
        return Err(bad("batch_size", "expected 1 to 64 images in one pass"));
    }
    if recipe.batch_size > 1 && (recipe.operation != Op::Create || recipe.loopback_count > 1) {
        return Err(bad("batch_size", "a joint pass requires text-to-image"));
    }
    if recipe.count > MAX_COUNT / recipe.batch_size || !(1..=MAX_COUNT).contains(&recipe.count) || !(1..=MAX_COUNT).contains(&recipe.loopback_count) {
        return Err(CreateError::BadCount);
    }
    if recipe.loopback_count > 1 {
        if recipe.count != 1 {
            return Err(bad("loopback_count", "a loopback chain cannot be combined with a picture batch"));
        }
        if !matches!(recipe.operation, Op::Refine | Op::Edit) || recipe.source.is_none() {
            return Err(bad("loopback_count", "a loopback chain needs a refinement or edit with a source picture"));
        }
    }
    check_raw(&recipe.raw, family)?;
    let alpha_path = alpha_extend_path(&recipe, library)?;
    let source_size = match (alpha_path.as_deref(), &recipe.source) {
        (Some(path), _) => Some(size_of(path)?),
        (None, Some(source)) => Some(size_of(&file_of(library, "source", source.work.as_deref(), source.input.as_deref())?)?),
        (None, None) => None,
    };
    if let (Some(mask), Some((width, height))) = (&recipe.mask, source_size) {
        if size_of(&file_of(library, "mask", mask.work.as_deref(), mask.input.as_deref())?)? != (width, height) {
            return Err(CreateError::MaskSize { width, height });
        }
    }
    let reference_sizes = recipe.references.iter().map(|reference| {
        size_of(&file_of(library, "references", reference.work.as_deref(), reference.input.as_deref())?)
    }).collect::<Result<Vec<_>, CreateError>>()?;
    if recipe.extend_context.is_some() && recipe.operation != Op::Extend {
        return Err(bad("extend_context", "only valid for an extension"));
    }
    match (recipe.operation, recipe.extend, source_size) {
        (Op::Extend, Some(sides), Some((width, height))) => {
            if sides == Sides::default() {
                return Err(bad("extend", "at least one side to add"));
            }
            if recipe.mask.is_some() {
                return Err(bad("mask", "an extension makes its own mask"));
            }
            let target = extend_size((width, height), sides)?;
            if alpha_path.is_some() {
                check_alpha_extend_target(&recipe, target)?;
            }
            recipe.width = Some(target.0);
            recipe.height = Some(target.1);
        }
        (Op::Extend, None, _) => return Err(bad("extend", "the sides to add")),
        (Op::Extend, Some(_), None) => return Err(bad("source", "the operation needs a source picture")),
        (_, Some(_), _) => return Err(bad("extend", "only the extend operation takes it")),
        (_, None, _) => {}
    }
    let (default_width, default_height) = match source_size {
        Some((width, height)) if recipe.width.is_none() && recipe.height.is_none()
            && matches!(recipe.operation, Op::Refine | Op::Edit) =>
        {
            source_default_size(&family.size, width, height)
        }
        Some(size) => size,
        None => (family.defaults.width, family.defaults.height),
    };
    recipe.width.get_or_insert(default_width);
    recipe.height.get_or_insert(default_height);
    recipe.steps.get_or_insert(family.defaults.steps);
    if let Some(source) = recipe.source.as_mut().filter(|_| matches!(recipe.operation, Op::Refine | Op::Fill | Op::Edit)) {
        // OpenRouter receives an edit instruction and an input image, not a local denoise setting.
        let default_strength = if family.id.starts_with("cloud:openrouter:") { 1.0 } else { DEFAULT_STRENGTH };
        source.strength.get_or_insert(default_strength);
    }
    recipe.seed = Some(recipe.seed.map_or_else(|| new_model_seed(&recipe.model), |seed| seed % SEED_SPACE));
    let mut request = shape(&recipe, family);
    let lora_notes = prepare_settings(&mut request, family, assets, &mut recipe.loras, &recipe.embeddings)?;
    if let Some(path) = alpha_path {
        let rgba = read_pixels(&path, 4)?;
        if source_size != Some((rgba.width, rgba.height)) {
            return Err(bad("source.input", "input dimensions changed while preparing the extension"));
        }
    }
    if let (Op::Fill, Some(source_size)) = (recipe.operation, source_size) {
        // The engine copies unmasked pixels back from the original coordinate grid.
        if (request.width, request.height) != source_size {
            return Err(bad("size", "a masked fill must keep the dimensions of the source picture"));
        }
    }
    recipe.guidance = request.guidance;
    recipe.sampler = request.sampler;
    recipe.scheduler = request.scheduler;
    let edit_source_size = source_size.filter(|_| recipe.operation == Op::Edit);
    Ok(Prepared { recipe, model, loras: request.loras, lora_notes, embeddings: request.embeddings, edit_source_size, reference_sizes, purpose: None, payment: None })
}

/// The planner needs reference geometry, not RGB data. Execution replaces these stand-ins.
pub(crate) fn planned(prepared: &Prepared) -> Request {
    let mut request = shape(&prepared.recipe, &prepared.model.family);
    if let Some(window) = super::outpaint::Window::for_recipe(&prepared.recipe, &prepared.model.family.size) {
        request.width = window.width;
        request.height = window.height;
    }
    request.lora_ids = prepared.lora_notes.iter().map(|note| note.asset.clone()).collect();
    request.loras = prepared.loras.clone();
    request.embeddings = prepared.embeddings.clone();
    if let (Some((width, height)), Some(source)) = (prepared.edit_source_size, &mut request.source) {
        source.image = Pixels { width, height, channels: 3, data: Vec::new() };
    }
    for (reference, &(width, height)) in request.references.iter_mut().zip(&prepared.reference_sizes) {
        reference.image = Pixels { width, height, channels: 3, data: Vec::new() };
    }
    request
}

/// A prepared recipe whose text was written when the pictures were queued, checked against its family again: a
/// style may have brought a negative part the model does not take.
pub(super) fn recheck(prepared: &Prepared) -> Result<(), CreateError> {
    let family = &prepared.model.family;
    validate(family, &planned(prepared)).map_err(CreateError::Engine)
}

/// The source on a canvas larger by `sides`, the new edges filled with the nearest pixel of the source, and the
/// mask of the new edges: 255 where the engine draws, 0 over the source.
fn extended(source: &Pixels, sides: Sides) -> (Pixels, Pixels) {
    let (width, height) = (source.width + sides.left + sides.right, source.height + sides.top + sides.bottom);
    let channels = source.channels as usize;
    let mut canvas = Vec::with_capacity(width as usize * height as usize * channels);
    let mut mask = Vec::with_capacity(width as usize * height as usize);
    for y in 0..height {
        let from_y = y.saturating_sub(sides.top).min(source.height - 1);
        for x in 0..width {
            let from_x = x.saturating_sub(sides.left).min(source.width - 1);
            canvas.extend_from_slice(source.pixel(from_x, from_y));
            let inside = x >= sides.left && x < sides.left + source.width && y >= sides.top && y < sides.top + source.height;
            mask.push(if inside { 0 } else { 255 });
        }
    }
    (
        Pixels { width, height, channels: source.channels, data: canvas },
        Pixels { width, height, channels: 1, data: mask },
    )
}

/// A whole-image refinement requires the source to match the requested canvas.
fn refine_pixels(image: Pixels, (width, height): (u32, u32)) -> Pixels {
    if (image.width, image.height) == (width, height) {
        return image;
    }
    let picture = image::RgbImage::from_raw(image.width, image.height, image.data).expect("valid source pixels");
    let data = image::imageops::resize(&picture, width, height, image::imageops::FilterType::Triangle).into_raw();
    Pixels { width, height, channels: 3, data }
}

#[derive(Debug)]
pub(super) struct ExtendAlpha {
    source: Pixels,
    sides: Sides,
    target: (u32, u32),
}

impl ExtendAlpha {
    pub(super) fn restore(&self, image: Pixels) -> Result<Pixels, CreateError> {
        let (width, height) = self.target;
        let invalid = || EngineError::Backend {
            code: "extend_output".into(),
            detail: format!("expected {width}x{height} RGB or RGBA pixels"),
        };
        if (image.width, image.height) != self.target || !matches!(image.channels, 3 | 4) {
            return Err(invalid().into());
        }
        let mut image = Pixels::new(width, height, image.channels, image.data).ok_or_else(invalid)?;
        if image.channels == 3 {
            image.data = image.data.as_chunks::<3>().0.iter().flat_map(|rgb| [rgb[0], rgb[1], rgb[2], 255]).collect();
            image.channels = 4;
        }
        let row_bytes = self.source.width as usize * 4;
        let stride = width as usize * 4;
        let start = self.sides.top as usize * stride + self.sides.left as usize * 4;
        for (y, row) in self.source.data.chunks_exact(row_bytes).enumerate() {
            let at = start + y * stride;
            image.data[at..at + row_bytes].copy_from_slice(row);
        }
        Ok(image)
    }
}

/// The engine request and any source pixels needed to preserve the original rectangle after generation.
pub(super) fn request(prepared: &Prepared, library: &Library) -> Result<(Request, Option<ExtendAlpha>), CreateError> {
    let recipe = &prepared.recipe;
    // a LoRA deleted while the picture waited in the queue: the picture is not made without it
    if let Some((asked, _)) = recipe.loras.iter().zip(&prepared.loras).find(|(_, lora)| !lora.path.is_file()) {
        return Err(CreateError::LoraNotInstalled(asked.asset.clone()));
    }
    if let Some((asked, _)) = recipe.embeddings.iter().zip(&prepared.embeddings).find(|(_, (path, _))| !path.is_file()) {
        return Err(CreateError::EmbeddingNotInstalled(asked.asset.clone()));
    }
    let mut request = planned(prepared);
    // The model processes a strip. Validate the source against the full
    // output, not the smaller denoising window used for the memory plan.
    let target = (recipe.width.unwrap_or(request.width), recipe.height.unwrap_or(request.height));
    let alpha = if let Some(path) = alpha_extend_path(recipe, library)? {
        let sides = recipe.extend.ok_or_else(|| bad("extend", "the sides to add"))?;
        let size = size_of(&path)?;
        check_alpha_extend_target(recipe, extend_size(size, sides)?)?;
        let source = read_pixels(&path, 4)?;
        if (source.width, source.height) != size {
            return Err(bad("source.input", "input dimensions changed while reading the extension"));
        }
        Some(ExtendAlpha { source, sides, target })
    } else {
        None
    };
    if let (Some(source), Some(asked)) = (request.source.as_mut(), &recipe.source) {
        let image = if let Some(alpha) = &alpha {
            let Pixels { width, height, data, .. } = &alpha.source;
            Pixels {
                width: *width,
                height: *height,
                channels: 3,
                data: data.as_chunks::<4>().0.iter().flat_map(|rgba| [rgba[0], rgba[1], rgba[2]]).collect(),
            }
        } else {
            read_pixels(&file_of(library, "source", asked.work.as_deref(), asked.input.as_deref())?, 3)?
        };
        source.image = if recipe.operation == Op::Refine { refine_pixels(image, target) } else { image };
    }
    if let (Some(mask), Some(asked)) = (request.mask.as_mut(), &recipe.mask) {
        mask.image = read_pixels(&file_of(library, "mask", asked.work.as_deref(), asked.input.as_deref())?, 1)?;
    }
    for (reference, asked) in request.references.iter_mut().zip(&recipe.references) {
        reference.image = read_pixels(&file_of(library, "references", asked.work.as_deref(), asked.input.as_deref())?, 3)?;
    }
    if let (Op::Extend, Some(sides), Some(source)) = (recipe.operation, recipe.extend, request.source.as_mut()) {
        if extend_size((source.image.width, source.image.height), sides)? != target {
            return Err(bad("size", "input dimensions changed while preparing the extension"));
        }
        let (canvas, mask) = extended(&source.image, sides);
        source.image = canvas;
        request.mask = Some(Mask { image: mask });
    }
    Ok((request, alpha))
}

impl From<EngineError> for CreateError {
    fn from(error: EngineError) -> Self {
        CreateError::Engine(error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloud_random_seeds_fit_signed_32_bits_and_replay_without_changing_fixed_seeds() {
        let mut recipe: Recipe = serde_json::from_value(serde_json::json!({
            "model":"cloud:openrouter:bytedance-seed/seedream-5-0-lite", "prompt":"teapot"
        })).unwrap();
        let original = 1_101_535_231_816_425;
        let first = automatic_seed(&recipe.model, original);
        recipe.seed_mode = Some(SeedMode::Random);
        let series = recipe.seed_groups(first, 64);
        assert_eq!(series, recipe.seed_groups(first, 64));
        assert!(series.iter().flatten().all(|&seed| seed <= i32::MAX as u64));
        recipe.seed_mode = Some(SeedMode::Locked);
        assert_eq!(recipe.seed_groups(original, 1), vec![vec![original]]);
        recipe.model = "mock".into();
        assert_eq!(automatic_seed(&recipe.model, original), original);
    }

    #[test]
    fn a_prepared_recipe_keeps_resolved_controls_when_family_defaults_change() {
        use serde_json::json;
        let root = tempfile::tempdir().unwrap();
        let (library, engines, assets) = (Library::new(root.path().join("data")), Engines::bare(), Assets::new(root.path()));
        let mut model = models::resolve(&engines, "mock").unwrap();
        let first = &mut model.family.defaults;
        first.width = 96;
        first.height = 72;
        first.steps = 8;
        first.guidance = Some(3.75);
        first.sampler = Some("euler".into());
        first.scheduler = Some("simple".into());
        let asked: Recipe = serde_json::from_value(json!({
            "model":"mock", "seed": 42103, "prompt":"kite", "negative":"grain", "raw":{"detail":5}
        })).unwrap();
        let initial = prepare_for(asked, model, &library, &assets).unwrap();
        let bytes = serde_json::to_vec(&initial.recipe).unwrap();
        let mut changed = models::resolve(&engines, "mock").unwrap();
        let later = &mut changed.family.defaults;
        later.guidance = Some(1.0);
        later.sampler = Some("dpm++2m".into());
        later.scheduler = Some("karras".into());
        later.steps = 20;
        let restored = prepare_for(serde_json::from_slice(&bytes).unwrap(), changed, &library, &assets).unwrap();
        let (sent, _) = request(&restored, &library).unwrap();
        assert_eq!((sent.width, sent.height, sent.steps, sent.seed), (96, 72, 8, 42103));
        assert_eq!(sent.guidance, Some(3.75));
        assert_eq!(sent.sampler.as_deref(), Some("euler"));
        assert_eq!(sent.scheduler.as_deref(), Some("simple"));
        assert_eq!(sent.negative.as_deref(), Some("grain"));
        assert_eq!(sent.raw["detail"], 5);
    }

    #[test]
    fn planned_edit_keeps_input_geometry_and_embedding() {
        use serde_json::json;

        let root = tempfile::tempdir().unwrap();
        let (library, engines, assets) = (Library::new(root.path().join("data")), Engines::bare(), Assets::new(root.path()));
        let embedding = root.path().join("models/embedding/other/kite.safetensors");
        std::fs::create_dir_all(embedding.parent().unwrap()).unwrap();
        std::fs::write(&embedding, crate::assets::tests::tiny_safetensors(json!({}))).unwrap();
        assets.scan().unwrap();
        let listed = assets.scan().unwrap().assets;
        let asset = listed.iter().find(|asset| asset.file.ends_with("kite.safetensors")).unwrap();
        let input = |width, height| {
            let mut bytes = std::io::Cursor::new(Vec::new());
            image::DynamicImage::ImageRgb8(image::RgbImage::new(width, height))
                .write_to(&mut bytes, image::ImageFormat::Png).unwrap();
            library.add_input(bytes.get_ref()).unwrap().id
        };
        let asked = serde_json::from_value(json!({
            "model": "mock", "operation": "edit", "width": 128, "height": 128, "prompt": "a kite",
            "source": { "input": input(64, 96) },
            "references": [{ "input": input(80, 48) }, { "input": input(40, 72) }],
            "embeddings": [{ "asset": asset.id, "token": "kite-token" }],
        })).unwrap();
        let mut model = models::resolve(&engines, "mock").unwrap();
        model.family.caps.edit_by_words = true;
        model.family.caps.references = 2;
        model.family.caps.embeddings = true;
        let prepared = prepare_for(asked, model, &library, &assets).unwrap();
        let expected = [(embedding, "kite-token".to_string())];
        let planned = planned(&prepared);
        let (delivered, _) = request(&prepared, &library).unwrap();
        assert_eq!(prepared.embeddings, expected);
        assert_eq!(planned.embeddings, expected);
        assert_eq!(delivered.embeddings, expected);

        let images = |request: Request| request.source.into_iter().map(|source| source.image)
            .chain(request.references.into_iter().map(|reference| reference.image)).collect::<Vec<_>>();
        let planned = images(planned);
        let delivered = images(delivered);
        assert_eq!(planned.iter().map(|image| (image.width, image.height)).collect::<Vec<_>>(), [(64, 96), (80, 48), (40, 72)]);
        assert_eq!(planned.len(), delivered.len());
        for (shape, pixels) in planned.iter().zip(&delivered) {
            assert_eq!((shape.width, shape.height, shape.channels), (pixels.width, pixels.height, pixels.channels));
            assert!(shape.data.is_empty());
            assert_eq!(pixels.data.len(), pixels.width as usize * pixels.height as usize * 3);
        }
    }

    #[test]
    fn an_implicit_edit_size_is_bounded_and_an_explicit_size_is_checked_as_asked() {
        use serde_json::json;
        let root = tempfile::tempdir().unwrap();
        let (library, engines, assets) = (Library::new(root.path().join("data")), Engines::bare(), Assets::new(root.path()));
        let mut bytes = std::io::Cursor::new(Vec::new());
        let mut pixels = image::GrayImage::new(4096, 2304);
        pixels.put_pixel(0, 0, image::Luma([71]));
        image::DynamicImage::ImageLuma8(pixels)
            .write_to(&mut bytes, image::ImageFormat::Png).unwrap();
        let source = library.add_input(bytes.get_ref()).unwrap();
        let mut asked = json!({"model": "mock", "operation": "refine", "prompt": "a kite", "source": {"input": source.id}});
        let read = |asked: &Value| serde_json::from_value::<Recipe>(asked.clone()).unwrap();

        let prepared = prepare(read(&asked), &library, &engines, &assets).unwrap();
        let plan = planned(&prepared);
        assert_eq!((plan.width, plan.height), (2728, 1536));
        let delivered = request(&prepared, &library).unwrap().0.source.unwrap().image;
        assert_eq!((delivered.width, delivered.height), (plan.width, plan.height));
        let rule = &prepared.model.family.size;
        assert!(rule.accepts(plan.width, plan.height));
        assert!(u64::from(plan.width) * u64::from(plan.height) <= SOURCE_PIXEL_CAP);
        assert_eq!(source_default_size(rule, 1024, 768), (1024, 768));
        assert_eq!(source_default_size(rule, 12_000, 3_000), (4096, 1024));
        assert_eq!(source_default_size(&SizeRule { max_pixels: 1024 * 1024, ..rule.clone() }, 4096, 4096), (1024, 1024));

        asked["width"] = json!(3200);
        asked["height"] = json!(1800);
        let explicit = planned(&prepare(read(&asked), &library, &engines, &assets).unwrap());
        assert_eq!((explicit.width, explicit.height), (3200, 1800));

        for invalid in [0, 3199, 4097] {
            asked["width"] = json!(invalid);
            assert!(matches!(
                prepare(read(&asked), &library, &engines, &assets),
                Err(CreateError::Engine(EngineError::GeometryRefused { requested, .. })) if requested.width == invalid
            ));
        }

        let mut fill = json!({"model": "mock", "operation": "fill", "source": {"input": source.id}, "mask": {"input": source.id}});
        let prepared = prepare(read(&fill), &library, &engines, &assets).unwrap();
        let (delivered, _) = request(&prepared, &library).unwrap();
        let (image, mask) = (delivered.source.unwrap().image, delivered.mask.unwrap().image);
        assert_eq!((delivered.width, delivered.height), (4096, 2304));
        assert_eq!((image.width, image.height, image.channels, image.pixel(0, 0)), (4096, 2304, 3, &[71, 71, 71][..]));
        assert_eq!((mask.width, mask.height, mask.channels, mask.pixel(0, 0)), (4096, 2304, 1, &[71][..]));

        fill["width"] = json!(4096);
        fill["height"] = json!(2304);
        assert!(prepare(read(&fill), &library, &engines, &assets).is_ok());
        fill["width"] = json!(2048);
        assert!(matches!(
            prepare(read(&fill), &library, &engines, &assets),
            Err(CreateError::Engine(EngineError::BadRequest { field, .. })) if field == "size"
        ));
    }

    #[test]
    fn an_extension_keeps_the_source_where_it_was_and_masks_only_the_new_edges() {
        let mut source = Pixels::filled(2, 2, 3, 0);
        source.data.copy_from_slice(&[10, 10, 10, 20, 20, 20, 30, 30, 30, 40, 40, 40]);
        let (canvas, mask) = extended(&source, Sides { left: 1, right: 2, top: 1, bottom: 0 });
        assert_eq!((canvas.width, canvas.height, mask.width, mask.height), (5, 3, 5, 3));
        assert_eq!(canvas.pixel(1, 1), &[10, 10, 10]);
        assert_eq!(canvas.pixel(2, 2), &[40, 40, 40]);
        assert_eq!(canvas.pixel(0, 0), &[10, 10, 10], "a new edge starts from the nearest pixel of the source");
        assert_eq!(canvas.pixel(4, 2), &[40, 40, 40]);
        let row = |y: u32| (0..5).map(|x| mask.pixel(x, y)[0]).collect::<Vec<_>>();
        assert_eq!(row(0), [255, 255, 255, 255, 255]);
        assert_eq!(row(1), [255, 0, 0, 255, 255]);
        assert_eq!(row(2), [255, 0, 0, 255, 255]);
    }


    #[test]
    fn a_lora_of_a_recipe_becomes_its_file_or_is_refused_by_code() {
        use serde_json::json;
        let root = tempfile::tempdir().unwrap();
        let (library, engines, assets) = (Library::new(root.path().join("data")), Engines::bare(), Assets::new(root.path()));
        for (rel, mark) in [("models/lora/krea2-turbo/known.safetensors", "known"), ("models/lora/other/unknown.safetensors", "unknown")] {
            let path = root.path().join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, crate::assets::tests::tiny_safetensors(json!({ "made_for": mark }))).unwrap();
        }
        assets.scan().unwrap();
        let listed = assets.scan().unwrap().assets;
        let id_of = |name: &str| listed.iter().find(|asset| asset.file.ends_with(name)).unwrap().id.clone();
        let (known, unknown) = (id_of("known.safetensors"), id_of("unknown.safetensors"));
        let ask = |loras: Value| -> Recipe { serde_json::from_value(json!({ "model": "mock", "prompt": "a kite", "loras": loras })).unwrap() };
        let mut model = models::resolve(&engines, "mock").unwrap();
        let own_family = model.family.id.clone();

        let refused = prepare_for(ask(json!([{ "asset": known }])), model.clone(), &library, &assets).unwrap_err();
        assert_eq!(refused, CreateError::LoraUnsupported { family: own_family.clone() }, "the engine contract's refusal, by its own code");
        assert_eq!((refused.code(), refused.is_refusal()), ("lora_unsupported", true));

        model.family.caps.lora = true;
        for missing in ["0".repeat(32), "not an id".to_string()] {
            let refused = prepare_for(ask(json!([{ "asset": missing }])), model.clone(), &library, &assets).unwrap_err();
            assert_eq!((refused.code(), refused.details()["asset"].as_str()), ("lora_not_installed", Some(missing.as_str())));
        }
        let refused = prepare_for(ask(json!([{ "asset": unknown }, { "asset": known }])), model.clone(), &library, &assets).unwrap_err();
        assert_eq!(refused.code(), "lora_wrong_family");
        assert_eq!((refused.details()["lora_family"].as_str(), refused.details()["model_family"].as_str(), refused.details()["asset"].as_str()), (Some("krea2-turbo"), Some(own_family.as_str()), Some(known.as_str())));
        for weight in [4.5, -4.01] {
            assert_eq!(prepare_for(ask(json!([{ "asset": unknown, "weight": weight }])), model.clone(), &library, &assets).unwrap_err().code(), "bad_request");
        }

        // a LoRA whose family nothing names is let through and says so
        let prepared = prepare_for(ask(json!([{ "asset": unknown }])), model.clone(), &library, &assets).unwrap();
        assert_eq!(prepared.recipe.loras, [LoraRef { asset: unknown.clone(), weight: Some(0.75) }], "the weight left out is 0.75");
        assert_eq!(prepared.lora_notes[0], LoraNote { also_fits: &[], asset: unknown.clone(), name: "unknown".into(), weight: 0.75, family: None, family_known: false });
        assert_eq!(planned(&prepared).loras, [Lora { path: root.path().join("models/lora/other/unknown.safetensors"), weight: 0.75 }]);

        // the model of the LoRA's own family takes both, in the recipe's order, with the weights asked
        model.family.id = "krea2-turbo".into();
        let prepared = prepare_for(ask(json!([{ "asset": known, "weight": -1.5 }, { "asset": unknown, "weight": 4.0 }])), model, &library, &assets).unwrap();
        let sent = request(&prepared, &library).unwrap().0.loras;
        assert_eq!(sent.iter().map(|lora| (lora.path.file_name().unwrap().to_string_lossy().into_owned(), lora.weight)).collect::<Vec<_>>(), [("known.safetensors".to_string(), -1.5), ("unknown.safetensors".to_string(), 4.0)]);
        assert!(prepared.lora_notes[0].family_known && !prepared.lora_notes[1].family_known);
        let kept = serde_json::to_value(&prepared.recipe).unwrap();
        assert_eq!(kept["loras"], json!([{ "asset": known, "weight": -1.5 }, { "asset": unknown, "weight": 4.0 }]), "a work keeps ids and weights, never a path");
        assert_eq!(serde_json::from_value::<Recipe>(kept).unwrap(), prepared.recipe);

        // the engine names a file; the window gets the asset the person picked, and the words in its language
        let file = prepared.loras[1].path.display().to_string();
        use crate::app::Localize;
        use crate::create::engine_error;
        let refused = engine_error(&prepared, EngineError::LoraNotMatching { path: file.clone(), family: "krea2-turbo".into(), detail: "no key".into() });
        assert_eq!((refused.code(), refused.is_refusal(), refused.details()["asset"].as_str()), ("lora_not_matching", true, Some(unknown.as_str())));
        assert!(refused.localize().contains("unknown"), "the text names the LoRA");
        let unused = engine_error(&prepared, EngineError::LoraNotApplied { path: file });
        assert_eq!((unused.code(), unused.is_refusal(), unused.details()["asset"].as_str()), ("lora_not_applied", false, Some(unknown.as_str())));

        // deleted while the picture waited: it is not made without the LoRA
        std::fs::remove_file(root.path().join("models/lora/krea2-turbo/known.safetensors")).unwrap();
        assert_eq!(request(&prepared, &library).unwrap_err(), CreateError::LoraNotInstalled(known));
    }
}
