//! A recipe: what a person asked for, enough to repeat it. It names works and inputs of the library by their
//! ids, never a path of this computer.

use std::path::PathBuf;

use art_engine_api::{validate, EngineError, Family, Mask, Operation, Pixels, Reference, Request, Source, Upscale};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::CreateError;
use crate::engines::Engines;
use crate::library::{read_pixels, Library};
use crate::models::{self, Resolved};

/// The most pictures one press of the button makes.
pub(crate) const MAX_COUNT: u32 = 64;
/// Seeds stay whole numbers a window's script holds exactly.
const SEED_SPACE: u64 = 1 << 53;
const DEFAULT_STRENGTH: f32 = 0.6;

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
    #[serde(default = "one", skip_serializing_if = "is_one")]
    pub(crate) count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) source: Option<SourceRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) mask: Option<PictureRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) upscale: Option<UpscaleAsk>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) extend: Option<Sides>,
    /// Pictures the model looks at while it follows the words: a person, a thing, a style.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) references: Vec<PictureRef>,
    /// Settings only this model's engine knows, by the keys of its manifest.
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub(crate) raw: Map<String, Value>,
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
}

fn bad(field: &str, detail: &str) -> CreateError {
    CreateError::Engine(EngineError::BadRequest { field: field.to_string(), detail: detail.to_string() })
}

fn new_seed() -> u64 {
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
    image::image_dimensions(path).map_err(|error| CreateError::Library(crate::library::LibraryError::Image(format!("{}: {error}", path.display()))))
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
        strength: if extending { 1.0 } else { source.strength.unwrap_or(DEFAULT_STRENGTH) },
    });
    request.mask = (recipe.mask.is_some() || extending).then(|| Mask { image: Pixels::filled(1, 1, 1, 0) });
    request.upscale = recipe.upscale.map(|upscale| Upscale { factor: upscale.factor, model: None });
    request.references = recipe.references.iter().map(|_| Reference { image: Pixels::filled(1, 1, 3, 0), weight: 1.0 }).collect();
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
        Some(source) => Some(size_of(&file_of(library, "source", source.work.as_deref(), source.input.as_deref())?)?),
        None => None,
    };
    if let (Some(mask), Some((width, height))) = (&recipe.mask, source_size) {
        if size_of(&file_of(library, "mask", mask.work.as_deref(), mask.input.as_deref())?)? != (width, height) {
            return Err(CreateError::MaskSize { width, height });
        }
    }
    for reference in &recipe.references {
        size_of(&file_of(library, "references", reference.work.as_deref(), reference.input.as_deref())?)?;
    }
    match (recipe.operation, recipe.extend, source_size) {
        (Op::Extend, Some(sides), Some((width, height))) => {
            if sides == Sides::default() {
                return Err(bad("extend", "at least one side to add"));
            }
            if recipe.mask.is_some() {
                return Err(bad("mask", "an extension makes its own mask"));
            }
            recipe.width = Some(width + sides.left + sides.right);
            recipe.height = Some(height + sides.top + sides.bottom);
        }
        (Op::Extend, None, _) => return Err(bad("extend", "the sides to add")),
        (Op::Extend, Some(_), None) => return Err(bad("source", "the operation needs a source picture")),
        (_, Some(_), _) => return Err(bad("extend", "only the extend operation takes it")),
        (_, None, _) => {}
    }
    let (default_width, default_height) = source_size.unwrap_or((family.defaults.width, family.defaults.height));
    recipe.width.get_or_insert(default_width);
    recipe.height.get_or_insert(default_height);
    recipe.steps.get_or_insert(family.defaults.steps);
    recipe.guidance = recipe.guidance.or(family.defaults.guidance);
    recipe.sampler = recipe.sampler.or_else(|| family.defaults.sampler.clone());
    recipe.scheduler = recipe.scheduler.or_else(|| family.defaults.scheduler.clone());
    if let Some(source) = recipe.source.as_mut().filter(|_| matches!(recipe.operation, Op::Refine | Op::Fill | Op::Edit)) {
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

/// The request of a prepared recipe with its pictures read from the library.
pub(crate) fn request(prepared: &Prepared, library: &Library) -> Result<Request, CreateError> {
    let recipe = &prepared.recipe;
    let mut request = shape(recipe, &prepared.model.family);
    if let (Some(source), Some(asked)) = (request.source.as_mut(), &recipe.source) {
        source.image = read_pixels(&file_of(library, "source", asked.work.as_deref(), asked.input.as_deref())?, 3)?;
    }
    if let (Some(mask), Some(asked)) = (request.mask.as_mut(), &recipe.mask) {
        mask.image = read_pixels(&file_of(library, "mask", asked.work.as_deref(), asked.input.as_deref())?, 1)?;
    }
    for (reference, asked) in request.references.iter_mut().zip(&recipe.references) {
        reference.image = read_pixels(&file_of(library, "references", asked.work.as_deref(), asked.input.as_deref())?, 3)?;
    }
    if let (Op::Extend, Some(sides), Some(source)) = (recipe.operation, recipe.extend, request.source.as_mut()) {
        let (canvas, mask) = extended(&source.image, sides);
        source.image = canvas;
        request.mask = Some(Mask { image: mask });
    }
    Ok(request)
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
}
