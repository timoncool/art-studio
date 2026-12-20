//! Creating pictures: a recipe is checked against its model and becomes a task, one unit of the queue per
//! picture, so the queue can stop between pictures, let a change to a picture go ahead and resume. A unit runs
//! on the model's engine through the one owner of the card and ends as a work of the library.

mod auto_batch;
mod ideogram;

// A process-relative clock shared by task submission, saving and deferred publication.
fn event_ms() -> u64 {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_millis() as u64
}
mod outpaint;
mod preview;
mod prompting;
mod recipe;
mod tasks;

use std::sync::Arc;

use art_engine_api::{CancelFlag, CancelKind, EngineError, Pixels, Place, Progress, Sink, Stage};
use serde::Serialize;
use serde_json::{json, Value};

pub(crate) use preview::{publishing_previews, Previews};
#[cfg(test)]
pub(crate) use preview::Slot;
pub(crate) use recipe::{new_model_seed, new_seed, prepare_canvas_request, seed_of, LoraRef, Recipe};
use recipe::{prepare, LoraNote, Op, Prepared};
pub(crate) use tasks::{
    clear_all as clear_history_all, clear_done as clear_history_done, clear_errors as clear_history_errors, clear_finished as clear_history,
    discard as discard_task, duplicate as duplicate_task, list as list_tasks, move_task, remove_task, repeat as repeat_task,
    restore_task, load_queue, save_queue, resume as resume_task, retry as retry_task, stop as stop_task, view_of as task_view, TaskError, Tasks,
};

use crate::app::Localize;
use crate::assets::{AssetError, Assets};
use crate::engines::{Advised, Engines, Exit};
use crate::jobs::{self, JobKind, JobQueue, ProgressFn};
use crate::library::{Library, LibraryError, NewWork, Origin, Parent};
use crate::models;
use crate::prompts::{strip_comments, PromptError, Prompts};
use crate::runs::Run;

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum CreateError {
    UnknownModel(String),
    BadCount,
    /// A `raw` key the model's manifest does not name.
    UnknownSetting(String),
    MaskSize { width: u32, height: u32 },
    /// The recipe names a LoRA that is not among the assets: the picture is never made without it.
    LoraNotInstalled(String),
    /// The LoRA's family is known and is not the model's.
    LoraWrongFamily { asset: String, name: String, lora_family: String, model_family: String },
    /// The model's family takes no LoRAs.
    LoraUnsupported { family: String },
    /// The tensor names of the LoRA's file are none the engine places on the model, found before the run.
    LoraNotMatching { asset: String, name: String, family: String, detail: String },
    /// The engine placed no tensor of the LoRA on the model: the picture would not have shown it.
    LoraNotApplied { asset: String, name: String },
    EmbeddingNotInstalled(String),
    Engine(EngineError),
    Library(LibraryError),
    Assets(AssetError),
    /// The words of the prompt cannot be written: its syntax, a wildcard, a style, the ways it can be read.
    Prompt(PromptError),
    Project(crate::projects::ProjectError),
    Queue(String),
}

impl From<PromptError> for CreateError {
    fn from(error: PromptError) -> Self {
        CreateError::Prompt(error)
    }
}

impl From<LibraryError> for CreateError {
    fn from(error: LibraryError) -> Self {
        CreateError::Library(error)
    }
}

impl CreateError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            CreateError::UnknownModel(_) => "unknown_model",
            CreateError::BadCount => "bad_count",
            CreateError::UnknownSetting(_) => "unknown_setting",
            CreateError::MaskSize { .. } => "mask_size",
            CreateError::LoraNotInstalled(_) => "lora_not_installed",
            CreateError::LoraWrongFamily { .. } => "lora_wrong_family",
            CreateError::LoraUnsupported { .. } => "lora_unsupported",
            CreateError::LoraNotMatching { .. } => "lora_not_matching",
            CreateError::LoraNotApplied { .. } => "lora_not_applied",
            CreateError::EmbeddingNotInstalled(_) => "embedding_not_installed",
            CreateError::Engine(EngineError::Backend { code, .. }) if code == jobs::ENGINE_PROCESS_EXITED => jobs::ENGINE_PROCESS_EXITED,
            CreateError::Engine(EngineError::Backend { code, .. }) if code == "safety_filter_blocked" => "safety_filter_blocked",
            CreateError::Engine(error) => error.code(),
            CreateError::Library(error) => error.code(),
            CreateError::Assets(error) => error.code(),
            CreateError::Prompt(error) => error.code(),
            CreateError::Project(error) => error.code(),
            CreateError::Queue(_) => "queue",
        }
    }

    /// The code and what the window needs to offer a way out: the size a model would take instead, the
    /// families of a LoRA and of the model that do not match.
    pub(crate) fn details(&self) -> Value {
        let mut details = json!({ "code": self.code() });
        match self {
            CreateError::Engine(EngineError::GeometryRefused { requested, alternative, .. }) => {
                details["requested"] = json!(requested);
                details["alternative"] = json!(alternative);
            }
            CreateError::Engine(EngineError::BadRequest { field, .. }) => details["field"] = json!(field),
            CreateError::Engine(EngineError::Unsupported { feature, .. }) if feature == "negative_prompt_at_cfg_one" => {
                details["feature"] = json!(feature);
            }
            CreateError::Engine(EngineError::Unsupported { family, feature }) if feature == "embeddings" => {
                details["feature"] = json!(feature);
                details["model_family"] = json!(family);
            }
            CreateError::Engine(EngineError::OutOfRange { field, min, max }) => {
                details["field"] = json!(field);
                details["min"] = json!(min);
                details["max"] = json!(max);
            }
            CreateError::LoraNotInstalled(asset) | CreateError::EmbeddingNotInstalled(asset) => details["asset"] = json!(asset),
            CreateError::LoraWrongFamily { asset, lora_family, model_family, .. } => {
                details["asset"] = json!(asset);
                details["lora_family"] = json!(lora_family);
                details["model_family"] = json!(model_family);
            }
            CreateError::LoraUnsupported { family } => details["model_family"] = json!(family),
            CreateError::LoraNotMatching { asset, family, detail, .. } => {
                details["asset"] = json!(asset);
                details["model_family"] = json!(family);
                details["reason"] = json!(detail);
            }
            CreateError::LoraNotApplied { asset, .. } => details["asset"] = json!(asset),
            CreateError::Prompt(error) => return error.details(),
            _ => {}
        }
        details
    }

    /// The request itself is wrong, as against the program failing to do it.
    pub(crate) fn is_refusal(&self) -> bool {
        match self {
            CreateError::UnknownModel(_) | CreateError::BadCount | CreateError::UnknownSetting(_) | CreateError::MaskSize { .. } => true,
            CreateError::LoraNotInstalled(_) | CreateError::LoraWrongFamily { .. } | CreateError::LoraUnsupported { .. } | CreateError::LoraNotMatching { .. } => true,
            CreateError::LoraNotApplied { .. } => false,
            CreateError::EmbeddingNotInstalled(_) => true,
            CreateError::Engine(error) => matches!(
                error,
                EngineError::Unsupported { .. }
                    | EngineError::UnknownFamily { .. }
                    | EngineError::GeometryRefused { .. }
                    | EngineError::BadRequest { .. }
                    | EngineError::OutOfRange { .. }
            ),
            CreateError::Library(error) => matches!(error, LibraryError::NotFound(_)),
            CreateError::Prompt(error) => error.is_refusal(),
            CreateError::Assets(_) | CreateError::Project(_) | CreateError::Queue(_) => false,
        }
    }
}

impl Localize for CreateError {
    fn localize(&self) -> String {
        match self {
            CreateError::UnknownModel(model) => t!("create-unknown-model", model = model.clone()),
            CreateError::BadCount => t!("create-bad-count", max = recipe::MAX_COUNT.to_string()),
            CreateError::UnknownSetting(key) => t!("create-bad-raw", key = key.clone()),
            CreateError::MaskSize { width, height } => t!("create-mask-size", width = width.to_string(), height = height.to_string()),
            CreateError::LoraNotInstalled(asset) => t!("create-lora-not-installed", asset = asset.clone()),
            CreateError::LoraWrongFamily { name, lora_family, model_family, .. } => {
                t!("create-lora-wrong-family", name = name.clone(), lora_family = lora_family.clone(), model_family = model_family.clone())
            }
            CreateError::LoraUnsupported { family } => t!("create-lora-unsupported", family = family.clone()),
            CreateError::LoraNotMatching { name, family, .. } => t!("create-lora-not-matching", name = name.clone(), family = family.clone()),
            CreateError::LoraNotApplied { name, .. } => t!("create-lora-not-applied", name = name.clone()),
            CreateError::EmbeddingNotInstalled(asset) => t!("assets-not-found", id = asset.clone()),
            CreateError::Engine(error) => error.localize(),
            CreateError::Library(error) => error.localize(),
            CreateError::Assets(error) => error.localize(),
            CreateError::Prompt(error) => error.localize(),
            CreateError::Project(error) => error.localize(),
            CreateError::Queue(detail) => detail.clone(),
        }
    }
}

/// What the units of a task need besides their recipe.
#[derive(Clone)]
pub(crate) struct Deps {
    pub(crate) jobs: JobQueue,
    pub(crate) engines: Arc<Engines>,
    pub(crate) library: Arc<Library>,
    pub(crate) assets: Arc<Assets>,
    pub(crate) previews: Previews,
    pub(crate) tasks: Tasks,
    pub(crate) prompts: Arc<Prompts>,
}

/// One press of the button: the recipe as it was prepared and a unit of the queue per picture.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Task {
    pub(crate) id: String,
    pub(crate) recipe: Recipe,
    pub(crate) units: Vec<Unit>,
    pub(crate) batch_count: u32,
    pub(crate) batch_size: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) auto_batch: Option<auto_batch::Decision>,
    /// Ids of the styles whose negative part was left out: the model takes no negative prompt.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) negative_dropped: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Unit {
    pub(crate) index: u32,
    pub(crate) job_id: String,
    pub(crate) seed: u64,
    pub(crate) seeds: Vec<u64>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Planned {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) auto_batch: Option<auto_batch::Decision>,
    pub(crate) recipe: Recipe,
    /// The plan, what stops it for lack of memory with the ways out, and the memory it was made against.
    #[serde(flatten)]
    pub(crate) advised: Advised,
    /// The recipe's LoRAs as they were found; one whose family is not known says so.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) loras: Vec<LoraNote>,
    /// Ids of the styles whose negative part was left out: the model takes no negative prompt.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) negative_dropped: Vec<String>,
}

/// The first seed of each pass drives the prompt shared by its members.
fn seeds_of(recipe: &Recipe) -> Vec<u64> {
    let first = recipe.seed.expect("a prepared recipe has its seed");
    recipe.seed_groups(first, recipe.count).into_iter().map(|group| group[0]).collect()
}

/// Build the same per-image inputs as submission, but never enqueue, reserve or publish.
/// Visit one image at a time so a series cannot retain copies of all its source pixels.
pub(crate) fn preview_cloud_inputs<T>(
    deps: &Deps,
    asked: Recipe,
    mut inspect: impl FnMut(&art_engine_api::Request) -> Option<T>,
) -> Result<Option<Vec<T>>, CreateError> {
    let prepared = prepare(prompting::with_style_params(asked, &deps.prompts)?, &deps.library, &deps.engines, &deps.assets)?;
    if prepared.model.place != Place::Cloud || prepared.recipe.operation == Op::Extend
        || prepared.recipe.batch_size != 1 || prepared.recipe.loopback_count != 1
    {
        return Ok(None);
    }
    let seeds = seeds_of(&prepared.recipe);
    let texts = prompting::texts(&prepared, &deps.prompts, &seeds)?;
    if seeds.is_empty() || seeds.len() != texts.len() {
        return Ok(None);
    }
    let mut previews = Vec::with_capacity(seeds.len());
    for (seed, launch) in seeds.into_iter().zip(texts) {
        let mut one = prepared.clone();
        prompting::apply(&mut one, launch);
        one.recipe.seed = Some(seed);
        let (request, _) = recipe::request(&one, &deps.library)?;
        let Some(preview) = inspect(&request) else { return Ok(None) };
        previews.push(preview);
    }
    Ok(Some(previews))
}

/// An error of the engine about a LoRA names its file; the window needs the asset the person picked.
pub(crate) fn engine_error(prepared: &Prepared, error: EngineError) -> CreateError {
    let place = |path: &str| prepared.loras.iter().position(|lora| lora.path.display().to_string() == path);
    let named = |index: usize| (prepared.recipe.loras[index].asset.clone(), prepared.lora_notes[index].name.clone());
    match &error {
        EngineError::LoraNotMatching { path, family, detail } => place(path).map(|index| {
            let (asset, name) = named(index);
            CreateError::LoraNotMatching { asset, name, family: family.clone(), detail: detail.clone() }
        }),
        EngineError::LoraNotApplied { path } => place(path).map(|index| {
            let (asset, name) = named(index);
            CreateError::LoraNotApplied { asset, name }
        }),
        _ => None,
    }
    .unwrap_or(CreateError::Engine(error))
}

/// Memory and time of a recipe before anything is queued or loaded.
pub(crate) fn plan(asked: Recipe, library: &Library, engines: &Engines, assets: &Assets, prompts: &Prompts) -> Result<Planned, CreateError> {
    plan_recipe(asked, library, engines, assets, prompts, false, false)
}

pub(crate) fn plan_selection(asked: Recipe, library: &Library, engines: &Engines, assets: &Assets, prompts: &Prompts) -> Result<Planned, CreateError> {
    plan_recipe(asked, library, engines, assets, prompts, false, true)
}

pub(crate) fn plan_cell(asked: Recipe, library: &Library, engines: &Engines, assets: &Assets, prompts: &Prompts) -> Result<Planned, CreateError> {
    plan_recipe(asked, library, engines, assets, prompts, true, false)
}

fn plan_recipe(asked: Recipe, library: &Library, engines: &Engines, assets: &Assets, prompts: &Prompts, comparison_cell: bool, selection: bool) -> Result<Planned, CreateError> {
    let asked = prompting::with_style_params(asked, prompts)?;
    let mut prepared = prepare(asked, library, engines, assets)?;
    if comparison_cell {
        prompting::omit_ignored_negative(&mut prepared);
    }
    let mut written = prompting::texts(&prepared, prompts, &seeds_of(&prepared.recipe))?;
    let request = recipe::planned(&prepared);
    let mut advised = if comparison_cell {
        engines.plan(&prepared.model.model, &request)
    } else if selection {
        engines.plan_selection(&prepared.model.model, &request)
    } else {
        engines.plan_with_options(&prepared.model.model, &request)
    }.map_err(|error| engine_error(&prepared, error))?;
    if advised.problems.iter().any(|problem| models::quant_helps(problem.code, problem.when)) {
        models::with_smaller_quant(&mut advised.problems, models::smaller_quant(engines, &prepared.model.family.id));
    }
    let negative_dropped = written.first().map(|launch| launch.negative_dropped.clone()).unwrap_or_default();
    let auto_batch = auto_batch::resolve(engines, &mut prepared, &mut written);
    Ok(Planned { auto_batch, recipe: prepared.recipe, advised, loras: prepared.lora_notes, negative_dropped })
}

fn kind_of(operation: Op) -> JobKind {
    match operation {
        Op::Create | Op::Refine => JobKind::Image,
        Op::Fill | Op::Edit | Op::Extend => JobKind::Edit,
        Op::Upscale => JobKind::Upscale,
    }
}

/// Checks a recipe and queues its pictures outside any project.
#[cfg(test)]
pub(crate) async fn submit(deps: &Deps, asked: Recipe, first: bool) -> Result<Task, CreateError> {
    submit_in(deps, asked, None, first).await
}

/// Checks a recipe and queues its pictures; the works of the task are the project's. A picture made from another
/// one, and every picture of a task asked `first`, goes ahead of the pictures that wait in turn.
pub(crate) async fn submit_in(deps: &Deps, asked: Recipe, project: Option<String>, first: bool) -> Result<Task, CreateError> {
    submit_with(deps, asked, project, first, None, None, false).await
}

/// The purpose of the picture that becomes the cover of a style.
pub(crate) const STYLE_PREVIEW: &str = "style_preview";

/// `submit_in` for pictures the program makes for its own sake, outside any project; their works carry the purpose
/// and stay out of the library's lists unless asked for.
pub(crate) async fn submit_for(deps: &Deps, asked: Recipe, purpose: Option<&'static str>) -> Result<Task, CreateError> {
    submit_with(deps, asked, None, false, purpose, None, false).await
}


/// `submit_in` for a cell of a comparison grid: the task knows its grid, so the queue can show the cells together.
pub(crate) async fn submit_cell(deps: &Deps, asked: Recipe, project: Option<String>, grid: &str) -> Result<Task, CreateError> {
    submit_with(deps, asked, project, false, None, Some(grid.to_string()), false).await
}

/// Takes back a task just queued: its jobs are cancelled and its record goes. A grid that cannot queue every cell
/// queues none.
pub(crate) async fn withdraw(deps: &Deps, task: &Task) {
    for unit in &task.units {
        let _ = deps.jobs.cancel(&unit.job_id).await;
    }
    deps.tasks.discard(&task.id);
}

async fn submit_with(deps: &Deps, asked: Recipe, project: Option<String>, first: bool, purpose: Option<&'static str>, grid: Option<String>, stored_repeat: bool) -> Result<Task, CreateError> {
    submit_inner(deps, asked, project, first, purpose, grid, stored_repeat, Vec::new()).await
}

pub(crate) async fn submit_authorized(deps: &Deps, asked: Recipe, project: Option<String>, first: bool, permits: Vec<crate::app::cloud_generation::Permit>) -> Result<Task, CreateError> {
    submit_inner(deps, asked, project, first, None, None, false, permits).await
}

#[allow(clippy::too_many_arguments)]
async fn submit_inner(deps: &Deps, asked: Recipe, project: Option<String>, first: bool, purpose: Option<&'static str>, grid: Option<String>, stored_repeat: bool, permits: Vec<crate::app::cloud_generation::Permit>) -> Result<Task, CreateError> {
    let (library, engines, assets, prompts) = (deps.library.clone(), deps.engines.clone(), deps.assets.clone(), deps.prompts.clone());
    let (mut prepared, written, negative_dropped, auto_batch) = tokio::task::spawn_blocking(move || {
        let mut prepared = prepare(prompting::with_style_params(asked, &prompts)?, &library, &engines, &assets)?;
        if stored_repeat {
            prompting::omit_ignored_negative(&mut prepared);
        }
        let mut written = prompting::texts(&prepared, &prompts, &seeds_of(&prepared.recipe))?;
        let negative_dropped = written.first().map(|launch| launch.negative_dropped.clone()).unwrap_or_default();
        if prepared.recipe.loopback_count > 1 {
            let launch = written.first_mut().ok_or_else(|| CreateError::Queue("the loopback prompt was not prepared".into()))?;
            launch.template.get_or_insert_with(|| strip_comments(&prepared.recipe.prompt));
            let launch = launch.clone();
            prompting::apply(&mut prepared, launch.clone());
            written.resize(prepared.recipe.unit_count() as usize, launch);
        } else {
            prepared.recipe.template = prepared.recipe.template.as_deref().map(strip_comments);
            prepared.recipe.negative_template = prepared.recipe.negative_template.as_deref().map(strip_comments);
        }
        let auto_batch = auto_batch::resolve(&engines, &mut prepared, &mut written);
        Ok::<_, CreateError>((prepared, written, negative_dropped, auto_batch))
    })
    .await
    .map_err(|error| CreateError::Queue(error.to_string()))??;
    prepared.purpose = purpose.map(str::to_string);
    let task = crate::platform::ids::new_id();
    let first_seed = prepared.recipe.seed.expect("a prepared recipe has its seed");
    let count = prepared.recipe.unit_count();
    if (prepared.model.place == Place::Cloud && permits.len() != count as usize)
        || (prepared.model.place != Place::Cloud && !permits.is_empty())
    {
        return Err(CreateError::Engine(EngineError::Unavailable {
            code: "cloud_confirmation_required".into(), detail: t!("cloud-confirmation-required"),
        }));
    }
    let mut permits = permits.into_iter();
    let mut batch = tasks::new_batch(&task, prepared.recipe.clone(), project.clone(), first || prepared.recipe.source.is_some(), first_seed, count);
    batch.auto_batch = auto_batch.clone();
    batch.purpose = prepared.purpose.clone();
    batch.grid = grid;
    let ahead = batch.ahead;
    let groups = batch.units.clone();
    deps.tasks.create(batch).map_err(|detail| CreateError::Queue(t!("queue-store-failed", detail = detail)))?;
    tracing::info!("ART_SERIES {}", json!({
        "pid": std::process::id(), "ms": event_ms(), "task": task, "count": count, "size": prepared.recipe.batch_size, "auto": auto_batch,
        "repeat": stored_repeat, "seeds": groups.iter().map(|u| u.group()).collect::<Vec<_>>()
    }));
    let mut units: Vec<Unit> = Vec::with_capacity(count as usize);
    for (group, launch) in groups.into_iter().zip(written) {
        let index = group.index;
        let mut one = prepared.clone();
        prompting::apply(&mut one, launch);
        one.payment = permits.next();
        match tasks::enqueue_unit(deps, &task, &one, project.as_deref(), &group, ahead).await {
            Ok(job_id) => {
                deps.tasks.set_unit(&task, index, |unit| unit.job_id = job_id.clone());
                units.push(Unit { index, job_id, seed: group.seed, seeds: group.group().to_vec() });
            }
            Err(error) => {
                for unit in &units {
                    let _ = deps.jobs.cancel(&unit.job_id).await;
                }
                deps.tasks.discard(&task);
                return Err(error);
            }
        }
    }
    Ok(Task { id: task, auto_batch, batch_count: count, batch_size: prepared.recipe.batch_size, recipe: prepared.recipe, units, negative_dropped })
}

