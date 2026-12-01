use std::path::Path;

use art_engine_api::{
    CancelFlag, CancelKind, EngineError, Mask as EngineMask, MaskSupport, Operation, Pixels, Place, Progress,
    Reference, Request, Sink, Source, Timings,
};
use image::{imageops, ImageBuffer, Luma};
use serde_json::{json, Value};

use super::{
    area, blend_weights, crop, extent, grow, match_colour, plan_cut, removed, require_rgba, require_size, seamless,
    stitch, uncrop, untouched_outside, AreaSettings, Cut, Mask, RegionAttempt, RegionError, RegionOperation, RegionRun,
    RegionSpec, Weights,
};
use crate::app::Localize;
use crate::create::{self, CreateError, Deps};
use crate::jobs::{self, JobKind, JobMeta, ProgressFn};
use crate::library::{self, Library, LibraryError, NewWork, Origin, Parent};
use crate::models::{self, Resolved};

pub(crate) const REVIEW_PURPOSE: &str = "region_review";
const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 16 * 1024 * 1024;
const MAX_RADIUS: u32 = 256;
const MAX_AREAS: usize = 8;
const MARK: [u8; 3] = [255, 0, 255];

#[derive(Clone, Copy)]
enum Step {
    NativeMask,
    MarkedReference,
}

impl Step {
    fn name(self) -> &'static str {
        match self {
            Self::NativeMask => "native_mask",
            Self::MarkedReference => "marked_reference",
        }
    }
}

fn bounded((width, height): (u32, u32)) -> Result<(), RegionError> {
    if !(1..=MAX_SIDE).contains(&width) || !(1..=MAX_SIDE).contains(&height)
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err(RegionError::invalid(format!("{width}×{height}; max {MAX_SIDE} px, {MAX_PIXELS} pixels")));
    }
    Ok(())
}

fn file_size(path: &Path) -> Result<(u32, u32), RegionError> {
    let size = image::image_dimensions(path).map_err(|error| LibraryError::Image(error.to_string()))?;
    bounded(size)?;
    Ok(size)
}

pub(crate) fn read_selection(library: &Library, input: &str) -> Result<Mask, RegionError> {
    let path = library.input(input)?;
    let size = file_size(&path)?;
    let mask = library::read_pixels(&path, 1)?;
    require_size((mask.width, mask.height), size)?;
    Mask::new(mask.width, mask.height, mask.data)
}

fn supported(
    deps: &Deps, selection: &Mask, size: (u32, u32), spec: &RegionSpec, has_detector: bool,
) -> Result<(Resolved, Vec<Step>), RegionError> {
    bounded(size)?;
    require_size(selection.size(), size)?;
    selection.bounds().ok_or_else(RegionError::empty_selection)?;
    let options = &spec.options;
    if !(0.0 < options.strength && options.strength <= 1.0) {
        return Err(RegionError::invalid("options.strength ∈ (0, 1]"));
    }
    if extent(&AreaSettings::from(&spec.settings)) > MAX_RADIUS {
        return Err(RegionError::invalid(format!("expansion + max(blend, 3 × softness + 8) ≤ {MAX_RADIUS}")));
    }
    if matches!(spec.operation, RegionOperation::Add | RegionOperation::Replace | RegionOperation::Edit)
        && options.prompt.trim().is_empty()
    {
        return Err(RegionError::invalid(format!("{}.options.prompt", spec.operation.name())));
    }
    match (spec.operation, spec.point) {
        (RegionOperation::Remove, Some((x, y)))
            if x < size.0 && y < size.1 && selection.data()[(y * size.0 + x) as usize] != 0 => {}
        (RegionOperation::Remove, _) => return Err(RegionError::invalid("remove.point ∈ selection")),
        (_, Some(_)) => return Err(RegionError::invalid("point: remove")),
        (_, None) => {}
    }
    let model = models::resolve(&deps.engines, &options.model).ok_or_else(|| CreateError::UnknownModel(options.model.clone()))?;
    let family = &model.family;
    let caps = &family.caps;
    let mut ladder = Vec::new();
    if caps.mask == MaskSupport::Native {
        ladder.push(Step::NativeMask);
    }
    if caps.edit_by_words && caps.references >= 1 {
        ladder.push(Step::MarkedReference);
    }
    // A generic LoRA capability does not identify an operation-specific removal or inpaint setup.
    if ladder.is_empty() || spec.ladder_lora.is_some() {
        let feature = if spec.ladder_lora.is_some() { "ladder_lora" } else { "mask / edit_by_words + references" };
        return Err(RegionError { code: "region_unsupported", detail: format!("{}: {feature}", family.id) });
    }
    if spec.operation == RegionOperation::Refine {
        if let Some(max) = caps.max_refine_strength.filter(|max| options.strength > *max) {
            return Err(CreateError::from(EngineError::OutOfRange {
                field: "source.strength".into(),
                min: Some(0.0),
                max: Some((f64::from(max) * 1e4).round() / 1e4),
            }).into());
        }
    }
    if spec.operation == RegionOperation::Remove && !has_detector {
        return Err(RegionError { code: "region_detector_unavailable", detail: spec.operation.name().into() });
    }
    Ok((model, ladder))
}

