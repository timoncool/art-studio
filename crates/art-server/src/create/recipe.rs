//! A recipe: what a person asked for, enough to repeat it. It names works of the library, never a path of this
//! computer.

use art_engine_api::{validate, EngineError, Family, Mask, Operation, Pixels, Request, Source, Upscale};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::CreateError;
use crate::engines::Engines;
use crate::library::Library;
use crate::models::{self, Resolved};

/// The most pictures one press of the button makes.
pub(crate) const MAX_COUNT: u32 = 64;
/// Seeds stay whole numbers a window's script holds exactly.
const SEED_SPACE: u64 = 1 << 53;

fn create() -> Operation {
    Operation::Create
}

fn one() -> u32 {
    1
}

fn is_one(count: &u32) -> bool {
    *count == 1
}

/// A field that is absent is filled from the model's own defaults when the recipe is prepared; a prepared
/// recipe has every one of them and is what a work keeps.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Recipe {
    pub(crate) model: String,
    #[serde(default = "create")]
    pub(crate) operation: Operation,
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
    #[serde(default = "one", skip_serializing_if = "is_one")]
    pub(crate) count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) source: Option<SourceRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) mask: Option<WorkRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) upscale: Option<UpscaleAsk>,
    /// Settings only this model's engine knows, by the keys of its manifest.
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub(crate) raw: Map<String, Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct SourceRef {
    pub(crate) work: String,
    /// 0 keeps the source, 1 ignores it; absent is 0.6.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) strength: Option<f32>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct WorkRef {
    pub(crate) work: String,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct UpscaleAsk {
    pub(crate) factor: u32,
}

const DEFAULT_STRENGTH: f32 = 0.6;

/// A recipe checked against its model, with every absent field filled.
#[derive(Clone, Debug)]
pub(crate) struct Prepared {
    pub(crate) recipe: Recipe,
    pub(crate) model: Resolved,
}

pub(crate) fn operation_name(operation: Operation) -> &'static str {
    match operation {
        Operation::Create => "create",
        Operation::Refine => "refine",
        Operation::Fill => "fill",
        Operation::Edit => "edit",
        Operation::Upscale => "upscale",
    }
}

fn new_seed() -> u64 {
    (uuid::Uuid::new_v4().as_u128() as u64) % SEED_SPACE
}

/// The seed of the picture `index` of a task whose first seed is `first`.
pub(crate) fn seed_of(first: u64, index: u32) -> u64 {
    (first % SEED_SPACE + index as u64) % SEED_SPACE
}

fn size_of(library: &Library, work: &str) -> Result<(u32, u32), CreateError> {
    let path = library.image(work)?;
    image::image_dimensions(&path).map_err(|error| CreateError::Library(crate::library::LibraryError::Image(format!("{}: {error}", path.display()))))
}

/// The request as the engine will get it, with one-pixel stand-ins for the pictures: enough to check every
/// field against the family without reading a file.
fn shape(recipe: &Recipe, family: &Family) -> Request {
    let mut request = Request::new(
        family.id.clone(),
        recipe.operation,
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
    request.source = recipe.source.as_ref().map(|source| Source { image: Pixels::filled(1, 1, 3, 0), strength: source.strength.unwrap_or(DEFAULT_STRENGTH) });
    request.mask = recipe.mask.as_ref().map(|_| Mask { image: Pixels::filled(1, 1, 1, 0) });
    request.upscale = recipe.upscale.map(|upscale| Upscale { factor: upscale.factor, model: None });
    request.preview_every = u32::from(family.caps.preview);
    request.raw = recipe.raw.clone();
    request
}

/// Checks a recipe against its model and fills what it left out. Nothing is loaded and no picture is read.
pub(crate) fn prepare(mut recipe: Recipe, library: &Library, engines: &Engines) -> Result<Prepared, CreateError> {
    let model = models::resolve(engines, &recipe.model).ok_or_else(|| CreateError::UnknownModel(recipe.model.clone()))?;
    let family = &model.family;
    if !(1..=MAX_COUNT).contains(&recipe.count) {
        return Err(CreateError::BadCount);
    }
    if let Some(unknown) = recipe.raw.keys().find(|key| !family.params.iter().any(|param| &param.key == *key)) {
        return Err(CreateError::UnknownSetting(unknown.clone()));
    }
    let source_size = match &recipe.source {
        Some(source) => Some(size_of(library, &source.work)?),
        None => None,
    };
    if let (Some(mask), Some((width, height))) = (&recipe.mask, source_size) {
        if size_of(library, &mask.work)? != (width, height) {
            return Err(CreateError::MaskSize { width, height });
        }
    }
    let (default_width, default_height) = source_size.unwrap_or((family.defaults.width, family.defaults.height));
    recipe.width.get_or_insert(default_width);
    recipe.height.get_or_insert(default_height);
    recipe.steps.get_or_insert(family.defaults.steps);
    recipe.guidance = recipe.guidance.or(family.defaults.guidance);
    recipe.sampler = recipe.sampler.or_else(|| family.defaults.sampler.clone());
    recipe.scheduler = recipe.scheduler.or_else(|| family.defaults.scheduler.clone());
    if let Some(source) = recipe.source.as_mut() {
        source.strength.get_or_insert(DEFAULT_STRENGTH);
    }
    recipe.seed = Some(recipe.seed.map_or_else(new_seed, |seed| seed % SEED_SPACE));
    validate(family, &shape(&recipe, family))?;
    Ok(Prepared { recipe, model })
}

/// The request of a prepared recipe with the same stand-ins: what a plan is asked with.
pub(crate) fn planned(prepared: &Prepared) -> Request {
    shape(&prepared.recipe, &prepared.model.family)
}

/// The request of a prepared recipe with its pictures read from the library.
pub(crate) fn request(prepared: &Prepared, library: &Library) -> Result<Request, CreateError> {
    let mut request = shape(&prepared.recipe, &prepared.model.family);
    if let (Some(source), Some(asked)) = (request.source.as_mut(), &prepared.recipe.source) {
        source.image = library.pixels(&asked.work)?;
    }
    if let (Some(mask), Some(asked)) = (request.mask.as_mut(), &prepared.recipe.mask) {
        mask.image = crate::library::read_pixels(&library.image(&asked.work)?, 1)?;
    }
    Ok(request)
}

impl From<EngineError> for CreateError {
    fn from(error: EngineError) -> Self {
        CreateError::Engine(error)
    }
}