pub(crate) fn stage_name(stage: Stage) -> &'static str {
    match stage {
        Stage::Loading => "loading",
        Stage::Encoding => "encoding",
        Stage::Sampling => "sampling",
        Stage::Decoding => "decoding",
        Stage::Upscaling => "upscaling",
    }
}

struct UnitSink {
    extension: Option<Arc<outpaint::Pass>>,
    batch_size: u32,
    offset: u32,
    progress: ProgressFn,
    slot: Arc<preview::Slot>,
    /// The last stage the engine reported: a failure is told by when it happened.
    stage: Option<Stage>,
}

impl Sink for UnitSink {
    fn progress(&mut self, progress: Progress) {
        self.stage = Some(progress.stage);
        (self.progress)(json!({
            "stage": stage_name(progress.stage),
            "step": progress.step,
            "steps": progress.steps,
            "pct": (progress.fraction.clamp(0.0, 1.0) * 100.0).round() as u32,
            "preview": self.slot.latest_number(),
        }));
    }

    fn preview_owned(&mut self, image: Pixels) {
        self.preview_batch(0, image);
    }

    fn preview_batch(&mut self, index: u32, image: Pixels) {
        let Some(slot) = index.checked_add(self.offset).filter(|slot| *slot < self.batch_size) else {
            tracing::warn!("[ERROR] Invalid batch preview index {index}");
            return;
        };
        let image = match &self.extension {
            Some(pass) => pass.preview(image),
            None => image,
        };
        self.slot.put_indexed((self.batch_size > 1).then_some(slot), image);
    }

    fn preview(&mut self, image: &Pixels) {
        self.preview_owned(image.clone());
    }
}

/// The text other programs read a shared picture by: the prompt, a `Negative prompt:` line and a line of
/// `Key: value` pairs, as A1111 writes it.
fn shared_text(recipe: &Recipe, model_name: &str) -> String {
    let quoted = |value: &str| {
        if value.contains([',', '"', ':']) { format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\"")) } else { value.to_string() }
    };
    let mut text = recipe.prompt.clone();
    if let Some(negative) = recipe.negative.as_deref().filter(|negative| !negative.is_empty()) {
        text.push_str("\nNegative prompt: ");
        text.push_str(negative);
    }
    let mut fields = Vec::new();
    if let Some(steps) = recipe.steps {
        fields.push(format!("Steps: {steps}"));
    }
    if let Some(sampler) = &recipe.sampler {
        fields.push(format!("Sampler: {}", quoted(sampler)));
    }
    if let Some(scheduler) = &recipe.scheduler {
        fields.push(format!("Schedule type: {}", quoted(scheduler)));
    }
    if let Some(guidance) = recipe.guidance {
        fields.push(format!("CFG scale: {guidance}"));
    }
    if let Some(seed) = recipe.seed {
        fields.push(format!("Seed: {seed}"));
    }
    if let (Some(width), Some(height)) = (recipe.width, recipe.height) {
        fields.push(format!("Size: {width}x{height}"));
    }
    fields.push(format!("Model: {}", quoted(model_name)));
    fields.push(format!("Version: Art Studio {}", env!("CARGO_PKG_VERSION")));
    text.push('\n');
    text.push_str(&fields.join(", "));
    text
}

fn failed(error: CreateError) -> String {
    jobs::fail_details(error.details());
    error.localize()
}

/// What a failed run means for the memory: the problem with its ways out, and the symptoms the guide knows.
fn memory_details(deps: &Deps, prepared: &Prepared, request: &art_engine_api::Request, error: &EngineError, stage: Option<Stage>) -> Value {
    let mut details = deps.engines.explain(&prepared.model.model, request, error, stage);
    if let Some(found) = details.get("problems").cloned() {
        // the problems go through their type so the quantization is added the way a plan adds it
        match serde_json::from_value::<Vec<Value>>(found) {
            Ok(mut listed) => {
                if let Some(quant) = models::smaller_quant(&deps.engines, &prepared.model.family.id) {
                    let helps = |problem: &Value| models::quant_helps(problem["code"].as_str().unwrap_or_default(), problem["when"].as_str().unwrap_or_default());
                    for problem in listed.iter_mut().filter(|problem| helps(problem)) {
                        if let Some(exits) = problem.get_mut("exits").and_then(Value::as_array_mut) {
                            exits.push(json!(Exit::quant(quant.clone())));
                        }
                    }
                }
                details["problems"] = Value::Array(listed);
            }
            Err(error) => tracing::error!("[ERROR] the memory problems of a failed run are not a list: {error}"),
        }
    }
    details
}

/// Makes one picture of a task and keeps it as a work.
#[allow(clippy::too_many_arguments)]
fn run_unit(deps: &Deps, prepared: &Prepared, task: &str, project: Option<&str>, index: u32, slot: &Arc<preview::Slot>, progress: ProgressFn, loopback: bool, seeds: &[u64], mut works: Vec<String>) -> Result<Value, String> {
    let recipe = &prepared.recipe;
    let cancel = CancelFlag::new();
    let told = cancel.clone();
    jobs::on_cancel(move || told.request(CancelKind::Abandon));
    let engines = deps.engines.clone();
    jobs::on_stall(move || engines.stall_symptoms().into_iter().map(|symptom| json!(symptom)).collect());
    progress(json!({ "stage": "preparing" }));
    let (mut request, extend_alpha) = recipe::request(prepared, &deps.library).map_err(failed)?;
    let extension = outpaint::Pass::begin(&mut request, &prepared.recipe, &prepared.model.family.size).map_err(failed)?.map(Arc::new);
    let saving = progress.clone();
    let starting = progress.clone();
    progress(json!({ "stage": "waiting_card" }));
    let record = prepared.purpose.is_none() && request.preview_every > 0 && {
        let settings = crate::engines::selection::load_selection(&crate::app::models_root(deps.assets.studio_root()));
        settings.get("save_preview_gif").and_then(Value::as_str) != Some("off")
            && settings.get("preview_mode").and_then(Value::as_str) != Some("off")
    };
    let offset = works.len();
    if record {
        let limit = deps.tasks.recording_limit(task) / seeds.len();
        for i in offset..seeds.len() { slot.record(i as u32, limit); }
    }
    let mut sink = UnitSink { extension: extension.clone(), progress, slot: slot.clone(), stage: None, batch_size: seeds.len() as u32, offset: offset as u32 };
    let planned = deps.engines.plan(&prepared.model.model, &request).map_err(|error| failed(engine_error(prepared, error)))?.plan;
    let profile = (offset == 0 && deps.engines.batch_limit(&prepared.model.model.engine, &request) > 1)
        .then(|| auto_batch::profile(&deps.engines, prepared)).flatten().map(|(profile, _)| profile);
    let pass_started = std::time::Instant::now();
    tracing::info!("ART_BEGIN {}", json!({
        "task": task, "index": index, "offset": offset, "seeds": &seeds[offset..], "family": prepared.model.family.id
    }));
    let launched = if let Some(permit) = &prepared.payment {
        starting(json!({ "stage": "starting_engine" }));
        permit.run(&prepared.model.model.set, &request, &cancel, &mut sink).map(|(image, build)| (vec![image], build))
    } else {
        deps.engines.run_group_with_build(&prepared.model.model, &request, &seeds[offset..], &cancel, &mut sink, &|| starting(json!({ "stage": "starting_engine" })))
    };
    let (outputs, engine_version) = match launched {
        Ok(output) => output,
        Err(EngineError::Cancelled) => {
            tracing::info!("ART_CANCEL {}", json!({
                "task": task, "index": index, "stage": sink.stage.map(stage_name),
                "elapsed_ms": pass_started.elapsed().as_millis() as u64
            }));
            return Err(jobs::CANCELLED.to_string());
        }
        Err(error) => {
            tracing::warn!("ART_FAILURE {}", json!({
                "task": task, "index": index, "stage": sink.stage.map(stage_name), "code": error.code()
            }));
            let memory = memory_details(deps, prepared, &request, &error, sink.stage);
            let error = engine_error(prepared, error);
            let mut details = error.details();
            if let (Some(details), Value::Object(memory)) = (details.as_object_mut(), memory) {
                details.extend(memory);
            }
            jobs::fail_details(details);
            return Err(error.localize());
        }
    };
    let refusal = outputs.iter().position(|output| ideogram::blocked(&request.family, &output.image));
    saving(json!({ "stage": "saving", "pct": 100, "preview": slot.latest_number() }));
    // Joint output timings describe the entire engine pass, not each returned image.
    let output = &outputs[0];
    // A refusal or partial pass is not a completed unit in either timing or Hub statistics.
    let complete = refusal.is_none() && outputs.len() == seeds.len();
    if complete {
        crate::app::note_timing(json!({
            "kind": recipe.operation.name(),
            "engine": prepared.model.model.engine,
            "model": recipe.model,
            "width": output.image.width,
            "height": output.image.height,
            "steps": request.steps,
            "load_ms": output.timings.load_ms,
            "steps_ms": output.timings.steps_ms,
            "decode_ms": output.timings.decode_ms,
            "peak_vram_bytes": output.peak_vram_bytes,
            "peak_source": output.peak_source,
            "at": crate::platform::time::unix_seconds(),
        }));
    }
    if complete && prepared.model.place == Place::Local {
        crate::app::hub_unit_done(&crate::app::HubUnitWork {
            kind: kind_of(recipe.operation).as_str(),
            set: &prepared.model.model.set.id,
            components: prepared.model.model.set.parts.iter().filter_map(|part| part.path.file_name()).map(|name| name.to_string_lossy().into_owned()).collect(),
            width: output.image.width,
            height: output.image.height,
            steps: request.steps,
            engine: std::time::Duration::from_millis(output.timings.load_ms + output.timings.steps_ms + output.timings.decode_ms),
        });
    }
    let pass = CompletedPass {
        profile: profile.as_deref().filter(|_| complete),
        deps, prepared, task, project, index, slot, loopback, record,
        cancel: &cancel, request: &request, engine_version: &engine_version, planned: &planned,
    };
    let mut result = None;
    let mut journal = None;
    for (position, mut output) in outputs.into_iter().enumerate() {
        // Keep each committed prefix member, but don't write another large raster after Abandon.
        if seeds.len() > 1 && cancel.abandoned() {
            return Err(jobs::CANCELLED.to_string());
        }
        // Keep the committed prefix aligned with its seeds for resuming this unit.
        if refusal == Some(position) {
            return Err(failed(CreateError::Engine(EngineError::Backend {
                code: "safety_filter_blocked".into(),
                detail: format!("Ideogram 4.0: Image blocked by safety filter (seed {})", output.seed),
            })));
        }
        let member = position + offset;
        if let Some(pass) = &extension {
            output.image = pass.finish(output.image).map_err(failed)?;
            output.settings.insert("extend_window".into(), json!([request.width, request.height]));
        }
        if let Some(alpha) = &extend_alpha {
            output.image = alpha.restore(output.image).map_err(failed)?;
        }
        if seeds.len() > 1 || recipe.seed_mode == Some(recipe::SeedMode::Locked) {
            output.settings.insert("batch_group".into(), json!(index));
            output.settings.insert("batch_index".into(), json!(member));
            output.settings.insert("batch_size".into(), json!(seeds.len()));
            output.settings.insert("batch_seeds".into(), json!(seeds));
        }
        let (answer, sample) = save_output(&pass, member as u32, position == 0, output)?;
        if let Some(run) = sample { journal = Some(run); }
        works.push(answer["work"].as_str().expect("saved work id").to_string());
        if seeds.len() > 1 {
            deps.tasks.set_unit(task, index, |unit| {
                unit.work = works.first().cloned();
                unit.works.clone_from(&works);
            });
        }
        result.get_or_insert(answer);
    }
    if works.len() != seeds.len() {
        tracing::warn!("ART_PREFIX {}", json!({
            "task": task, "index": index, "expected": seeds.len(), "works": works, "seeds": &seeds[..works.len()]
        }));
        return Err(failed(CreateError::Engine(EngineError::Backend {
            code: "generation_failed".into(),
            detail: format!("batch stopped after {}/{} images", works.len(), seeds.len()),
        })));
    }
    let mut answer = result.expect("host validated a nonempty result");
    // A saved prefix or an interrupted disk write must not teach the automatic batch planner.
    if let Some(run) = journal {
        // No free-form prompt, path or general engine settings in the diagnostic log.
        use sha2::{Digest, Sha256};
        let recipe_tag = serde_json::to_vec(recipe).ok().map(|data| {
            Sha256::digest(data).iter().map(|byte| format!("{byte:02x}")).collect::<String>()
        });
        tracing::info!("ART_PASS {}", json!({
            "pid": std::process::id(), "ms": event_ms(), "recipe": recipe_tag,
            "task": task, "index": index, "offset": offset, "works": works, "seeds": seeds,
            "model": run.model, "family": run.family, "quant": run.quant, "build": run.build_id,
            "backend": run.backend, "dimensions": [run.width, run.height], "steps": run.steps,
            "load_ms": run.load_ms, "steps_ms": run.steps_ms, "decode_ms": run.decode_ms,
            "elapsed_ms": pass_started.elapsed().as_millis() as u64,
            "peak": run.peak_vram_bytes, "peak_source": run.peak_source,
            "preview": run.settings["preview"], "record": run.settings["preview_recording"],
            "stats": run.settings["preview_stats"], "missing": run.settings["preview_missing"],
            "attention": run.settings["attn_type"], "attention_report": run.settings["diffusion_attention_reported"]
        }));
        if let Err(detail) = deps.engines.runs().record(run) {
            tracing::error!("[ERROR] the run journal: {detail}");
            answer["run_journal_error"] = json!({ "code": "run_journal_unwritable", "detail": detail });
        }
    }
    if seeds.len() > 1 {
        answer["work"] = json!(works[0]);
        answer["seed"] = json!(seeds[0]);
        answer["works"] = json!(works);
        answer["seeds"] = json!(seeds);
    }
    Ok(answer)
}

struct CompletedPass<'a> {
    profile: Option<&'a str>,
    deps: &'a Deps,
    prepared: &'a Prepared,
    task: &'a str,
    project: Option<&'a str>,
    index: u32,
    slot: &'a preview::Slot,
    loopback: bool,
    record: bool,
    cancel: &'a CancelFlag,
    request: &'a art_engine_api::Request,
    engine_version: &'a str,
    planned: &'a art_engine_api::Plan,
}

fn save_output(pass: &CompletedPass<'_>, member: u32, first: bool, mut output: art_engine_api::Output) -> Result<(Value, Option<Run>), String> {
    let CompletedPass { profile, deps, prepared, task, project, index, slot, loopback, record, cancel, request, engine_version, planned } = *pass;
    let recipe = &prepared.recipe;
    let applied = first.then(|| output.settings.clone());
    if prepared.model.place == Place::Local {
        match (output.peak_vram_bytes, output.peak_source) {
            (Some(bytes), Some(source @ ("engine" | "process" | "card"))) if bytes > 0 => {
                output.settings.insert("peak_vram_bytes".into(), json!(bytes));
                output.settings.insert("peak_source".into(), json!(source));
            }
            _ => {
                output.settings.remove("peak_vram_bytes");
                output.settings.remove("peak_source");
            }
        }
    }
    let mut kept = recipe.clone();
    kept.seed = Some(output.seed);
    kept.batch_size = 1;
    kept.seed_mode = None;
    if loopback && cancel.abandoned() {
        return Err(jobs::CANCELLED.to_string());
    }
    let work = deps
        .library
        .add(NewWork {
            shared_text: shared_text(&kept, &prepared.model.family.name),
            recipe: serde_json::to_value(&kept).map_err(|error| error.to_string())?,
            prompt: kept.prompt.clone(),
            operation: kept.operation.name().to_string(),
            origin: Origin {
                engine: prepared.model.model.engine.clone(),
                engine_version: engine_version.to_string(),
                model: kept.model.clone(),
                family: prepared.model.family.id.clone(),
                place: match prepared.model.place {
                    Place::Local => "local",
                    Place::Cloud => "cloud",
                }
                .to_string(),
                seed: output.seed,
                settings: output.settings,
            },
            timings: output.timings,
            parent: kept.source.as_ref().and_then(|source| source.parent()).map(|work| Parent { work: work.to_string(), relation: kept.operation.name().to_string() }),
            task: Some(task.to_string()),
            project: project.map(str::to_string),
            purpose: prepared.purpose.clone(),
            image: output.image,
        })
        .map_err(|error| failed(CreateError::Library(error)))?;
    let answer = json!({ "work": work.id, "task": task, "index": index, "seed": output.seed, "width": work.width, "height": work.height });
    let sample = applied.map(|mut applied| {
        let stats = slot.stats();
        if applied.get("preview").is_some_and(|mode| mode["mode"] != "none" &&
            mode["interval"].as_u64().is_some_and(|interval| interval > 0 && interval <= u64::from(request.steps)))
            && stats["members"].as_u64().unwrap_or(0) < u64::from(recipe.batch_size - member)
        {
            tracing::warn!(task, index, member, ?stats, "The decoder supplied no previews for some active batch members");
        }
        applied.insert("preview_stats".into(), stats);
        applied.insert("preview_recording".into(), json!(record));
        // Per-pass evidence only. Neither partial batches nor shortened retries time a full pass.
        if let Some(profile) = profile {
            applied.insert("batch_profile".into(), json!(profile));
            applied.insert("batch_size".into(), json!(recipe.batch_size));
        }
        Run {
            at: crate::platform::time::unix_seconds(),
            task: Some(task.to_string()),
            work: work.id.clone(),
            operation: kept.operation.name().to_string(),
            engine: prepared.model.model.engine.clone(),
            engine_version: engine_version.to_string(),
            build_id: Some(engine_version.to_string()),
            backend: deps.engines.backend_named(&prepared.model.model.engine),
            model: kept.model.clone(),
            quant: prepared.model.quant.clone(),
            family: prepared.model.family.id.clone(),
            width: work.width,
            height: work.height,
            steps: request.steps,
            seed: output.seed,
            references: crate::runs::reference_count(request),
            tuned: recipe.batch_size > 1 || deps.engines.tuned_on(&prepared.model.model.engine, request),
            load_ms: Some(output.timings.load_ms),
            steps_ms: Some(output.timings.steps_ms),
            decode_ms: Some(output.timings.decode_ms),
            peak_vram_bytes: output.peak_vram_bytes,
            peak_source: output.peak_source.map(str::to_string),
            plan_vram_bytes: Some(planned.vram_bytes),
            plan_seconds: planned.seconds,
            settings: Value::Object(applied),
        }
    });
    // Take the pass snapshot before removing the first member's recording.
    if record { deps.tasks.defer_gif(task, member, slot, deps.library.clone(), work.id.clone()); }
    crate::app::publish(json!({ "changed": "works", "work": work.id, "task": task, "purpose": work.purpose }));
    if loopback && cancel.abandoned() {
        return Err(jobs::CANCELLED.to_string());
    }
    Ok((answer, sample))
}

#[cfg(test)]
mod batch_regressions;

#[cfg(test)]
mod tests {
    use super::*;
    use art_engine_api::{Engine, EngineManifest, Loaded, MemoryBudget, ModelFile, ModelSet, Output, Plan, Request};
    use art_engine_mock::MockEngine;
    use axum::{body::{to_bytes, Body}, http::{header, StatusCode}, Router};
    use std::{path::Path, time::Duration};
    use tower::ServiceExt;
    use crate::engines::Entry;
    use crate::library::Query;

    fn deps(root: &std::path::Path) -> Deps {
        let jobs = JobQueue::new();
        let library = Arc::new(Library::new(root.join("data")));
        let (tasks, _) = Tasks::open(&root.join("data"), &library);
        tasks.attach(&jobs);
        Deps { jobs, engines: Arc::new(Engines::bare()), library, assets: Arc::new(Assets::new(root)), previews: Previews::default(), tasks, prompts: Arc::new(Prompts::new(root.join("data"))) }
    }

