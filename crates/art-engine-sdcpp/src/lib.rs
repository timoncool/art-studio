//! stable-diffusion.cpp behind the engine contract.
//!
//! The engine's shared library is loaded into the process and driven through its C API: one context is one
//! loaded model, one call makes one picture or one joint batch. The library has one preview callback for
//! the process, so contexts never run concurrently.
//! What a family needs and defaults to comes from the engine's own recipes ([`recipes`]).

mod attention;
mod batch;
#[cfg(test)]
mod batch_regressions;
mod extras;
mod fibo;
mod krea;
mod library;
mod lora_keys;
mod memory_admission;
mod profiles;
mod recipes;

use std::collections::BTreeMap;
use std::io::Read;
use std::os::raw::{c_int, c_void};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use art_engine_api::{
    validate, About, Backend, BackendId, CancelFlag, CancelKind, Engine, EngineError, EngineManifest, Fit, Loaded, MemoryBudget, ModelFile,
    ModelSet, Operation, Output, Pixels, Place, Plan, Progress, Request, Role, Sink, Stage, Timings, Unavailable,
};
use attention::Attention;
use library::{Library, Options, PreviewOptions, ProgressApi, ProgressEvent, ProgressEventV2, ProgressOptions, SamplingProgress, Tensor};
use memory_admission::{admit_budget, Admission};
use recipes::{Known, Recipe};
pub use recipes::{CatalogueRecipe, Verified};
pub use fibo::model_specific_inpaint;
use serde_json::{json, Map, Value};

pub const ENGINE_ID: &str = "sdcpp";

/// The revisions of the engine's source this adapter is written against, latest first.
/// A library of another revision is refused, since option keys may have changed.
pub const PINS: &[&str] = &["afa86a6", "e018b8b", "3e73864", "862b312", "1f496eb", "ffc9d39", "b19aac3", "4da3dd9", "b0d4b74", "532d2c1"];

/// How this adapter talks to the library: the options and calls of the opaque C API (`docs/guides/c_api.md` of
/// the fork) as of `PINS`. A release of the engine in the program's catalogue names its protocol; one this adapter
/// does not list is not offered or loaded. A change of the C API that breaks the adapter is a new protocol.
pub const PROTOCOLS: &[&str] = &["sdcpp-c-3", "sdcpp-c-2", "sdcpp-c-1"];

/// The C API reports git rev-parse --short. Accept longer forms of the same revision,
/// not a different full hash that merely begins with the same seven digits.
pub fn joint_batch_revision(commit: &str) -> bool {
    joint_batch_limit(commit) > 1
}

pub fn extended_image_batch(commit: &str) -> bool {
    commit.len() >= 7 && ["afa86a6824994b0cab220ab0807a3165a7229ed0", "e018b8be95450e0a2a3b9a152306e369761b973d", "3e73864accd8ec0819e18d2723ac9a9adf2a04fc"]
        .iter().any(|revision| revision.starts_with(commit))
}

pub fn joint_batch_limit(commit: &str) -> u32 {
    const WIDE: &str = "862b312e57bcbce0ae4b2e935671df43be6af9b8";
    const JOINT_BATCH: &str = "1f496eb9337a6c90e01e6850206758eadd99f13d";
    if commit.len() < 7 { 1 } else if extended_image_batch(commit) || WIDE.starts_with(commit) { 64 } else if JOINT_BATCH.starts_with(commit) { 8 } else { 1 }
}

pub fn pinned_protocol(commit: &str) -> Option<&'static str> {
    if joint_batch_revision(commit) {
        return Some("sdcpp-c-3");
    }
    PINS.iter().filter(|pin| !joint_batch_revision(pin)).any(|pin| commit.starts_with(pin)).then_some("sdcpp-c-1")
}

fn pinned(commit: &str) -> bool {
    pinned_protocol(commit).is_some()
}

const GIB: u64 = 1 << 30;
/// Memory a run takes beyond the weights. Estimates until the measurements of `docs/BENCH.md` replace them.
const WORK_BASE_BYTES: u64 = GIB;
const WORK_BYTES_PER_PIXEL: u64 = 1500;
/// What the reference pictures of a run add to its work: the encoder's buffers once, and their tokens by pixel.
/// Measured on the card (FLUX.3 Image Klein, 1024 x 1024, pictures of 1 MP): the peak grew by 0.56 GB with one,
/// 1.05 GB with four and 1.70 GB with five (an edit's source and four).
const REFERENCE_BASE_BYTES: u64 = memory_admission::mib_to_bytes(640).expect("reference base fits in bytes");
const REFERENCE_BYTES_PER_PIXEL: u64 = 320;

/// The work the reference pictures of a request add, the source of an edit being one of them.
#[cfg(test)]
fn reference_bytes(request: &Request) -> u64 {
    planned_reference_bytes(request, false)
}

fn planned_reference_bytes(request: &Request, masked_reference: bool) -> u64 {
    let edited = request.source.as_ref().filter(|_| masked_reference || request.operation == Operation::Edit).map(|source| &source.image);
    let pixels = edited.into_iter().chain(request.references.iter().map(|reference| &reference.image))
        .map(|image| u64::from(image.width) * u64::from(image.height))
        .fold(0, u64::saturating_add);
    if pixels == 0 {
        0
    } else {
        REFERENCE_BASE_BYTES.saturating_add(pixels.saturating_mul(REFERENCE_BYTES_PER_PIXEL))
    }
}

/// One build of the engine on this computer.
#[derive(Clone, Debug)]
pub struct Runtime {
    pub backend: BackendId,
    /// The folder with the engine's library.
    pub dir: PathBuf,
    /// Folders with libraries the engine depends on and does not carry (the CUDA runtime).
    pub beside: Vec<PathBuf>,
}

struct ContextPointer(*mut library::Ctx);
// A context is used by one run at a time (the model's lock) and may be stopped from another thread, which the
// library allows.
unsafe impl Send for ContextPointer {}

struct Model {
    library: Arc<Library>,
    set: ModelSet,
    files: BTreeMap<String, PathBuf>,
    budget: MemoryBudget,
    cap: Option<u64>,
    active: Option<(Attention, ActiveContext)>,
}

struct ActiveContext {
    library: Arc<Library>,
    context: ContextPointer,
    lost: bool,
    diffusion_report: Option<&'static str>,
    preview_mode: &'static str,
    has_vae: bool,
    /// The time the load took, reported with the first run after it.
    load_ms: Option<u64>,
}

impl Drop for ActiveContext {
    fn drop(&mut self) {
        unsafe { (self.library.api.sd_ctx_free)(self.context.0) };
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PreviewMode {
    #[default]
    Auto,
    Projection,
    Tiny,
    Full,
    Off,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct PreviewSettings {
    pub mode: PreviewMode,
    pub interval: Option<u32>,
    pub noisy: bool,
}

impl PreviewSettings {
    // An explicit cadence always wins. Otherwise avoid decoding the expensive final
    // step twice: the native callback has a single interval for the whole run.
    fn for_run(self, requested: u32, automatic: &'static str, has_vae: bool, steps: u32) -> (&'static str, c_int, bool) {
        let (mode, interval, noisy) = self.resolve(requested, automatic, has_vae);
        if self.interval.is_some() || !matches!(mode, "tae" | "vae") || steps < 2 {
            return (mode, interval, noisy);
        }
        let budget = if mode == "vae" { 1 } else { (steps / 5).clamp(2, 6) };
        let start = (steps / (budget + 1) + 1).max(requested);
        let every = (start..steps.min(start.saturating_add(12))).find(|i| !steps.is_multiple_of(*i)).unwrap_or(start);
        (mode, every.min(c_int::MAX as u32) as c_int, noisy)
    }

    fn resolve(self, requested: u32, automatic: &'static str, has_vae: bool) -> (&'static str, c_int, bool) {
        if requested == 0 || self.mode == PreviewMode::Off {
            return ("none", 1, false);
        }
        let mode = match self.mode {
            PreviewMode::Projection => "proj",
            PreviewMode::Tiny if automatic == "tae" => "tae",
            PreviewMode::Full if has_vae => "vae",
            _ => automatic,
        };
        (mode, self.interval.unwrap_or(requested).clamp(1, c_int::MAX as u32) as c_int, self.noisy)
    }
}

type BatchProbe = Arc<dyn Fn(&Runtime, bool) -> u32 + Send + Sync>;

pub struct SdcppEngine {
    preview_settings: Option<Arc<dyn Fn() -> PreviewSettings + Send + Sync>>,
    runtimes: Vec<Runtime>,
    /// Where the builds come from when they can change while the program runs: the program's catalogue.
    listing: Option<Arc<dyn Fn() -> Vec<Runtime> + Send + Sync>>,
    accepts: fn(&str) -> bool,
    protocol: Option<fn(&str) -> Option<&'static str>>,
    permits_recipe: Option<fn(&str, &str) -> bool>,
    batch_probe: Option<BatchProbe>,
    /// The families this adapter was built with.
    families: Vec<Known>,
    /// The families of the program's catalogue: a family there replaces a built-in one of its id.
    recipes: Option<Arc<dyn Fn() -> Vec<CatalogueRecipe> + Send + Sync>>,
    library: Mutex<Option<Arc<Library>>>,
    model: Mutex<Option<Model>>,
    loaded: Mutex<Option<Loaded>>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn bad(field: &str, detail: impl Into<String>) -> EngineError {
    EngineError::BadRequest { field: field.to_string(), detail: detail.into() }
}

/// Bound the actual native pass, not just the requested size: a 4x network
/// must materialize a 16x image before returning a 5x request.
fn upscale_passes(width: u32, height: u32, scale: u32, factor: u32) -> Result<u32, EngineError> {
    let passes = extras::passes(scale, factor);
    let native = scale.checked_pow(passes);
    let width = native.and_then(|n| width.checked_mul(n));
    let height = native.and_then(|n| height.checked_mul(n));
    match (width, height) {
        (Some(w), Some(h)) if w <= 16_384 && h <= 16_384 && u64::from(w) * u64::from(h) <= 64 * 1024 * 1024 => Ok(passes),
        _ => Err(bad("upscale.factor", "native pass exceeds 16384 px per side or 64 Mi pixels; use smaller tiles")),
    }
}

/// The files of a set by the slots of its recipe.
fn slots(recipe: &Recipe, set: &ModelSet) -> Result<BTreeMap<String, PathBuf>, EngineError> {
    let mut filled = BTreeMap::new();
    for part in &set.parts {
        let slot = match part.slot.as_str() {
            "" => Recipe::slot_of(part.role).ok_or_else(|| bad("set.parts", format!("a {:?} file names no slot", part.role)))?.to_string(),
            named => named.to_string(),
        };
        if !recipe.slots.iter().any(|declared| declared.id == slot) {
            return Err(bad("set.parts", format!("{} takes no {slot} file", recipe.id)));
        }
        if !part.path.is_file() {
            return Err(EngineError::MissingFile { path: part.path.display().to_string() });
        }
        if filled.insert(slot.clone(), part.path.clone()).is_some() {
            return Err(bad("set.parts", format!("two files for {slot}")));
        }
    }
    for slot in recipe.slots.iter().filter(|slot| slot.required) {
        if !filled.contains_key(&slot.id) {
            return Err(bad("set.parts", format!("{} needs a {} file", recipe.id, slot.id)));
        }
    }
    for group in &recipe.required_any {
        if !group.iter().any(|slot| filled.contains_key(slot)) {
            return Err(bad("set.parts", format!("{} needs one of: {}", recipe.id, group.join(", "))));
        }
    }
    Ok(filled)
}

fn rgb(image: &Pixels) -> Vec<u8> {
    match image.channels {
        3 => image.data.clone(),
        4 => image.data.as_chunks::<4>().0.iter().flat_map(|pixel| [pixel[0], pixel[1], pixel[2]]).collect(),
        _ => image.data.iter().flat_map(|&grey| [grey, grey, grey]).collect(),
    }
}

/// Puts the source back wherever the mask is black: the engine redraws through the model's latent space, which
/// shifts every pixel a little, and what a mask does not cover has to stay as it was, bit for bit. Pictures of
/// another size than the result are left alone.
fn keep_unmasked(image: &mut Pixels, source: &Pixels, mask: &Pixels, threshold: u8) {
    let same = |other: &Pixels| other.width == image.width && other.height == image.height;
    if image.channels != 3 || mask.channels != 1 || !same(source) || !same(mask) {
        return;
    }
    let source = rgb(source);
    for (index, covered) in mask.data.iter().enumerate() {
        if *covered < threshold {
            image.data[index * 3..index * 3 + 3].copy_from_slice(&source[index * 3..index * 3 + 3]);
        }
    }
}

/// The strongest a redraw of a whole picture may be: at 1 the engine drops the source and starts from noise. The
/// families publish it (`max_refine_strength`) and a refine above it is refused.
pub(crate) const MAX_REFINE_STRENGTH: f32 = 0.95;
const MAX_SCHEDULE_STEPS: u32 = 1000;

/// The second pass a request asks for, held to the sizes the family takes: an enlargement past them is refused.
fn second_pass(family: &art_engine_api::Family, request: &Request) -> Result<Option<extras::Hires>, EngineError> {
    let Some(hires) = extras::Hires::of(&request.raw, request.width, request.height, family.size.multiple)? else { return Ok(None) };
    if !family.size.accepts(hires.width, hires.height) {
        return Err(bad(extras::HIRES_SCALE, format!("{}x{} is not a size the model takes", hires.width, hires.height)));
    }
    if request.mask.is_some() {
        return Err(bad(extras::HIRES_SCALE, "a second pass makes the picture larger than its mask, so what the mask does not cover could not be kept as it was"));
    }
    Ok(Some(hires))
}

/// What a picture made from another one is scheduled as. The engine cuts the schedule of `scheduled` steps to
/// its last `floor(scheduled * strength) + 1` steps (its own count starts at zero and includes the step that
/// leaves the source's noise level), so the number asked for is reached by choosing both: a schedule long
/// enough for the asked share of it, and a strength that lands in the middle of the step it must keep.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Schedule {
    /// The steps the engine is told the whole schedule has.
    scheduled: u32,
    /// The strength the engine is given.
    strength: f32,
    /// The strength the person asked for.
    asked: f32,
}

impl Schedule {
    fn from_source(steps: u32, asked: f32) -> Self {
        if asked >= 1.0 {
            return Schedule { scheduled: steps, strength: asked, asked };
        }
        // The longest schedule is a thousand steps: a strength under what that leaves for the steps asked
        // (and 0) is run at that, the steps being exact either way.
        let ratio = steps as f32 / asked;
        let longest = steps.max(MAX_SCHEDULE_STEPS);
        let scheduled = if ratio.is_finite() { (ratio.ceil() as u32).clamp(steps, longest) } else { longest };
        Schedule { scheduled, strength: (steps as f32 - 0.5) / scheduled as f32, asked }
    }

    /// A distilled checkpoint has a finite set of trained noise levels. Run the
    /// requested share of that trajectory, not the tail of a longer generic
    /// schedule. The first level (pure noise) cannot be a refinement.
    fn fixed(steps: u32, asked: f32) -> Self {
        let retained = ((steps as f32 * asked).round() as u32).clamp(1, steps - 1);
        Self { scheduled: steps, strength: (retained as f32 - 0.5) / steps as f32, asked }
    }

    /// SDCPP image_helpers.dgl::slice_sigmas_by_strength.
    fn engine_runs(&self) -> u32 {
        if self.strength >= 1.0 {
            return self.scheduled;
        }
        let kept = (self.scheduled as f32 * self.strength) as u32;
        let kept = if kept == self.scheduled { kept - 1 } else { kept };
        kept + 1
    }
}

/// What the engine says it resolved a request to (its `sdcpp.generation/v1` record), fit to be kept with a
/// picture: the words of the request are left out, they are in the recipe, and a path of this computer is cut
/// down to its file name.
fn resolved_settings(record: &str) -> Option<Value> {
    fn file_names(value: &mut Value) {
        match value {
            Value::String(text) => {
                let has_drive = matches!(text.as_bytes(), [b'A'..=b'Z' | b'a'..=b'z', b':', ..]);
                let windows_path = has_drive || text.starts_with('\\');
                if windows_path || text.starts_with('/') {
                    let path = if has_drive { &text[2..] } else { text.as_str() };
                    let name = path
                        .rsplit(|separator| separator == '/' || (windows_path && separator == '\\'))
                        .find(|part| !part.is_empty() && *part != ".");
                    *text = name.filter(|part| *part != "..").unwrap_or("").to_owned();
                }
            }
            Value::Array(items) => items.iter_mut().for_each(file_names),
            Value::Object(fields) => fields.values_mut().for_each(file_names),
            _ => {}
        }
    }
    let mut record: Value = serde_json::from_str(record).ok()?;
    let fields = record.as_object_mut()?;
    fields.remove("prompt");
    fields.remove("negative_prompt");
    file_names(&mut record);
    Some(record)
}

/// Adds to each LoRA of the settings how many of its tensors the engine placed on the model, from the engine's
/// own count; a LoRA of which it placed none changed nothing, and that is an error, never a picture. With LoRAs
/// applied at run time the engine counts every file that gave any module a tensor on every run, so a file it
/// does not count gave none.
fn tell_lora_counts(loras: &[art_engine_api::Lora], settings: &mut Map<String, Value>) -> Result<(), EngineError> {
    let counts = library::lora_counts();
    let same_file = |left: &Path, right: &Path| left.file_name().map(|name| name.to_ascii_lowercase()) == right.file_name().map(|name| name.to_ascii_lowercase());
    let told: Vec<(u64, u64)> = loras
        .iter()
        .map(|lora| counts.iter().find(|(path, _, _)| same_file(Path::new(path), &lora.path)).map_or((0, 0), |(_, applied, total)| (*applied, *total)))
        .collect();
    if let Some(index) = told.iter().position(|(applied, _)| *applied == 0) {
        return Err(EngineError::LoraNotApplied { path: loras[index].path.display().to_string() });
    }
    if let Some(Value::Array(named)) = settings.get_mut("loras") {
        for (entry, (applied, total)) in named.iter_mut().zip(&told) {
            entry["tensors_applied"] = json!(applied);
            entry["tensors_total"] = json!(total);
        }
    }
    Ok(())
}

// sd_cancel_generation ignores a stop before GenerationRun::begin marks the
// context executing. Redeliver once from inside this run, not on a timer that
// could outlive the context. Later callbacks need not copy cancelled frames.
struct StartupAbort<'a> {
    cancel: &'a CancelFlag,
    context: *mut library::Ctx,
    delivered: bool,
}

impl StartupAbort<'_> {
    fn check(&mut self, stop: impl FnOnce(*mut library::Ctx)) -> bool {
        if !self.cancel.abandoned() {
            return false;
        }
        if !self.delivered {
            self.delivered = true;
            stop(self.context);
        }
        true
    }
}

/// What a run tells the sink, kept on the stack of the run and reached from the engine's callbacks.
struct Telling<'a> {
    abort: Option<StartupAbort<'a>>,
    batch_size: u32,
    noisy_preview: bool,
    preview_missing: u64,
    library: &'a Library,
    sink: &'a mut dyn Sink,
    steps: u32,
    fraction: f32,
    stage: Stage,
    decoding_tiles: bool,
    sampling_since: Option<Instant>,
    sampling_until: Option<Instant>,
    /// The sampling passes of the run (two with a second pass) and the engine's number of the first one seen.
    passes: u32,
    first_pass: Option<c_int>,
}