fn selections(selection: &Mask, each_area: bool) -> Result<Vec<Mask>, RegionError> {
    if !each_area {
        return Ok(vec![selection.clone()]);
    }
    let (width, height) = selection.size();
    let width_usize = width as usize;
    let mut remaining = selection.data().to_vec();
    let mut masks = Vec::new();
    for start in 0..remaining.len() {
        if remaining[start] == 0 {
            continue;
        }
        if masks.len() == MAX_AREAS {
            return Err(RegionError::invalid(format!("each_area ≤ {MAX_AREAS}")));
        }
        let mut data = vec![0; remaining.len()];
        data[start] = std::mem::take(&mut remaining[start]);
        let mut stack = vec![start];
        while let Some(index) = stack.pop() {
            let (x, y) = (index % width_usize, index / width_usize);
            let neighbours = [
                (x > 0).then(|| index - 1),
                (x + 1 < width_usize).then(|| index + 1),
                (y > 0).then(|| index - width_usize),
                (y + 1 < height as usize).then(|| index + width_usize),
            ];
            for next in neighbours.into_iter().flatten() {
                if remaining[next] != 0 {
                    data[next] = std::mem::take(&mut remaining[next]);
                    stack.push(next);
                }
            }
        }
        masks.push(Mask::new(width, height, data)?);
    }
    Ok(masks)
}

struct PatchArea {
    selection: Mask,
    redraw: Mask,
    cut: Cut,
}

fn plan_areas(source: &Pixels, selection: &Mask, spec: &RegionSpec, model: &Resolved) -> Result<Vec<PatchArea>, RegionError> {
    let settings = AreaSettings::from(&spec.settings);
    let defaults = &model.family.defaults;
    let native_side = defaults.width.max(defaults.height);
    bounded((defaults.width, defaults.height))?;
    selections(selection, spec.settings.each_area)?.into_iter().map(|selection| {
        let redraw = area(&selection, &settings);
        if !redraw.data().iter().zip(selection.data()).any(|(&inside, &picked)| inside != 0 && picked == 0) {
            return Err(RegionError::too_small("area: redraw ring"));
        }
        let cut = plan_cut((source.width, source.height), &redraw, spec.settings.context.into(), native_side, model.family.size.multiple)?;
        bounded(cut.target)?;
        if !model.family.size.accepts(cut.target.0, cut.target.1) {
            let (width, height) = model.family.size.nearest(cut.target.0, cut.target.1);
            return Err(CreateError::from(EngineError::GeometryRefused {
                family: model.family.id.clone(),
                requested: art_engine_api::Geometry { width: cut.target.0, height: cut.target.1 },
                alternative: art_engine_api::Geometry { width, height },
            }).into());
        }
        Ok(PatchArea { selection, redraw, cut })
    }).collect()
}

fn coverage(selection: &Mask, cut: &Cut, expansion: u32) -> Result<Pixels, RegionError> {
    let grown = grow(selection, expansion);
    let (width, height) = selection.size();
    let mut data = Vec::with_capacity(grown.data().len());
    data.extend(selection.data().iter().zip(grown.data()).map(|(&picked, &expanded)| {
        if picked != 0 { picked } else { expanded }
    }));
    let mask = ImageBuffer::<Luma<u8>, _>::from_raw(width, height, data).expect("validated mask buffer");
    let (x, y, width, height) = cut.rect;
    let fragment = imageops::crop_imm(&mask, x, y, width, height);
    let (width, height) = cut.target;
    let data = imageops::resize(&*fragment, width, height, imageops::FilterType::Nearest).into_raw();
    if !data.iter().any(|&value| value != 0) {
        return Err(RegionError::too_small("mask: native resolution"));
    }
    Ok(Pixels { width, height, channels: 1, data })
}