    async fn submit(deps: &Deps, asked: Recipe) -> Result<Task, CreateError> {
        super::submit(deps, asked, false).await
    }

    fn recipe(json: Value) -> Recipe {
        serde_json::from_value(json).unwrap()
    }

    async fn finished(deps: &Deps, task: &Task) -> Vec<Value> {
        let mut ended = Vec::new();
        for unit in &task.units {
            ended.push(deps.jobs.wait(&unit.job_id, 30).await.expect("the job is known"));
        }
        ended
    }

    #[tokio::test]
    async fn joint_rest_capability_matches_plan_and_queue_and_rejects_ambiguous_count() {
        let root = tempfile::tempdir().unwrap();
        let mut state = crate::app::AppState::new(root.path());
        let (d, _) = joint_deps(&root.path().join("fixture"), None);
        state.set_engines(d.engines);
        state.jobs.set_paused(true).await;
        let app = crate::build_router(state.clone());
        let response = app.clone().oneshot(axum::http::Request::get("/models")
            .header(header::HOST,"127.0.0.1:8798").body(Body::empty()).unwrap()).await.unwrap();
        let cards: Value = serde_json::from_slice(&to_bytes(response.into_body(),1 << 20).await.unwrap()).unwrap();
        let mock = cards["models"].as_array().unwrap().iter().find(|card| card["id"] == "mock").unwrap();
        assert_eq!(mock["caps"]["batch_size"],64);
        let mut args = json!({"model":"mock","prompt":"batch","width":64,"height":64,"steps":2,
            "seed":7,"batch_count":2,"batch_size":3,"seed_mode":"locked"});
        let (status,plan) = post(&app,"/tasks/plan",args.clone()).await;
        assert_eq!(status,StatusCode::OK,"{plan}");
        assert_eq!(plan["recipe"]["batch_size"],3);
        assert_eq!(plan["recipe"]["count"],2);
        args["count"] = json!(3);
        assert!(post(&app,"/tasks",args.clone()).await.0.is_client_error());
        assert!(state.jobs.list(None).await.is_empty());
        args.as_object_mut().unwrap().remove("count");
        let (status,task) = post(&app,"/tasks",args).await;
        assert_eq!(status,StatusCode::OK,"{task}");
        assert_eq!(task["batch_count"],2);
        assert_eq!(task["batch_size"],3);
        assert_eq!(task["units"][1]["seeds"],json!([7,7,7]));
    }

    #[tokio::test]
    async fn auto_batch_is_opt_in_never_changes_manual_groups_or_combines_different_prompts() {
        let root = tempfile::tempdir().unwrap();
        let (d,_) = joint_deps(root.path(),None);
        d.jobs.set_paused(true).await;
        for (size,reason) in [(1,"no_measurements"),(2,"manual")] {
            let ask = recipe(json!({"model":"mock","prompt":"same","seed":7,"count":4,
                "batch_size":size,"auto_batch":true,"width":64,"height":64,"steps":2}));
            let plan = plan(ask.clone(),&d.library,&d.engines,&d.assets,&d.prompts).unwrap();
            let task = submit(&d, ask).await.unwrap();
            let view = task_view(&d,&task.id).await.unwrap();
            assert_eq!(view["auto_batch"]["reason"],reason);
            assert_eq!(view["auto_batch"],json!(plan.auto_batch));
            assert_eq!(view["auto_batch"],json!(task.auto_batch));
            assert_eq!((task.batch_count,task.batch_size),(4,size));
            assert!(view["recipe"].get("auto_batch").is_none());
            let repeated = tasks::repeat(&d,&task.id).await.unwrap();
            assert!(repeated.auto_batch.is_none());
            assert_eq!(repeated.units[3].seeds,task.units[3].seeds);
        }
        let variants = submit(&d,recipe(json!({"model":"mock","prompt":"{red|blue}","variants":"all",
            "count":2,"auto_batch":true,"width":64,"height":64,"steps":2}))).await.unwrap();
        assert_eq!(json!(variants.auto_batch)["reason"],"different_prompts");
    }

    #[test]
    fn joint_preview_indexes_are_relative_to_the_original_pass_after_a_retry() {
        let previews = Previews::default();
        let slot = Arc::new(preview::Slot::default());
        previews.bind("test", &slot);
        let mut sink = UnitSink { extension: None, batch_size: 3, offset: 1, progress: Arc::new(|_| {}), slot, stage: None };
        for member in [0,1,2] {
            sink.preview_batch(member, Pixels::filled(8, 8, 3, member as u8));
        }
        let frames = serde_json::to_value(previews.frames("test").unwrap()).unwrap();
        assert_eq!(frames.as_array().unwrap().len(),2);
        assert_eq!(frames[0]["batch_index"],1);
        assert_eq!(frames[1]["batch_index"],2);
        assert_eq!(previews.raw("test",2).unwrap().3[0],1);
    }

    #[tokio::test]
    async fn joint_random_groups_survive_a_queue_file_and_repeat() {
        let root = tempfile::tempdir().unwrap();
        let (d,_) = joint_deps(root.path(), None);
        d.jobs.set_paused(true).await;
        let task = submit(&d,recipe(json!({"model":"mock","prompt":"random","width":64,"height":64,"steps":2,
            "count":2,"batch_size":4,"seed_mode":"random"}))).await.unwrap();
        let file = root.path().join("queue.json");
        save_queue(&d,&file).await.unwrap();
        let repeated = tasks::repeat(&d,&task.id).await.unwrap();
        let (fresh,_) = joint_deps(&root.path().join("fresh"), None);
        fresh.jobs.set_paused(true).await;
        let loaded = load_queue(&fresh,&file).await.unwrap();
        assert_eq!(loaded["refused"],json!([]));
        for (index,group) in task.units.iter().enumerate() {
            assert_eq!(loaded["queued"][0]["units"][index]["seeds"],json!(group.seeds));
            assert_eq!(repeated.units[index].seeds,group.seeds);
        }
    }

    fn joint_deps(path: &Path, short: Option<u64>) -> (Deps, Arc<std::sync::Mutex<Vec<u64>>>) {
        let mut d = deps(path);
        let engine = InstalledMock { engine: MockEngine::new(Duration::ZERO), exit_at_seed: short,
            wait_for_cancel: None, text_only: false, expected_embeddings: Vec::new(), ran_seeds: Default::default() };
        let runs = engine.ran_seeds.clone();
        d.engines = Arc::new(Engines::bare().with_replaced(Entry {
            id: engine.describe().id, engine: Arc::new(engine), own_sets: vec![MockEngine::set()],
        }));
        (d, runs)
    }

    #[tokio::test]
    async fn joint_queue_matrix_keeps_every_member_in_order() {
        for (count,size) in [(1,1),(1,4),(3,4),(1,16),(1,32),(1,64)] {
            let root = tempfile::tempdir().unwrap();
            let (d,runs) = joint_deps(root.path(),None);
            let task = submit(&d,recipe(json!({"model":"mock","prompt":"matrix","seed":70,"batch_count":count,
                "batch_size":size,"seed_mode":"up","width":64,"height":64,"steps":2}))).await.unwrap();
            let jobs = finished(&d,&task).await;
            assert_eq!(runs.lock().unwrap().len(), count);
            assert!(jobs.iter().all(|job| job["status"] == "done"), "{count}×{size}: {jobs:?}");
            let view = task_view(&d,&task.id).await.unwrap();
            let mut works = std::collections::HashSet::new();
            for group in 0..count {
                let unit = &view["units"][group];
                for member in 0..size {
                    let seed = 70 + group * size + member;
                    let id = unit["works"][member].as_str().unwrap();
                    assert!(works.insert(id));
                    assert_eq!(unit["seeds"][member],seed);
                    assert_eq!(d.library.get(id).unwrap().work.origin.seed,seed as u64);
                }
            }
            assert_eq!(works.len(),count * size);
        }
    }

    #[tokio::test]
    async fn joint_batches_run_once_each_and_keep_individual_recipes() {
        let root = tempfile::tempdir().unwrap();
        let (d, runs) = joint_deps(root.path(), None);
        let task = submit(&d, recipe(json!({"model":"mock","prompt":"batch","width":64,"height":64,"steps":2,
            "seed":41,"batch_count":2,"batch_size":3,"seed_mode":"up"}))).await.unwrap();
        assert_eq!((task.batch_count, task.batch_size, task.units.len()), (2,3,2));
        let ended = finished(&d,&task).await;
        assert_eq!(*runs.lock().unwrap(), [41,44]);
        let journal = d.engines.runs().read(None,10);
        assert_eq!(journal["runs"].as_array().unwrap().len(),2);
        assert_eq!(journal["runs"][0]["tuned"],true);
        let view = task_view(&d,&task.id).await.unwrap();
        let mut ids = std::collections::HashSet::new();
        for (group, job) in ended.iter().enumerate() {
            assert_eq!(job["status"], "done", "{job}");
            let result = &job["result"];
            assert_eq!(result["works"], view["units"][group]["works"]);
            assert_eq!(result["work"], result["works"][0]);
            for member in 0..3 {
                let id = result["works"][member].as_str().unwrap();
                assert!(ids.insert(id));
                let work = d.library.get(id).unwrap().work;
                let seed = 41 + 3 * group + member;
                assert_eq!(result["seeds"][member], seed);
                assert_eq!(work.recipe["seed"], seed);
                assert!(work.recipe["batch_size"].is_null() && work.recipe["count"].is_null());
                assert_eq!(work.origin.settings["batch_group"], group);
                assert_eq!(work.origin.settings["batch_index"], member);
            }
        }
        assert_eq!(ids.len(), 6);
        let reopened = deps(root.path());
        assert_eq!(task_view(&reopened,&task.id).await.unwrap()["units"][1]["works"], ended[1]["result"]["works"]);
    }

    #[tokio::test]
    async fn joint_stop_cancels_only_its_own_pending_passes_then_escalates_to_the_live_one() {
        let root = tempfile::tempdir().unwrap();
        let mut d = deps(root.path());
        let (ready, mut running) = tokio::sync::mpsc::unbounded_channel();
        let engine = InstalledMock { engine: MockEngine::new(Duration::ZERO), exit_at_seed: None,
            wait_for_cancel: Some((7,ready)), text_only: false, expected_embeddings: Vec::new(), ran_seeds: Default::default() };
        let runs = engine.ran_seeds.clone();
        d.engines = Arc::new(Engines::bare().with_replaced(Entry {
            id: engine.describe().id, engine: Arc::new(engine), own_sets: vec![MockEngine::set()],
        }));
        let series = |seed,count| recipe(json!({"model":"mock","prompt":"stop","width":64,"height":64,
            "steps":2,"seed":seed,"batch_count":count,"batch_size":2}));
        let first = submit(&d,series(7,3)).await.unwrap();
        tokio::time::timeout(Duration::from_secs(5),running.recv()).await.unwrap().unwrap();
        let next = submit(&d,series(50,1)).await.unwrap();
        let stopped = tasks::stop(&d,&first.id,false).await.unwrap();
        assert_eq!(stopped["stopped"]["waiting_cancelled"],2);
        assert_eq!(stopped["units"][0]["status"],"running");
        tasks::stop(&d,&first.id,true).await.unwrap();
        assert!(finished(&d,&first).await.iter().all(|job| job["status"] == "cancelled"));
        let other = finished(&d,&next).await;
        assert_eq!(other[0]["result"]["works"].as_array().unwrap().len(),2);
        assert_eq!(*runs.lock().unwrap(),[7,50]);
    }

    #[tokio::test]
    async fn joint_batch_retry_keeps_the_saved_prefix_and_only_runs_the_suffix() {
        let root = tempfile::tempdir().unwrap();
        let (d,runs) = joint_deps(root.path(), Some(41));
        let task = submit(&d, recipe(json!({"model":"mock","prompt":"partial","width":64,"height":64,"steps":2,
            "seed":41,"batch_size":3}))).await.unwrap();
        assert_eq!(finished(&d,&task).await[0]["status"],"error");
        let first = works_of(&d,&task.id).await;
        assert_eq!(first.len(),1);
        assert_eq!(d.engines.runs().read(None, 10)["runs"], json!([]));
        let retry = tasks::retry(&d,&task.id).await.unwrap();
        let job = d.jobs.wait(retry["units"][0]["job_id"].as_str().unwrap(),30).await.unwrap();
        assert_eq!(job["status"],"done","{job}");
        assert_eq!(job["result"]["works"][0],first[0]);
        assert_eq!(job["result"]["seeds"],json!([41,42,43]));
        assert_eq!(*runs.lock().unwrap(),[41,42]);
        let journal = d.engines.runs().read(None, 10);
        assert_eq!(journal["runs"].as_array().unwrap().len(), 1);
        assert!(journal["runs"][0]["settings"]["batch_profile"].is_null());
        assert_eq!(journal["runs"][0]["settings"]["preview_stats"]["members"], 2);
        assert_eq!(works_of(&d,&task.id).await.len(),3);
    }

    #[tokio::test]
    async fn joint_batches_require_support_and_limit_the_product_not_just_the_count() {
        let root = tempfile::tempdir().unwrap();
        let plain = deps(root.path());
        let (joint,_) = joint_deps(root.path(), None);
        for (d,count,size) in [(&plain,1,2),(&joint,1,0),(&joint,1,65),(&joint,9,8)] {
            assert!(submit(d,recipe(json!({"model":"mock","prompt":"bad","width":64,"height":64,
                "steps":2,"batch_count":count,"batch_size":size}))).await.is_err());
        }
        let r = recipe(json!({"model":"mock","prompt":"random","batch_count":4,"batch_size":16,"seed_mode":"random"}));
        let seeds = r.seed_groups(42,4);
        assert_eq!(seeds.iter().flatten().collect::<std::collections::HashSet<_>>().len(),64);
        assert_eq!(seeds,recipe(serde_json::to_value(r).unwrap()).seed_groups(42,4));
    }

    const ENGINE_EXIT_CHILD: &str = "ART_TEST_ENGINE_EXIT_CHILD";

    struct InstalledMock {
        engine: MockEngine,
        exit_at_seed: Option<u64>,
        wait_for_cancel: Option<(u64, tokio::sync::mpsc::UnboundedSender<()>)>,
        text_only: bool,
        expected_embeddings: Vec<(std::path::PathBuf, String)>,
        ran_seeds: Arc<std::sync::Mutex<Vec<u64>>>,
    }

    impl InstalledMock {
        fn wait_for_stop(&self, request: &Request, cancel: &CancelFlag) -> Result<(), EngineError> {
            if let Some((_, ready)) = self.wait_for_cancel.as_ref().filter(|(seed, _)| *seed == request.seed) {
                ready.send(()).unwrap();
                let deadline = std::time::Instant::now() + Duration::from_secs(10);
                while !cancel.abandoned() {
                    assert!(std::time::Instant::now() < deadline, "the test did not cancel the stage");
                    std::thread::sleep(Duration::from_millis(1));
                }
                return Err(EngineError::Cancelled);
            }
            Ok(())
        }

        fn synthetic_request(&self, request: &Request) -> Request {
            assert_eq!(request.embeddings, self.expected_embeddings);
            let mut request = request.clone();
            request.embeddings.clear();
            request
        }
    }

    impl Engine for InstalledMock {
        fn describe(&self) -> EngineManifest {
            let mut manifest = self.engine.describe();
            manifest.pin = Some("compiled-pin".into());
            manifest.version = if self.engine.loaded().is_some() { "" } else { "compiled-pin" }.into();
            if self.text_only {
                manifest.families[0].caps.refine = false;
            }
            manifest.families[0].caps.embeddings = !self.expected_embeddings.is_empty();
            manifest
        }

        fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
            self.engine.probe(path)
        }

        fn plan(&self, set: &ModelSet, request: &Request, budget: &MemoryBudget) -> Result<Plan, EngineError> {
            self.engine.plan(set, &self.synthetic_request(request), budget)
        }

        fn load(&self, set: &ModelSet, budget: &MemoryBudget) -> Result<(), EngineError> {
            self.engine.load(set, budget)
        }

        fn unload(&self) {
            self.engine.unload();
        }

        fn loaded(&self) -> Option<Loaded> {
            self.engine.loaded()
        }

        fn run(&self, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
            self.ran_seeds.lock().unwrap().push(request.seed);
            self.wait_for_stop(request, cancel)?;
            if self.exit_at_seed == Some(request.seed) {
                let mut child = std::process::Command::new(std::env::current_exe().unwrap());
                child.args(["--exact", "create::tests::exiting_engine_process", "--ignored"]).env(ENGINE_EXIT_CHILD, "1");
                let output = dub_core::proc::output(&mut child).unwrap();
                if cancel.abandoned() {
                    return Err(EngineError::Cancelled);
                }
                assert_eq!(output.status.code(), Some(19));
                return Err(EngineError::Backend { code: jobs::ENGINE_PROCESS_EXITED.into(), detail: output.status.to_string() });
            }
            self.engine.run(&self.synthetic_request(request), cancel, sink)
        }

        fn supports_batch(&self, request: &Request) -> bool {
            request.operation == art_engine_api::Operation::Create
        }

        fn run_batch(&self, request: &Request, seeds: &[u64], cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Vec<Output>, EngineError> {
            art_engine_api::validate_batch(request, seeds)?;
            self.ran_seeds.lock().unwrap().push(request.seed);
            self.wait_for_stop(request, cancel)?;
            let count = if self.exit_at_seed == Some(request.seed) { 1 } else { seeds.len() };
            Ok(seeds.iter().take(count).enumerate().map(|(index, &seed)| {
                let image = Pixels::filled(request.width, request.height, 3, index as u8);
                sink.preview_batch(index as u32, image.clone());
                Output { image, seed, timings: Default::default(), settings: Default::default(), peak_vram_bytes: None, peak_source: None }
            }).collect())
        }

        fn run_build(&self, _output: &Output) -> Option<String> {
            self.engine.loaded().map(|_| "loaded-revision".into())
        }
    }

    #[test]
    #[ignore = "run only as an engine subprocess"]
    fn exiting_engine_process() {
        if std::env::var(ENGINE_EXIT_CHILD).as_deref() == Ok("1") {
            std::process::exit(19);
        }
    }

    #[tokio::test]
    async fn a_supervised_engine_exit_fails_only_its_picture_and_keeps_the_previous_result() {
        let root = tempfile::tempdir().unwrap();
        let mut before = deps(root.path());
        let engine = InstalledMock { engine: MockEngine::new(Duration::ZERO), exit_at_seed: Some(42), wait_for_cancel: None, text_only: false, expected_embeddings: Vec::new(), ran_seeds: Default::default() };
        before.engines = Arc::new(Engines::bare().with_replaced(Entry {
            id: engine.describe().id, engine: Arc::new(engine), own_sets: vec![MockEngine::set()],
        }));
        let task = submit(&before, recipe(json!({ "model": "mock", "prompt": "batch", "width": 64, "height": 64, "steps": 2, "seed": 41, "count": 2 }))).await.unwrap();
        let ended = finished(&before, &task).await;
        assert_eq!(ended[0]["status"], "done");
        let work = ended[0]["result"]["work"].as_str().unwrap();
        assert_eq!(ended[1]["status"], "error");
        assert_eq!(ended[1]["error_details"]["code"], jobs::ENGINE_PROCESS_EXITED);
        assert!(ended[1]["eta_s"].is_null());
        let pixels = before.library.pixels(work).unwrap();

        let after = deps(root.path());
        let view = task_view(&after, &task.id).await.unwrap();
        assert_eq!(view["status"], "failed");
        assert_eq!(view["units"][0]["work"], work);
        assert_eq!(view["units"][1]["error"], jobs::ENGINE_PROCESS_EXITED);
        assert_eq!(view["counts"]["interrupted"], Value::Null);
        assert_eq!(after.library.pixels(work).unwrap(), pixels);
    }

    #[tokio::test]
    async fn a_picture_and_its_run_record_the_loaded_revision_without_a_display_version() {
        let root = tempfile::tempdir().unwrap();
        let mut deps = deps(root.path());
        let engine = InstalledMock { engine: MockEngine::new(Duration::ZERO), exit_at_seed: None, wait_for_cancel: None, text_only: false, expected_embeddings: Vec::new(), ran_seeds: Default::default() };
        assert_eq!(engine.describe().version, "compiled-pin");
        deps.engines = Arc::new(Engines::bare().with_replaced(Entry {
            id: engine.describe().id, engine: Arc::new(engine), own_sets: vec![MockEngine::set()],
        }));
        let task = submit(&deps, recipe(json!({ "model": "mock", "prompt": "a red kite", "width": 64, "height": 64, "steps": 2 }))).await.unwrap();
        let works = made_works(&deps, &task).await;
        assert_eq!(works[0].origin.engine_version, "loaded-revision");
        let journal = deps.engines.runs().read(Some("mock"), 1);
        assert_eq!(journal["runs"][0]["work"], works[0].id);
        assert_eq!(journal["runs"][0]["engine_version"], "loaded-revision");
        assert_eq!(journal["runs"][0]["build_id"], "loaded-revision");
        assert_eq!(journal["summary"][0]["engine_version"], "loaded-revision");
    }