// Native "tiling" is also sent for encoding and upscaling. Only a decoder
// may spend this portion of the bar; the last percent is for returning pixels.
fn decode_fraction(stage: Stage, completed: i64, total: i64) -> Option<f32> {
    if stage != Stage::Decoding || total <= 0 || !(0..=total).contains(&completed) {
        return None;
    }
    Some(0.94 + 0.05 * (completed as f32 / total as f32))
}

impl Telling<'_> {
    // Display stage is monotonic, native stage isn't. Loading tensors inside
    // a decode does not start a different operation; encoding another image does.
    fn native_stage(&mut self, stage: &str) {
        if !matches!(stage, "loading" | "preparing" | "tiling") {
            self.decoding_tiles = stage == "vae_decode";
        }
    }

    fn tiles(&mut self, completed: i64, total: i64) {
        if !self.decoding_tiles { return; }
        if let Some(fraction) = decode_fraction(self.stage, completed, total) {
            if total > 1 {
                tracing::info!(target: "sdcpp", "ART_VAE_TILE completed={completed} total={total}");
            }
            self.tell(Stage::Decoding, self.steps, self.steps, fraction);
        }
    }

    fn abandoned(&mut self) -> bool {
        let stop = self.library.api.sd_cancel_generation;
        self.abort.as_mut().is_some_and(|abort| abort.check(|ctx| unsafe {
            stop(ctx, library::CANCEL_ALL);
        }))
    }

    /// Neither the fraction nor the stage goes back: a second pass of the engine reads as more of the same stage.
    fn tell(&mut self, stage: Stage, step: u32, steps: u32, fraction: f32) {
        self.fraction = self.fraction.max(fraction.clamp(0.0, 1.0));
        self.stage = self.stage.max(stage);
        self.sink.progress(Progress { stage: self.stage, step, steps, fraction: self.fraction });
    }
}

extern "C" fn on_progress_v2(event: *const ProgressEventV2, data: *mut c_void) {
    if event.is_null() || data.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| {
        let telling = unsafe { &mut *(data as *mut Telling) };
        if telling.abandoned() { return; }
        let event = unsafe { &*event };
        let stage = unsafe { library::text(event.stage) };
        telling.native_stage(&stage);
        let steps = telling.steps;
        match stage.as_str() {
            "sampling" => {
                let now = Instant::now();
                telling.sampling_since.get_or_insert(now);
                telling.sampling_until = Some(now);
                let total = event.total.max(1) as u32;
                let done = event.completed.clamp(0, total as i64) as u32;
                let sampling = if event.stage_data.is_null() {
                    None
                } else {
                    Some(unsafe { &*(event.stage_data as *const SamplingProgress) })
                };
                let sample_pass = sampling.map_or(1, |s| s.sample_pass);
                let first = *telling.first_pass.get_or_insert(sample_pass);
                let pass = (sample_pass - first).clamp(0, telling.passes as c_int - 1) as f32;
                let share = (pass + done as f32 / total as f32) / telling.passes as f32;
                if let Some(sampling) = sampling {
                    let frames = if telling.noisy_preview { &sampling.noisy } else { &sampling.denoised };
                    // Empty events are normal between preview intervals, but positive lengths promise an array.
                    if frames.frame_count != 0 {
                        let accepted = batch::previews(telling.sink, telling.batch_size, frames.frame_count, |i| {
                            if frames.frames.is_null() { return None; }
                            unsafe { library::preview_of(telling.library, *frames.frames.add(i)) }
                        });
                        telling.preview_missing += u64::from(telling.batch_size - accepted);
                    }
                }
                // Publish the frame before the progress event reads its number.
                telling.tell(Stage::Sampling, done, total, 0.05 + 0.87 * share);
            }
            "vae_decode" => telling.tell(Stage::Decoding, steps, steps, 0.94),
            "tiling" => telling.tiles(event.completed, event.total),
            "upscaling" if telling.passes > 1 => {}
            "upscaling" => telling.tell(Stage::Upscaling, steps, steps, 0.97),
            _ => telling.tell(Stage::Encoding, 0, steps, 0.03),
        }
    }));
}

extern "C" fn on_progress(event: *const ProgressEvent, data: *mut c_void) {
    if event.is_null() || data.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| {
        let telling = unsafe { &mut *(data as *mut Telling) };
        if telling.abandoned() { return; }
        let event = unsafe { &*event };
        let stage = unsafe { library::text(event.stage) };
        telling.native_stage(&stage);
        let steps = telling.steps;
        match stage.as_str() {
            "sampling" => {
                let now = Instant::now();
                telling.sampling_since.get_or_insert(now);
                telling.sampling_until = Some(now);
                let total = event.total.max(1) as u32;
                let done = event.completed.clamp(0, total as i64) as u32;
                let first = *telling.first_pass.get_or_insert(event.sample_pass);
                let pass = (event.sample_pass - first).clamp(0, telling.passes as c_int - 1) as f32;
                let share = (pass + done as f32 / total as f32) / telling.passes as f32;
                telling.tell(Stage::Sampling, done, total, 0.05 + 0.87 * share);
            }
            "vae_decode" => telling.tell(Stage::Decoding, steps, steps, 0.94),
            "tiling" => telling.tiles(event.completed, event.total),
            // The enlarging of the latent between the two passes of a second pass is part of the sampling.
            "upscaling" if telling.passes > 1 => {}
            "upscaling" => telling.tell(Stage::Upscaling, steps, steps, 0.97),
            _ => telling.tell(Stage::Encoding, 0, steps, 0.03),
        }
    }));
}

extern "C" fn on_preview(_step: c_int, frame_count: c_int, frames: *const *const Tensor, _is_noisy: bool, data: *mut c_void) {
    if frames.is_null() || data.is_null() || frame_count < 1 {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| {
        let telling = unsafe { &mut *(data as *mut Telling) };
        if telling.abandoned() { return; }
        let accepted = batch::previews(telling.sink, telling.batch_size, frame_count, |i| unsafe {
            library::preview_of(telling.library, *frames.add(i))
        });
        telling.preview_missing += u64::from(telling.batch_size - accepted);
    }));
}

/// Takes the preview callback of the process back when the run ends, however it ends.
struct PreviewRegistration<'a>(&'a Library);

impl Drop for PreviewRegistration<'_> {
    fn drop(&mut self) {
        if let ProgressApi::V1 { preview, .. } = self.0.progress {
            unsafe { preview(None, c"none".as_ptr(), 1, false, false, std::ptr::null_mut()) };
        }
    }
}

extern "C" fn on_upscale_progress(_event: *const ProgressEventV2, _data: *mut c_void) {}

struct ProgressRegistration<'a>(&'a Library, *mut library::Ctx);

/// An upscaler of the engine, freed when the work with it ends however it ends.
struct UpscalerOwner<'a>(&'a Library, *mut library::Upscaler);

impl Drop for UpscalerOwner<'_> {
    fn drop(&mut self) {
        unsafe { (self.0.api.sd_upscaler_free)(self.1) };
    }
}

impl Drop for ProgressRegistration<'_> {
    fn drop(&mut self) {
        match self.0.progress {
            ProgressApi::V2(set_progress) => unsafe {
                let _ = set_progress(self.1, None, std::ptr::null_mut(), std::ptr::null());
            },
            ProgressApi::V1 { progress, .. } => unsafe {
                progress(self.1, None, std::ptr::null_mut());
            },
        }
    }
}

impl SdcppEngine {
    fn load_context(&self, set: &ModelSet, budget: &MemoryBudget, cap: Option<u64>) -> Result<(), EngineError> {
        let known = self.known(&set.family)?;
        let mut model = locked(&self.model);
        if let Some(active) = model.as_ref().filter(|model| &model.set == set && model.cap == cap && model.active.as_ref().is_some_and(|(_, ctx)| !ctx.lost)) {
            self.check_recipe_release(&set.family, &active.library.commit())?;
            return Ok(());
        }
        *model = None;
        *locked(&self.loaded) = None;
        let files = slots(&known.recipe, set)?;
        let library = self.library()?;
        self.check_recipe_release(&set.family, &library.commit())?;
        let mut loading = Model { library, set: set.clone(), files, budget: *budget, cap, active: None };
        self.ensure_context(&mut loading, &known, Attention::Auto)?;
        *model = Some(loading);
        Ok(())
    }

    // Called only with the model mutex held. Do not call load() from run_batch:
    // the request (and thus its attention setting) only arrives after load().
    fn ensure_context(&self, model: &mut Model, known: &Known, mode: Attention) -> Result<(), EngineError> {
        let Model { library, set, files, budget, cap, active } = model;
        attention::ensure(active, mode, || {
            *locked(&self.loaded) = None;
            let context = Self::create_context(library, files, known, budget, *cap, mode)?;
            *locked(&self.loaded) = Some(Loaded { set: set.id.clone(), family: set.family.clone(), vram_bytes: None });
            Ok(context)
        })
    }

    fn create_context(
        library: &Arc<Library>, files: &BTreeMap<String, PathBuf>, known: &Known,
        budget: &MemoryBudget, cap: Option<u64>, mode: Attention,
    ) -> Result<ActiveContext, EngineError> {
        if mode != Attention::Auto && (!attention::cuda(library.backend) || !attention::cuda_device(&library.devices())) {
            return Err(bad(attention::KEY, "the loaded SDCPP runtime has no CUDA device"));
        }
        let started = Instant::now();
        let options = Options::context(library)?;
        for (slot, path) in files {
            if slot == krea::STYLE { continue; }
            options.path(known.recipe.option_of(slot).ok_or_else(|| bad("set.parts", format!("the slot {slot} has no place in the engine")))?, path)?;
        }
        if let Some(format) = &known.recipe.context.vae_format {
            options.string("vae_format", format)?;
        }
        if let Some(args) = &known.recipe.context.model_args {
            options.string("model_args", args)?;
        }
        let tiny_decoder = files.contains_key("tae") || files.contains_key("taesd");
        if tiny_decoder && files.contains_key("vae") {
            options.bool("tae_preview_only", true)?;
        }
        // No placement is named: naming one turns the engine's own fitting of weights to the card off.
        if let Some(card) = cap {
            options.string("max_vram", &format!("{:.2}", card as f64 / GIB as f64))?;
        }
        mode.configure(|key, value| options.string(key, value))?;
        options.string("conv_direct_mode", "auto")?;
        // At run time the engine counts every LoRA's placed tensors on each run (`lora_stat`); merged into the
        // weights it counts only when it merges, so a missing count would not mean "nothing placed".
        options.string("lora_apply_mode", "at_runtime")?;
        library::forget_logged_error();
        let mut context: *mut library::Ctx = std::ptr::null_mut();
        let status = unsafe { (library.api.sd_ctx_create)(options.raw(), &mut context) };
        drop(options);
        if status != library::STATUS_OK || context.is_null() {
            let detail = library.last_error();
            return Err(if status == library::STATUS_OUT_OF_MEMORY {
                EngineError::OutOfMemory { needed_bytes: Self::weights(files, library.backend)?, budget_bytes: budget.vram_bytes.unwrap_or(budget.ram_bytes) }
            } else {
                EngineError::Backend { code: if extras::device_lost(&detail) { "device_lost" } else { "load_failed" }.into(), detail }
            });
        }
        Ok(ActiveContext {
            library: library.clone(),
            context: ContextPointer(context),
            lost: false,
            diffusion_report: None,
            has_vae: files.contains_key("vae"),
            preview_mode: if tiny_decoder { "tae" } else { "proj" },
            load_ms: Some(started.elapsed().as_millis() as u64),
        })
    }


    /// `runtimes` in the order of preference: the first whose library is on the disk is the one loaded.
    pub fn new(runtimes: Vec<Runtime>) -> Self {
        SdcppEngine { runtimes, preview_settings: None, listing: None, accepts: pinned, protocol: None, permits_recipe: None, batch_probe: None, families: recipes::known(), recipes: None, library: Mutex::new(None), model: Mutex::new(None), loaded: Mutex::new(None) }
    }

    /// The builds are asked for each time they are needed, in the order of preference, so a build a newer
    /// catalogue publishes is seen without a restart. A loaded library stays until the program closes.
    pub fn listing(mut self, listing: Arc<dyn Fn() -> Vec<Runtime> + Send + Sync>) -> Self {
        self.listing = Some(listing);
        self
    }

    fn runtimes(&self) -> Vec<Runtime> {
        match &self.listing {
            Some(listing) => listing(),
            None => self.runtimes.clone(),
        }
    }

    /// Which revisions of the library are loaded: the program judges them by the releases of its catalogue that
    /// speak one of `PROTOCOLS`. Without it only `PINS` are.
    pub fn accepting(mut self, accepts: fn(&str) -> bool) -> Self {
        self.accepts = accepts;
        self
    }

    /// Read once per generation, not on the callback thread.
    pub fn preview_settings(mut self, read: Arc<dyn Fn() -> PreviewSettings + Send + Sync>) -> Self {
        self.preview_settings = Some(read);
        self
    }

    /// Resolve approval and log ABI together from one trusted release catalogue snapshot.
    pub fn protocol_for(mut self, resolve: fn(&str) -> Option<&'static str>) -> Self {
        self.protocol = Some(resolve);
        self
    }

    /// A catalogue can advance while an older DLL remains mapped until restart.
    pub fn permits_recipe(mut self, check: fn(&str, &str) -> bool) -> Self {
        self.permits_recipe = Some(check);
        self
    }

    fn check_recipe_release(&self, family: &str, commit: &str) -> Result<(), EngineError> {
        if self.permits_recipe.is_some_and(|allows| !allows(family, commit)) {
            return Err(EngineError::Unavailable { code: "needs_engine_update".into(), detail: format!("{family}: {commit}") });
        }
        Ok(())
    }

    /// The families of the catalogue are asked for each time, so a family a newer catalogue brings is run without a
    /// restart. A recipe this adapter cannot use is said in the log and passed over.
    pub fn recipes(mut self, recipes: Arc<dyn Fn() -> Vec<CatalogueRecipe> + Send + Sync>) -> Self {
        self.recipes = Some(recipes);
        self
    }

    fn families(&self) -> Vec<Known> {
        let listed: Vec<Known> = self
            .recipes
            .as_ref()
            .map(|recipes| recipes())
            .unwrap_or_default()
            .iter()
            .filter_map(|catalogue| match recipes::known_of(catalogue) {
                Ok(known) => Some(known),
                Err(reason) => {
                    tracing::warn!(target: "sdcpp", "[ERROR] a recipe of the catalogue is passed over: {reason}");
                    None
                }
            })
            .collect();
        let built_in = self.families.iter().filter(|known| !listed.iter().any(|one| one.family.id == known.family.id)).cloned();
        let cuda = attention::cuda(self.backend());
        listed.iter().cloned().chain(built_in).map(|mut known| {
            if cuda {
                known.family.params.push(attention::spec());
            }
            known
        }).collect()
    }

    fn known(&self, family: &str) -> Result<Known, EngineError> {
        self.families().into_iter().find(|known| known.family.id == family).ok_or_else(|| EngineError::UnknownFamily { family: family.to_string() })
    }

    fn present(runtime: &Runtime) -> bool {
        runtime.dir.join(library::FILE).is_file()
    }

    fn library(&self) -> Result<Arc<Library>, EngineError> {
        let mut held = locked(&self.library);
        if let Some(library) = held.as_ref() {
            return Ok(library.clone());
        }
        let runtimes = self.runtimes();
        let runtime = runtimes.iter().find(|runtime| Self::present(runtime)).ok_or_else(|| EngineError::Unavailable {
            code: "engine_library_missing".into(),
            detail: runtimes.first().map(|runtime| runtime.dir.join(library::FILE).display().to_string()).unwrap_or_default(),
        })?;
        let library = Library::load(&runtime.dir, &runtime.beside, runtime.backend)?;
        let commit = library.commit();
        // No callback registration on unknown engines: the same symbol changed ABI in 825c96f.
        let threaded = match self.protocol {
            Some(resolve) => match resolve(&commit) {
                Some("sdcpp-c-3") => Some(true),
                Some("sdcpp-c-1" | "sdcpp-c-2") => Some(false),
                _ => None,
            },
            None => (self.accepts)(&commit).then(|| pinned_protocol(&commit) == Some("sdcpp-c-3")),
        }.ok_or_else(|| EngineError::Unavailable { code: "engine_version_unknown".into(), detail: commit.clone() })?;
        library.install_log(threaded)?;
        tracing::info!(target: "sdcpp", "engine {} ({commit}) from {}; devices: {}", library.version(), runtime.dir.display(), library.devices().join(" | "));
        let library = Arc::new(library);
        *held = Some(library.clone());
        Ok(library)
    }

    /// The memory the files take once loaded: Vulkan holds 8-bit float weights as BF16, twice their size.
    fn weights(files: &BTreeMap<String, PathBuf>, backend: BackendId) -> Result<u64, EngineError> {
        files
            .values()
            .map(|path| {
                let size = std::fs::metadata(path).map_err(|_| EngineError::MissingFile { path: path.display().to_string() })?.len();
                extras::bytes_in_memory(path, size, backend)
            })
            .sum()
    }

    /// The build the next run goes through: the first whose library is on the disk.
    fn backend(&self) -> BackendId {
        if let Some(library) = locked(&self.library).as_ref() {
            return library.backend;
        }
        let runtimes = self.runtimes();
        runtimes.iter().find(|runtime| Self::present(runtime)).or(runtimes.first()).map_or(BackendId::Cpu, |runtime| runtime.backend)
    }

