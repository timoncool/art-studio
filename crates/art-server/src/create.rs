//! Creating pictures: a recipe is checked against its model and becomes a task, one unit of the queue per
//! picture, so the queue can stop between pictures, let a change to a picture go ahead and resume. A unit runs
//! on the model's engine through the one owner of the card and ends as a work of the library.

mod preview;
mod prompting;
mod recipe;

use std::sync::Arc;

use art_engine_api::{CancelFlag, CancelKind, EngineError, Pixels, Place, Plan, Progress, Sink, Stage};
use serde::Serialize;
use serde_json::{json, Value};

pub(crate) use preview::Previews;
pub(crate) use recipe::Recipe;
use recipe::{prepare, seed_of, LoraNote, Op, Prepared};

use crate::app::Localize;
use crate::assets::{AssetError, Assets};
use crate::engines::Engines;
use crate::jobs::{self, JobKind, JobMeta, JobQueue, ProgressFn};
use crate::library::{Library, LibraryError, NewWork, Origin, Parent};
use crate::prompts::{PromptError, Prompts};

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
    Engine(EngineError),
    Library(LibraryError),
    Assets(AssetError),
    /// The words of the prompt cannot be written: its syntax, a wildcard, a style, the ways it can be read.
    Prompt(PromptError),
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
            CreateError::Engine(error) => error.code(),
            CreateError::Library(error) => error.code(),
            CreateError::Assets(error) => error.code(),
            CreateError::Prompt(error) => error.code(),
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
            CreateError::LoraNotInstalled(asset) => details["asset"] = json!(asset),
            CreateError::LoraWrongFamily { asset, lora_family, model_family, .. } => {
                details["asset"] = json!(asset);
                details["lora_family"] = json!(lora_family);
                details["model_family"] = json!(model_family);
            }
            CreateError::LoraUnsupported { family } => details["model_family"] = json!(family),
            CreateError::Prompt(error) => return error.details(),
            _ => {}
        }
        details
    }

    /// The request itself is wrong, as against the program failing to do it.
    pub(crate) fn is_refusal(&self) -> bool {
        match self {
            CreateError::UnknownModel(_) | CreateError::BadCount | CreateError::UnknownSetting(_) | CreateError::MaskSize { .. } => true,
            CreateError::LoraNotInstalled(_) | CreateError::LoraWrongFamily { .. } | CreateError::LoraUnsupported { .. } => true,
            CreateError::Engine(error) => matches!(
                error,
                EngineError::Unsupported { .. } | EngineError::UnknownFamily { .. } | EngineError::GeometryRefused { .. } | EngineError::BadRequest { .. }
            ),
            CreateError::Library(error) => matches!(error, LibraryError::NotFound(_)),
            CreateError::Prompt(error) => error.is_refusal(),
            CreateError::Assets(_) | CreateError::Queue(_) => false,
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
            CreateError::Engine(error) => error.localize(),
            CreateError::Library(error) => error.localize(),
            CreateError::Assets(error) => error.localize(),
            CreateError::Prompt(error) => error.localize(),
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
    pub(crate) prompts: Arc<Prompts>,
}

/// One press of the button: the recipe as it was prepared and a unit of the queue per picture.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Task {
    pub(crate) id: String,
    pub(crate) recipe: Recipe,
    pub(crate) units: Vec<Unit>,
    /// Ids of the styles whose negative part was left out: the model takes no negative prompt.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) negative_dropped: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Unit {
    pub(crate) index: u32,
    pub(crate) job_id: String,
    pub(crate) seed: u64,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Planned {
    pub(crate) recipe: Recipe,
    pub(crate) plan: Plan,
    /// The recipe's LoRAs as they were found; one whose family is not known says so.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) loras: Vec<LoraNote>,
    /// Ids of the styles whose negative part was left out: the model takes no negative prompt.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) negative_dropped: Vec<String>,
}

/// The seed of each picture of a prepared recipe.
fn seeds_of(recipe: &Recipe) -> Vec<u64> {
    let first = recipe.seed.expect("a prepared recipe has its seed");
    (0..recipe.count).map(|index| seed_of(first, index)).collect()
}

/// Memory and time of a recipe before anything is queued or loaded.
pub(crate) fn plan(asked: Recipe, library: &Library, engines: &Engines, assets: &Assets, prompts: &Prompts) -> Result<Planned, CreateError> {
    let asked = prompting::with_style_params(asked, prompts)?;
    let prepared = prepare(asked, library, engines, assets)?;
    let written = prompting::texts(&prepared, prompts, &seeds_of(&prepared.recipe))?;
    let plan = engines.plan(&prepared.model.model, &recipe::planned(&prepared))?;
    let negative_dropped = written.first().map(|launch| launch.negative_dropped.clone()).unwrap_or_default();
    Ok(Planned { recipe: prepared.recipe, plan, loras: prepared.lora_notes, negative_dropped })
}

fn kind_of(operation: Op) -> JobKind {
    match operation {
        Op::Create | Op::Refine => JobKind::Image,
        Op::Fill | Op::Edit | Op::Extend => JobKind::Edit,
        Op::Upscale => JobKind::Upscale,
    }
}

/// Checks a recipe and queues its pictures. A picture made from another one goes ahead of the pictures that
/// wait in turn.
pub(crate) async fn submit(deps: &Deps, asked: Recipe) -> Result<Task, CreateError> {
    submit_for(deps, asked, None).await
}

/// The purpose of the picture that becomes the cover of a style.
pub(crate) const STYLE_PREVIEW: &str = "style_preview";

/// `submit` for pictures the program makes for its own sake; their works carry the purpose and stay out of the
/// library's lists unless asked for.
pub(crate) async fn submit_for(deps: &Deps, asked: Recipe, purpose: Option<&'static str>) -> Result<Task, CreateError> {
    let (library, engines, assets, prompts) = (deps.library.clone(), deps.engines.clone(), deps.assets.clone(), deps.prompts.clone());
    let (prepared, written) = tokio::task::spawn_blocking(move || {
        let prepared = prepare(prompting::with_style_params(asked, &prompts)?, &library, &engines, &assets)?;
        let written = prompting::texts(&prepared, &prompts, &seeds_of(&prepared.recipe))?;
        Ok::<_, CreateError>((prepared, written))
    })
    .await
    .map_err(|error| CreateError::Queue(error.to_string()))??;
    let negative_dropped = written.first().map(|launch| launch.negative_dropped.clone()).unwrap_or_default();
    let task = crate::platform::ids::new_id();
    let first = prepared.recipe.seed.expect("a prepared recipe has its seed");
    let count = prepared.recipe.count;
    let mut units = Vec::with_capacity(count as usize);
    for index in 0..count {
        let seed = seed_of(first, index);
        let mut one = prepared.clone();
        one.purpose = purpose;
        one.recipe.seed = Some(seed);
        one.recipe.count = 1;
        prompting::apply(&mut one, written[index as usize].clone());
        let info = json!({
            "task": task,
            "index": index,
            "count": count,
            "operation": one.recipe.operation.name(),
            "model": one.recipe.model,
            "prompt": one.recipe.prompt,
            "width": one.recipe.width,
            "height": one.recipe.height,
            "seed": seed,
        });
        let mut info = info;
        if let Some(purpose) = purpose {
            info["purpose"] = json!(purpose);
        }
        let mut meta = JobMeta::new(kind_of(one.recipe.operation), None).with_info(info);
        if one.recipe.source.is_some() {
            meta = meta.ahead();
        }
        let slot = Arc::new(preview::Slot::default());
        let (unit_deps, unit_task, unit_slot) = (deps.clone(), task.clone(), slot.clone());
        let body: jobs::JobFn = Box::new(move |progress| run_unit(&unit_deps, &one, &unit_task, index, &unit_slot, progress));
        let job_id = deps.jobs.enqueue(meta, body).await.map_err(|error| CreateError::Queue(format!("{error:?}")))?;
        deps.previews.bind(&job_id, &slot);
        units.push(Unit { index, job_id, seed });
    }
    Ok(Task { id: task, recipe: prepared.recipe, units, negative_dropped })
}

fn stage_name(stage: Stage) -> &'static str {
    match stage {
        Stage::Loading => "loading",
        Stage::Encoding => "encoding",
        Stage::Sampling => "sampling",
        Stage::Decoding => "decoding",
        Stage::Upscaling => "upscaling",
    }
}