    #[tokio::test]
    async fn local_work_keeps_its_measured_peak_after_reopening_the_library() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let mut measured = Vec::new();
        for width in [64, 96] {
            let task = submit(&deps, recipe(json!({
                "model": "mock", "prompt": "a red kite", "width": width, "height": 64, "steps": 2, "seed": 41,
            }))).await.unwrap();
            let work = made_works(&deps, &task).await.remove(0);
            let journal = deps.engines.runs().read(Some("mock"), 1);
            let run = &journal["runs"][0];
            assert_eq!(run["work"], work.id);
            let bytes = run["peak_vram_bytes"].as_u64().unwrap();
            assert!(bytes > 0);
            assert_eq!(run["peak_source"], "engine");
            measured.push((work, bytes));
        }
        assert_ne!(measured[0].0.id, measured[1].0.id);
        assert_ne!(measured[0].1, measured[1].1);
        let old = deps.library.add(crate::library::tests::new_work("old kite", 7)).unwrap();
        drop(deps);

        let state = crate::app::AppState::new(root.path());
        assert_eq!(state.engines.runs().read(Some("mock"), 1)["runs"], json!([]));
        let app = crate::build_router(state.clone());
        let get_work = |id: &str| {
            let app = app.clone();
            let request = axum::http::Request::get(format!("/works/{id}"))
                .header(header::HOST, "127.0.0.1:8798")
                .body(Body::empty()).unwrap();
            async move {
                let response = app.oneshot(request).await.unwrap();
                let status = response.status();
                let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
                (status, serde_json::from_slice::<Value>(&body).unwrap())
            }
        };
        for (work, bytes) in &measured {
            let (status, reopened) = get_work(&work.id).await;
            assert_eq!(status, StatusCode::OK, "{reopened}");
            assert_eq!(reopened["id"], work.id);
            assert_eq!(reopened["origin"]["settings"]["peak_vram_bytes"].as_u64(), Some(*bytes));
            assert_eq!(reopened["origin"]["settings"]["peak_source"], "engine");
            assert_eq!(reopened["created_at"], json!(work.created_at));
            assert_eq!(reopened["timings"], json!(work.timings));
            assert_eq!(reopened["recipe"], work.recipe);
            assert_eq!(reopened["origin"]["seed"], 41);
            assert!(reopened["recipe"].get("peak_vram_bytes").is_none());
            assert!(reopened["recipe"].get("peak_source").is_none());
        }

        let (status, reopened) = get_work(&old.id).await;
        assert_eq!(status, StatusCode::OK, "{reopened}");
        let settings = reopened["origin"]["settings"].as_object().unwrap();
        assert!(!settings.contains_key("peak_vram_bytes"));
        assert!(!settings.contains_key("peak_source"));

        let (work, bytes) = &measured[0];
        let sidecar = state.library.image(&work.id).unwrap().with_extension("json");
        let saved = std::fs::read(&sidecar).unwrap();
        std::fs::write(&sidecar, b"{").unwrap();
        let (status, error) = get_work(&work.id).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{error}");
        assert_eq!(error["error"], "library_io");