    /// A picture enlarged by one of the engine's own upscalers (ESRGAN, MoSR), as many passes as the factor needs
    /// and then resampled to the exact factor.
    fn upscale(library: &Arc<Library>, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        let source = request.source.as_ref().ok_or_else(|| bad("source", "the operation needs a source picture"))?;
        let asked = request.upscale.as_ref().ok_or_else(|| bad("upscale", "the operation needs a factor"))?;
        let model = asked.model.as_ref().ok_or_else(|| bad("upscale.model", "the engine upscales with a model: an ESRGAN or MoSR file"))?;
        if !model.is_file() {
            return Err(EngineError::MissingFile { path: model.display().to_string() });
        }
        let path = std::ffi::CString::new(model.to_string_lossy().into_owned()).map_err(|_| bad("upscale.model", "a zero byte in the path"))?;
        let register_progress = library.upscale_progress()?;
        let scale = unsafe { (library.api.sd_upscaler_probe_scale)(path.as_ptr()) };
        if scale < 2 {
            return Err(bad("upscale.model", "not an upscaler the engine can build: only ESRGAN (RRDBNet) and MoSR files are"));
        }
        let scale = scale as u32;
        let steps = upscale_passes(source.image.width, source.image.height, scale, asked.factor)?;
        let mut telling = Telling { abort: None, batch_size: 1, noisy_preview: false, preview_missing: 0, library, sink, steps, fraction: 0.0, stage: Stage::Loading, decoding_tiles: false, sampling_since: None, sampling_until: None, passes: 1, first_pass: None };
        telling.tell(Stage::Loading, 0, steps, 0.0);
        let started = Instant::now();
        let load = Options::upscaler_load(library)?;
        load.path("model_path", model)?;
        library::forget_logged_error();
        let mut upscaler: *mut library::Upscaler = std::ptr::null_mut();
        let status = unsafe { (library.api.sd_upscaler_create)(load.raw(), &mut upscaler) };
        drop(load);
        if status != library::STATUS_OK || upscaler.is_null() {
            return Err(EngineError::Backend { code: "load_failed".into(), detail: library.last_error() });
        }
        let _free = UpscalerOwner(library, upscaler);
        let quiet = ProgressOptions {
            console_progress: false,
            preview: PreviewOptions { mode: std::ptr::null(), interval: 0, denoised: false, noisy: false },
        };
        let status = unsafe { register_progress(upscaler, Some(on_upscale_progress), std::ptr::null_mut(), &quiet) };
        if status != library::STATUS_OK {
            return Err(EngineError::Backend { code: "upscale_failed".into(), detail: library.last_error() });
        }
        let loaded = Instant::now();
        let mut image = Pixels::new(source.image.width, source.image.height, 3, rgb(&source.image)).ok_or_else(|| bad("source", "not a picture"))?;
        for pass in 1..=steps {
            if cancel.abandoned() {
                return Err(EngineError::Cancelled);
            }
            let options = Options::upscaling(library)?;
            options.picture("image", image.width, image.height, 3, &image.data)?;
            let mut outcome: *mut library::Outcome = std::ptr::null_mut();
            library::forget_logged_error();
            let status = unsafe { (library.api.sd_upscale)(upscaler, options.raw(), &mut outcome) };
            if status != library::STATUS_OK || outcome.is_null() {
                let detail = library.last_error();
                return Err(if status == library::STATUS_CANCELLED || cancel.abandoned() {
                    EngineError::Cancelled
                } else {
                    EngineError::Backend { code: "upscale_failed".into(), detail }
                });
            }
            let bigger = unsafe {
                let made = if (library.api.sd_result_get_image_count)(outcome) > 0 { library::picture_of(library, (library.api.sd_result_get_image)(outcome, 0)) } else { None };
                (library.api.sd_result_free)(outcome);
                made
            };
            // The engine's upscaler has no way to be stopped inside a pass: an abandon asked during one is
            // honoured as the pass returns, its picture dropped and no other pass started.
            if cancel.abandoned() {
                return Err(EngineError::Cancelled);
            }
            let bigger = bigger.ok_or_else(|| EngineError::Backend { code: "upscale_failed".into(), detail: "the engine returned no picture".into() })?;
            let (width, height) = extras::upscaled_size(image.width, image.height, scale);
            if (bigger.width, bigger.height) != (width, height) {
                return Err(EngineError::Backend {
                    code: "upscale_unchanged".into(),
                    detail: format!("the engine returned {}x{} for {}x{} at {scale} times", bigger.width, bigger.height, image.width, image.height),
                });
            }
            image = bigger;
            telling.tell(Stage::Upscaling, pass, steps, pass as f32 / steps as f32 * 0.97);
        }
        let (width, height) = (source.image.width * asked.factor, source.image.height * asked.factor);
        if (image.width, image.height) != (width, height) {
            image = extras::resample(&image, width, height);
        }
        telling.tell(Stage::Upscaling, steps, steps, 1.0);
        let mut settings = Map::new();
        settings.insert("upscale".into(), json!({ "model": model.file_name().map(|name| name.to_string_lossy().into_owned()), "model_scale": scale, "passes": steps, "factor": asked.factor }));
        settings.insert("engine_commit".into(), json!(library.commit()));
        Ok(Output {
            image,
            seed: request.seed,
            timings: Timings { load_ms: loaded.duration_since(started).as_millis() as u64, steps_ms: loaded.elapsed().as_millis() as u64, decode_ms: 0 },
            peak_vram_bytes: None,
            peak_source: None,
            settings,
        })
    }
}

impl Engine for SdcppEngine {
    fn describe(&self) -> EngineManifest {
        let loaded = locked(&self.library).as_ref().map(|library| library.version());
        // Multiple locations (custom, managed, bundled) may supply one backend.
        // Keep its priority and advertise the working location if any is present.
        let mut backends: Vec<Backend> = Vec::new();
        for runtime in self.runtimes() {
            let present = Self::present(&runtime);
            if let Some(existing) = backends.iter_mut().find(|b| b.id == runtime.backend) {
                if present { existing.unavailable = None; }
                continue;
            }
            backends.push(Backend {
                id: runtime.backend,
                unavailable: (!present).then(|| Unavailable {
                    code: "engine_library_missing".into(), detail: runtime.dir.join(library::FILE).display().to_string(),
                }),
            });
        }
        EngineManifest {
            id: ENGINE_ID.into(),
            name: "stable-diffusion.cpp".into(),
            version: loaded.unwrap_or_else(|| PINS[0].to_string()),
            pin: Some(PINS[0].to_string()),
            about: About {
                author: "leejet".into(),
                publisher: "timoncool".into(),
                license: "MIT".into(),
                url: "https://github.com/timoncool/stable-diffusion.cpp".into(),
            },
            place: Place::Local,
            backends,
            families: self.families().into_iter().map(|known| known.family).collect(),
        }
    }

    fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
        let unreadable = |detail: String| EngineError::UnreadableFile { path: path.display().to_string(), detail };
        let mut file = std::fs::File::open(path).map_err(|error| unreadable(error.to_string()))?;
        let bytes = file.metadata().map_err(|error| unreadable(error.to_string()))?.len();
        let mut head = [0u8; 16];
        let read = file.read(&mut head).map_err(|error| unreadable(error.to_string()))?;
        let gguf = read >= 4 && &head[..4] == b"GGUF";
        // A safetensors file opens with the length of its JSON header and the header's first brace.
        let safetensors = read >= 9 && head[8] == b'{' && u64::from_le_bytes(head[..8].try_into().expect("eight bytes")) < bytes;
        if !gguf && !safetensors {
            return Err(unreadable("neither a GGUF nor a safetensors file".into()));
        }
        Ok(ModelFile { family: None, role: Role::Other, quant: None, bytes })
    }

    fn plan(&self, set: &ModelSet, request: &Request, budget: &MemoryBudget) -> Result<Plan, EngineError> {
        let known = self.known(&set.family)?;
        validate(&known.family, request)?;
        Attention::requested(request, self.backend())?;
        for lora in &request.loras {
            if !lora.path.is_file() {
                return Err(EngineError::MissingFile { path: lora.path.display().to_string() });
            }
            lora_keys::check(&lora.path, &request.family)?;
        }
        let files = slots(&known.recipe, set)?;
        if let std::borrow::Cow::Owned(stack) = krea::effective_loras(request, &files)? {
            for lora in stack.iter().filter(|item| !request.loras.contains(item)) {
                lora_keys::check(&lora.path, &request.family)?;
            }
        }
        let weights = Self::weights(&files, self.backend())?;
        let hires = second_pass(&known.family, request)?;
        let (width, height) = hires.map_or((request.width, request.height), |hires| (hires.width, hires.height));
        let canvas = (u64::from(width) * u64::from(height)).saturating_mul(WORK_BYTES_PER_PIXEL);
        let masked_reference = fibo::masked_reference(request, &files)?;
        let work = WORK_BASE_BYTES.saturating_add(canvas).saturating_add(planned_reference_bytes(request, masked_reference));
        let needed = weights.saturating_add(work);
        let card_fit = admit_budget(budget.vram_bytes, work, weights);
        let (fit, vram, strategy) = match (budget.vram_bytes, card_fit) {
            (Some(card), Admission::Fits { remaining_bytes }) => (Fit::Fits, card - remaining_bytes, "the whole model on the card"),
            (Some(card), _) if work <= card && weights <= budget.ram_bytes => (Fit::WithOffload, card, "weights in memory, fed to the card in parts"),
            (Some(card), _) => (Fit::DoesNotFit, card.max(work), "weights in memory, fed to the card in parts"),
            (None, _) if matches!(admit_budget(Some(budget.ram_bytes), work, weights), Admission::Fits { .. }) => (Fit::Fits, 0, "on the processor"),
            (None, _) => (Fit::DoesNotFit, 0, "on the processor"),
        };
        Ok(Plan { fit, vram_bytes: vram, ram_bytes: needed, seconds: None, strategy: strategy.into() })
    }

    fn without_second_pass(&self, family: &art_engine_api::Family, request: &Request) -> Result<Option<Request>, EngineError> {
        if second_pass(family, request)?.is_none() {
            return Ok(None);
        }
        let mut baseline = request.clone();
        for key in [extras::HIRES_SCALE, extras::HIRES_DENOISE, extras::HIRES_STEPS] {
            baseline.raw.remove(key);
        }
        Ok(Some(baseline))
    }

    fn load(&self, set: &ModelSet, budget: &MemoryBudget) -> Result<(), EngineError> {
        self.load_context(set, budget, budget.vram_bytes)
    }

    fn load_auto(&self, set: &ModelSet, estimate: &MemoryBudget) -> Result<(), EngineError> {
        self.load_context(set, estimate, None)
    }

    fn unload(&self) {
        *locked(&self.model) = None;
        *locked(&self.loaded) = None;
    }

    fn library_in_use(&self) -> bool {
        locked(&self.library).is_some()
    }

    fn loaded(&self) -> Option<Loaded> {
        locked(&self.loaded).clone()
    }

    fn run_build(&self, output: &Output) -> Option<String> {
        self.recorded_build(None, Some(&output.settings)).map(str::to_owned)
    }

    fn recorded_build<'a>(&self, _version: Option<&'a str>, settings: Option<&'a Map<String, Value>>) -> Option<&'a str> {
        settings?.get("engine_commit").and_then(Value::as_str).filter(|commit| !commit.trim().is_empty())
    }

    fn run(&self, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        self.run_batch(request, &[request.seed], cancel, sink)?.pop().ok_or_else(|| EngineError::Backend {
            code: "generation_failed".into(), detail: "the engine returned no picture".into(),
        })
    }

    fn supports_batch(&self, request: &Request) -> bool { self.batch_limit(request) > 1 }

    fn batch_limit(&self, request: &Request) -> u32 {
        let Ok(known) = self.known(&request.family) else { return 1 };
        let sampler = request.sampler.as_deref().or(known.recipe.defaults.sampling_method.as_deref());
        if batch::eligible(request, sampler) && matches!(second_pass(&known.family, request), Ok(None)) { self.batch_available(&request.family) } else { 1 }
    }

    fn run_batch(&self, request: &Request, seeds: &[u64], cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Vec<Output>, EngineError> {
        art_engine_api::validate_batch(request, seeds)?;
        let batch_size = seeds.len() as u32;
        let known = self.known(&request.family)?;
        validate(&known.family, request)?;
        if request.operation == Operation::Upscale {
            if batch_size > 1 { return Err(batch::unsupported(request)); }
            if cancel.abandoned() {
                return Err(EngineError::Cancelled);
            }
            let library = self.library()?;
            return Self::upscale(&library, request, cancel, sink).map(|output| vec![output]);
        }
        let mut held = locked(&self.model);
        let model = held.as_mut().ok_or(EngineError::NotLoaded)?;
        if model.set.family != known.family.id || model.active.as_ref().is_some_and(|(_, ctx)| ctx.lost) {
            return Err(EngineError::NotLoaded);
        }
        if cancel.abandoned() {
            return Err(EngineError::Cancelled);
        }
        let library = model.library.clone();
        let mode = Attention::requested(request, library.backend)?;
        if batch_size > batch::family_limit(&library.commit(), &request.family) {
            return Err(batch::unsupported(request));
        }
        self.check_recipe_release(&request.family, &library.commit())?;
        let masked_reference = fibo::masked_reference(request, &model.files)?;
        let applied_loras = krea::effective_loras(request, &model.files)?;
        self.ensure_context(model, &known, mode)?;
        if cancel.abandoned() {
            return Err(EngineError::Cancelled);
        }
        let (_, active) = model.active.as_mut().ok_or(EngineError::NotLoaded)?;
        let context = active.context.0;
        let defaults = &known.recipe.defaults;
        let mut settings = Map::new();
        if request.raw.contains_key(attention::KEY) {
            settings.insert(attention::KEY.into(), json!(mode.name()));
        }

        let options = Options::image(&library)?;
        let caption = profiles::caption(&request.family, &request.prompt);
        if matches!(caption, std::borrow::Cow::Owned(_)) {
            settings.insert("caption_format".into(), json!("ideogram4-json-v1"));
        }
        options.string("prompt", &caption)?;
        if let Some(negative) = request.negative.as_deref().filter(|text| !text.is_empty()) {
            options.string("negative_prompt", negative)?;
        }
        options.int("width", request.width as i64)?;
        options.int("height", request.height as i64)?;
        options.int("seed", request.seed as i64)?;
        let sampler = request.sampler.as_deref().or(defaults.sampling_method.as_deref());
        batch::configure(request, seeds, sampler, |key, value| options.int(key, value), |key, value| options.string(key, value))?;
        // A picture changed by words is a reference of the engine, not the start of the denoising.
        // At partial strength, retain the clean source as the denoising start.
        // At full strength the masked Fibo reference alone conditions generation.
        let redrawn = request.source.as_ref().filter(|source| {
            request.operation != Operation::Edit && (!masked_reference || source.strength < 1.0)
        });
        // Keep explicit custom schedules and non-native step counts under user control.
        let native_grid = defaults.custom_sigmas.len() == request.steps as usize + 1 && request.steps > 1;
        let fixed_refine = native_grid && request.operation == Operation::Refine
            && request.scheduler.is_none()
            && sampler == defaults.sampling_method.as_deref();
        // Krea Turbo has no explicit sigma table: SDCPP constructs its native
        // eight-point Discrete grid with FluxFlow shift 1.15. Slice that grid
        // for img2img instead of stretching it into 25–32 generic steps.
        let krea_tail = request.family == "krea2-turbo"
            && matches!(request.operation, Operation::Refine | Operation::Fill)
            && request.steps == 8 && sampler == Some("euler")
            && request.scheduler.as_deref().or(defaults.scheduler.as_deref()).unwrap_or("discrete") == "discrete";
        let from_source = redrawn.map(|source| if fixed_refine || krea_tail {
            Schedule::fixed(request.steps, source.strength)
        } else {
            Schedule::from_source(request.steps, source.strength)
        });
        let effective_steps = from_source.as_ref().map_or(request.steps, Schedule::engine_runs);
        let scheduled = from_source.as_ref().map_or(request.steps, |schedule| schedule.scheduled);
        options.int("sample.steps", scheduled as i64)?;
        settings.insert("steps".into(), json!(effective_steps));
        if effective_steps != request.steps {
            settings.insert("requested_steps".into(), json!(request.steps));
        }
        if scheduled != effective_steps {
            settings.insert("scheduled_steps".into(), json!(scheduled));
        }
        if let Some(sampler) = request.sampler.as_ref().or(defaults.sampling_method.as_ref()) {
            options.string("sample.method", sampler)?;
            settings.insert("sampler".into(), json!(sampler));
        }
        if let Some(scheduler) = request.scheduler.as_ref().or(defaults.scheduler.as_ref()) {
            options.string("sample.scheduler", scheduler)?;
            settings.insert("scheduler".into(), json!(scheduler));
        }
        if let Some(guidance) = request.guidance.or(defaults.cfg_scale) {
            options.float("sample.guidance.txt_cfg", guidance as f64)?;
            settings.insert("cfg_scale".into(), json!(guidance));
            if let Some(args) = profiles::guidance_args(&request.family, request.steps, guidance,
                request.scheduler.as_deref().or(defaults.scheduler.as_deref()), sampler) {
                options.string("sample.args", args)?;
                settings.insert("sample_args".into(), json!(args));
            }
        }
        if let Some(distilled) = defaults.distilled_guidance {
            options.float("sample.guidance.distilled_guidance", distilled as f64)?;
            settings.insert("distilled_guidance".into(), json!(distilled));
        }
        if let Some(shift) = defaults.flow_shift {
            options.float("sample.flow_shift", shift as f64)?;
            settings.insert("flow_shift".into(), json!(shift));
        }
        // Pass the full table once. SDCPP itself slices it for init_image.
        if let Some(sigmas) = profiles::pdmd_sigmas(request) {
            options.floats("sample.sigmas", &sigmas)?;
            settings.insert("sigmas".into(), json!(sigmas));
        } else if (native_grid && request.operation == Operation::Create) || fixed_refine {
            options.floats("sample.sigmas", &defaults.custom_sigmas)?;
            settings.insert("sigmas".into(), json!(defaults.custom_sigmas));
        }
        if let Some(source) = redrawn {
            if source.image.width != request.width || source.image.height != request.height {
                return Err(bad("source", "the source is not the size of the request"));
            }
            options.picture("init_image", source.image.width, source.image.height, 3, &rgb(&source.image))?;
            let schedule = from_source.as_ref().expect("a source gives a schedule");
            options.float("strength", schedule.strength as f64)?;
            settings.insert("strength".into(), json!(schedule.asked));
            if schedule.strength != schedule.asked {
                settings.insert("engine_strength".into(), json!(schedule.strength));
            }
        }
        let edited = request.source.as_ref().filter(|_| request.operation == Operation::Edit || masked_reference);
        let shown: Vec<&Pixels> = edited.map(|source| &source.image).into_iter().chain(request.references.iter().map(|reference| &reference.image)).collect();
        if !shown.is_empty() {
            let mut images: Vec<(u32, u32, Vec<u8>)> = shown.iter().map(|image| (image.width, image.height, rgb(image))).collect();
            if masked_reference {
                let mask = &request.mask.as_ref().expect("validated Fibo mask").image;
                fibo::prepare(&mut images[0].2, &mask.data);
                settings.insert("mask_mode".into(), json!("fibo_masked_reference"));
            }
            options.pictures("ref_images", &images)?;
            if let Some(args) = known.reference_args.as_deref() {
                options.string("ref_image_args", args)?;
                settings.insert("ref_image_args".into(), json!(args));
            }
            settings.insert("references".into(), json!(images.len()));
        }
        if !applied_loras.is_empty() {
            // The engine only warns about a LoRA file it cannot find and goes on without it.
            if let Some(gone) = applied_loras.iter().find(|lora| !lora.path.is_file()) {
                return Err(EngineError::MissingFile { path: gone.path.display().to_string() });
            }
            for lora in applied_loras.iter() {
                lora_keys::check(&lora.path, &request.family)?;
            }
            let loras: Vec<(PathBuf, f32)> = applied_loras.iter().map(|lora| (lora.path.clone(), lora.weight)).collect();
            options.loras("loras", &loras)?;
            let named: Vec<Value> = applied_loras
                .iter()
                .map(|lora| json!({ "file": lora.path.file_name().map(|name| name.to_string_lossy().into_owned()), "weight": lora.weight }))
                .collect();
            settings.insert("loras".into(), Value::Array(named));
        }
        if let Some(mask) = request.mask.as_ref().filter(|_| !masked_reference) {
            if fibo::is_fibo(request) {
                settings.insert("mask_mode".into(), json!("latent"));
            }
            options.picture("mask_image", mask.image.width, mask.image.height, 1, &mask.image.data)?;
        }
        let hires = second_pass(&known.family, request)?;
        if let Some(hires) = &hires {
            if batch_size > 1 { return Err(batch::unsupported(request)); }
            options.bool("hires.enabled", true)?;
            options.string("hires.upscaler", "latent")?;
            options.int("hires.target_width", hires.width as i64)?;
            options.int("hires.target_height", hires.height as i64)?;
            options.float("hires.denoising_strength", hires.denoise)?;
            // Left to the engine, a second pass of a refine would take the stretched schedule of the first pass.
            let second_steps = if hires.steps > 0 { hires.steps } else { request.steps };
            options.int("hires.steps", second_steps as i64)?;
            settings.insert("hires".into(), json!({ "width": hires.width, "height": hires.height, "denoise": hires.denoise, "steps": second_steps }));
        }
        if let Some(cache) = extras::StepCache::of(&request.raw)? {
            options.string("cache.mode", &cache.mode)?;
            if let Some(threshold) = cache.threshold {
                options.float("cache.reuse_threshold", threshold)?;
            }
            settings.insert("cache".into(), json!({ "mode": cache.mode, "threshold": cache.threshold }));
        }
        settings.insert("engine_commit".into(), json!(library.commit()));

        let started = Instant::now();
        let preview_settings = self.preview_settings.as_ref().map(|read| read()).unwrap_or_default();
        let (preview_mode, interval, noisy_preview) = preview_settings.for_run(request.preview_every, active.preview_mode, active.has_vae, effective_steps);
        let preview_enabled = preview_mode != "none";
        // Persist the effective decoder, not the preference: TAE can fall back to projection.
        settings.insert("preview".into(), json!({
            "mode": preview_mode, "interval": interval, "noisy": noisy_preview,
        }));
        let mut telling = Telling {
            abort: Some(StartupAbort { cancel, context, delivered: false }),
            batch_size,
            noisy_preview,
            preview_missing: 0,
            library: &library,
            sink,
            steps: effective_steps,
            fraction: 0.0,
            stage: Stage::Loading,
            decoding_tiles: false,
            sampling_since: None,
            sampling_until: None,
            passes: if hires.is_some() { 2 } else { 1 },
            first_pass: None,
        };
        let load_ms = active.load_ms.take();
        // Weights are read from the disk when a run first needs them: the first run after a load is loading.
        let first = if load_ms.is_some() { Stage::Loading } else { Stage::Encoding };
        telling.tell(first, 0, effective_steps, 0.0);

        let data = &mut telling as *mut Telling as *mut c_void;
        unsafe { (library.api.sd_cancel_generation)(context, library::CANCEL_RESET) };
        let (_progress, _preview) = match library.progress {
            ProgressApi::V2(set_progress) => {
                let mode = std::ffi::CString::new(preview_mode).expect("a literal");
                let opts = ProgressOptions {
                    console_progress: false,
                    preview: PreviewOptions {
                        mode: mode.as_ptr(),
                        interval,
                        denoised: preview_enabled && !noisy_preview,
                        noisy: preview_enabled && noisy_preview,
                    },
                };
                let status = unsafe { set_progress(context, Some(on_progress_v2), data, &opts) };
                if status != library::STATUS_OK {
                    return Err(EngineError::Backend { code: "preview".into(), detail: library.last_error() });
                }
                (ProgressRegistration(&library, context), None)
            }
            ProgressApi::V1 { progress, preview } => {
                unsafe { progress(context, Some(on_progress), data) };
                let reg = ProgressRegistration(&library, context);
                let prev = if preview_enabled {
                    let mode = std::ffi::CString::new(preview_mode).expect("a literal");
                    let status = unsafe { preview(Some(on_preview), mode.as_ptr(), interval, !noisy_preview, noisy_preview, data) };
                    if status != library::STATUS_OK {
                        return Err(EngineError::Backend { code: "preview".into(), detail: library.last_error() });
                    }
                    Some(PreviewRegistration(&library))
                } else {
                    None
                };
                (reg, prev)
            }
        };
        let stop = library.api.sd_cancel_generation;
        let stopped = context as usize;
        // A joint pass is indivisible. AfterCurrent prevents the next pass; only Abandon interrupts this one.
        let _watch = cancel.watch(move |kind| {
            if kind == CancelKind::Abandon {
                unsafe { stop(stopped as *mut library::Ctx, library::CANCEL_ALL) };
            }
        });

        library::forget_logged_error();
        library::forget_lora_counts();
        let _ = library::take_diffusion_report();
        let mut outcome: *mut library::Outcome = std::ptr::null_mut();
        if cancel.abandoned() { return Err(EngineError::Cancelled); }
        let status = unsafe { (library.api.sd_generate_image)(context, options.raw(), &mut outcome) };
        struct OwnedResult(*mut library::Outcome, unsafe extern "C" fn(*mut library::Outcome));
        impl Drop for OwnedResult {
            fn drop(&mut self) {
                if !self.0.is_null() { unsafe { (self.1)(self.0) } }
            }
        }
        let result = OwnedResult(outcome, library.api.sd_result_free);
        if status != library::STATUS_OK || outcome.is_null() {
            let detail = library.last_error();
            // The parent retires the worker even when cancellation raced a lost device.
            if extras::device_lost(&detail) {
                // Never reuse it in-process. Defer potentially blocking sd_ctx_free to
                // an explicit unload/reload, or process teardown for isolated runs.
                active.lost = true;
                *locked(&self.loaded) = None;
                return Err(EngineError::Backend { code: "device_lost".into(), detail });
            }
            // Diffusion support is checked lazily, not by sd_ctx_create.
            // Unregister the callbacks and cancel hook before freeing their context.
            if mode != Attention::Auto && status != library::STATUS_CANCELLED {
                drop(result);
                drop(_watch);
                drop(_preview);
                drop(_progress);
                model.active = None;
                *locked(&self.loaded) = None;
            }
            return Err(if status == library::STATUS_CANCELLED || cancel.abandoned() {
                EngineError::Cancelled
            } else if status == library::STATUS_OUT_OF_MEMORY {
                EngineError::OutOfMemory { needed_bytes: 0, budget_bytes: 0 }
            } else if mode != Attention::Auto && detail.to_ascii_lowercase().contains("attention") {
                bad(attention::KEY, detail)
            } else if batch_size > 1 && status == library::STATUS_UNSUPPORTED {
                batch::unsupported(request)
            } else {
                EngineError::Backend { code: "generation_failed".into(), detail }
            });
        }
        if cancel.abandoned() { return Err(EngineError::Cancelled); }
        active.diffusion_report = library::take_diffusion_report().or(active.diffusion_report);
        if attention::cuda(library.backend) {
            tracing::info!(target: "sdcpp", "attention context policy: {}; SDCPP diffusion report: {}; per-layer kernels may differ",
                mode.name(), active.diffusion_report.unwrap_or("not reported"));
            if let Some(reported) = active.diffusion_report {
                settings.insert("diffusion_attention_reported".into(), json!(reported));
            }
        }
        if !applied_loras.is_empty() {
            tell_lora_counts(&applied_loras, &mut settings)?;
        }
        if telling.preview_missing > 0 {
            settings.insert("preview_missing".into(), json!(telling.preview_missing));
        }
        let count = unsafe { (library.api.sd_result_get_image_count)(result.0) };
        let mut outputs = batch::outputs(request, seeds, count, &settings, cancel, |index| unsafe {
            let image = library::picture_of(&library, (library.api.sd_result_get_image)(result.0, index));
            let record = library::text((library.api.sd_result_get_generation_info)(result.0, index));
            (image, record)
        })?;
        drop(result);
        for output in &mut outputs {
            let image = &mut output.image;
            if let Some(hires) = hires.as_ref().filter(|hires| (image.width, image.height) != (hires.width, hires.height)) {
                return Err(EngineError::Backend {
                    code: "hires_not_applied".into(),
                    detail: format!("{}x{} asked, the engine returned {}x{}", hires.width, hires.height, image.width, image.height),
                });
            }
            if let (Some(source), Some(mask)) = (&request.source, &request.mask) {
                keep_unmasked(image, &source.image, &mask.image, if masked_reference { fibo::THRESHOLD } else { 1 });
            }
        }
        let ended = Instant::now();
        let since = telling.sampling_since.unwrap_or(started);
        let until = telling.sampling_until.unwrap_or(ended);
        let timings = Timings {
            load_ms: load_ms.unwrap_or(0) + since.duration_since(started).as_millis() as u64,
            steps_ms: until.duration_since(since).as_millis() as u64,
            decode_ms: ended.duration_since(until).as_millis() as u64,
        };
        for output in &mut outputs { output.timings = timings; }
        if cancel.abandoned() { return Err(EngineError::Cancelled); }
        telling.tell(Stage::Decoding, effective_steps, effective_steps, 1.0);
        Ok(outputs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use art_engine_api::{ExactColour, ModelPart};

    #[test]
    fn an_oversized_intermediate_is_rejected_before_allocating_the_upscaler() {
        assert_eq!(upscale_passes(512, 512, 4, 16).unwrap(), 2);
        assert!(upscale_passes(1024, 1024, 4, 5).is_err());
        assert!(upscale_passes(1, 2048, 4, 2048).is_err());
        assert!(upscale_passes(16, 16, 2, u32::MAX).is_err());
    }

    #[test]
    fn reference_bytes_count_each_edit_input_and_keep_the_shared_cost() {
        let geometry = |width, height| Pixels { width, height, channels: 3, data: Vec::new() };
        let mut edit = Request::new("f", Operation::Edit, "x", 1024, 1024, 4, 1);
        edit.source = Some(art_engine_api::Source { image: geometry(900, 700), strength: 0.6 });
        edit.references = [(128, 512), (640, 480)].map(|(width, height)| art_engine_api::Reference {
            image: geometry(width, height), weight: 1.0,
        }).to_vec();
        let full = reference_bytes(&edit);
        for (index, pixels) in [128 * 512, 640 * 480].into_iter().enumerate() {
            let mut baseline = edit.clone();
            baseline.references.remove(index);
            assert_eq!(full - reference_bytes(&baseline), pixels * REFERENCE_BYTES_PER_PIXEL);
        }
        edit.references.clear();
        assert_eq!(reference_bytes(&edit), REFERENCE_BASE_BYTES + 900 * 700 * REFERENCE_BYTES_PER_PIXEL);
    }

    fn engine_nowhere() -> SdcppEngine {
        SdcppEngine::new(vec![Runtime { backend: BackendId::Cuda12, dir: PathBuf::from("no-such-folder"), beside: Vec::new() }])
    }

    #[test]
    fn region_conditions_are_not_advertised_and_are_refused_before_running() {
        let engine = engine_nowhere().recipes(Arc::new(|| {
            vec![CatalogueRecipe {
                spec: json!({"id": "catalogue-fill", "name": "Catalogue fill", "slots": []}),
                verified: serde_json::from_value(json!({"mask": true, "max_region_conditions": 2})).unwrap(),
            }]
        }));
        let manifest = engine.describe();
        for family in &manifest.families {
            assert_eq!(family.caps.max_region_conditions, 0, "{}", family.id);
        }

        for family in ["krea2-turbo", "flux3-klein", "catalogue-fill"] {
            let caps = &manifest.family(family).unwrap().caps;
            assert_eq!(caps.mask, art_engine_api::MaskSupport::Native);

            let mut request = Request::new(family, Operation::Fill, "a garden", 256, 256, 4, 1);
            request.source = Some(art_engine_api::Source { image: Pixels::filled(256, 256, 3, 0), strength: 1.0 });
            let mut first_mask = Pixels::filled(256, 256, 1, 0);
            let mut second_mask = first_mask.clone();
            first_mask.data[0] = 255;
            second_mask.data[1] = 255;
            request.add_region_condition(art_engine_api::Mask { image: first_mask }, "a red rose");
            request.add_region_condition(art_engine_api::Mask { image: second_mask }, "a blue iris");

            let mut steps = Steps(Vec::new());
            assert!(matches!(engine.run(&request, &CancelFlag::new(), &mut steps),
                Err(EngineError::Unsupported { feature, .. }) if feature == "region_conditions"));
            assert!(steps.0.is_empty());
        }
    }

    #[test]
    fn sketch_fill_is_not_offered_or_run_without_a_verified_protocol_input() {
        let engine = engine_nowhere().recipes(Arc::new(|| {
            vec![CatalogueRecipe {
                spec: json!({"id": "sketch-claim", "name": "Sketch claim", "slots": []}),
                verified: serde_json::from_value(json!({"mask": true, "references": 1, "sketch_fill": true})).unwrap(),
            }]
        }));
        let manifest = engine.describe();
        for family in &manifest.families {
            assert!(!family.caps.sketch_fill, "{}", family.id);
        }
        for id in ["flux3-klein", "sketch-claim"] {
            let family = manifest.family(id).unwrap();
            assert_eq!(family.caps.mask, art_engine_api::MaskSupport::Native);
            assert!(family.caps.references > 0);

            let mut request = Request::new(id, Operation::Fill, "", 256, 256, 1, 1);
            request.source = Some(art_engine_api::Source { image: Pixels::filled(256, 256, 3, 0), strength: 1.0 });
            request.mask = Some(art_engine_api::Mask { image: Pixels::filled(256, 256, 1, 255) });
            request.sketch_hint = Some(art_engine_api::SketchHint { image: Some(Pixels::filled(256, 256, 3, 17)) });
            assert!(matches!(
                engine.run(&request, &CancelFlag::new(), &mut Quiet),
                Err(EngineError::Unsupported { feature, .. }) if feature == "sketch_fill"
            ));
        }
    }

    #[test]
    fn recorded_build_is_the_saved_commit_even_without_an_installed_library() {
        let engine = engine_nowhere();
        let settings = |commit| Map::from_iter([("engine_commit".into(), json!(commit))]);
        let version = Some("display-version");
        assert_eq!(engine.recorded_build(version, Some(&settings("revision-a"))), Some("revision-a"));
        assert_eq!(engine.recorded_build(version, Some(&settings(" "))), None);
        assert_eq!(engine.recorded_build(version, Some(&Map::new())), None);
        assert_eq!(engine.recorded_build(version, None), None);
    }


    #[test]
    fn vae_tiles_advance_only_decode_and_never_report_a_finished_picture() {
        for stage in [Stage::Encoding, Stage::Sampling, Stage::Upscaling] {
            assert_eq!(decode_fraction(stage, 1, 2), None);
        }
        let tile = |n| decode_fraction(Stage::Decoding, n, 4).unwrap();
        assert_eq!(tile(0), 0.94);
        assert!(tile(0) < tile(1) && tile(1) < tile(4) && tile(4) < 1.);
        assert_eq!(decode_fraction(Stage::Decoding, 0, 0), None);
        assert_eq!(decode_fraction(Stage::Decoding, 5, 4), None);
    }

    #[test]
    fn auto_cadence_limits_expensive_decodes_and_respects_explicit_settings() {
        let mut options = PreviewSettings::default();
        assert_eq!(options.for_run(1, "tae", true, 12), ("tae", 5, false));
        assert_eq!(options.for_run(1, "proj", true, 12), ("proj", 1, false));
        assert_eq!(options.for_run(0, "tae", true, 12), ("none", 1, false));
        options.interval = Some(2);
        assert_eq!(options.for_run(1, "tae", true, 12), ("tae", 2, false));
    }

    #[test]
    fn preview_uses_native_frames_only_and_honours_unavailable_decoders_and_disabled_requests() {
        let auto = PreviewSettings::default();
        assert_eq!(auto.resolve(1, "proj", true), ("proj", 1, false));
        assert_eq!(auto.resolve(1, "tae", true), ("tae", 1, false));
        let mut options = PreviewSettings { mode: PreviewMode::Full, interval: Some(2), noisy: true };
        assert_eq!(options.resolve(1, "proj", true), ("vae", 2, true));
        assert_eq!(options.resolve(1, "tae", false), ("tae", 2, true));
        options.mode = PreviewMode::Tiny;
        assert_eq!(options.resolve(1, "proj", true), ("proj", 2, true));
        assert_eq!(options.resolve(0, "proj", true), ("none", 1, false));
        options.mode = PreviewMode::Off;
        assert_eq!(options.resolve(1, "tae", true), ("none", 1, false));
    }

    #[test]
    fn a_family_of_the_catalogue_is_run_without_a_release_and_replaces_a_built_in_one() {
        let offered = Arc::new(std::sync::Mutex::new(Vec::<CatalogueRecipe>::new()));
        let asked = offered.clone();
        let engine = engine_nowhere().recipes(Arc::new(move || asked.lock().unwrap().clone()));
        let ids = |engine: &SdcppEngine| engine.describe().families.into_iter().map(|family| family.id).collect::<Vec<_>>();
        assert!(!ids(&engine).contains(&"new-family".to_string()));
        let spec = json!({
            "id": "new-family", "name": "A new family", "size_multiple": 16,
            "slots": [ { "id": "diffusion_model", "required": true }, { "id": "second_encoder", "required": true, "option": "t5xxl_path" } ],
            "defaults": { "steps": 12, "width": 1024, "height": 1024 }
        });
        offered.lock().unwrap().push(CatalogueRecipe { spec, verified: Verified { refine: true, references: 2, edit_by_words: true, ..Default::default() } });
        // a recipe whose slot has no option of the engine is passed over, the rest stays
        offered.lock().unwrap().push(CatalogueRecipe { spec: json!({ "id": "broken", "name": "Broken", "slots": [ { "id": "unheard_of", "required": true } ] }), verified: Verified::default() });
        let families = engine.describe().families;
        let new = families.iter().find(|family| family.id == "new-family").expect("the catalogue's family is offered at once");
        assert_eq!((new.caps.refine, new.caps.references, new.defaults.steps, new.size.multiple), (true, 2, 12, 16));
        assert!(new.caps.edit_by_words && !new.caps.exact_colour);
        assert!(!ids(&engine).contains(&"broken".to_string()));
        // the catalogue's recipe of a built-in family is the one used
        let mut klein: serde_json::Value = serde_json::from_str(include_str!("../recipes/flux3-klein.json")).unwrap();
        klein["defaults"]["steps"] = json!(9);
        offered.lock().unwrap().push(CatalogueRecipe { spec: klein, verified: Verified::default() });
        let families = engine.describe().families;
        assert_eq!(families.iter().filter(|family| family.id == "flux3-klein").count(), 1);
        assert_eq!(families.iter().find(|family| family.id == "flux3-klein").unwrap().defaults.steps, 9);
    }

    #[test]
    fn repeated_runtime_locations_have_one_backend_card() {
        let runtime = engine_nowhere().runtimes().remove(0);
        let engine = SdcppEngine::new(vec![runtime.clone(), runtime]);
        assert_eq!(engine.describe().backends.len(), 1);
    }

    #[test]
    fn an_engine_whose_library_is_not_on_the_disk_says_so_and_loads_nothing() {
        let engine = engine_nowhere();
        let manifest = engine.describe();
        assert_eq!(manifest.id, ENGINE_ID);
        assert!(manifest.usable_backend().is_none());
        assert_eq!(manifest.backends[0].unavailable.as_ref().unwrap().code, "engine_library_missing");
        assert!(manifest.family("krea2-turbo").is_some());
        assert!(engine.loaded().is_none());
    }

    #[test]
    fn exact_colour_is_refused_before_sdcpp_needs_a_model() {
        let engine = engine_nowhere();
        let family = "flux3-klein";
        let manifest = engine.describe();
        let caps = &manifest.family(family).unwrap().caps;
        assert!(caps.references > 0 && !caps.exact_colour);

        let mut request = Request::new(family, Operation::Edit, "recolour", 1024, 1024, 8, 1);
        request.source = Some(art_engine_api::Source { image: Pixels::filled(1, 1, 3, 0), strength: 1.0 });
        let set = ModelSet { id: family.into(), family: family.into(), parts: Vec::new() };
        let budget = MemoryBudget { vram_bytes: None, ram_bytes: 0 };
        let cancel = CancelFlag::new();
        assert!(matches!(engine.run(&request, &cancel, &mut Quiet), Err(EngineError::NotLoaded)));

        for target in [ExactColour::Selection([0, 128, 255]), ExactColour::Background([255, 64, 0])] {
            request.exact_colour = Some(target);
            assert!(matches!(engine.plan(&set, &request, &budget), Err(EngineError::Unsupported { feature, .. }) if feature == "exact_colour"));
            assert!(matches!(engine.run(&request, &cancel, &mut Quiet), Err(EngineError::Unsupported { feature, .. }) if feature == "exact_colour"));
        }
        assert!(engine.loaded().is_none());
    }

    #[test]
    fn a_set_is_checked_against_its_recipe_before_anything_is_loaded() {
        let engine = engine_nowhere();
        let dir = std::env::temp_dir().join(format!("art-sdcpp-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str| {
            let path = dir.join(name);
            std::fs::write(&path, b"GGUF....").unwrap();
            path
        };
        let part = |role, slot: &str, path: PathBuf| ModelPart { role, slot: slot.into(), path };
        let request = Request::new("krea2-turbo", Operation::Create, "a cat", 1024, 1024, 8, 1);
        let budget = MemoryBudget { vram_bytes: Some(24 * GIB), ram_bytes: 64 * GIB };
        let set = |parts| ModelSet { id: "krea".into(), family: "krea2-turbo".into(), parts };

        let whole = set(vec![part(Role::Diffusion, "", file("dit.gguf")), part(Role::TextEncoder, "", file("llm.gguf")), part(Role::Vae, "", file("vae.safetensors"))]);
        let plan = engine.plan(&whole, &request, &budget).unwrap();
        let mut style = request.clone();
        let reference = art_engine_api::Reference { image: Pixels::filled(256, 256, 3, 77), weight: 1.0 };
        style.references.push(reference.clone());
        let mut augmented = whole.clone();
        assert!(matches!(engine.plan(&augmented, &style, &budget), Err(EngineError::BadRequest { field, .. }) if field == "references"));
        augmented.parts.push(part(Role::TextEncoder, "llm_vision", file("mmproj.gguf")));
        assert!(matches!(engine.plan(&augmented, &style, &budget), Err(EngineError::BadRequest { field, .. }) if field == "references"));
        augmented.parts.push(part(Role::Other, "krea_style_lora", file("krea2_style_reference.safetensors")));
        assert!(engine.plan(&augmented, &style, &budget).unwrap().ram_bytes > plan.ram_bytes);
        style.references.push(reference.clone());
        engine.plan(&augmented, &style, &budget).unwrap();
        style.references.push(reference);
        assert!(matches!(engine.plan(&augmented, &style, &budget), Err(EngineError::Unsupported { feature, .. }) if feature == "references"));
        assert_eq!(plan.fit, Fit::Fits);
        assert!(!plan.strategy.is_empty());
        // The arbiter selects the physical card and passes only its net allowance.
        let cards = [(24 * GIB, 16 * GIB, 12 * GIB), (12 * GIB, 3 * GIB, GIB / 2)];
        let selected_index = 1;
        let (total, free, limit) = cards[selected_index];
        let selected = MemoryBudget { vram_bytes: Some(total.min(free).min(limit)), ram_bytes: budget.ram_bytes };
        let limited = engine.plan(&whole, &request, &selected).unwrap();
        assert_eq!(limited.fit, Fit::DoesNotFit);
        assert!(limited.vram_bytes > limit);
        for wrongly_applied_budget in [total, free, cards[0].2] {
            let roomy = MemoryBudget { vram_bytes: Some(wrongly_applied_budget), ..selected };
            assert_eq!(engine.plan(&whole, &request, &roomy).unwrap().fit, Fit::Fits);
        }
        let low_free = GIB / 2;
        let within_limit = 3 * GIB;
        let busy = MemoryBudget { vram_bytes: Some(total.min(low_free).min(within_limit)), ..selected };
        assert_eq!(engine.plan(&whole, &request, &busy).unwrap().fit, Fit::DoesNotFit);
        let ignoring_free = MemoryBudget { vram_bytes: Some(total.min(within_limit)), ..busy };
        assert_eq!(engine.plan(&whole, &request, &ignoring_free).unwrap().fit, Fit::Fits);
        let exact = MemoryBudget { vram_bytes: Some(plan.vram_bytes), ram_bytes: 0 };
        assert_eq!(engine.plan(&whole, &request, &exact).unwrap().fit, Fit::Fits);
        let short = MemoryBudget { vram_bytes: Some(plan.vram_bytes - 1), ..exact };
        assert_eq!(engine.plan(&whole, &request, &short).unwrap().fit, Fit::DoesNotFit);
        let offload = MemoryBudget { ram_bytes: budget.ram_bytes, ..short };
        assert_eq!(engine.plan(&whole, &request, &offload).unwrap().fit, Fit::WithOffload);
        let cpu = MemoryBudget { vram_bytes: None, ram_bytes: plan.ram_bytes };
        assert_eq!(engine.plan(&whole, &request, &cpu).unwrap().fit, Fit::Fits);
        let cpu_short = MemoryBudget { ram_bytes: plan.ram_bytes - 1, ..cpu };
        assert_eq!(engine.plan(&whole, &request, &cpu_short).unwrap().fit, Fit::DoesNotFit);
        let small = MemoryBudget { vram_bytes: Some(GIB / 2), ram_bytes: 64 * GIB };
        assert_eq!(engine.plan(&whole, &request, &small).unwrap().fit, Fit::DoesNotFit);

        let no_encoder = set(vec![part(Role::Diffusion, "", file("dit.gguf")), part(Role::Vae, "", file("vae.safetensors"))]);
        assert_eq!(engine.plan(&no_encoder, &request, &budget).unwrap_err().code(), "bad_request");
        let no_decoder = set(vec![part(Role::Diffusion, "", file("dit.gguf")), part(Role::TextEncoder, "", file("llm.gguf"))]);
        assert_eq!(engine.plan(&no_decoder, &request, &budget).unwrap_err().code(), "bad_request");
        let foreign = set(vec![part(Role::Diffusion, "", file("dit.gguf")), part(Role::TextEncoder, "", file("llm.gguf")), part(Role::Vae, "", file("vae.safetensors")), part(Role::Other, "clip_l", file("clip.gguf"))]);
        assert_eq!(engine.plan(&foreign, &request, &budget).unwrap_err().code(), "bad_request");
        let gone = set(vec![part(Role::Diffusion, "", dir.join("gone.gguf")), part(Role::TextEncoder, "", file("llm.gguf")), part(Role::Vae, "", file("vae.safetensors"))]);
        assert_eq!(engine.plan(&gone, &request, &budget).unwrap_err().code(), "missing_file");

        assert_eq!(engine.load(&whole, &budget).unwrap_err().code(), "engine_unavailable");
        assert!(matches!(engine.run(&request, &CancelFlag::new(), &mut Quiet), Err(EngineError::NotLoaded)));
        assert_eq!(engine.probe(&file("dit.gguf")).unwrap().role, Role::Other);
        std::fs::write(dir.join("text.txt"), b"not a model").unwrap();
        assert_eq!(engine.probe(&dir.join("text.txt")).unwrap_err().code(), "unreadable_file");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_engine_s_record_is_kept_without_the_request_s_words_and_without_paths() {
        let record = r#"{"schema":"sdcpp.generation/v1","prompt":"a cat","negative_prompt":"","seed":"7","sample_params":{"sample_method":"euler","sample_steps":8},
            "loras":[
                {"path":"D:\\models\\loras\\style.safetensors","multiplier":0.8},
                {"path":"/home/me/loras/style\\front.safetensors","multiplier":1},
                {"path":"\\\\server\\models/loras/face.safetensors","multiplier":1}
            ],
            "models":{"vae":"wan_2.1_vae.safetensors","diffusion":"C:model.gguf"}}"#;
        let kept = resolved_settings(record).unwrap();
        assert!(kept.get("prompt").is_none() && kept.get("negative_prompt").is_none());
        assert_eq!(kept["sample_params"]["sample_method"], "euler");
        assert_eq!(kept["loras"][0]["path"], "style.safetensors");
        assert_eq!(kept["loras"][1]["path"], r"style\front.safetensors");
        assert_eq!(kept["loras"][2]["path"], "face.safetensors");
        assert_eq!(kept["models"]["vae"], "wan_2.1_vae.safetensors");
        assert_eq!(kept["models"]["diffusion"], "model.gguf");
        assert!(resolved_settings("not json").is_none());
    }

    struct Quiet;

    impl Sink for Quiet {
        fn progress(&mut self, _progress: Progress) {}
        fn preview(&mut self, _image: &Pixels) {}
    }

/// The real library with a family's real weights loaded. The environment is that of the contract test;
/// `ART_SDCPP_OUT` is required here, the pictures are kept there for a look.
struct Real {
    engine: SdcppEngine,
    family: String,
    steps: u32,
    out: PathBuf,
}

impl Real {
    /// The family named by `ART_SDCPP_FAMILY` (Krea 2 Turbo when absent).
    fn load() -> Self {
        Self::of(&std::env::var("ART_SDCPP_FAMILY").unwrap_or_else(|_| "krea2-turbo".into()))
    }

    fn of(family: &str) -> Self {
        let mut folders = std::env::var("ART_SDCPP_RUNTIME").expect("ART_SDCPP_RUNTIME").split(';').map(PathBuf::from).collect::<Vec<_>>();
        let dir = folders.remove(0);
        let models = PathBuf::from(std::env::var("ART_SDCPP_MODELS").expect("ART_SDCPP_MODELS"));
        let out = PathBuf::from(std::env::var("ART_SDCPP_OUT").expect("ART_SDCPP_OUT"));
        let family = family.to_string();
        let mut engine = SdcppEngine::new(vec![Runtime { backend: BackendId::Cuda12, dir, beside: folders }]);
        engine.families = recipes::with_candidates();
        let part = |role, name: &str| ModelPart { role, slot: String::new(), path: models.join(name) };
        let (parts, steps) = match family.as_str() {
            "krea2-turbo" => (vec![part(Role::Diffusion, "krea2-turbo-Q4_K_M.gguf"), part(Role::TextEncoder, "qwen3-vl-4b-abliterated-Q4_K_M.gguf"), part(Role::Vae, "wan_2.1_vae.safetensors")], 8),
            "flux3-klein" => (
                vec![
                    part(Role::Diffusion, "flux-3-image-klein-Q4_K_M.gguf"),
                    part(Role::TextEncoder, "qwen3-vl-4b-abliterated-Q4_K_M.gguf"),
                    part(Role::Vae, "flux2-vae.safetensors"),
                    part(Role::PreviewDecoder, "taef2.safetensors"),
                ],
                16,
            ),
            other => panic!("no files are named for {other}"),
        };
        let set = ModelSet { id: family.clone(), family: family.clone(), parts };
        engine.load(&set, &MemoryBudget { vram_bytes: None, ram_bytes: u64::MAX }).expect("load");
        Real { engine, family, steps, out }
    }
}

/// Whether pixels are a picture and not black, flat or noise: neither dark nor bright throughout, with
/// contrast, and with neighbouring pixels near each other (noise has them far apart).
fn looks_like_a_picture(image: &Pixels) -> Result<(), String> {
    let data = rgb(image);
    let width = image.width as usize;
    let (pixels, _) = data.as_chunks::<3>();
    let luma: Vec<f32> = pixels.iter().map(|pixel| 0.299 * pixel[0] as f32 + 0.587 * pixel[1] as f32 + 0.114 * pixel[2] as f32).collect();
    let mean = luma.iter().sum::<f32>() / luma.len() as f32;
    let deviation = (luma.iter().map(|value| (value - mean).powi(2)).sum::<f32>() / luma.len() as f32).sqrt();
    let neighbours: f32 = luma.chunks_exact(width).map(|row| row.windows(2).map(|pair| (pair[0] - pair[1]).abs()).sum::<f32>()).sum::<f32>() / (luma.len() - luma.len() / width) as f32;
    println!("picture check: mean {mean:.1}, deviation {deviation:.1}, neighbour difference {neighbours:.2}");
    if !(10.0..=245.0).contains(&mean) {
        return Err(format!("the picture is black or white: mean {mean:.1}"));
    }
    if deviation < 12.0 {
        return Err(format!("the picture is flat: deviation {deviation:.1}"));
    }
    if neighbours > 30.0 {
        return Err(format!("the picture is noise: neighbours differ by {neighbours:.1}"));
    }
    Ok(())
}

    /// The contract on the real library and real weights. `ART_SDCPP_RUNTIME` is the folder of the library
    /// (`;`-separated folders after it are its runtime's), `ART_SDCPP_MODELS` the folder with the files named
    /// as the program's manifest names them, `ART_SDCPP_FAMILY` the family to run (Krea 2 Turbo when absent),
    /// `ART_SDCPP_OUT` a folder to keep the picture in for a look. Heavy: run by hand on the card.
    #[test]
    #[ignore]
    fn the_real_engine_passes_the_contract() {
        let mut folders = std::env::var("ART_SDCPP_RUNTIME").expect("ART_SDCPP_RUNTIME").split(';').map(PathBuf::from).collect::<Vec<_>>();
        let dir = folders.remove(0);
        let models = PathBuf::from(std::env::var("ART_SDCPP_MODELS").expect("ART_SDCPP_MODELS"));
        let family = std::env::var("ART_SDCPP_FAMILY").unwrap_or_else(|_| "krea2-turbo".into());
        let mut engine = SdcppEngine::new(vec![Runtime { backend: BackendId::Cuda12, dir, beside: folders }]);
        engine.families = recipes::with_candidates();
        let part = |role, name: &str| ModelPart { role, slot: String::new(), path: models.join(name) };
        let (parts, steps) = match family.as_str() {
            "krea2-turbo" => (vec![part(Role::Diffusion, "krea2-turbo-Q4_K_M.gguf"), part(Role::TextEncoder, "qwen3-vl-4b-abliterated-Q4_K_M.gguf"), part(Role::Vae, "wan_2.1_vae.safetensors")], 8),
            "flux3-klein" => (
                vec![
                    part(Role::Diffusion, "flux-3-image-klein-Q4_K_M.gguf"),
                    part(Role::TextEncoder, "qwen3-vl-4b-abliterated-Q4_K_M.gguf"),
                    part(Role::Vae, "flux2-vae.safetensors"),
                    part(Role::PreviewDecoder, "taef2.safetensors"),
                ],
                16,
            ),
            other => panic!("no files are named for {other}"),
        };
        let set = ModelSet { id: family.clone(), family: family.clone(), parts };
        let request = Request::new(family.clone(), Operation::Create, "a red fox in the snow, morning light", 768, 768, steps, 7);
        if let Ok(out) = std::env::var("ART_SDCPP_OUT") {
            let budget = MemoryBudget { vram_bytes: None, ram_bytes: u64::MAX };
            engine.load(&set, &budget).expect("load");
            let made = engine.run(&request, &CancelFlag::new(), &mut Quiet).expect("run");
            let name = PathBuf::from(out).join(format!("{family}-{}x{}.ppm", made.image.width, made.image.height));
            let mut file = format!("P6\n{} {}\n255\n", made.image.width, made.image.height).into_bytes();
            file.extend_from_slice(&rgb(&made.image));
            std::fs::write(&name, file).expect("the picture is kept");
            println!("kept {} ; timings {:?} ; settings {}", name.display(), made.timings, serde_json::Value::Object(made.settings));
        }
        art_engine_testkit::check(&engine, &set, &request);
    }

    #[test]
    fn what_a_mask_does_not_cover_is_the_source_bit_for_bit() {
        let source = Pixels::new(2, 1, 4, vec![10, 20, 30, 255, 40, 50, 60, 255]).unwrap();
        let mask = Pixels::new(2, 1, 1, vec![0, 255]).unwrap();
        let mut made = Pixels::new(2, 1, 3, vec![1, 2, 3, 4, 5, 6]).unwrap();
        keep_unmasked(&mut made, &source, &mask, 1);
        assert_eq!(made.data, [10, 20, 30, 4, 5, 6]);
        let mut other = Pixels::new(1, 1, 3, vec![7, 8, 9]).unwrap();
        keep_unmasked(&mut other, &source, &mask, 1);
        assert_eq!(other.data, [7, 8, 9]);
    }

    #[test]
    fn fixed_refinements_keep_trained_levels_and_never_start_from_pure_noise() {
        // known() contains the two bundled fallback models, not the Studio catalogue.
        let catalog: Value = serde_json::from_str(include_str!("../../../distribution/components-src/models.json")).unwrap();
        let mut fixed = Vec::new();
        let mut models = recipes::known();
        for family in catalog["families"].as_array().unwrap() {
            let raw = &family["recipe"];
            if raw.is_null() {
                // Klein and Krea Turbo are embedded, Krea Raw is training-only.
                let id = family["id"].as_str().unwrap();
                assert!(id == "krea2-raw" || models.iter().any(|known| known.family.id == id), "{id}");
                continue;
            }
            let known = recipes::known_of(&CatalogueRecipe {
                spec: raw["spec"].clone(),
                verified: serde_json::from_value(raw["verified"].clone()).unwrap(),
            }).unwrap();
            assert_eq!(known.family.id, family["id"].as_str().unwrap());
            models.push(known);
        }
        let mut supported = 0;
        for known in models {
            assert!(known.family.caps.refine, "{}", known.family.id);
            let family = &known.family;
            let mut request = Request::new(family.id.clone(), Operation::Refine, "a field", 1024, 1024, family.defaults.steps, 42);
            request.source = Some(art_engine_api::Source { image: Pixels::filled(1024, 1024, 3, 128), strength: 0.55 });
            validate(family, &request).unwrap_or_else(|error| panic!("{}: {error:?}", family.id));
            supported += 1;
            let defaults = &known.recipe.defaults;
            let native = defaults.steps.unwrap();
            let sigmas = &defaults.custom_sigmas;
            if sigmas.is_empty() {
                for strength in [0.05, 0.25, 0.6, 0.95] {
                    let plan = Schedule::from_source(native, strength);
                    assert_eq!(plan.engine_runs(), native, "{}", known.family.id);
                    assert!(plan.engine_runs() < plan.scheduled, "{}", known.family.id);
                }
                continue;
            }
            fixed.push(known.family.id.clone());
            assert_eq!(native as usize + 1, sigmas.len());
            assert_eq!(sigmas.last(), Some(&0.0));
            let mut last = 0;
            for strength in 5..=95 {
                let plan = Schedule::fixed(native, strength as f32 / 100.0);
                assert_eq!(plan.scheduled, native);
                let kept = plan.engine_runs();
                assert!(kept >= last && (1..native).contains(&kept));
                assert!(sigmas[(native - kept) as usize] < 1.0);
                last = kept;
            }
        }
        assert!(supported >= 19, "{supported}");
        for id in ["qwen-image-21-turbo", "minimax-h3-image", "p-h3-image"] {
            assert!(fixed.iter().any(|name| name == id), "{fixed:?}");
        }
        assert_eq!(Schedule::fixed(8, 0.25).engine_runs(), 2);
        assert_eq!(Schedule::fixed(8, 0.6).engine_runs(), 5);
    }

    #[test]
    fn a_picture_made_from_another_runs_the_steps_asked_for_at_any_strength() {
        for steps in (1..=60u32).chain([999, 1000, 1001, 1500]) {
            for hundredths in 0..=99u32 {
                let strength = hundredths as f32 / 100.0;
                let schedule = Schedule::from_source(steps, strength);
                assert_eq!(schedule.engine_runs(), steps, "{steps} steps at strength {strength}: scheduled {}", schedule.scheduled);
                assert!(schedule.scheduled <= steps.max(MAX_SCHEDULE_STEPS));
            }
        }
    }

    #[test]
    fn a_refine_above_the_strongest_is_refused_and_a_full_strength_fill_runs_the_whole_schedule() {
        for known in recipes::known() {
            let family = &known.family;
            assert_eq!(family.caps.max_refine_strength, Some(MAX_REFINE_STRENGTH), "{}", family.id);
            let mut refine = Request::new(family.id.clone(), Operation::Refine, "a cat", family.defaults.width, family.defaults.height, 8, 1);
            let source = |strength| Some(art_engine_api::Source { image: Pixels::filled(family.defaults.width, family.defaults.height, 3, 0), strength });
            refine.source = source(MAX_REFINE_STRENGTH);
            assert!(validate(family, &refine).is_ok(), "{}: the strongest itself is taken", family.id);
            for strength in [0.96, 1.0] {
                refine.source = source(strength);
                let refused = validate(family, &refine).unwrap_err();
                assert!(matches!(&refused, EngineError::OutOfRange { field, max: Some(max), .. } if field == "source.strength" && *max == 0.95), "{}: {refused:?}", family.id);
            }
        }
        let strongest = Schedule::from_source(8, MAX_REFINE_STRENGTH);
        assert_eq!((strongest.asked, strongest.engine_runs()), (MAX_REFINE_STRENGTH, 8), "never weaker than asked");
        let fill = Schedule::from_source(8, 1.0);
        assert_eq!((fill.scheduled, fill.strength, fill.asked), (8, 1.0, 1.0));
        assert_eq!(fill.engine_runs(), 8);
        let one = Schedule::from_source(1, 0.3);
        assert_eq!(one.engine_runs(), 1);
        let eight = Schedule::from_source(8, 0.5);
        assert_eq!((eight.scheduled, eight.strength), (16, 0.46875), "8 steps at 0.5: a schedule of 16 at 7.5 / 16");
    }

    #[test]
    fn reference_pictures_and_an_edit_s_source_add_to_the_planned_work_and_nothing_else_does() {
        let picture = || Pixels::filled(1024, 1024, 3, 0);
        let mut create = Request::new("f", Operation::Create, "x", 1024, 1024, 4, 1);
        assert_eq!(reference_bytes(&create), 0);
        create.references = vec![art_engine_api::Reference { image: picture(), weight: 1.0 }];
        let one = reference_bytes(&create);
        assert_eq!(one, REFERENCE_BASE_BYTES + 1024 * 1024 * REFERENCE_BYTES_PER_PIXEL);
        create.references = (0..4).map(|_| art_engine_api::Reference { image: picture(), weight: 1.0 }).collect();
        let mut edit = create.clone();
        edit.operation = Operation::Edit;
        edit.source = Some(art_engine_api::Source { image: picture(), strength: 1.0 });
        assert_eq!(reference_bytes(&edit) - reference_bytes(&create), 1024 * 1024 * REFERENCE_BYTES_PER_PIXEL, "the source of an edit is one more reference");
        let mut refine = Request::new("f", Operation::Refine, "x", 1024, 1024, 4, 1);
        refine.source = Some(art_engine_api::Source { image: picture(), strength: 0.5 });
        assert_eq!(reference_bytes(&refine), 0, "a refine's source is its start, not a reference");
        // the peaks measured on the card at 1024 x 1024 above the run without references stay within this
        for (pictures, grew) in [(1u64, 0.56f64), (4, 1.05), (5, 1.70)] {
            let planned = (REFERENCE_BASE_BYTES + pictures * 1024 * 1024 * REFERENCE_BYTES_PER_PIXEL) as f64 / 1e9;
            assert!(planned >= grew, "{pictures} pictures: planned {planned:.2} GB, measured {grew} GB");
        }
    }

    #[test]
    fn no_setting_the_engine_decides_alone_is_sent_and_the_old_flags_of_attention_and_convolution_are_not() {
        let source = include_str!("lib.rs").split("mod tests {").next().unwrap();
        let sets = |key: &str| source.contains(&format!("\"{key}\""));
        for key in ["params_backend", "offload_to_cpu", "flash_attn", "diffusion_flash_attn", "vae_conv_direct", "diffusion_conv_direct", "keep_clip_on_cpu", "keep_vae_on_cpu"] {
            assert!(!sets(key), "{key}: naming a placement or an old flag turns the engine's own fitting off");
        }
        assert!(include_str!("attention.rs").contains("flash_attn_mode") && sets("conv_direct_mode"), "one setting each, the engine chooses by module");
    }

    struct Steps(Vec<Progress>);

    impl Sink for Steps {
        fn progress(&mut self, progress: Progress) {
            self.0.push(progress);
        }
        fn preview(&mut self, _image: &Pixels) {}
    }

    fn keep(out: &Path, name: &str, image: &Pixels) {
        let mut file = format!("P6\n{} {}\n255\n", image.width, image.height).into_bytes();
        file.extend_from_slice(&rgb(image));
        std::fs::write(out.join(name), file).expect("the picture is kept");
    }

    /// A picture changed by the real library: redrawn by strength at several step counts and filled by a mask.
    /// The environment is that of the contract test; `ART_SDCPP_OUT` is required, the pictures are kept there for
    /// a look. Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_changes_a_picture() {
        let real = Real::load();
        let family = real.family.clone();
        let base = Request::new(family.clone(), Operation::Create, "a wooden cabin by a lake, autumn, photograph", 768, 768, real.steps, 11);
        let first = real.engine.run(&base, &CancelFlag::new(), &mut Quiet).expect("create").image;
        keep(&real.out, &format!("{family}-change-0-base.ppm"), &first);
        looks_like_a_picture(&first).expect("the base picture");

        for (asked, strength, name) in [(real.steps, 0.5f32, "refined-a"), (6, 0.3, "refined-b"), (4, 0.9, "refined-c"), (1, 0.5, "refined-d")] {
            let mut refine = base.clone();
            refine.operation = Operation::Refine;
            refine.steps = asked;
            refine.prompt = "a wooden cabin by a lake, winter, snow, photograph".into();
            refine.source = Some(art_engine_api::Source { image: first.clone(), strength });
            let mut steps = Steps(Vec::new());
            let output = real.engine.run(&refine, &CancelFlag::new(), &mut steps).expect("refine");
            keep(&real.out, &format!("{family}-change-1-{name}.ppm"), &output.image);
            let sampling: Vec<&Progress> = steps.0.iter().filter(|progress| progress.stage == Stage::Sampling).collect();
            let total = sampling.iter().map(|progress| progress.steps).max().unwrap_or(0);
            let done = sampling.iter().map(|progress| progress.step).max().unwrap_or(0);
            println!("refine {name}: {asked} steps asked at strength {strength}, the engine reports {done} of {total}; settings {}", serde_json::Value::Object(output.settings.clone()));
            assert_eq!((output.image.width, output.image.height), (768, 768));
            assert!(output.image != first, "a refined picture differs from its source");
            let expected = if family == "krea2-turbo" && asked == 8 {
                Schedule::fixed(asked, strength).engine_runs()
            } else { asked };
            assert_eq!((done, total), (expected, expected), "a refine reports the actual retained steps");
            if asked > 1 {
                looks_like_a_picture(&output.image).unwrap_or_else(|why| panic!("{name}: {why}"));
            }
        }

        let mut strongest = base.clone();
        strongest.operation = Operation::Refine;
        strongest.prompt = "a wooden cabin by a lake, winter, snow, photograph".into();
        strongest.source = Some(art_engine_api::Source { image: first.clone(), strength: MAX_REFINE_STRENGTH });
        let mut steps = Steps(Vec::new());
        let output = real.engine.run(&strongest, &CancelFlag::new(), &mut steps).expect("a refine at the strongest");
        keep(&real.out, &format!("{family}-change-1-strongest.ppm"), &output.image);
        assert_eq!(output.settings["strength"], json!(MAX_REFINE_STRENGTH), "run at the strength asked");
        looks_like_a_picture(&output.image).expect("the strongest refine");
        strongest.source = Some(art_engine_api::Source { image: first.clone(), strength: 0.96 });
        let mut told = Steps(Vec::new());
        let refused = real.engine.run(&strongest, &CancelFlag::new(), &mut told).unwrap_err();
        println!("refine at 0.96: {refused:?}; progress told {}", told.0.len());
        assert!(matches!(&refused, EngineError::OutOfRange { field, .. } if field == "source.strength"), "{refused:?}");
        assert!(told.0.is_empty(), "a refused refine never starts");

        let mut fill = base.clone();
        fill.operation = Operation::Fill;
        fill.prompt = "a red boat on the water".into();
        fill.source = Some(art_engine_api::Source { image: first.clone(), strength: 1.0 });
        let mut covered = vec![0u8; 768 * 768];
        for y in 384..768 {
            for x in 0..768 {
                covered[y * 768 + x] = 255;
            }
        }
        fill.mask = Some(art_engine_api::Mask { image: Pixels::new(768, 768, 1, covered).unwrap() });
        let filled = real.engine.run(&fill, &CancelFlag::new(), &mut Quiet).expect("fill").image;
        keep(&real.out, &format!("{family}-change-2-filled.ppm"), &filled);
        let half = 384 * 768 * 3;
        assert!(filled.data[..half] == rgb(&first)[..half], "what the mask does not cover is the source, bit for bit");
        assert!(filled.data[half..] != rgb(&first)[half..], "what the mask covers is redrawn");
        looks_like_a_picture(&filled).expect("the filled picture");
    }

    /// A picture changed by words with a reference of its own, by the real library, on FLUX.3 Image Klein, the
    /// family that takes reference pictures (whatever `ART_SDCPP_FAMILY` says). Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_edits_by_words_and_by_a_reference() {
        let real = Real::of("flux3-klein");
        let family = real.family.clone();
        let base = Request::new(family.clone(), Operation::Create, "a wooden cabin by a lake, autumn, photograph", 768, 768, real.steps, 11);
        let cabin = real.engine.run(&base, &CancelFlag::new(), &mut Quiet).expect("create").image;
        keep(&real.out, "edit-0-cabin.ppm", &cabin);
        let mut fox = base.clone();
        fox.prompt = "a red fox sitting in the snow, photograph".into();
        fox.seed = 5;
        let fox = real.engine.run(&fox, &CancelFlag::new(), &mut Quiet).expect("create").image;
        keep(&real.out, "edit-1-fox.ppm", &fox);

        let mut edit = base.clone();
        edit.operation = Operation::Edit;
        edit.source = Some(art_engine_api::Source { image: cabin.clone(), strength: 1.0 });
        let day = mean_luma(&cabin);
        let mut by_words = None;
        for seed in [7u64, 3, 21] {
            edit.seed = seed;
            edit.prompt = "Change the scene to night: a dark sky full of stars, moonlight, the cabin windows glowing".into();
            let output = real.engine.run(&edit, &CancelFlag::new(), &mut Quiet).expect("edit by words");
            keep(&real.out, &format!("edit-2-by-words-seed{seed}.ppm"), &output.image);
            assert_eq!(output.settings["references"], 1, "the source went in as the one reference");
            assert!(output.settings.get("strength").is_none(), "an edit by words has no strength");
            let night = mean_luma(&output.image);
            println!("edit by words at seed {seed}: mean luma {day:.1} -> {night:.1}");
            assert!(night < day * 0.65, "an edit asked for night darkens the picture by a third or more at seed {seed}: {day:.1} -> {night:.1}");
            looks_like_a_picture(&output.image).expect("the edit by words");
            by_words.get_or_insert(output);
        }
        let by_words = by_words.expect("an edit ran");
        edit.seed = 7;
        edit.prompt = "the same cabin at night under stars".into();
        let described = real.engine.run(&edit, &CancelFlag::new(), &mut Quiet).expect("edit by a description");
        keep(&real.out, "edit-2-by-description-seed7.ppm", &described.image);
        println!("edit by a description at seed 7: mean luma {day:.1} -> {:.1}", mean_luma(&described.image));

        edit.prompt = "put the red fox from the second picture in the snowless grass in front of the cabin from the first picture".into();
        edit.references = vec![art_engine_api::Reference { image: fox.clone(), weight: 1.0 }];
        let by_reference = real.engine.run(&edit, &CancelFlag::new(), &mut Quiet).expect("edit with a reference");
        keep(&real.out, "edit-3-by-reference.ppm", &by_reference.image);
        assert_eq!(by_reference.settings["references"], 2, "the source and the picture added");
        assert!(by_reference.image != by_words.image, "a reference changes the picture");
        looks_like_a_picture(&by_reference.image).expect("the edit with a reference");

        let mut created = base.clone();
        created.seed = 9;
        created.prompt = "a red fox sitting in front of a wooden cabin by a lake, autumn, photograph".into();
        created.references = vec![art_engine_api::Reference { image: fox.clone(), weight: 1.0 }];
        let from_reference = real.engine.run(&created, &CancelFlag::new(), &mut Quiet).expect("create with a reference");
        keep(&real.out, "edit-4-create-with-reference.ppm", &from_reference.image);
        assert_eq!(from_reference.settings["references"], 1, "a create with a reference passes the one picture");
        looks_like_a_picture(&from_reference.image).expect("the create with a reference");
    }

    /// FLUX.3 Image Klein with as many reference pictures as its family offers, each of a subject of its own, by the
    /// real library: a create with two, three and all of them, and an edit of a source with all of them. Every
    /// picture is kept for a look (each subject must be seen in it). Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_takes_several_references() {
        let real = Real::of("flux3-klein");
        let family = real.family.clone();
        let offered = real.engine.families.iter().find(|known| known.family.id == family).unwrap().family.caps.references as usize;
        assert!(offered >= 2, "the family offers {offered} references");
        let made = |prompt: &str, seed: u64| {
            let request = Request::new(family.clone(), Operation::Create, prompt, 768, 768, real.steps, seed);
            real.engine.run(&request, &CancelFlag::new(), &mut Quiet).expect("create").image
        };
        let subjects = [
            ("fox", made("a red fox sitting on a plain grey studio floor, full body, photograph", 5)),
            ("bicycle", made("a light blue vintage bicycle standing on a plain grey studio floor, photograph", 6)),
            ("umbrella", made("an open bright yellow umbrella lying on a plain grey studio floor, photograph", 7)),
            ("teapot", made("a green ceramic teapot on a plain grey studio floor, photograph", 8)),
        ];
        for (name, image) in &subjects {
            keep(&real.out, &format!("refs-0-{name}.ppm"), image);
        }
        let cabin = made("a wooden cabin by a lake, autumn, photograph", 11);
        keep(&real.out, "refs-0-cabin.ppm", &cabin);
        let words = ["the red fox", "the blue bicycle", "the yellow umbrella", "the green teapot"];
        for count in 2..=offered.min(subjects.len()) {
            let mut create = Request::new(family.clone(), Operation::Create, "", 768, 768, real.steps, 21);
            let named: Vec<String> = (0..count).map(|index| format!("{} from picture {}", words[index], index + 1)).collect();
            create.prompt = format!("{} together on a sunny meadow, photograph", named.join(", "));
            create.references = subjects[..count].iter().map(|(_, image)| art_engine_api::Reference { image: image.clone(), weight: 1.0 }).collect();
            let started = Instant::now();
            let output = real.engine.run(&create, &CancelFlag::new(), &mut Quiet).expect("create with references");
            keep(&real.out, &format!("refs-1-create-{count}.ppm"), &output.image);
            println!("create with {count} references in {:.1} s: {}", started.elapsed().as_secs_f32(), create.prompt);
            assert_eq!(output.settings["references"], count, "every reference went in");
            looks_like_a_picture(&output.image).unwrap_or_else(|why| panic!("{count} references: {why}"));
        }
        let added = offered.min(subjects.len());
        let mut edit = Request::new(family.clone(), Operation::Edit, "", 768, 768, real.steps, 7);
        let named: Vec<String> = (0..added).map(|index| format!("{} from picture {}", words[index], index + 2)).collect();
        edit.prompt = format!("put {} on the grass in front of the cabin from picture 1", named.join(", "));
        edit.source = Some(art_engine_api::Source { image: cabin.clone(), strength: 1.0 });
        edit.references = subjects[..added].iter().map(|(_, image)| art_engine_api::Reference { image: image.clone(), weight: 1.0 }).collect();
        let output = real.engine.run(&edit, &CancelFlag::new(), &mut Quiet).expect("edit with references");
        keep(&real.out, &format!("refs-2-edit-{}.ppm", added + 1), &output.image);
        println!("edit with the source and {added} references: {}", edit.prompt);
        assert_eq!(output.settings["references"], added + 1, "the source and every reference went in");
        looks_like_a_picture(&output.image).expect("the edit with references");
    }

    /// FLUX.3 Image Klein with many reference pictures at 1024 x 1024, each of a subject of its own: every subject
    /// must be seen in the picture made (looked at), and an edit keeps its source. `ART_SDCPP_REF_COUNTS` (comma
    /// separated, `5,7,10` when absent) names the counts, `ART_SDCPP_REF_SIDE` the side of the subject pictures
    /// (1024 when absent), `ART_SDCPP_REF_SEED` the seed of the creates (21), `ART_SDCPP_REF_EDIT=0` leaves the
    /// edit out. Subject pictures kept by an earlier run in `ART_SDCPP_OUT` are taken again. With
    /// `ART_SDCPP_REF_PROBE=1` the family is opened up to the largest count asked, to find where the engine stops;
    /// without it a count above what the family offers is a failure. Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_takes_many_references() {
        let mut real = Real::of("flux3-klein");
        let family = real.family.clone();
        let var = |name: &str| std::env::var(name).ok().filter(|value| !value.trim().is_empty());
        let counts: Vec<usize> = var("ART_SDCPP_REF_COUNTS").unwrap_or_else(|| "5,7,10".into()).split(',').map(|count| count.trim().parse().expect("a count")).collect();
        let side: u32 = var("ART_SDCPP_REF_SIDE").map_or(1024, |side| side.parse().expect("a side"));
        let seed: u64 = var("ART_SDCPP_REF_SEED").map_or(21, |seed| seed.parse().expect("a seed"));
        let most = *counts.iter().max().expect("a count");
        if var("ART_SDCPP_REF_PROBE").as_deref() == Some("1") {
            for known in real.engine.families.iter_mut().filter(|known| known.family.id == family) {
                known.family.caps.references = known.family.caps.references.max(most as u8);
            }
        }
        let offered = real.engine.families.iter().find(|known| known.family.id == family).unwrap().family.caps.references as usize;
        assert!(most <= offered, "the family offers {offered} references, the run asks for {counts:?}");
        let subjects = [
            ("fox", "the red fox", "a red fox sitting on a plain grey studio floor, full body, photograph"),
            ("bicycle", "the blue bicycle", "a light blue vintage bicycle standing on a plain grey studio floor, photograph"),
            ("umbrella", "the yellow umbrella", "an open bright yellow umbrella lying on a plain grey studio floor, photograph"),
            ("teapot", "the green teapot", "a green ceramic teapot on a plain grey studio floor, photograph"),
            ("pumpkin", "the orange pumpkin", "a big orange pumpkin on a plain grey studio floor, photograph"),
            ("guitar", "the purple guitar", "a purple electric guitar leaning on a plain grey studio wall, photograph"),
            ("flamingo", "the pink flamingo", "a pink flamingo standing on a plain grey studio floor, photograph"),
            ("hat", "the black top hat", "a black top hat on a plain grey studio floor, photograph"),
            ("bear", "the brown teddy bear", "a brown teddy bear sitting on a plain grey studio floor, photograph"),
            ("rocket", "the silver toy rocket", "a silver toy rocket on a plain grey studio floor, photograph"),
        ];
        let read_ppm = |path: &Path| -> Option<Pixels> {
            let bytes = std::fs::read(path).ok()?;
            let mut fields = Vec::new();
            let mut at = 0;
            while fields.len() < 4 {
                while bytes.get(at)?.is_ascii_whitespace() {
                    at += 1;
                }
                let start = at;
                while !bytes.get(at)?.is_ascii_whitespace() {
                    at += 1;
                }
                fields.push(String::from_utf8(bytes[start..at].to_vec()).ok()?);
            }
            let (width, height): (u32, u32) = (fields[1].parse().ok()?, fields[2].parse().ok()?);
            Pixels::new(width, height, 3, bytes[at + 1..].to_vec())
        };
        let shrink = |image: &Pixels, to: u32| -> Pixels {
            if image.width == to {
                return image.clone();
            }
            let data = rgb(image);
            let step = image.width / to;
            let mut out = Vec::with_capacity((to * to * 3) as usize);
            for y in 0..to {
                for x in 0..to {
                    for channel in 0..3 {
                        let mut sum = 0u32;
                        for dy in 0..step {
                            for dx in 0..step {
                                sum += data[(((y * step + dy) * image.width + x * step + dx) * 3 + channel) as usize] as u32;
                            }
                        }
                        out.push((sum / (step * step)) as u8);
                    }
                }
            }
            Pixels::new(to, to, 3, out).expect("a shrunk picture")
        };
        let made: Vec<(&str, &str, Pixels)> = subjects
            .iter()
            .take(most)
            .enumerate()
            .map(|(index, (name, words, prompt))| {
                let kept = real.out.join(format!("many-0-{name}.ppm"));
                let image = read_ppm(&kept).filter(|image| image.width == 1024 && image.height == 1024).unwrap_or_else(|| {
                    let request = Request::new(family.clone(), Operation::Create, *prompt, 1024, 1024, real.steps, 5 + index as u64);
                    let image = real.engine.run(&request, &CancelFlag::new(), &mut Quiet).expect("create a subject").image;
                    keep(&real.out, &format!("many-0-{name}.ppm"), &image);
                    image
                });
                (*name, *words, shrink(&image, side))
            })
            .collect();
        for count in &counts {
            let started = Instant::now();
            let named: Vec<String> = made[..*count].iter().enumerate().map(|(index, (_, words, _))| format!("{words} from picture {}", index + 1)).collect();
            let mut create = Request::new(family.clone(), Operation::Create, format!("{} together on a sunny meadow, photograph", named.join(", ")), 1024, 1024, real.steps, seed);
            create.references = made[..*count].iter().map(|(_, _, image)| art_engine_api::Reference { image: image.clone(), weight: 1.0 }).collect();
            let output = real.engine.run(&create, &CancelFlag::new(), &mut Quiet).expect("create with references");
            let name = format!("many-1-create-{count}-side-{side}-seed-{seed}.ppm");
            keep(&real.out, &name, &output.image);
            println!("create with {count} references of {side} px, seed {seed}, in {:.1} s, steps {} ms -> {name}: {}", started.elapsed().as_secs_f32(), output.timings.steps_ms, create.prompt);
            assert_eq!(output.settings["references"], *count, "every reference went in");
            looks_like_a_picture(&output.image).unwrap_or_else(|why| panic!("{count} references of {side} px: {why}"));
        }
        if var("ART_SDCPP_REF_EDIT").as_deref() == Some("0") {
            return;
        }
        let cabin = real.engine.run(&Request::new(family.clone(), Operation::Create, "a wooden cabin by a lake, autumn, photograph", 1024, 1024, real.steps, 11), &CancelFlag::new(), &mut Quiet).expect("create the cabin").image;
        keep(&real.out, "many-0-cabin.ppm", &cabin);
        let named: Vec<String> = made[..most].iter().enumerate().map(|(index, (_, words, _))| format!("{words} from picture {}", index + 2)).collect();
        let mut edit = Request::new(family.clone(), Operation::Edit, format!("put {} on the grass in front of the cabin from picture 1", named.join(", ")), 1024, 1024, real.steps, 7);
        edit.source = Some(art_engine_api::Source { image: cabin, strength: 1.0 });
        edit.references = made[..most].iter().map(|(_, _, image)| art_engine_api::Reference { image: image.clone(), weight: 1.0 }).collect();
        let output = real.engine.run(&edit, &CancelFlag::new(), &mut Quiet).expect("edit with references");
        keep(&real.out, &format!("many-2-edit-{most}-side-{side}.ppm"), &output.image);
        println!("edit with the source and {most} references of {side} px: {}", edit.prompt);
        assert_eq!(output.settings["references"], most + 1, "the source and every reference went in");
        looks_like_a_picture(&output.image).expect("the edit with references");
    }

    fn mean_luma(image: &Pixels) -> f32 {
        let data = rgb(image);
        let (pixels, _) = data.as_chunks::<3>();
        pixels.iter().map(|pixel| 0.299 * pixel[0] as f32 + 0.587 * pixel[1] as f32 + 0.114 * pixel[2] as f32).sum::<f32>() / pixels.len() as f32
    }

    /// A LoRA on Krea 2 Turbo, by the real library: `ART_SDCPP_LORA` is the file (the community edit LoRA of the
    /// spec). A create with it differs from one without; a file that is not there is refused; with the fork's
    /// `krea2_edit` preset an edit asked for night darkens the sky (the run on the card replaced the whole scene
    /// with a starfield, so this asserts the LoRA is read, not that the source is kept), and an edit with the
    /// source and a fox picture as references runs to a picture. Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_applies_a_lora() {
        let mut real = Real::of("krea2-turbo");
        let family = real.family.clone();
        let lora = PathBuf::from(std::env::var("ART_SDCPP_LORA").expect("ART_SDCPP_LORA"));
        let base = Request::new(family.clone(), Operation::Create, "a wooden cabin by a lake, autumn, photograph", 768, 768, real.steps, 11);
        let plain = real.engine.run(&base, &CancelFlag::new(), &mut Quiet).expect("create").image;
        keep(&real.out, "lora-0-plain.ppm", &plain);

        let mut with = base.clone();
        with.loras = vec![art_engine_api::Lora { path: lora.clone(), weight: 1.0 }];
        let shaped = real.engine.run(&with, &CancelFlag::new(), &mut Quiet).expect("create with a LoRA");
        keep(&real.out, "lora-1-with.ppm", &shaped.image);
        let difference = rgb(&plain).iter().zip(rgb(&shaped.image).iter()).map(|(a, b)| (*a as f32 - *b as f32).abs()).sum::<f32>() / rgb(&plain).len() as f32;
        println!("lora: mean absolute difference per channel value {difference:.2}; settings {}", serde_json::Value::Object(shaped.settings.clone()));
        assert!(difference > 3.0, "the LoRA must change the picture visibly: {difference:.2}");
        looks_like_a_picture(&shaped.image).expect("the picture with the LoRA");

        let mut gone = base.clone();
        gone.loras = vec![art_engine_api::Lora { path: lora.with_file_name("no-such-lora.safetensors"), weight: 1.0 }];
        assert!(matches!(real.engine.run(&gone, &CancelFlag::new(), &mut Quiet), Err(EngineError::MissingFile { .. })), "a missing LoRA file is refused");

        for known in real.engine.families.iter_mut() {
            known.reference_args = Some("preset=krea2_edit".to_string());
            known.family.caps.edit_by_words = true;
            known.family.caps.references = 1;
        }
        let top_third = |image: &Pixels| {
            let rows = image.height as usize / 3 * image.width as usize * 3;
            let part = Pixels::new(image.width, image.height / 3, 3, rgb(image)[..rows].to_vec()).expect("a third of a picture");
            mean_luma(&part)
        };
        let before = top_third(&plain);
        let mut edit = with.clone();
        edit.operation = Operation::Edit;
        edit.seed = 7;
        edit.prompt = "make it night: a dark sky full of stars, moonlight".into();
        edit.source = Some(art_engine_api::Source { image: plain.clone(), strength: 1.0 });
        let edited = real.engine.run(&edit, &CancelFlag::new(), &mut Quiet).expect("edit with the LoRA");
        keep(&real.out, "lora-2-edit-night.ppm", &edited.image);
        let after = top_third(&edited.image);
        println!("lora edit: sky (top third) mean luma {before:.1} -> {after:.1}");
        looks_like_a_picture(&edited.image).expect("the edited picture");
        assert!(after < before * 0.6, "an edit asked for night darkens the sky: {before:.1} -> {after:.1}");

        let mut fox = base.clone();
        fox.prompt = "a red fox sitting in the snow, photograph".into();
        fox.seed = 5;
        let fox = real.engine.run(&fox, &CancelFlag::new(), &mut Quiet).expect("create the fox").image;
        keep(&real.out, "lora-3-fox.ppm", &fox);
        edit.seed = 7;
        edit.prompt = "put the red fox from the second picture in front of the cabin from the first picture".into();
        edit.references = vec![art_engine_api::Reference { image: fox, weight: 1.0 }];
        let with_fox = real.engine.run(&edit, &CancelFlag::new(), &mut Quiet).expect("edit with a reference and the LoRA");
        keep(&real.out, "lora-4-edit-with-fox.ppm", &with_fox.image);
        assert_eq!(with_fox.settings["references"], 2, "the source and the fox");
        looks_like_a_picture(&with_fox.image).expect("the edit with the fox");
    }

    /// A LoRA on FLUX.3 Image Klein, by the real library: `ART_SDCPP_LORA_KLEIN` is a style LoRA of the family's
    /// tree (the Rider-Waite tarot LoRA of `diffusers-modular/flux3-tarot-lora`, trained on Klein Base, trigger
    /// `trtcrd`). The same request with it at 1 and at 0.6 differs from the one without, more at 1, and the
    /// engine's own record names it at the weight asked. Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_applies_a_lora_on_klein() {
        let real = Real::of("flux3-klein");
        let lora = PathBuf::from(std::env::var("ART_SDCPP_LORA_KLEIN").expect("ART_SDCPP_LORA_KLEIN"));
        let base = Request::new(real.family.clone(), Operation::Create, "a trtcrd of a red fox sitting under an oak tree, \"the fox\" arcana, tarot style", 768, 1024, real.steps, 11);
        let plain = real.engine.run(&base, &CancelFlag::new(), &mut Quiet).expect("create").image;
        keep(&real.out, "klein-lora-0-plain.ppm", &plain);
        let difference = |other: &Pixels| rgb(&plain).iter().zip(rgb(other).iter()).map(|(a, b)| (*a as f32 - *b as f32).abs()).sum::<f32>() / rgb(&plain).len() as f32;
        let mut seen = Vec::new();
        for weight in [1.0f32, 0.6] {
            let mut with = base.clone();
            with.loras = vec![art_engine_api::Lora { path: lora.clone(), weight }];
            let shaped = real.engine.run(&with, &CancelFlag::new(), &mut Quiet).expect("create with a LoRA");
            keep(&real.out, &format!("klein-lora-1-weight-{weight}.ppm"), &shaped.image);
            let changed = difference(&shaped.image);
            let named = shaped.settings["resolved"]["loras"].as_array().expect("the engine's record lists its LoRAs");
            println!("klein lora at {weight}: mean absolute difference {changed:.2}; resolved {named:?}; tensors applied {} of {}", shaped.settings["loras"][0]["tensors_applied"], shaped.settings["loras"][0]["tensors_total"]);
            assert!(named.iter().any(|named| named["multiplier"].as_f64().is_some_and(|multiplier| (multiplier - weight as f64).abs() < 1e-3)), "the LoRA at {weight}: {named:?}");
            assert!(changed > 3.0, "the LoRA at {weight} must change the picture visibly: {changed:.2}");
            looks_like_a_picture(&shaped.image).unwrap_or_else(|why| panic!("the LoRA at {weight}: {why}"));
            seen.push(changed);
        }
        assert!(seen[0] > seen[1], "a LoRA at 1 changes the picture more than at 0.6: {seen:?}");
    }

    /// LoRA files of Klein in other key styles, by the real library. `ART_SDCPP_LORA_KLEIN_COMFY` (ai-toolkit keys
    /// `diffusion_model.content_mode_blocks...`, the ComfyUI style) and `ART_SDCPP_LORA_KLEIN_BARE` (PEFT keys
    /// `mode_blocks...` with no prefix) are placed, change the picture, and the engine's own count of applied
    /// tensors is kept in the settings. A file with the keys of a UNet LoRA is refused by the first gate (plan and
    /// run), and with the gate off the engine places none of it, which makes the run an error. Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_counts_the_tensors_of_loras_in_other_key_styles() {
        let real = Real::of("flux3-klein");
        let base = Request::new(real.family.clone(), Operation::Create, "the words FONT BOX written on a wooden sign, photograph", 768, 768, real.steps, 11);
        let plain = real.engine.run(&base, &CancelFlag::new(), &mut Quiet).expect("create").image;
        keep(&real.out, "klein-keys-0-plain.ppm", &plain);

        for (variable, name) in [("ART_SDCPP_LORA_KLEIN_COMFY", "comfy"), ("ART_SDCPP_LORA_KLEIN_BARE", "bare")] {
            let file = PathBuf::from(std::env::var(variable).unwrap_or_else(|_| panic!("{variable}")));
            let mut with = base.clone();
            with.loras = vec![art_engine_api::Lora { path: file, weight: 1.0 }];
            let shaped = real.engine.run(&with, &CancelFlag::new(), &mut Quiet).unwrap_or_else(|error| panic!("the {name} LoRA is placed: {error}"));
            keep(&real.out, &format!("klein-keys-1-{name}.ppm"), &shaped.image);
            let told = &shaped.settings["loras"][0];
            let changed = rgb(&plain).iter().zip(rgb(&shaped.image).iter()).map(|(a, b)| (*a as f32 - *b as f32).abs()).sum::<f32>() / rgb(&plain).len() as f32;
            println!("{name} LoRA: tensors applied {} of {}, mean absolute difference {changed:.2}", told["tensors_applied"], told["tensors_total"]);
            assert!(told["tensors_applied"].as_u64().is_some_and(|applied| applied > 0), "the engine told no count: {told}");
            assert!(changed > 3.0, "the placed LoRA must change the picture visibly: {changed:.2}");
            looks_like_a_picture(&shaped.image).unwrap_or_else(|why| panic!("the picture with the {name} LoRA: {why}"));
        }

        let folder = std::env::temp_dir().join(format!("art-lora-unet-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let unet = folder.join("unet-style.safetensors");
        let header = r#"{"lora_unet_down_blocks_0_attentions_0_proj_in.lora_down.weight":{"dtype":"F16","shape":[4,4],"data_offsets":[0,32]},"lora_unet_down_blocks_0_attentions_0_proj_in.lora_up.weight":{"dtype":"F16","shape":[4,4],"data_offsets":[32,64]}}"#;
        let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
        bytes.extend_from_slice(header.as_bytes());
        bytes.extend(std::iter::repeat_n(0u8, 64));
        std::fs::write(&unet, bytes).unwrap();
        let mut refused = base.clone();
        refused.loras = vec![art_engine_api::Lora { path: unet.clone(), weight: 1.0 }];
        let error = real.engine.run(&refused, &CancelFlag::new(), &mut Quiet).expect_err("a UNet LoRA is refused before the run");
        println!("unet keys, gate on: {error}");
        assert_eq!(error.code(), "lora_not_matching");
        assert_eq!(real.engine.plan(&ModelSet { id: real.family.clone(), family: real.family.clone(), parts: Vec::new() }, &refused, &MemoryBudget { vram_bytes: None, ram_bytes: u64::MAX }).map(|_| ()).unwrap_err().code(), "lora_not_matching");

        lora_keys::tests::OFF.store(true, std::sync::atomic::Ordering::SeqCst);
        let outcome = real.engine.run(&refused, &CancelFlag::new(), &mut Quiet);
        lora_keys::tests::OFF.store(false, std::sync::atomic::Ordering::SeqCst);
        println!("unet keys, gate off: {outcome:?}", outcome = outcome.as_ref().map(|output| output.settings["loras"].clone()));
        std::fs::remove_dir_all(&folder).unwrap();
        assert_eq!(outcome.expect_err("the engine places none of the tensors").code(), "lora_not_applied");
    }


    /// A LoRA of Krea 2 as Civitai hands it out (`ART_SDCPP_LORA_CIVITAI`, the "[KREA 2] Detail Slider", ComfyUI
    /// keys `diffusion_model.blocks...`): the engine places its tensors, says how many, and the picture changes.
    /// Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_applies_a_civitai_lora_on_krea() {
        let real = Real::of("krea2-turbo");
        let file = PathBuf::from(std::env::var("ART_SDCPP_LORA_CIVITAI").expect("ART_SDCPP_LORA_CIVITAI"));
        let base = Request::new(real.family.clone(), Operation::Create, "an old fisherman mending a net on a pier, photograph", 768, 768, real.steps, 11);
        let plain = real.engine.run(&base, &CancelFlag::new(), &mut Quiet).expect("create").image;
        keep(&real.out, "krea-civitai-0-plain.ppm", &plain);
        let mut with = base.clone();
        with.loras = vec![art_engine_api::Lora { path: file, weight: 2.0 }];
        let shaped = real.engine.run(&with, &CancelFlag::new(), &mut Quiet).expect("the Civitai LoRA is placed");
        keep(&real.out, "krea-civitai-1-slider-2.ppm", &shaped.image);
        let told = &shaped.settings["loras"][0];
        let changed = rgb(&plain).iter().zip(rgb(&shaped.image).iter()).map(|(a, b)| (*a as f32 - *b as f32).abs()).sum::<f32>() / rgb(&plain).len() as f32;
        println!("civitai LoRA: tensors applied {} of {}, mean absolute difference {changed:.2}", told["tensors_applied"], told["tensors_total"]);
        assert!(told["tensors_applied"].as_u64().is_some_and(|applied| applied > 0), "the engine told no count: {told}");
        assert!(changed > 1.0, "the placed LoRA must change the picture: {changed:.2}");
        looks_like_a_picture(&shaped.image).expect("the picture with the Civitai LoRA");
    }

    /// The engine's own upscaler through `SdcppEngine::upscale`: `ART_SDCPP_UPSCALER` is an ESRGAN file. The size
    /// is the source's times the factor, by whole passes of the model and a resampling to the exact factor. Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_upscales_with_a_model() {
        let mut real = Real::of("krea2-turbo");
        let family = real.family.clone();
        let model = PathBuf::from(std::env::var("ART_SDCPP_UPSCALER").expect("ART_SDCPP_UPSCALER"));
        let base = Request::new(family.clone(), Operation::Create, "a wooden cabin by a lake, autumn, photograph", 512, 512, real.steps, 11);
        let small = real.engine.run(&base, &CancelFlag::new(), &mut Quiet).expect("create").image;
        keep(&real.out, "upscale-0-small.ppm", &small);
        for known in real.engine.families.iter_mut() {
            known.family.caps.upscale = true;
        }
        for factor in [4u32, 2] {
            let mut up = Request::new(family.clone(), Operation::Upscale, "", 512, 512, 1, 1);
            up.source = Some(art_engine_api::Source { image: small.clone(), strength: 1.0 });
            up.upscale = Some(art_engine_api::Upscale { factor, model: Some(model.clone()) });
            let mut steps = Steps(Vec::new());
            let big = real.engine.run(&up, &CancelFlag::new(), &mut steps).expect("upscale");
            keep(&real.out, &format!("upscale-{factor}x.ppm"), &big.image);
            println!("upscale x{factor}: {}x{}; settings {}", big.image.width, big.image.height, serde_json::Value::Object(big.settings.clone()));
            assert_eq!((big.image.width, big.image.height), (512 * factor, 512 * factor), "the size is the source's times the factor");
            looks_like_a_picture(&big.image).expect("the enlarged picture");
            let last = steps.0.last().expect("progress was told");
            assert_eq!(last.stage, Stage::Upscaling);
        }
        let mut gone = Request::new(family, Operation::Upscale, "", 512, 512, 1, 1);
        gone.source = Some(art_engine_api::Source { image: small, strength: 1.0 });
        gone.upscale = Some(art_engine_api::Upscale { factor: 2, model: Some(model.with_file_name("no-such-upscaler.gguf")) });
        assert!(matches!(real.engine.run(&gone, &CancelFlag::new(), &mut Quiet), Err(EngineError::MissingFile { .. })), "a missing upscaler file is refused");

        // trap 4: the engine builds no upscaler from a file that is not one and would hand the picture back as it
        // went in; the probe refuses such a file before anything runs
        let text = real.out.join("not-an-upscaler.gguf");
        std::fs::write(&text, b"not a model").expect("a file that is not a model");
        let vae = PathBuf::from(std::env::var("ART_SDCPP_MODELS").expect("ART_SDCPP_MODELS")).join("wan_2.1_vae.safetensors");
        for wrong in [text, vae] {
            gone.upscale = Some(art_engine_api::Upscale { factor: 2, model: Some(wrong.clone()) });
            let mut told = Steps(Vec::new());
            let refused = real.engine.run(&gone, &CancelFlag::new(), &mut told).unwrap_err();
            println!("upscaler {}: {refused:?}", wrong.display());
            assert!(matches!(&refused, EngineError::BadRequest { field, .. } if field == "upscale.model"), "{}: {refused:?}", wrong.display());
            assert!(told.0.is_empty(), "nothing ran for {}", wrong.display());
        }

        struct StopAt {
            cancel: CancelFlag,
            stage: Stage,
            after: std::time::Duration,
            told: Vec<Progress>,
        }
        impl Sink for StopAt {
            fn progress(&mut self, progress: Progress) {
                if progress.stage == self.stage && self.told.iter().all(|seen| seen.stage != self.stage) {
                    let (cancel, after) = (self.cancel.clone(), self.after);
                    std::thread::spawn(move || {
                        std::thread::sleep(after);
                        cancel.request(art_engine_api::CancelKind::Abandon);
                    });
                }
                self.told.push(progress);
            }
            fn preview(&mut self, _image: &Pixels) {}
        }
        let mut two = gone.clone();
        two.upscale = Some(art_engine_api::Upscale { factor: 16, model: Some(model.clone()) });
        let cancel = CancelFlag::new();
        let mut between = StopAt { cancel: cancel.clone(), stage: Stage::Upscaling, after: std::time::Duration::ZERO, told: Vec::new() };
        let ended = real.engine.run(&two, &cancel, &mut between);
        let passes: Vec<u32> = between.told.iter().filter(|progress| progress.stage == Stage::Upscaling).map(|progress| progress.step).collect();
        println!("abandon after the first of two passes: {ended:?}; passes told {passes:?}");
        assert!(matches!(ended, Err(EngineError::Cancelled)), "an abandon between passes ends the upscale");
        assert_eq!(passes, [1], "no second pass is started");

        let mut one = gone.clone();
        one.source = Some(art_engine_api::Source { image: extras::resample(&gone.source.as_ref().expect("the source").image, 1536, 1536), strength: 1.0 });
        one.upscale = Some(art_engine_api::Upscale { factor: 4, model: Some(model.clone()) });
        let cancel = CancelFlag::new();
        let mut inside = StopAt { cancel: cancel.clone(), stage: Stage::Loading, after: std::time::Duration::from_millis(400), told: Vec::new() };
        let started = Instant::now();
        let ended = real.engine.run(&one, &cancel, &mut inside);
        println!("abandon 400 ms into a one-pass upscale: {ended:?} after {:.2} s; told {:?}", started.elapsed().as_secs_f32(), inside.told.iter().map(|progress| (progress.stage, progress.step)).collect::<Vec<_>>());
        assert!(matches!(ended, Err(EngineError::Cancelled)), "an abandon inside the pass ends the upscale with no picture");
        assert!(inside.told.iter().all(|progress| progress.stage != Stage::Upscaling), "the abandoned pass's picture is never told as done");
    }

    #[test]
    fn without_second_pass_keeps_unrelated_settings() {
        let engine = SdcppEngine::new(Vec::new());
        let manifest = engine.describe();
        let family = manifest.family("krea2-turbo").unwrap();
        let mut request = Request::new(family.id.clone(), Operation::Create, "x", 768, 768, 8, 1);
        request.raw.extend([
            (extras::HIRES_SCALE.into(), json!(1.5)),
            (extras::HIRES_DENOISE.into(), json!(0.5)),
            (extras::HIRES_STEPS.into(), json!(6)),
            (extras::CACHE_MODE.into(), json!("easycache")),
        ]);
        validate(family, &request).unwrap();
        let baseline = engine.without_second_pass(family, &request).unwrap().unwrap();
        validate(family, &baseline).unwrap();
        assert_eq!(baseline.raw, Map::from_iter([(extras::CACHE_MODE.into(), json!("easycache"))]));
        assert!(engine.without_second_pass(family, &baseline).unwrap().is_none());
        request.raw.insert(extras::HIRES_SCALE.into(), json!(1.0));
        assert!(engine.without_second_pass(family, &request).unwrap().is_none());
    }

    /// The second pass at a larger size and the step cache, by the real library. Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_enlarges_in_a_second_pass_and_caches_steps() {
        let real = Real::load();
        let family = real.family.clone();
        let mut base = Request::new(family.clone(), Operation::Create, "a wooden cabin by a lake, autumn, photograph", 768, 768, real.steps, 11);
        let plain = real.engine.run(&base, &CancelFlag::new(), &mut Quiet).expect("create");
        keep(&real.out, &format!("{family}-hires-0-plain.ppm"), &plain.image);

        base.raw.insert(extras::HIRES_SCALE.into(), json!(1.5));
        let mut steps = Steps(Vec::new());
        let big = real.engine.run(&base, &CancelFlag::new(), &mut steps).expect("create with a second pass");
        keep(&real.out, &format!("{family}-hires-1-big.ppm"), &big.image);
        println!("hires: {}x{}, timings {:?} against {:?}; settings {}", big.image.width, big.image.height, big.timings, plain.timings, serde_json::Value::Object(big.settings.clone()));
        assert_eq!((big.image.width, big.image.height), (1152, 1152), "the picture of a second pass is the size of its target");
        assert_eq!(big.settings["hires"]["width"], 1152);
        looks_like_a_picture(&big.image).expect("the picture of the second pass");
        assert!(steps.0.windows(2).all(|pair| pair[1].fraction >= pair[0].fraction), "progress never goes back through the second pass");
        assert!(big.timings.steps_ms > plain.timings.steps_ms, "a second pass takes steps of its own");
        let completed = |recorded: &Steps| recorded.0.iter().filter(|progress| progress.stage == Stage::Sampling && progress.step == progress.steps).map(|progress| progress.steps).collect::<Vec<u32>>();
        println!("sampling reports (step, of): {:?}", steps.0.iter().filter(|progress| progress.stage == Stage::Sampling).map(|progress| (progress.step, progress.steps)).collect::<Vec<_>>());
        println!("passes completed (steps of each): {:?}", completed(&steps));
        assert_eq!(completed(&steps), [real.steps, real.steps], "the second pass runs as many steps as the first when hires_steps is 0");

        let mut shorter = base.clone();
        shorter.raw.insert(extras::HIRES_SCALE.into(), json!(1.5));
        shorter.raw.insert(extras::HIRES_STEPS.into(), json!(4));
        let mut steps = Steps(Vec::new());
        real.engine.run(&shorter, &CancelFlag::new(), &mut steps).expect("create with a shorter second pass");
        println!("passes completed with hires_steps 4: {:?}", completed(&steps));
        assert_eq!(completed(&steps), [real.steps, 4], "hires_steps is the steps the second pass runs");

        let mut masked = base.clone();
        masked.operation = Operation::Fill;
        masked.source = Some(art_engine_api::Source { image: plain.image.clone(), strength: 1.0 });
        masked.mask = Some(art_engine_api::Mask { image: Pixels::new(768, 768, 1, vec![255; 768 * 768]).unwrap() });
        masked.raw.insert(extras::HIRES_SCALE.into(), json!(1.5));
        assert_eq!(real.engine.run(&masked, &CancelFlag::new(), &mut Quiet).unwrap_err().code(), "bad_request", "a second pass and a mask do not go together");

        base.raw.remove(extras::HIRES_SCALE);
        base.raw.insert(extras::CACHE_MODE.into(), json!("easycache"));
        let cached = real.engine.run(&base, &CancelFlag::new(), &mut Quiet).expect("create with the step cache");
        keep(&real.out, &format!("{family}-cache-0.ppm"), &cached.image);
        println!("cache: timings {:?} against {:?}; settings {}", cached.timings, plain.timings, serde_json::Value::Object(cached.settings.clone()));
        assert_eq!(cached.settings["cache"]["mode"], "easycache");
        assert!(cached.settings["resolved"].get("cache").is_some(), "the engine's own record names the cache it used");
        looks_like_a_picture(&cached.image).expect("the picture made with the step cache");
    }

    /// A refine with a second pass: the second pass runs the steps asked, not the stretched schedule of the first. Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_refines_in_a_second_pass() {
        let real = Real::load();
        let family = real.family.clone();
        let base = Request::new(family.clone(), Operation::Create, "a wooden cabin by a lake, autumn, photograph", 768, 768, real.steps, 11);
        let plain = real.engine.run(&base, &CancelFlag::new(), &mut Quiet).expect("create");
        let mut refine = base.clone();
        refine.operation = Operation::Refine;
        refine.source = Some(art_engine_api::Source { image: plain.image.clone(), strength: 0.5 });
        refine.raw.insert(extras::HIRES_SCALE.into(), json!(1.5));
        let mut steps = Steps(Vec::new());
        let big = real.engine.run(&refine, &CancelFlag::new(), &mut steps).expect("refine with a second pass");
        keep(&real.out, &format!("{family}-refine-hires.ppm"), &big.image);
        let completed = steps.0.iter().filter(|progress| progress.stage == Stage::Sampling && progress.step == progress.steps).map(|progress| progress.steps).collect::<Vec<u32>>();
        println!("refine with a second pass: passes completed {completed:?}, settings {}", serde_json::Value::Object(big.settings.clone()));
        assert_eq!((big.image.width, big.image.height), (1152, 1152));
        assert_eq!(completed, [real.steps, real.steps], "both passes run the steps asked");
        assert_eq!(big.settings["hires"]["steps"], real.steps);
        looks_like_a_picture(&big.image).expect("the refined picture of a second pass");
    }
}