fn marked_prompt(spec: &RegionSpec) -> String {
    let instruction = match spec.operation {
        RegionOperation::Remove => "Remove the object in the marked region and reconstruct its background.",
        RegionOperation::Fill | RegionOperation::Extend => "Fill the marked region, continuing the surrounding image.",
        RegionOperation::Add => "Add the requested content in the marked region.",
        RegionOperation::Replace => "Replace the content in the marked region as requested.",
        RegionOperation::Edit => "Apply the requested edit in the marked region.",
        RegionOperation::Refine => "Refine the existing content in the marked region.",
    };
    format!("{instruction} The reference marks the region in magenta; do not reproduce the mark. {}", spec.options.prompt)
}

fn region_request(source: &Pixels, patch: &PatchArea, spec: &RegionSpec, model: &Resolved, step: Step, seed: u64) -> Result<Request, RegionError> {
    let options = &spec.options;
    let cut = &patch.cut;
    let cropped = crop(source, cut)?;
    let (width, height) = cut.target;
    let data = cropped.data.chunks_exact(4).flat_map(|pixel| pixel[..3].iter().copied()).collect();
    let canonical = Pixels { width, height, channels: 3, data };
    let native = matches!(step, Step::NativeMask);
    let (operation, prompt) = if native { (Operation::Fill, options.prompt.clone()) } else { (Operation::Edit, marked_prompt(spec)) };
    let mut request = Request::new(
        &model.family.id, operation, prompt, width, height, options.steps.unwrap_or(model.family.defaults.steps), seed,
    );
    let mask = coverage(&patch.selection, cut, spec.settings.expansion)?;
    if native {
        request.mask = Some(EngineMask { image: mask });
    } else {
        let mut marked = canonical.clone();
        for (pixel, covered) in marked.data.chunks_exact_mut(3).zip(mask.data) {
            if covered != 0 {
                pixel.copy_from_slice(&MARK);
            }
        }
        request.references.push(Reference { image: marked, weight: 1.0 });
    }
    request.source = Some(Source { image: canonical, strength: options.strength });
    request.negative = options.negative.clone();
    request.guidance = options.guidance;
    request.sampler = options.sampler.clone();
    request.scheduler = options.scheduler.clone();
    request.raw = options.raw.clone();
    Ok(request)
}

fn onto_canvas(source: &Pixels, mut generated: Pixels, cut: &Cut) -> Result<Pixels, RegionError> {
    require_size((generated.width, generated.height), cut.target)
        .map_err(|error| RegionError::failed(error.detail))?;
    if generated.channels == 3 {
        if generated.data.len() != generated.width as usize * generated.height as usize * 3 {
            return Err(RegionError::failed("engine output: RGB byte count"));
        }
        generated.data = generated.data.chunks_exact(3).flat_map(|pixel| [pixel[0], pixel[1], pixel[2], 255]).collect();
        generated.channels = 4;
    }
    let fragment = uncrop(&generated, cut).map_err(|error| RegionError::failed(error.detail))?;
    let mut full = source.clone();
    let (x, y, width, height) = cut.rect;
    let row_bytes = width as usize * 4;
    for (row, pixels) in (y..y + height).zip(fragment.data.chunks_exact(row_bytes)) {
        let offset = (row * source.width + x) as usize * 4;
        full.data[offset..offset + row_bytes].copy_from_slice(pixels);
    }
    Ok(full)
}

fn merge_patch(merged: &mut Pixels, stitched: &Pixels, selection: &Mask, weights: &Weights, best: &mut [f32]) {
    for ((((target, pixel), used), &weight), &picked) in merged.data.chunks_exact_mut(4).zip(stitched.data.chunks_exact(4))
        .zip(best).zip(&weights.data).zip(selection.data())
    {
        // A component owns its selection even when another component's feather overlaps it.
        let priority = if picked != 0 { 2.0 + weight } else { weight };
        if priority > *used {
            target.copy_from_slice(pixel);
            *used = priority;
        }
    }
}

struct RegionProgress<'a> {
    progress: &'a ProgressFn,
    pass: usize,
    passes: usize,
    step: Step,
}

impl Sink for RegionProgress<'_> {
    fn progress(&mut self, progress: Progress) {
        let pct = ((self.pass as f32 + progress.fraction.clamp(0.0, 1.0)) * 100.0 / self.passes as f32).round() as u32;
        (self.progress)(json!({
            "stage": create::stage_name(progress.stage), "step": progress.step, "steps": progress.steps,
            "pct": pct, "region_step": self.step.name(),
        }));
    }

    fn preview(&mut self, _: &Pixels) {}
}