        std::fs::write(&sidecar, saved).unwrap();
        let (status, reopened) = get_work(&work.id).await;
        assert_eq!(status, StatusCode::OK, "{reopened}");
        assert_eq!(reopened["id"], work.id);
        assert_eq!(reopened["origin"]["settings"]["peak_vram_bytes"].as_u64(), Some(*bytes));
        assert_eq!(reopened["origin"]["settings"]["peak_source"], "engine");
    }

    #[tokio::test]
    async fn a_task_makes_a_work_per_picture_with_following_seeds_and_a_recipe_that_repeats_it() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let asked = recipe(json!({ "model": "mock", "prompt": "a red kite", "width": 96, "height": 64, "steps": 3, "seed": 41, "count": 3 }));
        let task = submit(&deps, asked).await.unwrap();
        assert_eq!(task.units.iter().map(|unit| unit.seed).collect::<Vec<_>>(), [41, 42, 43]);
        let ended = finished(&deps, &task).await;
        assert!(ended.iter().all(|job| job["status"] == "done"), "{ended:?}");
        assert_eq!(ended[1]["info"]["seed"], 42);

        let page = deps.library.list(&Query { limit: 9, task: Some(task.id.clone()), ..Default::default() }).unwrap();
        assert_eq!(page.works.iter().map(|work| work.seed).collect::<Vec<_>>(), [43, 42, 41]);
        let first = deps.library.get(ended[0]["result"]["work"].as_str().unwrap()).unwrap().work;
        assert_eq!((first.width, first.height, first.origin.seed), (96, 64, 41));

        // the kept recipe alone makes the same picture again
        let again = submit(&deps, serde_json::from_value(first.recipe.clone()).unwrap()).await.unwrap();
        let ended = finished(&deps, &again).await;
        let second = ended[0]["result"]["work"].as_str().unwrap();
        assert_eq!(deps.library.pixels(second).unwrap(), deps.library.pixels(&first.id).unwrap());
    }

    #[tokio::test]
    async fn managed_png_embeds_each_outputs_own_seed() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let prompt = "a red kite\nart-studio: fake record\nSteps: 99, Seed: 999";
        let task = submit(&deps, recipe(json!({
            "model": "mock", "prompt": prompt, "negative": "blur",
            "width": 96, "height": 64, "steps": 3, "seed": 41, "count": 2, "raw": { "detail": 5 },
        }))).await.unwrap();
        let works = made_works(&deps, &task).await;
        assert_eq!(works.len(), 2);
        assert_ne!(works[0].id, works[1].id);

        for (work, seed) in works.iter().zip([41_u64, 42]) {
            assert_eq!(work.origin.seed, seed);
            assert_eq!(work.recipe["seed"], seed);
            assert_eq!(work.origin.settings["detail"], 5);
            assert!(work.prompt.contains("art-studio: fake record"));

            let path = deps.library.image(&work.id).unwrap();
            let file = std::io::BufReader::new(std::fs::File::open(path).unwrap());
            let (original, _, record) = art_media::read_master(file, Some(&work.id)).unwrap();
            assert_eq!(record["recipe"]["seed"], seed);
            let file = std::io::Cursor::new(deps.library.export_raster(&work.id,art_media::Format::Png,true).unwrap());
            let mut reader = png::Decoder::new(file).read_info().unwrap();
            let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
            let frame = reader.next_frame(&mut pixels).unwrap();
            assert_eq!(original.data, pixels);
            reader.finish().unwrap();
            let chunks = &reader.info().utf8_text;
            let text = |keyword: &str| {
                let mut matches = chunks.iter().filter(|chunk| chunk.keyword == keyword);
                let value = matches.next().unwrap().get_text().unwrap();
                assert!(matches.next().is_none(), "duplicate {keyword} chunk");
                value
            };
            let record: Value = serde_json::from_str(&text("art-studio")).unwrap();
            assert_eq!(record, json!({
                "id": work.id, "recipe": work.recipe, "origin": work.origin, "parent": work.parent,
            }));

            let kept = recipe(work.recipe.clone());
            let prepared = prepare(kept, &deps.library, &deps.engines, &deps.assets).unwrap();
            let (request, _) = recipe::request(&prepared, &deps.library).unwrap();
            assert_eq!(text("parameters"), format!(
                "{}\nNegative prompt: blur\nSteps: {}, Seed: {}, Size: {}x{}, Model: {}, Version: Art Studio {}",
                work.prompt, request.steps, work.origin.seed, request.width, request.height,
                prepared.model.family.name, env!("CARGO_PKG_VERSION"),
            ));

            let mut sink = UnitSink {
                extension: None,
                batch_size: 1,
                offset: 0,
                progress: Arc::new(|_| {}),
                slot: Arc::new(preview::Slot::default()),
                stage: None,
            };
            let output = deps.engines.run(&prepared.model.model, &request, &CancelFlag::new(), &mut sink).unwrap();
            let mut expected_settings = output.settings;
            expected_settings.insert("peak_vram_bytes".into(), json!(output.peak_vram_bytes.unwrap()));
            expected_settings.insert("peak_source".into(), json!(output.peak_source.unwrap()));
            assert_eq!(work.origin.settings, expected_settings);
            assert_eq!((frame.width, frame.height), (output.image.width, output.image.height));
            assert_eq!((frame.color_type, frame.bit_depth), (png::ColorType::Rgb, png::BitDepth::Eight));
            assert_eq!(&pixels[..frame.buffer_size()], output.image.data.as_slice());
        }
    }

    #[tokio::test]
    async fn create_routes_to_a_session_folder_without_changing_the_library_scope() {
        let root = tempfile::tempdir().unwrap();
        let mut state = crate::app::AppState::new(root.path());
        state.set_engines(Arc::new(Engines::bare()));
        let app = crate::build_router(state.clone());
        for (folder, expected) in [("name:Kite%202", "Kite 2"), ("word", "Blue"), ("model", "mock"), ("name:..%2Foutside", "")] {
            let request = axum::http::Request::post("/tasks")
                .header(header::HOST, "127.0.0.1:8798")
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-art-output-folder", folder)
                .body(Body::from(json!({"model":"mock","width":64,"height":64,"steps":1,"prompt":"Blue sky","seed":41}).to_string())).unwrap();
            let response = app.clone().oneshot(request).await.unwrap();
            if expected.is_empty() {
                assert_eq!(response.status(),StatusCode::BAD_REQUEST);
                continue;
            }
            let answer: Value = serde_json::from_slice(&to_bytes(response.into_body(),1<<20).await.unwrap()).unwrap();
            let finished = state.jobs.wait(answer["units"][0]["job_id"].as_str().unwrap(),10).await.unwrap();
            let id = finished["result"]["work"].as_str().unwrap();
            let work = state.library.get(id).unwrap().work;
            assert!(work.file.starts_with(&format!("{expected}/")), "{}",work.file);
            assert!(work.project.is_none());
        }
        let page = state.library.list(&crate::library::Query {limit:10,..Default::default()}).unwrap();
        assert_eq!(page.works.len(),3);
    }

    #[tokio::test]
    async fn loopback_uses_the_completed_work_as_the_next_source() {
        let root = tempfile::tempdir().unwrap();
        let mut state = crate::app::AppState::new(root.path());
        state.set_engines(Arc::new(Engines::bare()));
        let app = crate::build_router(state.clone());
        let original = state.library.add(crate::library::tests::new_work("source", 7)).unwrap().id;
        let asked = |count| json!({
            "model": "mock", "operation": "refine", "source": { "work": original, "strength": 0.5 },
            "width": 64, "height": 64, "steps": 1, "seed": 41, "prompt": "{red|blue} kite",
            "loopback_count": count,
        });
        for count in [1, 3] {
            let (status, answer) = post(&app, "/tasks", asked(count)).await;
            assert_eq!(status, StatusCode::OK, "{answer}");
            let units = answer["units"].as_array().unwrap();
            assert_eq!(units.len(), count);
            let mut parent = original.clone();
            let mut first_prompt = None;
            for unit in units {
                let end = state.jobs.wait(unit["job_id"].as_str().unwrap(), 10).await.unwrap();
                assert_eq!(end["status"], "done", "{end}");
                let id = end["result"]["work"].as_str().unwrap();
                let work = state.library.get(id).unwrap().work;
                assert_eq!(work.recipe["source"]["work"], parent);
                assert_eq!(work.parent.unwrap().work, parent);
                assert!(work.recipe.get("loopback_count").is_none());
                assert_eq!(*first_prompt.get_or_insert_with(|| work.prompt.clone()), work.prompt);
                parent = id.to_string();
            }
        }
    }

    async fn post(app: &Router, path: &str, body: Value) -> (StatusCode, Value) {
        let response = app.clone().oneshot(axum::http::Request::post(path)
            .header(header::HOST, "127.0.0.1:8798")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string())).unwrap()).await.unwrap();
        let status = response.status();
        let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap())
    }

    #[tokio::test]
    async fn a_failed_or_cancelled_second_stage_does_not_generate_a_third() {
        for cancel in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let mut state = crate::app::AppState::new(root.path());
            let (ready, mut running) = tokio::sync::mpsc::unbounded_channel();
            let ran_seeds = Arc::new(std::sync::Mutex::new(Vec::new()));
            let engine = InstalledMock {
                engine: MockEngine::new(Duration::ZERO),
                exit_at_seed: (!cancel).then_some(42),
                wait_for_cancel: cancel.then_some((42, ready)),
                text_only: false,
                expected_embeddings: Vec::new(),
                ran_seeds: ran_seeds.clone(),
            };
            state.set_engines(Arc::new(Engines::bare().with_replaced(Entry {
                id: engine.describe().id, engine: Arc::new(engine), own_sets: vec![MockEngine::set()],
            })));
            let app = crate::build_router(state.clone());
            let original = state.library.add(crate::library::tests::new_work("source", 7)).unwrap().id;
            let (status, answer) = post(&app, "/tasks", json!({
                "model": "mock", "operation": "refine", "source": { "work": original }, "prompt": "chain",
                "width": 64, "height": 64, "steps": 1, "seed": 41, "loopback_count": 3,
            })).await;
            assert_eq!(status, StatusCode::OK, "{answer}");
            let job = |index: usize| answer["units"][index]["job_id"].as_str().unwrap();
            if cancel {
                assert_eq!(tokio::time::timeout(Duration::from_secs(10), running.recv()).await.unwrap(), Some(()));
                let (status, response) = post(&app, &format!("/jobs/{}/cancel", job(1)), json!({})).await;
                assert_eq!(status, StatusCode::OK, "{response}");
            }
            let first = state.jobs.wait(job(0), 10).await.unwrap();
            let second = state.jobs.wait(job(1), 10).await.unwrap();
            let third = state.jobs.wait(job(2), 10).await.unwrap();
            assert_eq!(first["status"], "done", "{first}");
            assert_eq!(second["status"], if cancel { "cancelled" } else { "error" }, "{second}");
            assert_eq!(third["status"], "error", "{third}");
            assert_eq!(third["error_details"]["field"], "source.work");
            assert_eq!(*ran_seeds.lock().unwrap(), [41, 42]);
            let page = state.library.list(&Query { limit: 3, task: Some(answer["id"].as_str().unwrap().to_string()), ..Default::default() }).unwrap();
            assert_eq!(page.works.len(), 1);
            let first_id = first["result"]["work"].as_str().unwrap();
            assert_eq!(page.works[0].id, first_id);
            let saved = state.library.get(first_id).unwrap().work;
            assert_eq!(saved.parent.unwrap().work, original);
        }
    }

    #[tokio::test]
    async fn an_invalid_loopback_is_refused_before_enqueue() {
        let root = tempfile::tempdir().unwrap();
        let mut state = crate::app::AppState::new(root.path());
        let engine = InstalledMock { engine: MockEngine::new(Duration::ZERO), exit_at_seed: None, wait_for_cancel: None, text_only: true, expected_embeddings: Vec::new(), ran_seeds: Default::default() };
        state.set_engines(Arc::new(Engines::bare().with_replaced(Entry {
            id: engine.describe().id, engine: Arc::new(engine), own_sets: vec![MockEngine::set()],
        })));
        let app = crate::build_router(state.clone());
        let original = state.library.add(crate::library::tests::new_work("source", 7)).unwrap().id;
        for (count, code) in [(0, "bad_count"), (65, "bad_count"), (3, "unsupported")] {
            let (status, answer) = post(&app, "/tasks", json!({
                "model": "mock", "operation": "refine", "source": { "work": original },
                "width": 64, "height": 64, "steps": 1, "prompt": "chain", "loopback_count": count,
            })).await;
            assert!(status.is_client_error(), "{status}: {answer}");
            assert_eq!(answer["error"], code, "{answer}");
        }
        assert!(state.jobs.list(None).await.is_empty());
    }

    #[tokio::test]
    async fn a_recipe_the_model_cannot_honour_is_refused_before_anything_is_queued() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let refused = |json: Value| {
            let deps = deps.clone();
            async move { submit(&deps, recipe(json)).await.unwrap_err() }
        };
        assert_eq!(refused(json!({ "model": "nothing", "prompt": "x" })).await.code(), "unknown_model");
        assert_eq!(refused(json!({ "model": "mock", "prompt": "x", "count": 0 })).await.code(), "bad_count");
        assert_eq!(refused(json!({ "model": "mock", "prompt": "x", "raw": { "nothing": 1 } })).await.code(), "unknown_setting");
        assert_eq!(refused(json!({ "model": "mock", "prompt": "x", "operation": "refine" })).await.code(), "bad_request");
        let outside = refused(json!({ "model": "mock", "prompt": "x", "raw": { "detail": 9 } })).await;
        assert_eq!((outside.code(), outside.is_refusal()), ("bad_request", true));
        assert_eq!(outside.details(), json!({ "code": "bad_request", "field": "detail", "min": 1.0, "max": 6.0 }), "a setting outside its range is refused with the range");
        let strongest = CreateError::Engine(EngineError::OutOfRange { field: "source.strength".into(), min: Some(0.0), max: Some(0.95) });
        assert!(strongest.localize().contains("95") && !strongest.localize().contains("engine-"), "{}", strongest.localize());
        assert_eq!(strongest.details()["max"], json!(0.95));
        assert_eq!(refused(json!({ "model": "mock", "prompt": "x", "source": { "work": "nothing" }, "operation": "refine" })).await.code(), "work_not_found");
        let wrong_size = refused(json!({ "model": "mock", "prompt": "x", "width": 65, "height": 64 })).await;
        assert_eq!(wrong_size.details()["alternative"], json!({ "width": 64, "height": 64 }));
        assert!(wrong_size.is_refusal());
        assert!(deps.jobs.list(None).await.is_empty());
        assert!(serde_json::from_value::<Recipe>(json!({ "model": "mock", "prompt": "x", "unknown": 1 })).is_err());
    }

    #[tokio::test]
    async fn a_picture_made_from_another_keeps_its_parent_and_fills_its_size_from_it() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let made = submit(&deps, recipe(json!({ "model": "mock", "prompt": "kite", "width": 96, "height": 64, "steps": 2 }))).await.unwrap();
        let source = finished(&deps, &made).await[0]["result"]["work"].as_str().unwrap().to_string();

        let refined = submit(&deps, recipe(json!({ "model": "mock", "prompt": "kite at dusk", "operation": "refine", "steps": 2, "source": { "work": source } }))).await.unwrap();
        assert_eq!((refined.recipe.width, refined.recipe.height), (Some(96), Some(64)));
        let child = finished(&deps, &refined).await[0]["result"]["work"].as_str().unwrap().to_string();
        let child = deps.library.get(&child).unwrap().work;
        assert_eq!(child.parent, Some(Parent { work: source.clone(), relation: "refine".into() }));
        assert_eq!(child.operation, "refine");
    }

    #[tokio::test]
    async fn an_extension_grows_the_picture_and_leaves_what_was_there_bit_for_bit() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let made = submit(&deps, recipe(json!({ "model": "mock", "prompt": "kite", "width": 96, "height": 64, "steps": 2 }))).await.unwrap();
        let source = finished(&deps, &made).await[0]["result"]["work"].as_str().unwrap().to_string();

        let asked = recipe(json!({ "model": "mock", "prompt": "more sky", "operation": "extend", "steps": 2, "source": { "work": source }, "extend": { "left": 32, "top": 16 } }));
        let task = submit(&deps, asked).await.unwrap();
        assert_eq!((task.recipe.width, task.recipe.height), (Some(128), Some(80)));
        let wider = finished(&deps, &task).await[0]["result"]["work"].as_str().unwrap().to_string();
        let (before, after) = (deps.library.pixels(&source).unwrap(), deps.library.pixels(&wider).unwrap());
        assert_eq!((after.width, after.height), (128, 80));
        for (x, y) in [(0, 0), (95, 0), (40, 30), (95, 63)] {
            assert_eq!(after.pixel(x + 32, y + 16), before.pixel(x, y), "the source pixel {x},{y} moved or changed");
        }
        assert_eq!(deps.library.get(&wider).unwrap().work.parent, Some(Parent { work: source, relation: "extend".into() }));

        let refused = |json: Value| {
            let deps = deps.clone();
            async move { submit(&deps, recipe(json)).await.unwrap_err().code() }
        };
        assert_eq!(refused(json!({ "model": "mock", "operation": "extend", "source": { "work": wider.clone() } })).await, "bad_request");
        assert_eq!(refused(json!({ "model": "mock", "prompt": "x", "extend": { "left": 8 } })).await, "bad_request");
        assert_eq!(refused(json!({ "model": "mock", "operation": "extend", "source": { "work": wider }, "extend": { "left": 3 } })).await, "geometry_refused");
    }

    /// Run a real sky extension through the queue without touching the user's library.
    #[tokio::test]
    #[ignore = "needs local SDCPP, Krea Turbo weights, a source PNG and an idle GPU"]
    async fn live_extend_sky_keeps_the_source_and_uses_context() {
        let root = tempfile::tempdir().unwrap();
        let base = std::path::PathBuf::from(std::env::var_os("ART_TEST_INPAINT_ROOT").unwrap());
        assert!(std::env::var_os("ART_STUDIO_MODELS_ROOT").is_some());
        let input = std::fs::read(std::env::var_os("ART_TEST_SKY_PNG").unwrap()).unwrap();
        let source = image::load_from_memory(&input).unwrap().to_rgb8();
        let (width, height) = source.dimensions();
        let top = 240;
        let mut deps = deps(root.path());
        let made = submit(&deps, recipe(json!({
            "model": "mock", "prompt": "sky", "width": 96, "height": 64, "steps": 2,
        }))).await.unwrap();
        let parent = finished(&deps, &made).await[0]["result"]["work"].as_str().unwrap().to_owned();
        std::fs::copy(base.join("engines.json"), root.path().join("engines.json")).unwrap();
        deps.engines = Arc::new(Engines::new(root.path()).with_fixture_weights(&base));
        let upload = deps.library.add_input(&input).unwrap();
        let task = submit(&deps, recipe(json!({
            "model": "krea2-turbo", "prompt": "красивое голубое небо", "operation": "extend",
            "steps": 8, "seed": 8772926537683456_u64,
            "width": width, "height": height + top, "extend": { "top": top }, "extend_context": 384,
            "source": { "input": upload.id, "of": parent, "preserve_alpha": true },
        }))).await.unwrap();
        assert_eq!(task.units.len(), 1);
        let end = deps.jobs.wait(&task.units[0].job_id, 180).await.unwrap();
        let work = end["result"]["work"].as_str().unwrap_or_else(|| panic!("extension failed: {end}"));
        let output = deps.library.image(work).unwrap();
        let result = crate::library::open_picture(&output).unwrap().into_rgb8();
        assert_eq!(result.dimensions(), (width, height + top));
        for (x, y, pixel) in source.enumerate_pixels() {
            assert_eq!(result.get_pixel(x, y + top), pixel, "source pixel {x},{y}");
        }
        let row_delta = |y| {
            let total: u64 = (0..width).map(|x| {
                let a = result.get_pixel(x, y);
                let b = result.get_pixel(x, y - 1);
                (0..3).map(|i| u64::from(a[i].abs_diff(b[i]))).sum::<u64>()
            }).sum();
            total as f64 / (3.0 * f64::from(width))
        };
        eprintln!("sky preserved={} seam_delta={} above={} below={}", width * height, row_delta(top), row_delta(top-1), row_delta(top+1));
        if let Some(path) = std::env::var_os("ART_TEST_SKY_RESULT") {
            let mut out = std::fs::File::create_new(path).unwrap();
            result.write_to(&mut out, image::ImageFormat::Png).unwrap();
        }
    }

    /// Replay a single local structured prompt in a temporary library. References
    /// are supplied as pixels rather than looking up ids in a user's library.
    #[tokio::test]
    #[ignore = "requires ART_TEST_REPLAY, a local SDCPP runtime, installed weights and an idle GPU"]
    async fn live_ideogram_replay_keeps_json_seed_dimensions_and_reference() {
        let dir = std::path::PathBuf::from(std::env::var_os("ART_TEST_REPLAY").unwrap());
        let base = std::path::PathBuf::from(std::env::var_os("ART_TEST_INPAINT_ROOT").unwrap());
        assert!(std::env::var_os("ART_STUDIO_MODELS_ROOT").is_some());
        let root = tempfile::tempdir().unwrap();
        std::fs::copy(base.join("engines.json"), root.path().join("engines.json")).unwrap();
        let mut deps = deps(root.path());
        deps.engines = Arc::new(Engines::new(root.path()).with_fixture_weights(&base));
        // Catalogue recipes with a minimum runtime version are only visible
        // when the local engine's installation receipt is present.
        for entry in std::fs::read_dir(base.join("models/engine")).unwrap() {
            let entry = entry.unwrap();
            let receipt = entry.path().join("_engine.zip.json");
            if receipt.is_file() {
                let target = root.path().join("models/engine").join(entry.file_name());
                std::fs::create_dir_all(&target).unwrap();
                std::fs::copy(receipt, target.join("_engine.zip.json")).unwrap();
            }
        }
        crate::families::open(&base);
        let mut raw: Value = serde_json::from_slice(&std::fs::read(dir.join("recipe.json")).unwrap()).unwrap();
        assert!(matches!(raw["model"].as_str(), Some("ideogram4" | "ideogram4-6")));
        let prompt: Value = serde_json::from_str(raw["prompt"].as_str().unwrap()).unwrap();
        assert!(prompt.is_object());
        if let Some(refs) = raw.get_mut("references").and_then(Value::as_array_mut) {
            for (index, slot) in refs.iter_mut().enumerate() {
                let bytes = std::fs::read(dir.join(format!("ref{index}.png"))).unwrap();
                let upload = deps.library.add_input(&bytes).unwrap();
                slot.as_object_mut().unwrap().remove("work");
                slot["input"] = json!(upload.id);
            }
        }
        let task = submit(&deps, recipe(raw.clone())).await.unwrap();
        assert_eq!(task.units.len(), 1);
        let done = deps.jobs.wait(&task.units[0].job_id, 240).await.unwrap();
        let work = done["result"]["work"].as_str().unwrap_or_else(|| panic!("replay failed: {}", done["error"]));
        let result = deps.library.get(work).unwrap().work;
        assert_eq!(result.origin.seed, raw["seed"].as_u64().unwrap());
        assert_eq!(result.recipe["prompt"], raw["prompt"]);
        for key in ["model", "steps", "guidance", "sampler", "scheduler", "references"] {
            assert_eq!(result.recipe[key], raw[key], "recipe field {key}");
        }
        let output = crate::library::open_picture(deps.library.image(work).unwrap()).unwrap().into_rgb8();
        assert_eq!(json!(output.dimensions()), json!([raw["width"], raw["height"]]));
        eprintln!("model={} seed={} size={:?} references={} engine={}", raw["model"], result.origin.seed,
            output.dimensions(), raw["references"].as_array().map_or(0, Vec::len), result.origin.engine_version);
        let mut out = std::fs::File::create_new(dir.join("result.png")).unwrap();
        output.write_to(&mut out, image::ImageFormat::Png).unwrap();
    }

    #[tokio::test]
    async fn canvas_extend_replays_the_uploaded_rgba_at_the_expanded_anchor() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let made = submit(&deps, recipe(json!({
            "model": "mock", "prompt": "kite", "width": 96, "height": 64, "steps": 2,
        }))).await.unwrap();
        let parent = finished(&deps, &made).await[0]["result"]["work"].as_str().unwrap().to_owned();
        let original = deps.library.image(&parent).unwrap();
        let original_bytes = std::fs::read(&original).unwrap();
        let canvas = image::RgbaImage::from_fn(96, 64, |x, y| {
            image::Rgba([x as u8, y as u8, 190, [0, 85, 255][((x + y) % 3) as usize]])
        });
        let mut png = std::io::Cursor::new(Vec::new());
        image::write_buffer_with_format(
            &mut png, canvas.as_raw(), 96, 64, image::ColorType::Rgba8, image::ImageFormat::Png,
        ).unwrap();
        let upload = deps.library.add_input(png.get_ref()).unwrap();
        let asked = json!({
            "model": "mock", "prompt": "more sky", "operation": "extend", "steps": 2, "seed": 7,
            "width": 128, "height": 80, "extend": { "left": 32, "top": 16 },
            "source": { "input": upload.id, "of": parent, "preserve_alpha": true },
        });
        let mut legacy = asked.clone();
        legacy["source"].as_object_mut().unwrap().remove("preserve_alpha");
        legacy.as_object_mut().unwrap().remove("width");
        legacy.as_object_mut().unwrap().remove("height");
        let legacy = submit(&deps, recipe(legacy)).await.unwrap();
        let baseline = finished(&deps, &legacy).await;
        let baseline = baseline[0]["result"]["work"].as_str().unwrap();
        let baseline = crate::library::open_picture(deps.library.image(baseline).unwrap()).unwrap();
        assert_eq!(baseline.color(), image::ColorType::Rgb8);
        let baseline = baseline.into_rgb8();

        let first = submit(&deps, recipe(asked.clone())).await.unwrap();
        let repeated = repeat_task(&deps, &first.id).await.unwrap();
        for task in [&first, &repeated] {
            let completion = finished(&deps, task).await;
            let work = completion[0]["result"]["work"].as_str().expect("extend saved a work");
            assert_ne!(work, parent);
            let kept = deps.library.get(work).unwrap().work;
            assert_eq!(kept.recipe["source"], asked["source"]);
            assert_eq!(kept.parent, Some(Parent { work: parent.clone(), relation: "extend".into() }));
            let rendered = crate::library::open_picture(deps.library.image(work).unwrap()).unwrap().into_rgba8();
            assert_eq!(rendered.dimensions(), (128, 80));
            for (x, y, pixel) in canvas.enumerate_pixels() {
                assert_eq!(rendered.get_pixel(x + 32, y + 16), pixel, "source pixel at {x},{y}");
            }
            for (x, y, pixel) in rendered.enumerate_pixels() {
                if x < 32 || y < 16 {
                    assert_eq!(&pixel.0[..3], &baseline.get_pixel(x, y).0, "margin pixel at {x},{y}");
                    assert_eq!(pixel[3], 255);
                }
            }
        }
        assert_eq!(std::fs::read(original).unwrap(), original_bytes);

        let mut invalid = asked.clone();
        invalid["source"]["input"] = json!("0".repeat(32));
        assert_eq!(submit(&deps, recipe(invalid)).await.unwrap_err().code(), "work_not_found");
        for (key, value) in [
            ("width", json!(127)),
            ("height", Value::Null),
            ("extend", json!({ "left": u32::MAX })),
            ("extend", json!({})),
            ("source", json!({ "work": parent, "preserve_alpha": true })),
            ("operation", json!("fill")),
        ] {
            let mut invalid = asked.clone();
            invalid[key] = value;
            assert_eq!(submit(&deps, recipe(invalid)).await.unwrap_err().code(), "bad_request", "{key}");
        }
        let mut crop = asked.clone();
        crop["extend"]["left"] = json!(-1);
        assert!(serde_json::from_value::<Recipe>(crop).is_err());
        let input_path = deps.library.input(&upload.id).unwrap();
        let bytes = png.into_inner();
        std::fs::write(input_path, &bytes[..bytes.len() / 2]).unwrap();
        assert!(submit(&deps, recipe(asked)).await.is_err());
    }

    #[tokio::test]
    async fn a_mask_handed_as_an_input_redraws_only_what_it_covers() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let made = submit(&deps, recipe(json!({ "model": "mock", "prompt": "kite", "width": 64, "height": 64, "steps": 2 }))).await.unwrap();
        let source = finished(&deps, &made).await[0]["result"]["work"].as_str().unwrap().to_string();
        let mut mask = image::GrayImage::new(64, 64);
        for y in 0..32 {
            for x in 0..32 {
                mask.put_pixel(x, y, image::Luma([255]));
            }
        }
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageLuma8(mask).write_to(&mut png, image::ImageFormat::Png).unwrap();
        let input = deps.library.add_input(png.get_ref()).unwrap();

        let filled = submit(&deps, recipe(json!({ "model": "mock", "prompt": "a bird", "operation": "fill", "steps": 2, "source": { "work": source }, "mask": { "input": input.id } }))).await.unwrap();
        let result = finished(&deps, &filled).await[0]["result"]["work"].as_str().unwrap().to_string();
        let (before, after) = (deps.library.pixels(&source).unwrap(), deps.library.pixels(&result).unwrap());
        assert_eq!(after.pixel(50, 50), before.pixel(50, 50));
        assert_eq!(after.pixel(40, 10), before.pixel(40, 10));
        assert!((0..32).any(|at| after.pixel(at, at) != before.pixel(at, at)), "the masked corner was redrawn");

        let both = submit(&deps, recipe(json!({ "model": "mock", "operation": "fill", "source": { "work": source, "input": input.id }, "mask": { "input": input.id } }))).await.unwrap_err();
        assert_eq!(both.code(), "bad_request");
        let unknown = submit(&deps, recipe(json!({ "model": "mock", "operation": "fill", "source": { "work": source }, "mask": { "input": "0".repeat(32) } }))).await.unwrap_err();
        assert_eq!(unknown.code(), "work_not_found");
    }

    #[tokio::test]
    async fn a_cancelled_unit_ends_as_cancelled_and_keeps_nothing() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let task = submit(&deps, recipe(json!({ "model": "mock", "prompt": "long", "width": 64, "height": 64, "steps": 4000 }))).await.unwrap();
        let job = &task.units[0].job_id;
        for _ in 0..200 {
            if deps.jobs.snapshot(job).await.unwrap()["status"] == "running" {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        deps.jobs.cancel(job).await.unwrap();
        let ended = deps.jobs.wait(job, 30).await.unwrap();
        assert_eq!(ended["status"], "cancelled");
        assert!(deps.library.list(&Query { limit: 9, ..Default::default() }).unwrap().works.is_empty());
    }

    async fn status_of_unit(deps: &Deps, task: &str, index: usize) -> String {
        let view = task_view(deps, task).await.unwrap();
        view["units"][index]["status"].as_str().unwrap().to_string()
    }

    async fn until_unit(deps: &Deps, task: &str, index: usize, status: &str) {
        for _ in 0..1000 {
            if status_of_unit(deps, task, index).await == status {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("unit {index} of {task} did not reach {status}: {}", task_view(deps, task).await.unwrap());
    }

    async fn works_of(deps: &Deps, task: &str) -> Vec<String> {
        let mut ids: Vec<String> = deps.library.list(&Query { limit: 99, task: Some(task.to_string()), ..Default::default() }).unwrap().works.into_iter().map(|work| work.id).collect();
        ids.sort();
        ids
    }

    #[tokio::test]
    async fn stopping_a_batch_after_the_current_picture_keeps_what_was_made_and_cancels_the_rest() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let task = submit(&deps, recipe(json!({ "model": "mock", "prompt": "four", "width": 64, "height": 64, "steps": 100, "seed": 1, "count": 4 }))).await.unwrap();
        until_unit(&deps, &task.id, 0, "running").await;
        let stopped = stop_task(&deps, &task.id, false).await.unwrap();
        let cancelled = stopped["stopped"]["waiting_cancelled"].as_u64().unwrap();
        if cancelled == 0 {
            // the machine stalled so long that the last picture was already in hand: nothing was left to cancel
            until_unit(&deps, &task.id, 3, "done").await;
            return;
        }
        assert!(cancelled <= 3, "{stopped}");
        // the picture in hand may be any of the first ones by the time the stop lands: what is fixed is that the
        // pictures made are a prefix, the rest is cancelled and nothing is lost
        let done = 4 - cancelled as usize;
        until_unit(&deps, &task.id, done - 1, "done").await;
        let view = task_view(&deps, &task.id).await.unwrap();
        assert_eq!((view["status"].as_str(), view["partial"].as_bool()), (Some("cancelled"), Some(true)));
        assert_eq!((view["counts"]["done"].as_u64(), view["counts"]["cancelled"].as_u64()), (Some(done as u64), Some(cancelled)));
        for index in 0..4 {
            assert_eq!(view["units"][index]["status"], if index < done { "done" } else { "cancelled" }, "{view}");
        }
        assert_eq!(works_of(&deps, &task.id).await.len(), done);
        assert_eq!(retry_task(&deps, &task.id).await.unwrap_err().code(), "nothing_to_do");
        assert_eq!(stop_task(&deps, &task.id, false).await.unwrap_err().code(), "nothing_to_do");
    }

    #[tokio::test]
    async fn stopping_a_batch_now_ends_the_picture_in_hand_within_a_step_and_shows_cancelling_first() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let task = submit(&deps, recipe(json!({ "model": "mock", "prompt": "long", "width": 64, "height": 64, "steps": 4000, "count": 4 }))).await.unwrap();
        until_unit(&deps, &task.id, 0, "running").await;
        let mut events = deps.jobs.subscribe(&task.units[0].job_id).await.unwrap().rx;
        use tokio::sync::broadcast::error::{RecvError, TryRecvError};
        let mut reached = loop {
            let event = match tokio::time::timeout(std::time::Duration::from_secs(20), events.recv()).await.unwrap() {
                Ok(event) => event,
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => panic!("job closed before sampling"),
            };
            let step = event["step"].as_u64().unwrap_or(0);
            if event["type"] == "progress" && event["stage"] == "sampling" && step >= 1 {
                break step;
            }
        };
        let stopped = stop_task(&deps, &task.id, true).await.unwrap();
        assert_eq!(stopped["stopped"]["running_stopping"].as_array().unwrap().len(), 1);
        assert_eq!(stopped["units"][0]["cancelling"], true);
        // the flag was set when stop_task returned: the steps already queued in the channel were made before or
        // while the stop was told, and what comes after them is what the engine did after the stop
        // Lagged moves the cursor to the oldest retained event, not beyond the backlog.
        let mut cancelled = loop {
            match events.try_recv() {
                Ok(event) if event["type"] == "progress" => reached = reached.max(event["step"].as_u64().unwrap_or(0)),
                Ok(event) if event["type"] == "cancelled" => break true,
                Ok(event) => panic!("unexpected event while draining: {event}"),
                Err(TryRecvError::Lagged(_)) => continue,
                Err(TryRecvError::Empty) => break false,
                Err(TryRecvError::Closed) => panic!("job closed without cancellation"),
            }
        };
        assert!(reached >= 1);
        let mut last = reached;
        while !cancelled {
            let event = tokio::time::timeout(std::time::Duration::from_secs(20), events.recv()).await.unwrap().unwrap();
            match event["type"].as_str().unwrap() {
                "progress" => last = last.max(event["step"].as_u64().unwrap_or(0)),
                "cancelled" => cancelled = true,
                other => panic!("unexpected event {other}: {event}"),
            }
        }
        assert!(last - reached <= 1, "the picture went on from step {reached} to step {last} after the stop");
        until_unit(&deps, &task.id, 0, "cancelled").await;
        let view = task_view(&deps, &task.id).await.unwrap();
        assert_eq!(view["counts"]["cancelled"], 4);
        assert!(works_of(&deps, &task.id).await.is_empty());
    }

    #[tokio::test]
    async fn a_batch_cut_by_a_restart_comes_back_interrupted_and_continues_without_making_the_finished_again() {
        let root = tempfile::tempdir().unwrap();
        let before = deps(root.path());
        before.jobs.set_paused(true).await;
        let task = submit(&before, recipe(json!({ "model": "mock", "prompt": "batch", "width": 64, "height": 64, "steps": 5, "seed": 10, "count": 4 }))).await.unwrap();
        // the last two pictures never run in this process: the state on disk is that of a process cut after two
        before.jobs.remove_waiting(&crate::jobs::Target::Jobs(vec![task.units[2].job_id.clone(), task.units[3].job_id.clone()])).await.unwrap();
        before.jobs.set_paused(false).await;
        until_unit(&before, &task.id, 1, "done").await;
        let finished = works_of(&before, &task.id).await;
        assert_eq!(finished.len(), 2);
        let first_pictures = (before.library.pixels(&finished[0]).unwrap(), before.library.pixels(&finished[1]).unwrap());

        let after = deps(root.path());
        let view = task_view(&after, &task.id).await.unwrap();
        assert_eq!((view["status"].as_str(), view["counts"]["done"].as_u64(), view["counts"]["interrupted"].as_u64()), (Some("interrupted"), Some(2), Some(2)));
        assert_eq!(view["units"][2]["seed"], 12);
        assert_ne!(view["units"][2]["error"], jobs::ENGINE_PROCESS_EXITED);
        assert!(view["units"][2]["error_text"].is_null());
        let resumed = resume_task(&after, &task.id).await.unwrap();
        assert_eq!(resumed["units"][0]["status"], "done");
        until_unit(&after, &task.id, 3, "done").await;
        until_unit(&after, &task.id, 2, "done").await;
        let all = works_of(&after, &task.id).await;
        assert_eq!(all.len(), 4);
        assert!(finished.iter().all(|id| all.contains(id)));
        assert_eq!(after.library.pixels(&finished[0]).unwrap(), first_pictures.0);
        assert_eq!(after.library.pixels(&finished[1]).unwrap(), first_pictures.1);
        let mut seeds: Vec<u64> = all.iter().map(|id| after.library.get(id).unwrap().work.origin.seed).collect();
        seeds.sort();
        assert_eq!(seeds, [10, 11, 12, 13]);
        let record = crate::jobs::store::read(&after.tasks.unit_dir(&task.id, 2)).unwrap().unwrap();
        assert_eq!((record.state.as_str(), record.resumes), ("done", 1));
        assert_eq!(resume_task(&after, &task.id).await.unwrap_err().code(), "nothing_to_do");
        let file = root.path().join("data").join("tasks").join(&task.id).join("batch.json");
        for _ in 0..1000 {
            let batch: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
            if batch["units"].as_array().unwrap().iter().all(|unit| unit["state"] == "done") {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("batch.json does not say every unit is done: {}", std::fs::read_to_string(&file).unwrap());
    }

    #[tokio::test]
    async fn the_interrupted_pictures_of_a_restart_can_be_given_up() {
        let root = tempfile::tempdir().unwrap();
        let before = deps(root.path());
        before.jobs.set_paused(true).await;
        let task = submit(&before, recipe(json!({ "model": "mock", "prompt": "three", "width": 64, "height": 64, "steps": 5, "seed": 20, "count": 3 }))).await.unwrap();
        before.jobs.remove_waiting(&crate::jobs::Target::Jobs(vec![task.units[1].job_id.clone(), task.units[2].job_id.clone()])).await.unwrap();
        before.jobs.set_paused(false).await;
        until_unit(&before, &task.id, 0, "done").await;

        let after = deps(root.path());
        assert_eq!(task_view(&after, &task.id).await.unwrap()["counts"]["interrupted"], 2);
        let given_up = discard_task(&after, &task.id).await.unwrap();
        assert_eq!((given_up["status"].as_str(), given_up["counts"]["cancelled"].as_u64(), given_up["counts"]["done"].as_u64()), (Some("cancelled"), Some(2), Some(1)));
        assert_eq!(crate::jobs::store::read(&after.tasks.unit_dir(&task.id, 1)).unwrap().unwrap().state, "cancelled");
        assert_eq!(discard_task(&after, &task.id).await.unwrap_err().code(), "nothing_to_do");
        assert_eq!(resume_task(&after, &task.id).await.unwrap_err().code(), "nothing_to_do");
        assert_eq!(works_of(&after, &task.id).await.len(), 1);
    }

    #[tokio::test]
    async fn the_pictures_of_a_project_continued_after_a_restart_stay_the_projects() {
        let root = tempfile::tempdir().unwrap();
        let before = deps(root.path());
        before.jobs.set_paused(true).await;
        let task = submit_in(&before, recipe(json!({ "model": "mock", "prompt": "kept", "width": 64, "height": 64, "steps": 3, "seed": 90, "count": 2 })), Some("p1".into()), false).await.unwrap();
        before.jobs.remove_waiting(&crate::jobs::Target::Jobs(task.units.iter().map(|unit| unit.job_id.clone()).collect())).await.unwrap();
        before.jobs.set_paused(false).await;

        let after = deps(root.path());
        resume_task(&after, &task.id).await.unwrap();
        for index in 0..2 {
            until_unit(&after, &task.id, index, "done").await;
        }
        let works = works_of(&after, &task.id).await;
        assert_eq!(works.len(), 2);
        for work in works {
            let kept = after.library.get(&work).unwrap();
            assert_eq!(kept.work.project.as_deref(), Some("p1"), "a continued picture loses its project");
        }
    }

    #[tokio::test]
    async fn pictures_continued_after_a_restart_keep_the_text_of_their_seed_and_their_purpose() {
        let asked = || recipe(json!({ "model": "mock", "prompt": "a {red|green|blue|white|black|grey} kite # note", "width": 64, "height": 64, "steps": 3, "seed": 10, "count": 4 }));
        let straight = tempfile::tempdir().unwrap();
        let once = deps(straight.path());
        let made = submit(&once, asked()).await.unwrap();
        let mut expected: Vec<(u64, String)> = made_works(&once, &made).await.into_iter().map(|work| (work.origin.seed, work.prompt)).collect();
        expected.sort();

        let root = tempfile::tempdir().unwrap();
        let before = deps(root.path());
        before.jobs.set_paused(true).await;
        let task = submit_for(&before, asked(), Some(STYLE_PREVIEW)).await.unwrap();
        before.jobs.remove_waiting(&crate::jobs::Target::Jobs(task.units.iter().map(|unit| unit.job_id.clone()).collect())).await.unwrap();
        before.jobs.set_paused(false).await;

        let after = deps(root.path());
        resume_task(&after, &task.id).await.unwrap();
        for index in 0..4 {
            until_unit(&after, &task.id, index, "done").await;
        }
        let listed = after.library.list(&Query { limit: 9, task: Some(task.id.clone()), with_purposes: true, ..Default::default() }).unwrap().works;
        let kept: Vec<crate::library::Work> = listed.iter().map(|summary| after.library.get(&summary.id).unwrap().work).collect();
        assert!(kept.iter().all(|work| work.purpose.as_deref() == Some(STYLE_PREVIEW)), "a continued preview loses its purpose");
        let mut continued: Vec<(u64, String)> = kept.into_iter().map(|work| (work.origin.seed, work.prompt)).collect();
        continued.sort();
        assert_eq!(continued, expected);
        assert!(continued.iter().all(|(_, prompt)| !prompt.contains('{') && !prompt.contains('#')), "{continued:?}");
    }

    #[tokio::test]
    async fn two_orders_that_overlap_queue_each_interrupted_picture_once() {
        let root = tempfile::tempdir().unwrap();
        let before = deps(root.path());
        before.jobs.set_paused(true).await;
        let task = submit(&before, recipe(json!({ "model": "mock", "prompt": "twice", "width": 64, "height": 64, "steps": 5, "seed": 60, "count": 4 }))).await.unwrap();
        before.jobs.remove_waiting(&crate::jobs::Target::Jobs(task.units.iter().map(|unit| unit.job_id.clone()).collect())).await.unwrap();
        before.jobs.set_paused(false).await;

        let after = deps(root.path());
        assert_eq!(task_view(&after, &task.id).await.unwrap()["counts"]["interrupted"], 4);
        let (first, second) = tokio::join!(resume_task(&after, &task.id), resume_task(&after, &task.id));
        let outcomes = [first.map(|_| ()).map_err(|error| error.code()), second.map(|_| ()).map_err(|error| error.code())];
        assert_eq!(outcomes.iter().filter(|outcome| outcome.is_ok()).count(), 1, "{outcomes:?}");
        assert!(outcomes.contains(&Err("nothing_to_do")), "{outcomes:?}");
        for index in 0..4 {
            until_unit(&after, &task.id, index, "done").await;
        }
        assert_eq!(works_of(&after, &task.id).await.len(), 4);
        for index in 0..4 {
            let record = crate::jobs::store::read(&after.tasks.unit_dir(&task.id, index)).unwrap().unwrap();
            assert_eq!((record.state.as_str(), record.resumes), ("done", 1));
        }

        let again = deps(root.path());
        let (kept, given_up) = tokio::join!(retry_task(&again, &task.id), discard_task(&again, &task.id));
        assert_eq!(kept.unwrap_err().code(), "nothing_to_do");
        assert_eq!(given_up.unwrap_err().code(), "nothing_to_do");
    }

    #[tokio::test]
    async fn the_waiting_tasks_are_saved_to_a_file_and_queued_again_from_it() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let file = root.path().join("queue.json");
        assert_eq!(save_queue(&deps, &file).await.unwrap_err().code(), "nothing_to_do");
        deps.jobs.set_paused(true).await;
        let one = submit(&deps, recipe(json!({ "model": "mock", "prompt": "one", "width": 64, "height": 64, "steps": 2, "seed": 70, "count": 2 }))).await.unwrap();
        let two = super::submit(&deps, recipe(json!({ "model": "mock", "prompt": "two", "width": 64, "height": 64, "steps": 2, "seed": 80 })), true).await.unwrap();
        let saved = save_queue(&deps, &file).await.unwrap();
        assert_eq!(saved["tasks"], 2);
        assert_eq!(save_queue(&deps, &file).await.unwrap_err().code(), "queue_file");

        let later = tempfile::tempdir().unwrap();
        let fresh = super::tests::deps(later.path());
        fresh.jobs.set_paused(true).await;
        let mut parent = crate::library::tests::new_work("source", 7);
        parent.image = Pixels::filled(64, 64, 3, 0);
        let source = json!({ "work": fresh.library.add(parent).unwrap().id, "strength": 0.5 });
        let mut historical: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let first = &mut historical["tasks"][0];
        assert_eq!(first["first"], true);
        first["recipe"]["guidance"] = json!(1.0);
        first["recipe"]["negative"] = json!("__ignored_missing__");
        let sourced = &mut historical["tasks"][1]["recipe"];
        sourced["operation"] = json!("refine");
        sourced["source"] = source.clone();
        sourced["guidance"] = json!(1.0);
        sourced["negative"] = json!("__ignored_missing__");
        let historical_file = root.path().join("historical-queue.json");
        std::fs::write(&historical_file, serde_json::to_vec(&historical).unwrap()).unwrap();

        let loaded = load_queue(&fresh, &historical_file).await.unwrap();
        assert_eq!(loaded["refused"].as_array().unwrap().len(), 0);
        let queued = loaded["queued"].as_array().unwrap();
        assert_eq!(queued.len(), 2);
        // the task made first runs first, so it is first in the file
        assert_eq!((queued[0]["units"][0]["seed"].as_u64(), queued[1]["units"][1]["seed"].as_u64()), (Some(80), Some(71)));
        assert_ne!(queued[0]["id"], json!(two.id));
        assert_ne!(queued[1]["id"], json!(one.id));
        assert_eq!(queued[0]["recipe"]["prompt"], "two");
        assert_eq!(queued[1]["recipe"]["source"], source);
        for task in queued {
            let id = task["id"].as_str().unwrap();
            let view = task_view(&fresh, id).await.unwrap();
            assert_eq!(view["status"], "queued", "{view}");
            assert!(view["recipe"]["negative"].is_null(), "{view}");
            assert!(works_of(&fresh, id).await.is_empty());
        }
        let exported_file = later.path().join("replayed-queue.json");
        save_queue(&fresh, &exported_file).await.unwrap();
        let exported: Value = serde_json::from_slice(&std::fs::read(exported_file).unwrap()).unwrap();
        let first = exported["tasks"].as_array().unwrap().iter().find(|entry| entry["recipe"]["prompt"] == "two").unwrap();
        assert_eq!(first["first"], true);

        std::fs::write(root.path().join("bad.json"), b"{\"format\":\"other\"}").unwrap();
        assert_eq!(load_queue(&fresh, &root.path().join("bad.json")).await.unwrap_err().code(), "queue_file");
        assert_eq!(load_queue(&fresh, &root.path().join("missing.json")).await.unwrap_err().code(), "queue_file");
    }

    #[tokio::test]
    async fn queue_file_round_trips_recorded_upscale() {
        use crate::upscale::{enqueue, RequestKind};

        let root = tempfile::tempdir().unwrap();
        let before = deps(root.path());
        let image_recipe = || recipe(json!({
            "model": "mock", "prompt": "kite", "width": 64, "height": 64, "steps": 1, "seed": 70,
        }));
        let source_task = submit(&before, image_recipe()).await.unwrap();
        let source = made_works(&before, &source_task).await.remove(0).id;

        before.jobs.set_paused(true).await;
        let normal = submit_in(&before, image_recipe(), Some("p1".into()), false).await.unwrap();
        let upscale_id = uuid::Uuid::new_v4().simple().to_string();
        let asked = serde_json::from_value(json!({
            "source_work": source, "pid": "p1", "mode": "huge",
            "scale": { "kind": "factor", "factor": 2 },
            "tile": 64, "overlap": 16,
            "options": { "model": "mock", "strength": 0.5, "steps": 1, "seed": 91, "prompt": "stone" },
        })).unwrap();
        let upscale_job = enqueue(before.clone(), RequestKind::Enlarge(asked), Some((upscale_id.clone(), true))).await
            .unwrap_or_else(|error| panic!("{}", error.detail));
        let file = root.path().join("queue.json");
        assert_eq!(save_queue(&before, &file).await.unwrap()["tasks"], 2);
        let saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let request = &saved["tasks"][0]["recipe"]["request"];
        assert_eq!(saved["tasks"][0]["recipe"]["kind"], "image_upscale");
        assert_eq!(saved["tasks"][0], json!({ "recipe": saved["tasks"][0]["recipe"], "first": true }));
        assert_eq!(saved["tasks"][1], json!({ "recipe": normal.recipe, "first": false }));
        assert!(request.get("pid").is_none());

        before.jobs.set_paused(false).await;
        let baseline = before.jobs.wait(&upscale_job, 30).await.unwrap();
        assert_eq!(baseline["status"], "done", "{baseline}");
        let baseline = before.library.get(baseline["result"]["work"].as_str().unwrap()).unwrap().work;
        assert_eq!(baseline.project.as_deref(), Some("p1"));
        made_works(&before, &normal).await;

        let fresh = deps(root.path());
        fresh.jobs.set_paused(true).await;
        let malformed = root.path().join("malformed.json");
        let mut invalid = saved.clone();
        invalid["tasks"][1]["first"] = json!("false");
        std::fs::write(&malformed, serde_json::to_vec(&invalid).unwrap()).unwrap();
        assert_eq!(load_queue(&fresh, &malformed).await.unwrap_err().code(), "queue_file");
        assert!(fresh.jobs.list(None).await.is_empty());

        let waiting = submit(&fresh, image_recipe()).await.unwrap();
        let loaded = load_queue(&fresh, &file).await.unwrap();
        assert_eq!(loaded["refused"], json!([]));
        let [upscale, image] = loaded["queued"].as_array().unwrap().as_slice() else {
            panic!("expected two imported tasks: {loaded}");
        };
        assert_ne!(upscale["id"], upscale_id);
        assert_ne!(image["id"], normal.id);
        assert_eq!(upscale["units"].as_array().unwrap().len(), 1);
        assert_eq!(image["units"].as_array().unwrap().len(), 1);
        let job = |task: &Value| task["units"][0]["job_id"].as_str().unwrap().to_owned();
        assert_ne!(job(upscale), upscale_job);
        assert_ne!(job(image), normal.units[0].job_id);
        assert_eq!(upscale["units"][0]["position"], 0);
        assert_eq!(fresh.jobs.snapshot(&waiting.units[0].job_id).await.unwrap()["position"], 1);
        assert_eq!(fresh.jobs.snapshot(&job(image)).await.unwrap()["position"], 2);
        assert_eq!(upscale["units"][0]["seed"], 91);
        for key in ["mode", "tile", "overlap", "options", "scale", "source_work"] {
            assert_eq!(upscale["recipe"][key], request[key], "{key}");
        }
        assert_eq!(upscale["recipe"]["tile"], 64);
        assert_eq!(upscale["recipe"]["overlap"], 16);
        assert_eq!(upscale["recipe"]["options"]["model"], "mock");
        assert_eq!(upscale["recipe"]["options"]["seed"], 91);

        let partial = root.path().join("missing-source.json");
        let mut missing_source = saved.clone();
        missing_source["tasks"][0]["recipe"]["request"]["source_work"] = json!("0".repeat(32));
        std::fs::write(&partial, serde_json::to_vec(&missing_source).unwrap()).unwrap();
        let loaded = load_queue(&fresh, &partial).await.unwrap();
        assert_eq!(loaded["refused"].as_array().unwrap().len(), 1);
        assert_eq!(loaded["refused"][0]["index"], 0);
        assert_eq!(loaded["refused"][0]["code"], "work_not_found");
        assert!(!loaded["refused"][0]["detail"].as_str().unwrap().is_empty());
        assert_eq!(loaded["queued"].as_array().unwrap().len(), 1);
        assert_eq!(loaded["queued"][0]["recipe"], saved["tasks"][1]["recipe"]);
        assert_eq!(fresh.jobs.list(None).await.len(), 4);

        fresh.jobs.set_paused(false).await;
        let ended = fresh.jobs.wait(&job(upscale), 30).await.unwrap();
        assert_eq!(ended["status"], "done", "{ended}");
        let replayed = fresh.library.get(ended["result"]["work"].as_str().unwrap()).unwrap().work;
        assert_ne!(replayed.id, baseline.id);
        assert_eq!(replayed.origin.seed, 91);
        assert_eq!(replayed.origin.model, "mock");
        assert_eq!(replayed.parent, Some(Parent { work: source, relation: "upscale".into() }));
        assert!(replayed.project.is_none());
        let pixels = |id| crate::library::open_picture(fresh.library.image(id).unwrap()).unwrap().into_rgba8();
        assert_eq!(pixels(replayed.id.as_str()), pixels(baseline.id.as_str()));
        for task in [image, &loaded["queued"][0]] {
            let ended = fresh.jobs.wait(&job(task), 30).await.unwrap();
            assert_eq!(ended["status"], "done", "{ended}");
            let work = fresh.library.get(ended["result"]["work"].as_str().unwrap()).unwrap().work;
            assert!(work.project.is_none());
        }
    }

    #[tokio::test]
    async fn a_picture_saved_before_its_record_said_so_is_done_after_a_restart() {
        let root = tempfile::tempdir().unwrap();
        let before = deps(root.path());
        let task = submit(&before, recipe(json!({ "model": "mock", "prompt": "saved", "width": 64, "height": 64, "steps": 3, "seed": 30, "count": 2 }))).await.unwrap();
        until_unit(&before, &task.id, 1, "done").await;
        let works = works_of(&before, &task.id).await;
        for index in [0, 1] {
            crate::jobs::store::update(&before.tasks.unit_dir(&task.id, index), |record| {
                record.state = crate::jobs::store::STATE_RUNNING.into();
                record.result = None;
            })
            .unwrap();
        }
        let after = deps(root.path());
        let view = task_view(&after, &task.id).await.unwrap();
        assert_eq!((view["status"].as_str(), view["counts"]["done"].as_u64()), (Some("done"), Some(2)));
        let mut kept: Vec<String> = view["units"].as_array().unwrap().iter().map(|unit| unit["work"].as_str().unwrap().to_string()).collect();
        kept.sort();
        assert_eq!(kept, works);
        assert_eq!(resume_task(&after, &task.id).await.unwrap_err().code(), "nothing_to_do");
        assert_eq!(works_of(&after, &task.id).await, works);
    }

    #[tokio::test]
    async fn a_preview_picture_saved_before_its_record_said_so_is_done_after_a_restart() {
        let root = tempfile::tempdir().unwrap();
        let before = deps(root.path());
        let task = submit_for(&before, recipe(json!({ "model": "mock", "prompt": "saved", "width": 64, "height": 64, "steps": 3, "seed": 30 })), Some(STYLE_PREVIEW)).await.unwrap();
        until_unit(&before, &task.id, 0, "done").await;
        crate::jobs::store::update(&before.tasks.unit_dir(&task.id, 0), |record| {
            record.state = crate::jobs::store::STATE_RUNNING.into();
            record.result = None;
        })
        .unwrap();
        let after = deps(root.path());
        let view = task_view(&after, &task.id).await.unwrap();
        assert_eq!((view["status"].as_str(), view["counts"]["done"].as_u64()), (Some("done"), Some(1)));
        assert_eq!(resume_task(&after, &task.id).await.unwrap_err().code(), "nothing_to_do");
        let listed = after.library.list(&Query { limit: 9, task: Some(task.id.clone()), with_purposes: true, ..Default::default() }).unwrap().works;
        assert_eq!(listed.len(), 1, "a preview picture is made twice");
    }

    #[tokio::test]
    async fn a_restart_that_cannot_read_the_library_keeps_the_pictures_interrupted_and_refuses_to_continue_them() {
        let root = tempfile::tempdir().unwrap();
        let before = deps(root.path());
        let task = submit(&before, recipe(json!({ "model": "mock", "prompt": "saved", "width": 64, "height": 64, "steps": 3, "seed": 40, "count": 2 }))).await.unwrap();
        until_unit(&before, &task.id, 1, "done").await;
        let works = works_of(&before, &task.id).await;
        for index in [0, 1] {
            crate::jobs::store::update(&before.tasks.unit_dir(&task.id, index), |record| {
                record.state = crate::jobs::store::STATE_RUNNING.into();
                record.result = None;
            })
            .unwrap();
        }
        let unreadable = root.path().join("unreadable");
        std::fs::create_dir_all(unreadable.join("library.db")).unwrap();
        let library = Arc::new(Library::new(unreadable));
        let jobs = JobQueue::new();
        let (tasks, _) = Tasks::open(&root.path().join("data"), &library);
        tasks.attach(&jobs);
        let blind = Deps { jobs, engines: Arc::new(Engines::bare()), library, assets: Arc::new(Assets::new(root.path())), previews: Previews::default(), tasks, prompts: Arc::new(Prompts::new(root.path().join("data"))) };
        assert_eq!(task_view(&blind, &task.id).await.unwrap()["counts"]["interrupted"], 2);
        assert_eq!(resume_task(&blind, &task.id).await.unwrap_err().code(), "library_index");
        assert!(blind.jobs.list(None).await.is_empty());

        let seeing = Deps { library: before.library.clone(), ..blind.clone() };
        assert_eq!(resume_task(&seeing, &task.id).await.unwrap_err().code(), "nothing_to_do");
        let view = task_view(&seeing, &task.id).await.unwrap();
        assert_eq!((view["status"].as_str(), view["counts"]["done"].as_u64()), (Some("done"), Some(2)));
        assert!(seeing.jobs.list(None).await.is_empty());
        assert_eq!(works_of(&seeing, &task.id).await, works);
    }

    #[tokio::test]
    async fn a_task_that_could_not_be_recorded_leaves_nothing_to_come_back_after_a_restart() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let library = Library::new(data.clone());
        let (tasks, _) = Tasks::open(&data, &library);
        std::fs::create_dir_all(data.join("tasks").join("t1")).unwrap();
        std::fs::write(data.join("tasks").join("t1").join("0"), b"in the way").unwrap();
        assert!(tasks.create(tasks::new_batch("t1", recipe(json!({ "model": "mock" })), None, false, 5, 2)).is_err());
        assert!(tasks.get("t1").is_none());
        assert!(!data.join("tasks").join("t1").exists());
        let (again, interrupted) = Tasks::open(&data, &library);
        assert_eq!(interrupted, 0);
        assert!(again.get("t1").is_none() && again.broken().is_empty());
    }

    #[tokio::test]
    async fn a_task_record_that_cannot_be_read_is_listed_as_broken_and_can_be_given_up() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("data").join("tasks").join("bad1");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("batch.json"), b"{ not json").unwrap();
        let deps = deps(root.path());
        let listed = list_tasks(&deps).await;
        let entry = listed["tasks"].as_array().unwrap().iter().find(|task| task["id"] == "bad1").expect("the broken task is listed");
        assert_eq!((entry["status"].as_str(), entry["code"].as_str()), (Some("broken"), Some("task_record_broken")));
        assert!(entry["error_text"].as_str().is_some_and(|text| text.contains("batch.json")), "{entry}");
        assert_eq!(task_view(&deps, "bad1").await.unwrap()["status"], "broken");
        assert_eq!(resume_task(&deps, "bad1").await.unwrap_err().code(), "task_record_broken");
        assert_eq!(retry_task(&deps, "bad1").await.unwrap_err().code(), "task_record_broken");
        assert_eq!(stop_task(&deps, "bad1", false).await.unwrap_err().code(), "task_record_broken");
        discard_task(&deps, "bad1").await.unwrap();
        assert!(!folder.exists());
        assert!(list_tasks(&deps).await["tasks"].as_array().unwrap().is_empty());
        assert_eq!(discard_task(&deps, "bad1").await.unwrap_err().code(), "not_found");
    }

    #[tokio::test]
    async fn the_file_of_the_queue_follows_the_order_the_queue_runs_and_leaves_out_what_is_in_hand() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let file = root.path().join("queue.json");
        let one = submit(&deps, recipe(json!({ "model": "mock", "prompt": "alone", "width": 64, "height": 64, "steps": 4000, "seed": 1 }))).await.unwrap();
        until_unit(&deps, &one.id, 0, "running").await;
        assert_eq!(save_queue(&deps, &file).await.unwrap_err().code(), "nothing_to_do");
        assert!(!file.exists());

        deps.jobs.stop(&crate::jobs::Target::All, true).await.unwrap();
        until_unit(&deps, &one.id, 0, "cancelled").await;

        let a = submit(&deps, recipe(json!({ "model": "mock", "prompt": "after", "width": 64, "height": 64, "steps": 4000, "seed": 10, "count": 3 }))).await.unwrap();
        until_unit(&deps, &a.id, 0, "running").await;
        assert_eq!(status_of_unit(&deps, &a.id, 1).await, "queued");
        let b = submit(&deps, recipe(json!({ "model": "mock", "prompt": "behind", "width": 64, "height": 64, "steps": 4000, "seed": 20 }))).await.unwrap();
        assert_eq!(save_queue(&deps, &file).await.unwrap()["tasks"], 2);
        let saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let prompts: Vec<&str> = saved["tasks"].as_array().unwrap().iter().map(|task| task["recipe"]["prompt"].as_str().unwrap()).collect();
        assert_eq!(prompts, ["after", "behind"]);

        deps.jobs.stop(&crate::jobs::Target::All, true).await.unwrap();
        until_unit(&deps, &a.id, 0, "cancelled").await;
        assert_eq!((task_view(&deps, &a.id).await.unwrap()["status"].as_str(), task_view(&deps, &b.id).await.unwrap()["status"].as_str()), (Some("cancelled"), Some("cancelled")));
    }

    #[tokio::test]
    async fn a_variation_of_a_picture_of_a_running_batch_goes_ahead_of_the_batchs_waiting_pictures() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let batch = submit(&deps, recipe(json!({ "model": "mock", "prompt": "batch", "width": 64, "height": 64, "steps": 200, "seed": 50, "count": 4 }))).await.unwrap();
        until_unit(&deps, &batch.id, 0, "done").await;
        deps.jobs.set_paused(true).await;
        let source = task_view(&deps, &batch.id).await.unwrap()["units"][0]["work"].as_str().unwrap().to_string();
        let variation = submit(&deps, recipe(json!({ "model": "mock", "prompt": "variation", "operation": "refine", "steps": 2, "source": { "work": source } }))).await.unwrap();
        let place = |job: String| {
            let deps = deps.clone();
            async move { deps.jobs.snapshot(&job).await.unwrap()["position"].as_u64() }
        };
        let ours = place(variation.units[0].job_id.clone()).await.expect("the variation waits");
        for unit in &batch.units[2..] {
            let theirs = place(unit.job_id.clone()).await.expect("a later picture of the batch waits");
            assert!(ours < theirs, "the variation stands at {ours}, behind a picture of the batch at {theirs}");
        }
        deps.jobs.set_paused(false).await;
        until_unit(&deps, &variation.id, 0, "done").await;
        deps.jobs.stop(&crate::jobs::Target::All, true).await.ok();
    }

    #[tokio::test]
    async fn stored_cfg_one_repeat_uses_effective_recipe() {
        let root = tempfile::tempdir().unwrap();
        let before = deps(root.path());
        let mut parent = crate::library::tests::new_work("source", 7);
        parent.image = Pixels::filled(64, 64, 3, 0);
        let source = before.library.add(parent).unwrap().id;
        let stored = json!({
            "model": "mock", "operation": "refine", "source": { "work": source, "strength": 0.5 },
            "prompt": "a red kite", "template": "a {red|blue} kite", "negative": "__ignored_missing__",
            "guidance": 1, "seed": 41, "width": 64, "height": 64, "steps": 1,
        });
        let id = crate::platform::ids::new_id();
        before.tasks.create(tasks::new_batch(&id, recipe(stored.clone()), Some("p1".into()), true, 41, 1)).unwrap();
        drop(before);

        let after = deps(root.path());
        let refused = CreateError::Engine(EngineError::Unsupported { family: "mock".into(), feature: "negative_prompt_at_cfg_one".into() });
        assert_eq!(submit(&after, recipe(stored.clone())).await.unwrap_err(), refused);
        let patched = duplicate_task(&after, &id, &json!({ "prompt": "a blue kite" })).await.unwrap_err();
        assert!(matches!(patched, TaskError::Create(error) if error == refused));
        assert!(after.jobs.list(None).await.is_empty());

        let repeated = repeat_task(&after, &id).await.unwrap();
        assert_eq!(repeated.units[0].seed, 41);
        assert!(repeated.recipe.negative.is_none());
        let work = made_works(&after, &repeated).await.remove(0);
        assert_eq!(work.project.as_deref(), Some("p1"));
        assert_eq!(work.origin.seed, 41);
        assert_eq!(work.recipe["source"], stored["source"]);
        assert_eq!(work.recipe["prompt"], stored["prompt"]);
        assert_eq!(work.recipe["template"], stored["template"]);
        assert!(work.recipe["negative"].is_null());
        assert_eq!(task_view(&after, &id).await.unwrap()["recipe"]["negative"], stored["negative"]);
    }

    #[tokio::test]
    async fn repeating_a_task_makes_the_same_pictures_and_duplicating_changes_only_what_the_patch_names() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let task = submit(&deps, recipe(json!({ "model": "mock", "prompt": "kite", "width": 64, "height": 64, "steps": 3, "seed": 7, "count": 2 }))).await.unwrap();
        until_unit(&deps, &task.id, 1, "done").await;
        let again = repeat_task(&deps, &task.id).await.unwrap();
        assert_ne!(again.id, task.id);
        assert_eq!(again.units.iter().map(|unit| unit.seed).collect::<Vec<_>>(), [7, 8]);
        until_unit(&deps, &again.id, 1, "done").await;
        let (old, new) = (task_view(&deps, &task.id).await.unwrap(), task_view(&deps, &again.id).await.unwrap());
        for index in 0..2 {
            let (a, b) = (old["units"][index]["work"].as_str().unwrap(), new["units"][index]["work"].as_str().unwrap());
            assert_ne!(a, b);
            assert_eq!(deps.library.pixels(a).unwrap(), deps.library.pixels(b).unwrap());
        }

        let changed = duplicate_task(&deps, &task.id, &json!({ "prompt": "kite at dusk", "count": 1 })).await.unwrap();
        assert_eq!((changed.recipe.prompt.as_str(), changed.recipe.seed, changed.units.len()), ("kite at dusk", Some(7), 1));
        until_unit(&deps, &changed.id, 0, "done").await;
        let work = task_view(&deps, &changed.id).await.unwrap()["units"][0]["work"].as_str().unwrap().to_string();
        assert_ne!(deps.library.pixels(&work).unwrap(), deps.library.pixels(old["units"][0]["work"].as_str().unwrap()).unwrap());

        let fresh = duplicate_task(&deps, &task.id, &json!({ "seed": null, "count": 1 })).await.unwrap();
        assert_eq!(fresh.units.len(), 1);
        assert_eq!(duplicate_task(&deps, &task.id, &json!({ "unknown_field": 1 })).await.unwrap_err().code(), "bad_patch");
        assert_eq!(duplicate_task(&deps, &task.id, &json!(null)).await.unwrap_err().code(), "bad_patch");
        assert_eq!(repeat_task(&deps, "nothing").await.unwrap_err().code(), "not_found");
    }

    #[tokio::test]
    async fn textual_inversion_is_refused_equally_through_rest_and_mcp() {
        let root = tempfile::tempdir().unwrap();
        let mut state = crate::app::AppState::new(root.path());
        state.set_engines(Arc::new(Engines::bare()));
        let selected = "models/embedding/other/ink.safetensors";
        let file = root.path().join(selected);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, crate::assets::tests::tiny_safetensors(json!({}))).unwrap();
        assert_eq!(state.assets.scan().unwrap().pending, [selected]);
        let installed = state.assets.scan().unwrap().assets.into_iter().find(|asset| asset.file == selected).unwrap();
        let app = crate::build_router(state.clone());
        for (tool, path) in [("image_plan", "/tasks/plan"), ("image_create", "/tasks")] {
            let spec = crate::app::agent::tools().iter().find(|spec| spec.name == tool).unwrap();
            let schema = (spec.schema)();
            assert_eq!(schema["properties"]["embeddings"]["type"], "array");
            assert_eq!(schema["properties"]["embeddings"]["items"]["required"], json!(["asset", "token"]));
            for (embeddings, code) in [
                (json!([{ "asset": installed.id, "token": "<ink>" }]), "unsupported"),
                (Value::Null, "bad_recipe"),
                (json!({ "asset": installed.id, "token": "<ink>" }), "bad_recipe"),
                (json!([{ "asset": installed.id }]), "bad_recipe"),
            ] {
                let asked = json!({
                    "model": "mock", "prompt": "a kite in <ink>", "width": 64, "height": 64,
                    "steps": 2, "embeddings": embeddings,
                });
                let (status, rest) = post(&app, path, asked.clone()).await;
                assert_eq!(status, StatusCode::BAD_REQUEST, "{rest}");
                assert_eq!(rest["error"], code);
                if code == "unsupported" {
                    assert_eq!(rest["feature"], "embeddings");
                    assert_eq!(rest["model_family"], "mock");
                }

                let (status, mcp) = post(&app, "/mcp", json!({
                    "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                    "params": { "name": tool, "arguments": asked },
                })).await;
                assert_eq!(status, StatusCode::OK, "{mcp}");
                assert_eq!(mcp["result"]["isError"], true, "{mcp}");
                let refusal: Value = serde_json::from_str(mcp["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
                assert_eq!(refusal, rest);
            }
        }
        assert!(state.jobs.list(None).await.is_empty());
    }

    #[tokio::test]
    async fn textual_inversion_reaches_plan_run_and_repeat_or_refuses_before_generation() {
        let root = tempfile::tempdir().unwrap();
        let mut deps = deps(root.path());
        let selected = "models/embedding/other/ink.safetensors";
        let other = "models/embedding/other/paper.safetensors";
        let wrong_family = "models/embedding/krea2-turbo/other.safetensors";
        let wrong_kind = "models/lora/other/ink.safetensors";
        for file in [selected, other, wrong_family, wrong_kind] {
            let path = root.path().join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, crate::assets::tests::tiny_safetensors(json!({ "name": file }))).unwrap();
        }
        assert_eq!(deps.assets.scan().unwrap().pending.len(), 4);
        let listed = deps.assets.scan().unwrap().assets;
        let id_of = |file: &str| &listed.iter().find(|asset| asset.file == file).unwrap().id;
        let asset = id_of(selected);
        let selection = |id: &str| json!({ "asset": id, "token": "<ink>" });
        let selected_refs = json!([selection(asset)]);
        let ask = |embeddings: Value| recipe(json!({
            "model": "mock", "prompt": "a kite in <ink>", "width": 64, "height": 64, "steps": 2,
            "seed": 7, "embeddings": embeddings,
        }));

        let file = root.path().join(selected);
        let ran_seeds = Arc::new(std::sync::Mutex::new(Vec::new()));
        let engine = InstalledMock {
            engine: MockEngine::new(Duration::ZERO),
            exit_at_seed: None,
            wait_for_cancel: None,
            text_only: false,
            expected_embeddings: vec![(file.clone(), "<ink>".into())],
            ran_seeds: ran_seeds.clone(),
        };
        deps.engines = Arc::new(Engines::bare().with_replaced(Entry {
            id: engine.describe().id, engine: Arc::new(engine), own_sets: vec![MockEngine::set()],
        }));
        let plan_with = |embeddings: Value| plan(ask(embeddings), &deps.library, &deps.engines, &deps.assets, &deps.prompts);
        for (embeddings, reason) in [
            (json!([selection(id_of(wrong_kind))]), "is not an embedding"),
            (json!([selection(id_of(wrong_family))]), "is for krea2-turbo"),
            (json!([selection(asset), selection(id_of(other))]), "duplicate token: <ink>"),
        ] {
            let refused = plan_with(embeddings).unwrap_err();
            assert!(matches!(refused, CreateError::Engine(EngineError::BadRequest { field, detail })
                if field == "embeddings" && detail.contains(reason)));
        }

        let planned = plan_with(selected_refs.clone()).unwrap();
        assert_eq!(serde_json::to_value(&planned.recipe).unwrap()["embeddings"], selected_refs);
        let task = submit(&deps, planned.recipe).await.unwrap();
        let repeated = repeat_task(&deps, &task.id).await.unwrap();
        for task in [&task, &repeated] {
            assert_eq!(serde_json::to_value(&task.recipe).unwrap()["embeddings"], selected_refs);
            assert_eq!(made_works(&deps, task).await[0].recipe["embeddings"], selected_refs);
        }

        deps.jobs.set_paused(true).await;
        let queued = repeat_task(&deps, &task.id).await.unwrap();
        std::fs::remove_file(file).unwrap();
        let missing = CreateError::EmbeddingNotInstalled(asset.clone());
        assert_eq!(plan_with(selected_refs).unwrap_err(), missing);
        assert!(matches!(repeat_task(&deps, &task.id).await, Err(TaskError::Create(error)) if error == missing));
        deps.jobs.set_paused(false).await;
        let ended = finished(&deps, &queued).await;
        assert_eq!(ended[0]["status"], "error");
        assert_eq!(ended[0]["error_details"], missing.details());
        assert_eq!(ran_seeds.lock().unwrap().as_slice(), &[7, 7]);
    }

    #[tokio::test]
    async fn a_failed_task_is_retried_unit_by_unit_with_the_same_seeds_after_the_cause_is_gone() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let made = submit(&deps, recipe(json!({ "model": "mock", "prompt": "source", "width": 64, "height": 64, "steps": 2 }))).await.unwrap();
        until_unit(&deps, &made.id, 0, "done").await;
        let source = works_of(&deps, &made.id).await.remove(0);
        let file = deps.library.image(&source).unwrap();
        let kept = std::fs::read(&file).unwrap();
        deps.jobs.set_paused(true).await;
        let task = submit(&deps, recipe(json!({ "model": "mock", "prompt": "again", "operation": "refine", "steps": 2, "seed": 40, "count": 2, "source": { "work": source } }))).await.unwrap();
        std::fs::remove_file(&file).unwrap();
        deps.jobs.set_paused(false).await;
        until_unit(&deps, &task.id, 1, "error").await;
        let view = task_view(&deps, &task.id).await.unwrap();
        assert_eq!((view["status"].as_str(), view["units"][0]["error"].as_str()), (Some("failed"), Some("work_file_missing")));
        let record = crate::jobs::store::read(&deps.tasks.unit_dir(&task.id, 0)).unwrap().unwrap();
        assert_eq!((record.state.as_str(), record.error.unwrap().code.as_str()), ("failed", "work_file_missing"));

        std::fs::write(&file, kept).unwrap();
        let retried = retry_task(&deps, &task.id).await.unwrap();
        assert_eq!(retried["units"][1]["seed"], 41);
        until_unit(&deps, &task.id, 1, "done").await;
        until_unit(&deps, &task.id, 0, "done").await;
        assert_eq!(works_of(&deps, &task.id).await.len(), 2);
        assert_eq!(retry_task(&deps, &task.id).await.unwrap_err().code(), "nothing_to_do");
        let record = crate::jobs::store::read(&deps.tasks.unit_dir(&task.id, 0)).unwrap().unwrap();
        assert_eq!(record.resumes, 1);
    }

    #[tokio::test]
    async fn a_task_made_first_runs_before_the_tasks_that_wait() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        deps.jobs.set_paused(true).await;
        let waiting = submit(&deps, recipe(json!({ "model": "mock", "prompt": "waits", "width": 64, "height": 64, "steps": 3 }))).await.unwrap();
        let first = super::submit(&deps, recipe(json!({ "model": "mock", "prompt": "first", "width": 64, "height": 64, "steps": 3 })), true).await.unwrap();
        deps.jobs.set_paused(false).await;
        until_unit(&deps, &waiting.id, 0, "done").await;
        let started = |task: &Task| {
            let deps = deps.clone();
            let job = task.units[0].job_id.clone();
            async move { deps.jobs.snapshot(&job).await.unwrap()["started_at"].as_u64().unwrap() }
        };
        assert!(started(&first).await <= started(&waiting).await);
        let order = deps.jobs.list(None).await;
        assert_eq!(order.len(), 2);
    }

    #[tokio::test]
    async fn a_picture_reports_its_phases_from_the_first_moment_and_the_seconds_left_after_two_steps() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        deps.jobs.set_paused(true).await;
        let task = submit(&deps, recipe(json!({ "model": "mock", "prompt": "phases", "width": 64, "height": 64, "steps": 12 }))).await.unwrap();
        let mut events = deps.jobs.subscribe(&task.units[0].job_id).await.unwrap().rx;
        deps.jobs.set_paused(false).await;
        let mut stages: Vec<String> = Vec::new();
        let mut estimate = None;
        let mut first_estimate_step = None;
        loop {
            let event = tokio::time::timeout(std::time::Duration::from_secs(20), events.recv()).await.unwrap().unwrap();
            if crate::jobs::is_terminal_event(&event) {
                assert_eq!(event["type"], "done", "{event}");
                assert_eq!(event["eta_s"], 0);
                break;
            }
            if event["type"] != "progress" {
                continue;
            }
            let stage = event["stage"].as_str().unwrap().to_string();
            assert_ne!(event["eta_s"], 0, "zero before the work was saved: {event}");
            assert!(event["asset_read_bps"].is_null(), "the mock reads no weights: {event}");
            if stages.last() != Some(&stage) {
                stages.push(stage.clone());
            }
            if stage == "sampling" && event["eta_s"].is_number() && first_estimate_step.is_none() {
                first_estimate_step = event["step"].as_u64();
                estimate = event["eta_s"].as_u64();
            }
            if stage == "sampling" && first_estimate_step.is_none() {
                assert!(event["eta_s"].is_null(), "an estimate before two steps: {event}");
            }
            if stage == "preparing" || stage == "waiting_card" || stage == "starting_engine" {
                assert!(event["pct"].is_null(), "a percent invented for {stage}: {event}");
            }
        }
        assert_eq!(&stages[..3], ["preparing", "waiting_card", "starting_engine"], "{stages:?}");
        assert!(stages.iter().any(|stage| stage == "sampling") && stages.last().map(String::as_str) == Some("saving"), "{stages:?}");
        assert!(first_estimate_step.is_some_and(|step| step >= 2), "{first_estimate_step:?}");
        assert!(estimate.is_some());
    }

    #[tokio::test]
    async fn a_task_that_cannot_be_recorded_queues_nothing() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("data")).unwrap();
        std::fs::write(root.path().join("data").join("tasks"), b"not a folder").unwrap();
        let deps = deps(root.path());
        let refused = submit(&deps, recipe(json!({ "model": "mock", "prompt": "x", "steps": 2, "count": 3 }))).await.unwrap_err();
        assert_eq!(refused.code(), "queue");
        assert!(deps.jobs.list(None).await.is_empty());
    }

    #[tokio::test]
    async fn the_order_of_a_task_moves_removes_and_restores_its_waiting_pictures_together() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        deps.jobs.set_paused(true).await;
        let a = submit(&deps, recipe(json!({ "model": "mock", "prompt": "a", "width": 64, "height": 64, "steps": 3, "count": 2 }))).await.unwrap();
        let b = submit(&deps, recipe(json!({ "model": "mock", "prompt": "b", "width": 64, "height": 64, "steps": 3, "count": 2 }))).await.unwrap();
        let moved = move_task(&deps, &b.id, crate::jobs::MoveTo::Top).await.unwrap();
        assert_eq!((moved["units"][0]["position"].as_u64(), moved["units"][1]["position"].as_u64()), (Some(0), Some(1)));
        let removed = remove_task(&deps, &b.id).await.unwrap();
        assert_eq!(removed["status"], "removed");
        assert_eq!(task_view(&deps, &a.id).await.unwrap()["units"][0]["position"], 0);
        assert_eq!(move_task(&deps, &b.id, crate::jobs::MoveTo::Top).await.unwrap_err().code(), "nothing_to_do");
        let restored = restore_task(&deps, &b.id).await.unwrap();
        assert_eq!(restored["status"], "queued");
        deps.jobs.set_paused(false).await;
        until_unit(&deps, &a.id, 1, "done").await;
        until_unit(&deps, &b.id, 1, "done").await;
        let cleared = clear_history(&deps).await;
        assert_eq!(cleared["tasks"], 2);
        assert!(list_tasks(&deps).await["tasks"].as_array().unwrap().is_empty());
        assert!(!root.path().join("data").join("tasks").join(&a.id).exists());
    }

    #[test]
    fn the_shared_text_is_what_other_programs_read() {
        let asked = recipe(json!({ "model": "mock", "prompt": "a kite", "negative": "blur", "width": 64, "height": 48, "steps": 8, "seed": 5, "guidance": 3.5 }));
        let expected = concat!(
            "a kite\nNegative prompt: blur\nSteps: 8, CFG scale: 3.5, Seed: 5, Size: 64x48, ",
            "Model: \"Test, engine\", Version: Art Studio ",
            env!("CARGO_PKG_VERSION"),
        );
        assert_eq!(shared_text(&asked, "Test, engine"), expected);
    }

    #[tokio::test]
    async fn ideogram_structured_caption_survives_queue_and_recipe() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let caption = r##"{"high_level_description":"bird # blue // sky","compositional_deconstruction":{"background":"mist","elements":[{"type":"obj","bbox":[100,50,900,450],"desc":"{a|b} __missing__"},{"type":"obj","bbox":[320,550,900,950],"desc":"blue boat"}]}}"##;
        let asked = recipe(json!({ "model": "mock", "prompt": caption, "width": 64, "height": 64, "steps": 2, "seed": 7, "count": 2 }));
        let task = submit(&deps, asked).await.unwrap();
        let works = made_works(&deps, &task).await;
        assert_eq!(works.len(), 2);
        for work in works {
            assert_eq!(work.prompt, caption);
            assert_eq!(work.recipe["prompt"], caption);
        }
    }

    #[test]
    fn ideogram_refusal_keeps_its_job_code() {
        let error = CreateError::Engine(EngineError::Backend {
            code: "safety_filter_blocked".into(),
            detail: "Image blocked by safety filter".into(),
        });
        assert_eq!(error.details()["code"], "safety_filter_blocked");
    }

    fn animals(deps: &Deps) {
        deps.prompts.wildcards.put("animal", &["cat".into(), "dog".into(), "fox".into(), "owl".into()]).unwrap();
    }

    async fn made_works(deps: &Deps, task: &Task) -> Vec<crate::library::Work> {
        let ended = finished(deps, task).await;
        assert!(ended.iter().all(|job| job["status"] == "done"), "{ended:?}");
        ended.iter().map(|job| deps.library.get(job["result"]["work"].as_str().unwrap()).unwrap().work).collect()
    }

    #[tokio::test]
    async fn every_picture_of_a_batch_gets_its_own_text_and_its_work_keeps_the_template_and_what_ran() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        animals(&deps);
        let asked = recipe(json!({ "model": "mock", "prompt": "a __animal__ in a {red|green|blue} hat # a note", "width": 64, "height": 64, "steps": 2, "seed": 7, "count": 4 }));
        let task = submit(&deps, asked).await.unwrap();
        let works = made_works(&deps, &task).await;
        let expected = deps.prompts.launches(&crate::prompts::Ask { prompt: "a __animal__ in a {red|green|blue} hat # a note", negative: None, styles: &[], family: None, guidance: None }, &[7, 8, 9, 10]).unwrap();
        assert_eq!(works.len(), 4);
        for (work, launch) in works.iter().zip(&expected) {
            assert_eq!(work.prompt, launch.prompt);
            assert_eq!(work.recipe["prompt"], json!(launch.prompt));
            assert_eq!(work.recipe["template"], "a __animal__ in a {red|green|blue} hat");
            assert!(!work.prompt.contains(['#', '{', '_']), "{}", work.prompt);
        }
        assert!(works.iter().map(|work| work.prompt.as_str()).collect::<std::collections::HashSet<_>>().len() > 1, "four pictures, not one text four times");

        let plain = submit(&deps, recipe(json!({ "model": "mock", "prompt": "a red kite", "width": 64, "height": 64, "steps": 2 }))).await.unwrap();
        let work = &made_works(&deps, &plain).await[0];
        assert!(work.recipe.get("template").is_none() && work.prompt == "a red kite");
    }

    #[tokio::test]
    async fn an_avoid_template_alone_is_kept_for_each_picture_and_exact_repeat() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let asked = recipe(json!({
            "model": "mock", "prompt": "a kite", "negative": r"{\{blur\}|grain} # note",
            "width": 64, "height": 64, "steps": 2, "seed": 7, "count": 2, "variants": "all",
        }));
        let task = submit(&deps, asked).await.unwrap();
        let works = made_works(&deps, &task).await;
        assert_eq!(works.len(), 2);
        for (work, negative) in works.iter().zip(["{blur}", "grain"]) {
            assert_eq!(work.recipe["prompt"], "a kite");
            assert!(work.recipe.get("template").is_none());
            assert_eq!(work.recipe["negative_template"], r"{\{blur\}|grain}");
            assert_eq!(work.recipe["negative"], negative);
        }

        let repeat = submit(&deps, recipe(works[0].recipe.clone())).await.unwrap();
        assert_eq!(made_works(&deps, &repeat).await[0].recipe, works[0].recipe);
    }

    #[tokio::test]
    async fn duplicate_recomposes_only_when_the_patch_removes_the_final_text_markers() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let saved = json!({
            "model": "mock", "prompt": "a {literal} kite", "negative": "grain",
            "negative_template": r"{\{blur\}|grain}", "width": 64, "height": 64, "steps": 2, "seed": 7,
        });
        let original = submit(&deps, recipe(saved.clone())).await.unwrap();
        let first = made_works(&deps, &original).await.remove(0);
        assert_eq!(first.recipe["prompt"], saved["prompt"]);
        assert_eq!(first.recipe["negative"], saved["negative"]);
        assert_eq!(first.recipe["negative_template"], saved["negative_template"]);
        assert!(first.recipe.get("template").is_none());

        let duplicate = duplicate_task(&deps, &original.id, &json!({})).await.unwrap();
        let repeat = repeat_task(&deps, &original.id).await.unwrap();
        for exact in [&duplicate, &repeat] {
            assert_eq!(made_works(&deps, exact).await[0].recipe, first.recipe);
        }

        let changed = duplicate_task(&deps, &original.id, &json!({
            "prompt": "a {red|blue} kite", "negative": first.recipe["negative_template"],
            "template": null, "negative_template": null, "seed": null,
        })).await.unwrap();
        let work = made_works(&deps, &changed).await.remove(0);
        assert!(matches!(work.prompt.as_str(), "a red kite" | "a blue kite"), "{}", work.prompt);
        assert!(matches!(work.recipe["negative"].as_str(), Some("{blur}" | "grain")), "{}", work.recipe);
        assert_eq!(work.recipe["template"], "a {red|blue} kite");
        assert_eq!(work.recipe["negative_template"], saved["negative_template"]);
    }

    #[tokio::test]
    async fn a_legacy_recipe_without_an_avoid_template_keeps_its_final_negative() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let saved = json!({
            "model": "mock", "prompt": "a kite", "template": "a {kite|ball}", "negative": "{blur}",
            "width": 64, "height": 64, "steps": 2, "seed": 7,
        });
        let asked = recipe(saved.clone());
        assert!(asked.negative_template.is_none());
        assert_eq!(serde_json::to_value(&asked).unwrap(), saved);

        let task = submit(&deps, asked).await.unwrap();
        let work = made_works(&deps, &task).await.remove(0);
        assert_eq!(work.recipe["prompt"], "a kite");
        assert_eq!(work.recipe["template"], "a {kite|ball}");
        assert_eq!(work.recipe["negative"], "{blur}");
        assert!(work.recipe.get("negative_template").is_none());
    }

    #[tokio::test]
    async fn alike_and_duplicate_posts_style_edited_text_once_with_typed_or_empty_avoid() {
        let root = tempfile::tempdir().unwrap();
        let mut state = crate::app::AppState::new(root.path());
        state.set_engines(Arc::new(Engines::bare()));
        let ink = state.prompts.styles.create(crate::prompts::NewStyle {
            name: "Ink".into(), prompt: "ink drawing of {prompt}".into(), negative: Some("color".into()),
            params: Default::default(), loras: Vec::new(),
        }).unwrap().style.id;
        let app = crate::build_router(state.clone());
        let post_work = async |path: &str, body: Value| {
            let (status, answer) = post(&app, path, body).await;
            assert_eq!(status, StatusCode::OK, "{answer}");
            let units = answer["units"].as_array().unwrap();
            assert_eq!(units.len(), 1);
            let end = state.jobs.wait(units[0]["job_id"].as_str().unwrap(), 10).await.unwrap();
            assert_eq!(end["status"], "done", "{end}");
            let work = state.library.get(end["result"]["work"].as_str().unwrap()).unwrap().work;
            (answer["id"].as_str().unwrap().to_owned(), work)
        };

        for avoid in ["", r"{\{blur\}|grain}"] {
            let original_avoid = (!avoid.is_empty()).then_some(avoid);
            let mut initial = json!({
                "model": "mock", "prompt": "a lake", "styles": [ink],
                "width": 64, "height": 64, "steps": 2, "seed": 7,
            });
            if let Some(text) = original_avoid {
                initial["negative"] = json!(text);
            }
            let (_, first) = post_work("/tasks", initial).await;
            assert_eq!(first.prompt, "ink drawing of a lake");
            assert_eq!(first.recipe["negative_template"], avoid);
            if avoid.is_empty() {
                assert_eq!(first.recipe["negative"], "color");
            } else {
                assert!(matches!(first.recipe["negative"].as_str(), Some("{blur}, color" | "grain, color")));
            }

            let (exact_id, exact) = post_work("/tasks", first.recipe.clone()).await;
            assert_eq!(exact.recipe, first.recipe);

            let prompt = "a {red|blue} kite";
            let mut alike = first.recipe.clone();
            let fields = alike.as_object_mut().unwrap();
            fields.remove("seed");
            fields.remove("template");
            let saved_avoid = fields.remove("negative_template").unwrap();
            if saved_avoid == "" {
                fields.remove("negative");
            } else {
                fields.insert("negative".into(), saved_avoid);
            }
            alike["prompt"] = json!(prompt);
            let (_, changed) = post_work("/tasks", alike).await;
            let (_, duplicate) = post_work(&format!("/tasks/{exact_id}/duplicate"), json!({ "patch": {
                "prompt": prompt, "negative": original_avoid, "template": null, "negative_template": null, "seed": null,
            } })).await;
            for work in [changed, duplicate] {
                assert!(matches!(work.prompt.as_str(), "ink drawing of a red kite" | "ink drawing of a blue kite"), "{}", work.prompt);
                assert_eq!(work.recipe["template"], prompt);
                assert_eq!(work.recipe["negative_template"], avoid);
                if avoid.is_empty() {
                    assert_eq!(work.recipe["negative"], "color");
                } else {
                    assert!(matches!(work.recipe["negative"].as_str(), Some("{blur}, color" | "grain, color")), "{}", work.recipe);
                }
            }
        }
    }

    #[tokio::test]
    async fn a_kept_recipe_with_styles_repeats_the_same_text_and_is_not_styled_twice() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        animals(&deps);
        let ink = deps.prompts.styles.create(crate::prompts::NewStyle { name: "Ink".into(), prompt: "ink drawing of {prompt}".into(), negative: Some("color".into()), params: Default::default(), loras: Vec::new() }).unwrap().style.id;
        let asked = recipe(json!({ "model": "mock", "prompt": "a {red|blue} __animal__ // c", "negative": "bad hands", "styles": [ink], "width": 64, "height": 64, "steps": 2, "seed": 5 }));
        let first = made_works(&deps, &submit(&deps, asked).await.unwrap()).await.remove(0);
        assert!(first.prompt.starts_with("ink drawing of a ") && !first.prompt.contains(['{', '_', '/']), "{}", first.prompt);
        assert_eq!(first.recipe["negative"], "bad hands, color");
        assert_eq!(first.recipe["negative_template"], "bad hands");
        assert_eq!(first.recipe["template"], "a {red|blue} __animal__");
        assert_eq!(first.recipe["styles"], json!([ink]));

        let kept: Recipe = serde_json::from_value(first.recipe.clone()).unwrap();
        let again = made_works(&deps, &submit(&deps, kept).await.unwrap()).await.remove(0);
        assert_eq!((again.prompt.as_str(), again.recipe["negative"].clone(), again.recipe["template"].clone()), (first.prompt.as_str(), first.recipe["negative"].clone(), first.recipe["template"].clone()));
        assert_eq!(again.recipe["negative_template"], first.recipe["negative_template"]);
        assert_eq!(deps.library.pixels(&again.id).unwrap(), deps.library.pixels(&first.id).unwrap());
    }

    #[tokio::test]
    async fn a_model_without_a_negative_prompt_leaves_out_the_negative_part_of_a_style_and_says_so() {
        let root = tempfile::tempdir().unwrap();
        let mut deps = deps(root.path());
        deps.engines = Arc::new(Engines::bare_with(crate::engines::testing::without_negative()));
        let plain = crate::engines::testing::MODEL;
        let shipped = ["builtin-anime".to_string()];
        assert!(deps.prompts.styles.resolve(&shipped).unwrap()[0].negative.as_deref().is_some_and(|text| !text.is_empty()), "a shipped style has a negative part");

        let asked = |model: &str| recipe(json!({ "model": model, "prompt": "a red kite", "styles": shipped, "width": 64, "height": 64, "steps": 2, "seed": 3 }));
        let planned = plan(asked(plain), &deps.library, &deps.engines, &deps.assets, &deps.prompts).unwrap();
        assert_eq!(planned.negative_dropped, shipped);
        assert!(planned.recipe.negative.is_none());

        let task = submit(&deps, asked(plain)).await.unwrap();
        assert_eq!(task.negative_dropped, shipped, "the answer says the negative part was left out");
        let work = made_works(&deps, &task).await.remove(0);
        assert!(work.recipe.get("negative").is_none_or(Value::is_null), "{}", work.recipe);
        assert!(work.prompt.contains("a red kite"), "{}", work.prompt);

        let typed = submit(&deps, recipe(json!({ "model": plain, "prompt": "x", "negative": "blur", "styles": shipped }))).await.unwrap_err();
        assert_eq!((typed.code(), typed.is_refusal()), ("unsupported", true), "a negative the person typed is still refused");
        let kept = submit(&deps, recipe(json!({ "model": plain, "prompt": "x", "negative": "blur", "negative_template": "{blur|grain}" }))).await.unwrap_err();
        assert_eq!(kept, typed);

        let task = submit(&deps, asked("mock")).await.unwrap();
        assert!(task.negative_dropped.is_empty(), "a model that takes a negative prompt keeps it");
        assert!(made_works(&deps, &task).await.remove(0).recipe["negative"].as_str().is_some_and(|text| !text.is_empty()));
    }

    #[tokio::test]
    async fn a_prompt_that_cannot_be_written_is_refused_before_any_picture_is_queued() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        animals(&deps);
        let refused = |json: Value| {
            let deps = deps.clone();
            async move { submit(&deps, recipe(json)).await.unwrap_err() }
        };
        let unknown = refused(json!({ "model": "mock", "prompt": "a {red|__missing__}", "count": 8, "seed": 1 })).await;
        assert_eq!((unknown.code(), unknown.details()["column"].as_u64(), unknown.is_refusal()), ("wildcard_unknown", Some(8), true));
        assert_eq!(refused(json!({ "model": "mock", "prompt": "a {red|blue", "count": 3 })).await.details()["position"], 2);
        assert_eq!(refused(json!({ "model": "mock", "prompt": "x", "styles": ["nothing"] })).await.code(), "style_not_found");
        assert_eq!(refused(json!({ "model": "mock", "prompt": "__animal__", "variants": "all", "count": 5 })).await.code(), "variants_fewer");
        assert!(deps.jobs.list(None).await.is_empty());
        let planned = plan(recipe(json!({ "model": "mock", "prompt": "a {red|__missing__}" })), &deps.library, &deps.engines, &deps.assets, &deps.prompts).unwrap_err();
        assert_eq!(planned.code(), "wildcard_unknown");
        let planned = plan(recipe(json!({ "model": "mock", "prompt": "__animal__", "variants": "all", "count": 5 })), &deps.library, &deps.engines, &deps.assets, &deps.prompts).unwrap_err();
        assert_eq!(planned.code(), "variants_fewer", "the plan is refused as the task is");
    }

    #[tokio::test]
    async fn all_ways_of_a_prompt_make_its_pictures_in_order() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        animals(&deps);
        let task = submit(&deps, recipe(json!({ "model": "mock", "prompt": "a __animal__", "variants": "all", "count": 3, "width": 64, "height": 64, "steps": 2, "seed": 1 }))).await.unwrap();
        let works = made_works(&deps, &task).await;
        assert_eq!(works.iter().map(|work| work.prompt.as_str()).collect::<Vec<_>>(), ["a cat", "a dog", "a fox"]);
        assert_eq!(works[0].recipe["variants"], "all");
    }

    #[tokio::test]
    async fn the_settings_of_a_style_fill_only_what_the_recipe_leaves_out() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        let params = json!({ "steps": 3, "guidance": 4.5 }).as_object().unwrap().clone();
        let style = deps.prompts.styles.create(crate::prompts::NewStyle { name: "Quick".into(), prompt: "{prompt}, quick".into(), negative: None, params, loras: Vec::new() }).unwrap().style.id;
        let filled = submit(&deps, recipe(json!({ "model": "mock", "prompt": "x", "styles": [style], "width": 64, "height": 64 }))).await.unwrap();
        assert_eq!((filled.recipe.steps, filled.recipe.guidance), (Some(3), Some(4.5)));
        let own = submit(&deps, recipe(json!({ "model": "mock", "prompt": "x", "styles": [style], "width": 64, "height": 64, "steps": 5 }))).await.unwrap();
        assert_eq!(own.recipe.steps, Some(5));
        finished(&deps, &filled).await;
        finished(&deps, &own).await;
    }
}
