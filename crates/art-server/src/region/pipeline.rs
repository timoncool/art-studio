use std::path::Path;

use art_engine_api::{
    CancelFlag, CancelKind, EngineError, Mask as EngineMask, MaskSupport, Operation, Pixels, Place, Progress,
    Reference, Request, Sink, SizeRule, Source, Timings,
};
use image::{imageops, ImageBuffer, Luma};
use serde_json::{json, Value};

use super::{
    area, blend_weights, crop, extent, grow, match_colour, plan_cut, removed, require_rgba, require_size, seamless,
    stitch, uncrop, untouched_outside, AreaSettings, Cut, Mask, RegionAttempt, RegionError, RegionOperation, RegionRun,
    RegionSpec, Weights,
};
use super::area::dilated_data;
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
    ReferenceOnly,
    Img2Img,
}

impl Step {
    fn name(self) -> &'static str {
        match self {
            Self::NativeMask => "native_mask",
            Self::MarkedReference => "marked_reference",
            Self::ReferenceOnly => "reference_only",
            Self::Img2Img => "img2img",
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
    let size = crate::library::dimensions(path).map_err(|error| LibraryError::Image(error.to_string()))?;
    bounded(size)?;
    Ok(size)
}

pub(crate) struct QueuedMask {
    mask: Mask,
    input: Option<String>,
    source_input: Option<String>,
}

impl From<Mask> for QueuedMask {
    fn from(mask: Mask) -> Self {
        Self { mask, input: None, source_input: None }
    }
}

impl QueuedMask {
    pub(crate) fn with_source_input(mut self, source_input: Option<String>) -> Self {
        self.source_input = source_input;
        self
    }
}

pub(crate) fn read_selection(library: &Library, input: String) -> Result<QueuedMask, RegionError> {
    let path = library.input(&input)?;
    let size = file_size(&path)?;
    let mask = library::read_pixels(&path, 1)?;
    require_size((mask.width, mask.height), size)?;
    Ok(QueuedMask { mask: Mask::new(mask.width, mask.height, mask.data)?, input: Some(input), source_input: None })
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
    if spec.operation != RegionOperation::Extend && caps.edit_by_words && caps.references >= 1 {
        ladder.push(Step::MarkedReference);
    }
    if ladder.is_empty() && spec.operation != RegionOperation::Extend {
        if caps.refine {
            ladder.push(Step::Img2Img);
        } else if caps.create && caps.references >= 1 {
            ladder.push(Step::ReferenceOnly);
        }
    }
    // A generic LoRA capability does not identify an operation-specific removal or inpaint setup.
    if ladder.is_empty() || spec.ladder_lora.is_some() {
        let feature = if spec.ladder_lora.is_some() { "ladder_lora" } else if spec.operation == RegionOperation::Extend { "native mask" } else { "mask / edit_by_words + references / refine / create + references" };
        return Err(RegionError::new("region_unsupported", format!("{}: {feature}", family.id)));
    }
    if matches!(ladder.as_slice(), [Step::Img2Img]) {
        if let Some(max) = caps.max_refine_strength.filter(|max| options.strength > *max) {
            return Err(CreateError::from(EngineError::OutOfRange {
                field: "source.strength".into(),
                min: Some(0.0),
                max: Some((f64::from(max) * 1e4).round() / 1e4),
            }).into());
        }
    }
    if spec.operation == RegionOperation::Remove && !has_detector {
        return Err(RegionError::new("region_detector_unavailable", spec.operation.name()));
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
    picked: Mask,
    redraw: Mask,
    bounds: Rect,
    cut: Cut,
    weights: Weights,
}

type Rect = (u32, u32, u32, u32);

fn rect_data<T: Copy>(data: &[T], stride: u32, (x, y, width, height): Rect) -> Vec<T> {
    let (stride, x, width) = (stride as usize, x as usize, width as usize);
    (y..y + height).flat_map(|row| {
        let offset = row as usize * stride + x;
        data[offset..offset + width].iter().copied()
    }).collect()
}

fn cropped_mask(mask: &Mask, rect: Rect) -> Result<Mask, RegionError> {
    Mask::new(rect.2, rect.3, rect_data(mask.data(), mask.size().0, rect))
}

fn local_weights(selection: &Mask, bounds: Rect, settings: &AreaSettings, strength: f32) -> Result<Weights, RegionError> {
    let (canvas_width, canvas_height) = selection.size();
    let (x, y, width, height) = bounds;
    let halo = settings.softness * 3;
    let left = x.saturating_sub(halo);
    let top = y.saturating_sub(halo);
    let right = (x + width + halo).min(canvas_width);
    let bottom = (y + height + halo).min(canvas_height);
    // The halo keeps the blur's edge normalization tied to the actual canvas, not the redraw bounds.
    let padded = cropped_mask(selection, (left, top, right - left, bottom - top))?;
    let weights = blend_weights(&padded, settings, strength);
    Ok(Weights { size: (width, height), data: rect_data(&weights.data, weights.size.0, (x - left, y - top, width, height)) })
}

fn plan_areas(
    source: &Pixels, selection: &Mask, spec: &RegionSpec, model: &Resolved, step: Step, check_cancel: &impl Fn() -> Result<(), RegionError>,
) -> Result<Vec<PatchArea>, RegionError> {
    let settings = AreaSettings::from(&spec.settings);
    let defaults = &model.family.defaults;
    bounded((defaults.width, defaults.height))?;
    let size = &model.family.size;
    let multiple = size.multiple.max(1);
    let min_side = size.min_side.max(1).checked_next_multiple_of(multiple)
        .ok_or_else(|| RegionError::invalid("cut: model size grid exceeds the pixel dimension range"))?;
    let max_side = size.max_side.min(MAX_SIDE) / multiple * multiple;
    let max_pixels = if size.max_pixels == 0 { MAX_PIXELS } else { size.max_pixels.min(MAX_PIXELS) };
    let grid = SizeRule { min_side, max_side, multiple, max_pixels };
    if !grid.accepts(min_side, min_side) {
        return Err(RegionError::invalid(format!(
            "cut: no usable size on the model grid (min {min_side}, max {max_side}, step {multiple}, pixel limit {max_pixels})"
        )));
    }
    let native_side = defaults.width.max(defaults.height).max(multiple);
    selections(selection, spec.settings.each_area)?.into_iter().map(|selection| {
        check_cancel()?;
        let redraw = area(&selection, &settings);
        let mut cut = plan_cut((source.width, source.height), &redraw, spec.settings.context.into(), native_side, multiple)?;
        cut.target = grid.nearest(cut.target.0, cut.target.1);
        let bounds = redraw.bounds().ok_or_else(RegionError::empty_selection)?;
        let picked = cropped_mask(&selection, bounds)?;
        let redraw = cropped_mask(&redraw, bounds)?;
        // Refine already applies denoising strength; a second inward ramp would erase thin strokes.
        // Reference-only models have no denoising input: strength controls compositing instead.
        let mut weights = match step {
            Step::NativeMask | Step::MarkedReference => local_weights(&selection, bounds, &settings, spec.options.strength)?,
            Step::Img2Img | Step::ReferenceOnly => local_weights(&selection, bounds, &settings, 1.0)?,
        };
        if matches!(step, Step::ReferenceOnly) {
            for weight in &mut weights.data {
                *weight *= spec.options.strength;
            }
        }
        Ok(PatchArea { selection, picked, redraw, bounds, cut, weights })
    }).collect()
}

fn coverage(selection: &Mask, cut: &Cut, expansion: u32, step: Step) -> Result<Pixels, RegionError> {
    let picked = selection.data();
    let data = match step {
        Step::NativeMask => {
            let grown = grow(selection, expansion);
            picked.iter().zip(grown.data()).map(|(&picked, &expanded)| {
                if picked != 0 { picked } else { expanded }
            }).collect()
        }
        Step::MarkedReference | Step::ReferenceOnly => dilated_data(selection, expansion, |nearest| picked[nearest]),
        Step::Img2Img => picked.to_vec(),
    };
    let (left, top, cut_width, cut_height) = cut.rect;
    let (width, height) = cut.target;
    let reduced_width = cut_width.min(width);
    let reduced_height = cut_height.min(height);
    let stride = selection.size().0 as usize;
    // Each reduced cell retains the strongest coverage among the source pixels it overlaps.
    let fragment = ImageBuffer::from_fn(reduced_width, reduced_height, |x, y| {
        let x0 = left + x * cut_width / reduced_width;
        let x1 = left + ((x + 1) * cut_width).div_ceil(reduced_width);
        let y0 = top + y * cut_height / reduced_height;
        let y1 = top + ((y + 1) * cut_height).div_ceil(reduced_height);
        let mut strongest = 0;
        for row in y0..y1 {
            let offset = row as usize * stride;
            for &value in &data[offset + x0 as usize..offset + x1 as usize] {
                strongest = strongest.max(value);
            }
        }
        Luma([strongest])
    });
    let data = if fragment.dimensions() == cut.target {
        fragment.into_raw()
    } else {
        imageops::resize(&fragment, width, height, imageops::FilterType::Nearest).into_raw()
    };
    if !data.iter().any(|&value| value != 0) {
        return Err(RegionError::too_small("mask: native resolution"));
    }
    Ok(Pixels { width, height, channels: 1, data })
}

fn marked_prompt(spec: &RegionSpec, graded: bool) -> String {
    let instruction = match spec.operation {
        RegionOperation::Remove => "Remove the object in the marked region and reconstruct its background.",
        RegionOperation::Fill | RegionOperation::Extend => "Fill the marked region, continuing the surrounding image.",
        RegionOperation::Add => "Add the requested content in the marked region.",
        RegionOperation::Replace => "Replace the content in the marked region as requested.",
        RegionOperation::Edit => "Apply the requested edit in the marked region.",
        RegionOperation::Refine => "Refine the existing content in the marked region.",
    };
    let gradations = if graded {
        " Fainter magenta indicates a weaker edit; solid magenta indicates full coverage."
    } else {
        ""
    };
    format!("{instruction} The reference marks the region in magenta; do not reproduce the mark.{gradations} {}", spec.options.prompt)
}

fn region_request(source: &Pixels, patch: &PatchArea, spec: &RegionSpec, model: &Resolved, step: Step, seed: u64) -> Result<Request, RegionError> {
    let options = &spec.options;
    let cut = &patch.cut;
    let cropped = crop(source, cut)?;
    let (width, height) = cut.target;
    let (rgba_pixels, _) = cropped.data.as_chunks::<4>();
    let data = rgba_pixels.iter().flat_map(|&[r, g, b, _]| [r, g, b]).collect();
    let canonical = Pixels { width, height, channels: 3, data };
    let local_prompt = || {
        if spec.operation == RegionOperation::Remove {
            format!("Reconstruct the unobstructed background, matching the surroundings. {}", options.prompt)
        } else {
            options.prompt.clone()
        }
    };
    let (operation, prompt, mask) = match step {
        Step::NativeMask => {
            let mask = coverage(&patch.selection, cut, spec.settings.expansion, step)?;
            (Operation::Fill, local_prompt(), Some(mask))
        }
        Step::Img2Img => (Operation::Refine, local_prompt(), None),
        Step::MarkedReference | Step::ReferenceOnly => {
            let mask = coverage(&patch.selection, cut, spec.settings.expansion, step)?;
            let graded = mask.data.iter().any(|&covered| (1..255).contains(&covered));
            let operation = if matches!(step, Step::ReferenceOnly) { Operation::Create } else { Operation::Edit };
            (operation, marked_prompt(spec, graded), Some(mask))
        }
    };
    let mut request = Request::new(
        &model.family.id, operation, prompt, width, height, options.steps.unwrap_or(model.family.defaults.steps), seed,
    );
    match (step, mask) {
        (Step::NativeMask, Some(mask)) => request.mask = Some(EngineMask { image: mask }),
        (Step::MarkedReference | Step::ReferenceOnly, Some(mask)) => {
            let mut marked = canonical.clone();
            let (marked_pixels, _) = marked.data.as_chunks_mut::<3>();
            for (pixel, covered) in marked_pixels.iter_mut().zip(mask.data) {
                if covered != 0 {
                    // Preserve the object's appearance beneath the mark when no clean source is supplied.
                    let covered = if matches!(step, Step::ReferenceOnly) { u32::from(covered).div_ceil(2) } else { u32::from(covered) };
                    for (channel, mark) in pixel.iter_mut().zip(MARK) {
                        let mixed = u32::from(*channel) * (255 - covered) + u32::from(mark) * covered;
                        *channel = ((mixed + 127) / 255) as u8;
                    }
                }
            }
            request.references.push(Reference { image: marked, weight: 1.0 });
        }
        _ => {}
    }
    if !matches!(step, Step::ReferenceOnly) {
        request.source = Some(Source { image: canonical, strength: options.strength });
    }
    request.negative = options.negative.clone();
    request.guidance = options.guidance;
    request.sampler = options.sampler.clone();
    request.scheduler = options.scheduler.clone();
    request.raw = options.raw.clone();
    Ok(request)
}

fn pixels_in_rect(image: &Pixels, (x, y, width, height): Rect) -> Pixels {
    let data = rect_data(&image.data, image.width * 4, (x * 4, y, width * 4, height));
    Pixels { width, height, channels: 4, data }
}

fn redraw_pixels(mut generated: Pixels, cut: &Cut, bounds: Rect) -> Result<Pixels, RegionError> {
    require_size((generated.width, generated.height), cut.target)
        .map_err(|error| RegionError::failed(error.detail))?;
    if generated.channels == 3 {
        if generated.data.len() != generated.width as usize * generated.height as usize * 3 {
            return Err(RegionError::failed("engine output: RGB byte count"));
        }
        let (rgb_pixels, _) = generated.data.as_chunks::<3>();
        generated.data = rgb_pixels.iter().flat_map(|&[r, g, b]| [r, g, b, 255]).collect();
        generated.channels = 4;
    }
    let fragment = uncrop(&generated, cut).map_err(|error| RegionError::failed(error.detail))?;
    let (x, y, width, height) = bounds;
    Ok(pixels_in_rect(&fragment, (x - cut.rect.0, y - cut.rect.1, width, height)))
}

fn match_patch_colour(source: &Pixels, mut generated: Pixels, redraw: &Mask, picked: &Mask) -> Result<Pixels, RegionError> {
    let mut background = None;
    let mut sums = [0_u64; 3];
    let mut count = 0;
    for (index, (&covered, &selected)) in redraw.data().iter().zip(picked.data()).enumerate() {
        if covered == 0 || selected != 0 {
            continue;
        }
        let at = index * 4;
        let rgb = &source.data[at..at + 3];
        if *background.get_or_insert(rgb) != rgb {
            return match_colour(source, &generated, redraw, picked);
        }
        for (sum, &channel) in sums.iter_mut().zip(&generated.data[at..at + 3]) {
            *sum += u64::from(channel);
        }
        count += 1;
    }
    let Some(background) = background else { return Ok(generated) };
    // A flat source ring only supplies a mean; zero contrast gain would erase the generated subject.
    let shifts: [f64; 3] = std::array::from_fn(|channel| f64::from(background[channel]) - sums[channel] as f64 / f64::from(count));
    let (generated_pixels, _) = generated.data.as_chunks_mut::<4>();
    for (pixel, &covered) in generated_pixels.iter_mut().zip(redraw.data()) {
        if covered != 0 {
            for (channel, shift) in pixel.iter_mut().zip(shifts) {
                *channel = (f64::from(*channel) + shift).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    Ok(generated)
}

fn merge_patch(merged: &mut Pixels, stitched: &Pixels, patch: &PatchArea, best: &mut [f32]) {
    let (x, y, width, height) = patch.bounds;
    let width = width as usize;
    let (merged_pixels, _) = merged.data.as_chunks_mut::<4>();
    let (stitched_pixels, _) = stitched.data.as_chunks::<4>();
    for row in 0..height as usize {
        let start = (y as usize + row) * merged.width as usize + x as usize;
        for column in 0..width {
            let index = row * width + column;
            let target = start + column;
            // A component owns its selection even when another component's feather overlaps it.
            let weight = patch.weights.data[index];
            let priority = if patch.picked.data()[index] != 0 { 2.0 + weight } else { weight };
            if priority > best[target] {
                merged_pixels[target] = stitched_pixels[index];
                best[target] = priority;
            }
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
    let detect = |pixels: &Pixels, point| {
        let data = deps.vision.point_mask(pixels, point)
            .map_err(|error| RegionError::new("region_detector_unavailable", error.code))?;
        Mask::new(pixels.width, pixels.height, data)
    };
    let detector = deps.vision.supports_points().then_some(&detect as &Detector<'_>);
    run_with_detector(deps, source, selection, spec, progress, detector)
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
    let patches = plan_areas(source, selection, spec, &model, ladder[0], &check_cancel)?;
    let settings = AreaSettings::from(&spec.settings);
    let entire_area = area(selection, &settings);
    let loras: Vec<_> = spec.options.loras.iter().map(|lora| (lora.asset.clone(), lora.weight)).collect();
    let base_seed = spec.options.seed.map_or_else(create::new_seed, |seed| create::seed_of(seed, 0));
    let mut engine_result = None;
    let mut timings = Timings::default();
    let mut attempts = Vec::new();
    let mut accepted_image = None;
    let mut sink = RegionProgress { progress, pass: 0, passes: patches.len() * ladder.len(), step: ladder[0] };
    for (index, step) in ladder.into_iter().enumerate() {
        let seed = create::seed_of(base_seed, index as u32);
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
            let (output, version) = deps.engines.run_phased_with_build(&model.model, &request, &cancel, &mut sink, &|| {
                progress(json!({ "stage": "starting_engine", "region_step": step.name() }));
            }).map_err(CreateError::from)?;
            check_cancel()?;
            engine_result = Some((version, output.seed, output.settings));
            timings.load_ms += output.timings.load_ms;
            timings.steps_ms += output.timings.steps_ms;
            timings.decode_ms += output.timings.decode_ms;

            let original = pixels_in_rect(source, patch.bounds);
            let generated = redraw_pixels(output.image, &patch.cut, patch.bounds)?;
            let matched = match_patch_colour(&original, generated, &patch.redraw, &patch.picked)?;
            let stitched = stitch(&original, &matched, &patch.weights)?;
            merge_patch(&mut merged, &stitched, patch, &mut best);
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
    options.seed = Some(base_seed);
    options.steps = Some(options.steps.unwrap_or(model.family.defaults.steps));
    let mut recipe = json!({
        "kind": "region_edit",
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
    let (engine_version, seed, settings) = engine_result.ok_or_else(|| RegionError::failed("engine result"))?;
    let origin = Origin {
        engine: model.model.engine, engine_version, model: spec.options.model.clone(), family: model.family.id,
        place: match model.place { Place::Local => "local", Place::Cloud => "cloud" }.into(), seed, settings,
    };
    let image = accepted_image.unwrap_or_else(|| source.clone());
    Ok(RegionRun { image, accepted, attempts, recipe, origin, timings })
}

pub(crate) async fn enqueue_region(
    deps: &Deps, source_work: String, pid: Option<String>, selection: impl Into<QueuedMask>, spec: RegionSpec,
) -> Result<String, RegionError> {
    enqueue(deps, source_work, pid, selection.into(), spec, None).await
}

pub(crate) async fn enqueue_region_for_feed(
    deps: &Deps, source_work: String, pid: Option<String>, selection: QueuedMask, spec: RegionSpec, task: String,
) -> Result<String, RegionError> {
    enqueue(deps, source_work, pid, selection, spec, Some(task)).await
}

async fn enqueue(
    deps: &Deps, source_work: String, pid: Option<String>, selection: QueuedMask, spec: RegionSpec, feed_task: Option<String>,
) -> Result<String, RegionError> {
    let QueuedMask { mask: selection, input, source_input } = selection;
    let preflight = deps.clone();
    let work_id = source_work.clone();
    let (path, size, selection, spec, input, source_input) = tokio::task::spawn_blocking(crate::app::carry(move || {
        let path = preflight.library.image(&work_id)?;
        let size = file_size(&path)?;
        supported(&preflight, &selection, size, &spec, preflight.vision.supports_points())?;
        let path = if let Some(input) = &source_input {
            let composite = preflight.library.input(input)?;
            require_size(file_size(&composite)?, size)?;
            // Decode before queueing so a corrupt upload does not launch a job.
            // Retain its file path rather than keeping a full raster in each waiting job.
            let pixels = library::read_pixels(&composite, 4)?;
            require_size((pixels.width, pixels.height), size)?;
            require_rgba(&pixels)?;
            composite
        } else {
            path
        };
        let input = if let Some(input) = input {
            input
        } else {
            let png = art_media::encode_raw(selection.data(),size.0,size.1,1,art_media::Format::Png,None)
                .map_err(|error| LibraryError::Image(error.to_string()))?;
            preflight.library.add_input(&png)?.id
        };
        Ok::<_, RegionError>((path, size, selection, spec, input, source_input))
    })).await.map_err(|_| RegionError::failed("source_work"))??;
    let mut info = json!({ "source_work": source_work });
    if let Some(input) = &source_input {
        info["source_input"] = json!(input);
    }
    let meta = JobMeta::new(JobKind::Edit, pid.as_deref()).ahead().with_info(info);
    let deps = deps.clone();
    let queue = deps.jobs.clone();
    let work = move |progress: ProgressFn| {
        let pixels = library::read_pixels(&path, 4)?;
        require_size((pixels.width, pixels.height), size)?;
        let mut run = super::run_region(&deps, &pixels, &selection, &spec, &progress)?;
        run.recipe["mask_input"] = json!(input);
        if let Some(input) = source_input {
            run.recipe["source_input"] = json!(input);
        }
        publish(&deps.library, source_work, pid, spec, run, feed_task, &progress)
    };
    queue.enqueue_with_admission(meta, Box::new(crate::app::carry_job(move |progress| {
        work(progress).map_err(|error: RegionError| {
            if error.code == EngineError::Cancelled.code() {
                jobs::CANCELLED.to_owned()
            } else {
                jobs::fail_details(error.details());
                error.localize()
            }
        })
    }))).await.map_err(|error| match error {
        jobs::AdmissionError::Project(error) => crate::create::CreateError::Project(error.into()).into(),
        jobs::AdmissionError::Queue(_) => RegionError::failed("queue"),
    })
}

fn publish(
    library: &Library, source_work: String, project: Option<String>, spec: RegionSpec,
    mut run: RegionRun, feed_task: Option<String>, progress: &ProgressFn,
) -> Result<Value, RegionError> {
    if run.accepted {
        progress(json!({ "stage": "saving", "pct": 100 }));
    }
    if jobs::current().is_some_and(|job| job.is_cancelled()) {
        return Err(CreateError::from(EngineError::Cancelled).into());
    }
    run.recipe["source_work"] = json!(source_work);
    let prompt = spec.options.prompt;
    let work = library.add(NewWork {
        image: run.image, shared_text: prompt.clone(), recipe: run.recipe, prompt, operation: spec.operation.name().into(),
        origin: run.origin, timings: run.timings, parent: Some(Parent { work: source_work, relation: "region_edit".into() }),
        task: feed_task, project, purpose: (!run.accepted).then(|| REVIEW_PURPOSE.into()),
    })?;
    let status = if run.accepted { "accepted" } else { "to_check" };
    crate::app::publish(json!({ "changed": "works", "work": work.id, "task": work.task, "purpose": work.purpose }));
    let mut result = json!({ "work": work.id, "work_id": work.id, "status": status, "attempts": run.attempts });
    if work.task.is_some() {
        result["seed"] = json!(work.origin.seed);
        result["width"] = json!(work.width);
        result["height"] = json!(work.height);
    }
    Ok(result)
}

#[cfg(test)]
mod tests;