type Detector<'a> = dyn Fn(&Pixels, (u32, u32)) -> Result<Mask, RegionError> + Sync + 'a;

pub(crate) fn run_region(
    deps: &Deps, source: &Pixels, selection: &Mask, spec: &RegionSpec, progress: &ProgressFn,
) -> Result<RegionRun, RegionError> {
    run_with_detector(deps, source, selection, spec, progress, None)
}

fn run_with_detector(
    deps: &Deps, source: &Pixels, selection: &Mask, spec: &RegionSpec, progress: &ProgressFn, detector: Option<&Detector<'_>>,
) -> Result<RegionRun, RegionError> {
    let cancel = CancelFlag::new();
    let told = cancel.clone();
    jobs::on_cancel(move || told.request(CancelKind::Abandon));
    let check_cancel = || {
        if cancel.abandoned() { Err(RegionError::from(CreateError::from(EngineError::Cancelled))) } else { Ok(()) }
    };
    check_cancel()?;
    require_rgba(source)?;
    progress(json!({ "stage": "preparing" }));
    let (model, ladder) = supported(deps, selection, (source.width, source.height), spec, detector.is_some())?;
    let patches = plan_areas(source, selection, spec, &model)?;
    let settings = AreaSettings::from(&spec.settings);
    let entire_area = area(selection, &settings);
    let version = deps.engines.version_named(&model.model.engine).ok_or_else(|| RegionError::failed(&model.model.engine))?;
    let loras: Vec<_> = spec.options.loras.iter().map(|lora| (lora.asset.clone(), lora.weight)).collect();
    let seed = spec.options.seed.map_or_else(create::new_seed, |seed| create::seed_of(seed, 0));
    let mut origin = Origin {
        engine: model.model.engine.clone(), engine_version: version, model: spec.options.model.clone(),
        family: model.family.id.clone(), place: match model.place { Place::Local => "local", Place::Cloud => "cloud" }.into(),
        seed, settings: Default::default(),
    };
    let mut timings = Timings::default();
    let mut attempts = Vec::new();
    let mut accepted_image = None;
    let mut sink = RegionProgress { progress, pass: 0, passes: patches.len() * ladder.len(), step: ladder[0] };
    for step in ladder {
        sink.step = step;
        let mut merged = source.clone();
        let mut best = vec![0.0; selection.data().len()];
        for patch in &patches {
            check_cancel()?;
            let mut request = region_request(source, patch, spec, &model, step, seed)?;
            let current = create::prepare_canvas_request(deps, &spec.options.model, &mut request, &loras)?;
            if current.model.engine != model.model.engine || current.model.set != model.model.set || current.family != model.family {
                return Err(RegionError::failed(&spec.options.model));
            }
            progress(json!({ "stage": "waiting_card", "region_step": step.name() }));
            deps.engines.plan(&model.model, &request).map_err(CreateError::from)?;
            let output = deps.engines.run_phased(&model.model, &request, &cancel, &mut sink, &|| {
                progress(json!({ "stage": "starting_engine", "region_step": step.name() }));
            }).map_err(CreateError::from)?;
            check_cancel()?;
            origin.seed = output.seed;
            origin.settings = output.settings;
            timings.load_ms += output.timings.load_ms;
            timings.steps_ms += output.timings.steps_ms;
            timings.decode_ms += output.timings.decode_ms;

            let full = onto_canvas(source, output.image, &patch.cut)?;
            let matched = match_colour(source, &full, &patch.redraw, &patch.selection)?;
            let weights = blend_weights(&patch.selection, &settings, spec.options.strength);
            let stitched = stitch(source, &matched, &weights)?;
            merge_patch(&mut merged, &stitched, &patch.selection, &weights, &mut best);
            sink.pass += 1;
        }
        let mut checks = Vec::new();
        if let (Some(point), Some(detector)) = (spec.point, detector) {
            let mut removal = None;
            for patch in &patches {
                check_cancel()?;
                let width = source.width as usize;
                let covered = patch.selection.data();
                let point = if covered[point.1 as usize * width + point.0 as usize] != 0 {
                    point
                } else {
                    let index = covered.iter().position(|&pixel| pixel != 0).ok_or_else(RegionError::empty_selection)?;
                    ((index % width) as u32, (index / width) as u32)
                };
                let measured = removed(&patch.selection, &detector(&merged, point)?)?;
                if removal.as_ref().is_none_or(|worst: &super::CheckResult| measured.value > worst.value) {
                    removal = Some(measured);
                }
            }
            checks.push(removal.ok_or_else(RegionError::empty_selection)?);
        }
        checks.push(seamless(&merged, &entire_area)?);
        checks.push(untouched_outside(source, &merged, &entire_area)?);
        let passed = checks.iter().all(|check| check.passed);
        attempts.push(RegionAttempt { step: step.name(), checks });
        if passed {
            accepted_image = Some(merged);
            break;
        }
    }
    check_cancel()?;
    let accepted = accepted_image.is_some();
    let mut options = spec.options.clone();
    options.seed = Some(seed);
    options.steps = Some(options.steps.unwrap_or(model.family.defaults.steps));
    let mut recipe = json!({
        "model": options.model, "prompt": options.prompt, "negative": options.negative,
        "operation": spec.operation, "options": options, "area": spec.settings, "point": spec.point,
        "ladder_lora": spec.ladder_lora, "attempts": attempts,
    });
    if !accepted {
        let last = attempts.last().ok_or_else(|| RegionError::failed("attempts"))?;
        let check = last.checks.iter().find(|check| !check.passed).ok_or_else(|| RegionError::failed("checks"))?;
        let detail = format!("{} / {}", last.step, check.name);
        progress(json!({ "stage": "saving", "pct": 100, "msg": t!("region-to-check", detail = detail) }));
        recipe["review"] = json!({ "step": last.step, "check": check.name, "value": check.value, "limit": check.limit });
    }
    Ok(RegionRun { image: accepted_image.unwrap_or_else(|| source.clone()), accepted, attempts, recipe, origin, timings })
}