struct UnitSink<'a> {
    progress: ProgressFn,
    slot: &'a preview::Slot,
    frame: u32,
}

impl Sink for UnitSink<'_> {
    fn progress(&mut self, progress: Progress) {
        (self.progress)(json!({
            "stage": stage_name(progress.stage),
            "step": progress.step,
            "steps": progress.steps,
            "pct": (progress.fraction.clamp(0.0, 1.0) * 100.0).round() as u32,
            "preview": self.frame,
        }));
    }

    fn preview(&mut self, image: &Pixels) {
        if let Some(number) = self.slot.put(image) {
            self.frame = number;
        }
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

/// Makes one picture of a task and keeps it as a work.
fn run_unit(deps: &Deps, prepared: &Prepared, task: &str, index: u32, slot: &preview::Slot, progress: ProgressFn) -> Result<Value, String> {
    let recipe = &prepared.recipe;
    let request = recipe::request(prepared, &deps.library).map_err(failed)?;
    let cancel = CancelFlag::new();
    let told = cancel.clone();
    jobs::on_cancel(move || told.request(CancelKind::Abandon));
    let saving = progress.clone();
    let mut sink = UnitSink { progress, slot, frame: 0 };
    let output = match deps.engines.run(&prepared.model.model, &request, &cancel, &mut sink) {
        Ok(output) => output,
        Err(EngineError::Cancelled) => return Err(jobs::CANCELLED.to_string()),
        Err(error) => return Err(failed(CreateError::Engine(error))),
    };
    saving(json!({ "stage": "saving", "pct": 100, "preview": sink.frame }));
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
        "at": crate::platform::time::unix_seconds(),
    }));
    let mut kept = recipe.clone();
    kept.seed = Some(output.seed);
    let work = deps
        .library
        .add(NewWork {
            shared_text: shared_text(&kept, &prepared.model.family.name),
            recipe: serde_json::to_value(&kept).map_err(|error| error.to_string())?,
            prompt: kept.prompt.clone(),
            operation: kept.operation.name().to_string(),
            origin: Origin {
                engine: prepared.model.model.engine.clone(),
                engine_version: prepared.model.engine_version.clone(),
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
            project: None,
            purpose: prepared.purpose.map(str::to_string),
            image: output.image,
        })
        .map_err(|error| failed(CreateError::Library(error)))?;
    crate::app::publish(json!({ "changed": "works", "work": work.id, "task": task, "purpose": work.purpose }));
    Ok(json!({ "work": work.id, "task": task, "index": index, "seed": output.seed, "width": work.width, "height": work.height }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::Query;

    fn deps(root: &std::path::Path) -> Deps {
        Deps { jobs: JobQueue::new(), engines: Arc::new(Engines::bare()), library: Arc::new(Library::new(root.join("data"))), assets: Arc::new(Assets::new(root)), previews: Previews::default(), prompts: Arc::new(Prompts::new(root.join("data"))) }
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

    #[test]
    fn the_shared_text_is_what_other_programs_read() {
        let asked = recipe(json!({ "model": "mock", "prompt": "a kite", "negative": "blur", "width": 64, "height": 48, "steps": 8, "seed": 5, "guidance": 3.5 }));
        assert_eq!(shared_text(&asked, "Test, engine"), "a kite\nNegative prompt: blur\nSteps: 8, CFG scale: 3.5, Seed: 5, Size: 64x48, Model: \"Test, engine\", Version: Art Studio 0.1.0");
    }

    fn animals(deps: &Deps) {
        deps.prompts.wildcards.put("animal", &["cat".into(), "dog".into(), "fox".into(), "owl".into()]).unwrap();
    }

    async fn works_of(deps: &Deps, task: &Task) -> Vec<crate::library::Work> {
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
        let works = works_of(&deps, &task).await;
        let expected = deps.prompts.launches(&crate::prompts::Ask { prompt: "a __animal__ in a {red|green|blue} hat # a note", negative: None, styles: &[], takes_negative: true }, &[7, 8, 9, 10]).unwrap();
        assert_eq!(works.len(), 4);
        for (work, launch) in works.iter().zip(&expected) {
            assert_eq!(work.prompt, launch.prompt);
            assert_eq!(work.recipe["prompt"], json!(launch.prompt));
            assert_eq!(work.recipe["template"], "a __animal__ in a {red|green|blue} hat");
            assert!(!work.prompt.contains(['#', '{', '_']), "{}", work.prompt);
        }
        assert!(works.iter().map(|work| work.prompt.as_str()).collect::<std::collections::HashSet<_>>().len() > 1, "four pictures, not one text four times");

        let plain = submit(&deps, recipe(json!({ "model": "mock", "prompt": "a red kite", "width": 64, "height": 64, "steps": 2 }))).await.unwrap();
        let work = &works_of(&deps, &plain).await[0];
        assert!(work.recipe.get("template").is_none() && work.prompt == "a red kite");
    }

    #[tokio::test]
    async fn a_kept_recipe_with_styles_repeats_the_same_text_and_is_not_styled_twice() {
        let root = tempfile::tempdir().unwrap();
        let deps = deps(root.path());
        animals(&deps);
        let ink = deps.prompts.styles.create(crate::prompts::NewStyle { name: "Ink".into(), prompt: "ink drawing of {prompt}".into(), negative: Some("color".into()), params: Default::default(), loras: Vec::new() }).unwrap().style.id;
        let asked = recipe(json!({ "model": "mock", "prompt": "a {red|blue} __animal__ // c", "negative": "bad hands", "styles": [ink], "width": 64, "height": 64, "steps": 2, "seed": 5 }));
        let first = works_of(&deps, &submit(&deps, asked).await.unwrap()).await.remove(0);
        assert!(first.prompt.starts_with("ink drawing of a ") && !first.prompt.contains(['{', '_', '/']), "{}", first.prompt);
        assert_eq!(first.recipe["negative"], "bad hands, color");
        assert_eq!(first.recipe["template"], "a {red|blue} __animal__");
        assert_eq!(first.recipe["styles"], json!([ink]));

        let kept: Recipe = serde_json::from_value(first.recipe.clone()).unwrap();
        let again = works_of(&deps, &submit(&deps, kept).await.unwrap()).await.remove(0);
        assert_eq!((again.prompt.as_str(), again.recipe["negative"].clone(), again.recipe["template"].clone()), (first.prompt.as_str(), first.recipe["negative"].clone(), first.recipe["template"].clone()));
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
        let work = works_of(&deps, &task).await.remove(0);
        assert!(work.recipe.get("negative").is_none_or(Value::is_null), "{}", work.recipe);
        assert!(work.prompt.contains("a red kite"), "{}", work.prompt);

        let typed = submit(&deps, recipe(json!({ "model": plain, "prompt": "x", "negative": "blur", "styles": shipped }))).await.unwrap_err();
        assert_eq!((typed.code(), typed.is_refusal()), ("unsupported", true), "a negative the person typed is still refused");

        let task = submit(&deps, asked("mock")).await.unwrap();
        assert!(task.negative_dropped.is_empty(), "a model that takes a negative prompt keeps it");
        assert!(works_of(&deps, &task).await.remove(0).recipe["negative"].as_str().is_some_and(|text| !text.is_empty()));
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
        let works = works_of(&deps, &task).await;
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