pub(crate) async fn enqueue_region(
    deps: &Deps, source_work: String, pid: Option<String>, selection: Mask, spec: RegionSpec,
) -> Result<String, RegionError> {
    let preflight = deps.clone();
    let work_id = source_work.clone();
    let (path, size, selection, spec) = tokio::task::spawn_blocking(crate::app::carry(move || {
        let path = preflight.library.image(&work_id)?;
        let size = file_size(&path)?;
        supported(&preflight, &selection, size, &spec, false)?;
        Ok::<_, RegionError>((path, size, selection, spec))
    })).await.map_err(|_| RegionError::failed("source_work"))??;
    let meta = JobMeta::new(JobKind::Edit, pid.as_deref()).with_info(json!({ "source_work": source_work }));
    let deps = deps.clone();
    let queue = deps.jobs.clone();
    let work = move |progress: ProgressFn| {
        let pixels = library::read_pixels(&path, 4)?;
        require_size((pixels.width, pixels.height), size)?;
        let run = super::run_region(&deps, &pixels, &selection, &spec, &progress)?;
        publish(&deps.library, source_work, pid, spec.operation, spec.options.prompt, run, &progress)
    };
    queue.enqueue(meta, Box::new(crate::app::carry_job(move |progress| {
        work(progress).map_err(|error: RegionError| {
            if error.code == EngineError::Cancelled.code() {
                jobs::CANCELLED.to_owned()
            } else {
                jobs::fail_details(json!({ "code": error.code }));
                error.localize()
            }
        })
    }))).await.map_err(|_| RegionError::failed("queue"))
}

fn publish(
    library: &Library, source_work: String, project: Option<String>, operation: RegionOperation, prompt: String,
    mut run: RegionRun, progress: &ProgressFn,
) -> Result<Value, RegionError> {
    if run.accepted {
        progress(json!({ "stage": "saving", "pct": 100 }));
    }
    if jobs::current().is_some_and(|job| job.is_cancelled()) {
        return Err(CreateError::from(EngineError::Cancelled).into());
    }
    run.recipe["source_work"] = json!(source_work);
    let work = library.add(NewWork {
        image: run.image, shared_text: prompt.clone(), recipe: run.recipe, prompt, operation: operation.name().into(),
        origin: run.origin, timings: run.timings, parent: Some(Parent { work: source_work, relation: "region_edit".into() }),
        task: None, project, purpose: (!run.accepted).then(|| REVIEW_PURPOSE.into()),
    })?;
    let status = if run.accepted { "accepted" } else { "to_check" };
    Ok(json!({ "work": work.id, "work_id": work.id, "status": status, "attempts": run.attempts }))
}

#[cfg(test)]
mod tests;
