use std::path::Path;

use art_engine_api::{
    CancelFlag, CancelKind, EngineError, Mask as EngineMask, MaskSupport, Operation, Pixels, Place, Progress,
    Reference, Request, Sink, SizeRule, Source, Timings,
};
use image::{imageops, ImageBuffer, Luma};
use serde_json::{json, Value};

use super::{
    area, blend_weights, crop, extent, grow, match_colour, Context, require_rgba, require_size,
    stitch, uncrop, untouched_outside, AreaSettings, Cut, Mask, RegionAttempt, RegionError, RegionOperation, RegionRun,
    RegionSpec, Weights,
};
use super::area::dilated_data;
use super::cut::plan_cut_bounds;
use crate::app::{cloud_generation::{self, Permit}, Localize};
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
    pub(crate) permits: Vec<Permit>,
    mask: Mask,
    input: Option<String>,
    source_input: Option<String>,
}

impl From<Mask> for QueuedMask {
    fn from(mask: Mask) -> Self {
        Self { mask, input: None, source_input: None, permits: Vec::new() }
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
    Ok(QueuedMask { mask: Mask::new(mask.width, mask.height, mask.data)?, input: Some(input), source_input: None, permits: Vec::new() })
}

fn supported(
    deps: &Deps, selection: &Mask, size: (u32, u32), spec: &RegionSpec,
) -> Result<(Resolved, Step), RegionError> {
    bounded(size)?;
    require_size(selection.size(), size)?;
    selection.bounds().ok_or_else(RegionError::empty_selection)?;
    let options = &spec.options;
    if !(0.0 < options.strength && options.strength <= 1.0) {
        return Err(RegionError::invalid("options.strength ∈ (0, 1]"));
    }
    if spec.settings.context_padding.is_some_and(|padding| padding > 2048) {
        return Err(RegionError::invalid("area.context_padding: 0..=2048 px"));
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
        (RegionOperation::Remove, Some(_)) => return Err(RegionError::invalid("remove.point ∈ selection")),
        (_, Some(_)) => return Err(RegionError::invalid("point: remove")),
        (_, None) => {}
    }
    let model = models::resolve(&deps.engines, &options.model).ok_or_else(|| CreateError::UnknownModel(options.model.clone()))?;
    let family = &model.family;
    if let Some(side) = spec.settings.target_long_side {
        // Reject explicit invalid requests before the queue stores an input.
        let grid = cut_grid(&family.size)?;
        let max = u64::from(grid.max_side).min(grid.max_pixels / u64::from(grid.min_side)) as u32;
        let max = max / grid.multiple * grid.multiple;
        if !(grid.min_side..=max).contains(&side) || !side.is_multiple_of(grid.multiple) {
            return Err(RegionError::invalid(format!(
                "area.target_long_side: {}..={max} px, step {}", grid.min_side, grid.multiple
            )));
        }
    }
    let caps = &family.caps;
    // Choose one supported route, never generate extra candidates to grade a user's edit.
    let step = if spec.ladder_lora.is_some() {
        return Err(RegionError::new("region_unsupported", format!("{}: ladder_lora", family.id)));
    } else if caps.mask == MaskSupport::Native {
        Step::NativeMask
    } else if spec.operation == RegionOperation::Extend {
        return Err(RegionError::new("region_unsupported", format!("{}: native mask", family.id)));
    } else if caps.refine {
        Step::Img2Img
    } else if caps.edit_by_words && caps.references >= 1 {
        Step::MarkedReference
    } else if caps.create && caps.references >= 1 {
        Step::ReferenceOnly
    } else {
        return Err(RegionError::new("region_unsupported", format!("{}: mask / edit_by_words + references / refine / create + references", family.id)));
    };
    if matches!(step, Step::Img2Img) {
        if let Some(max) = caps.max_refine_strength.filter(|max| options.strength > *max) {
            return Err(CreateError::from(EngineError::OutOfRange {
                field: "source.strength".into(),
                min: Some(0.0),
                max: Some((f64::from(max) * 1e4).round() / 1e4),
            }).into());
        }
    }
    Ok((model, step))
}

fn expanded((x, y, w, h): Rect, (width, height): (u32, u32), padding: u32) -> Rect {
    let left = x.saturating_sub(padding);
    let top = y.saturating_sub(padding);
    (left, top, (x + w + padding).min(width) - left, (y + h + padding).min(height) - top)
}

// Share one label plane between components, even when their bounding boxes overlap.
fn selections(selection: &Mask, each_area: bool) -> Result<(Vec<Rect>, Vec<u8>), RegionError> {
    if !each_area {
        return Ok((vec![selection.bounds().ok_or_else(RegionError::empty_selection)?], Vec::new()));
    }
    let (width, height) = selection.size();
    let stride = width as usize;
    let mut labels = vec![0; selection.data().len()];
    let mut boxes = Vec::new();
    let mut stack = Vec::new();
    for start in 0..labels.len() {
        if labels[start] != 0 || selection.data()[start] == 0 {
            continue;
        }
        if boxes.len() == MAX_AREAS {
            return Err(RegionError::invalid(format!("each_area ≤ {MAX_AREAS}")));
        }
        let label = (boxes.len() + 1) as u8;
        let (mut left, mut top, mut right, mut bottom) = (width, height, 0, 0);
        labels[start] = label;
        stack.push(start);
        while let Some(index) = stack.pop() {
            let (x, y) = ((index % stride) as u32, (index / stride) as u32);
            left = left.min(x);
            right = right.max(x + 1);
            top = top.min(y);
            bottom = bottom.max(y + 1);
            let neighbours = [
                (x > 0).then(|| index - 1),
                (x + 1 < width).then(|| index + 1),
                (y > 0).then(|| index - stride),
                (y + 1 < height).then(|| index + stride),
            ];
            for next in neighbours.into_iter().flatten() {
                if labels[next] == 0 && selection.data()[next] != 0 {
                    labels[next] = label;
                    stack.push(next);
                }
            }
        }
        boxes.push((left, top, right - left, bottom - top));
    }
    Ok((boxes, labels))
}

struct PatchArea {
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

// The extra ROI halo keeps Gaussian edge normalization tied to the true canvas.
fn local_weights(padded: &Mask, bounds: Rect, settings: &AreaSettings) -> Result<Weights, RegionError> {
    let weights = blend_weights(padded, settings);
    if weights.size == (bounds.2, bounds.3) {
        return Ok(weights);
    }
    Ok(Weights { size: (bounds.2, bounds.3), data: rect_data(&weights.data, weights.size.0, bounds) })
}

fn cut_grid(size: &SizeRule) -> Result<SizeRule, RegionError> {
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
    Ok(grid)
}

fn plan_areas<'a>(
    source: &Pixels, selection: &'a Mask, spec: &RegionSpec, model: &Resolved, step: Step, check_cancel: &impl Fn() -> Result<(), RegionError>,
) -> Result<impl ExactSizeIterator<Item = Result<PatchArea, RegionError>> + 'a, RegionError> {
    let settings = AreaSettings::from(&spec.settings);
    let defaults = &model.family.defaults;
    bounded((defaults.width, defaults.height))?;
    let grid = cut_grid(&model.family.size)?;
    let multiple = grid.multiple;
    let target_side = spec.settings.target_long_side.unwrap_or_else(|| defaults.width.max(defaults.height).max(multiple));
    let canvas = (source.width, source.height);
    let radius = extent(&settings);
    // Padding is measured from the selection, not added on top of the redraw band.
    let context = match Context::from(&spec.settings) {
        Context::SelectionBounds(px) => Context::SelectionBounds(px.saturating_sub(radius)),
        other => other,
    };
    let (boxes, labels) = selections(selection, spec.settings.each_area)?;
    // Validate every cut before inference, but materialize only one ROI at a time.
    let mut plans = Vec::with_capacity(boxes.len());
    for rect in boxes {
        check_cancel()?;
        let bounds = expanded(rect, canvas, radius);
        let mut cut = plan_cut_bounds(canvas, bounds, context, target_side, multiple)?;
        cut.target = grid.nearest(cut.target.0, cut.target.1);
        plans.push((bounds, cut));
    }
    let strength = spec.options.strength;
    let blend_strength = matches!(step, Step::ReferenceOnly) || model.place == Place::Cloud;
    Ok(plans.into_iter().enumerate().map(move |(index, (bounds, cut))| {
        let halo = expanded(bounds, canvas, settings.softness * 3);
        let (left, top, width, height) = halo;
        let mut data = rect_data(selection.data(), canvas.0, halo);
        if !labels.is_empty() {
            let label = (index + 1) as u8;
            for (y, row) in data.chunks_exact_mut(width as usize).enumerate() {
                let start = (top as usize + y) * canvas.0 as usize + left as usize;
                for (value, &owner) in row.iter_mut().zip(&labels[start..]) {
                    if owner != label { *value = 0; }
                }
            }
        }
        let padded = Mask::new(width, height, data)?;
        let local = (bounds.0 - left, bounds.1 - top, bounds.2, bounds.3);
        let mut weights = local_weights(&padded, local, &settings)?;
        let picked = if halo == bounds { padded } else { cropped_mask(&padded, local)? };
        let redraw = area(&picked, &settings);
        // Source-backed requests apply strength at inference. Reference-only uses opacity.
        if blend_strength {
            for weight in &mut weights.data {
                *weight *= strength;
            }
        }
        Ok(PatchArea { picked, redraw, bounds, cut, weights })
    }))
}

fn coverage(selection: &Mask, (ox, oy, _, _): Rect, cut: &Cut, expansion: u32, step: Step) -> Result<Pixels, RegionError> {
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
    let (roi_width, roi_height) = selection.size();
    let stride = roi_width as usize;
    // Each reduced cell retains the strongest coverage among the source pixels it overlaps.
    let fragment = ImageBuffer::from_fn(reduced_width, reduced_height, |x, y| {
        let x0 = left + x * cut_width / reduced_width;
        let x1 = left + ((x + 1) * cut_width).div_ceil(reduced_width);
        let y0 = top + y * cut_height / reduced_height;
        let y1 = top + ((y + 1) * cut_height).div_ceil(reduced_height);
        // Keep the full cut's sampling grid (including Whole), but read only
        // its intersection with the mask ROI. Everything else is transparent.
        let x0 = x0.saturating_sub(ox);
        let x1 = x1.saturating_sub(ox).min(roi_width);
        let y0 = y0.saturating_sub(oy);
        let y1 = y1.saturating_sub(oy).min(roi_height);
        if x0 >= x1 || y0 >= y1 { return Luma([0]); }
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

// Single-image editors cannot see the reference overlay. Describe the actual
// selection in the input crop, not the full canvas or the feathered paste area.
fn single_input_prompt(spec: &RegionSpec, (x, y, w, h): Rect, (left, top, width, height): Rect) -> String {
    let action = match spec.operation {
        RegionOperation::Remove => "Remove the object there and reconstruct the background.",
        RegionOperation::Refine => "Refine existing details without changing the subject.",
        RegionOperation::Fill | RegionOperation::Extend => "Continue the surrounding scene into this area.",
        RegionOperation::Add | RegionOperation::Replace | RegionOperation::Edit => "Fit the entire change inside this area.",
    };
    let cx = (f64::from(x - left) + f64::from(w) / 2.0) * 100.0 / f64::from(width);
    let cy = (f64::from(y - top) + f64::from(h) / 2.0) * 100.0 / f64::from(height);
    let span_x = f64::from(w) * 100.0 / f64::from(width);
    let span_y = f64::from(h) * 100.0 / f64::from(height);
    format!(
        "Edit only the area centered {cx:.1}% from the left and {cy:.1}% from the top, \
         {span_x:.1}% of image width by {span_y:.1}% of image height. {action} \
         Keep framing, lighting and everything else unchanged. {}",
        spec.options.prompt
    )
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
    let cloud = model.place == Place::Cloud;
    let (operation, prompt, mask) = match step {
        Step::MarkedReference if cloud && model.family.caps.references < 2 => {
            let (x, y, w, h) = patch.picked.bounds().ok_or_else(RegionError::empty_selection)?;
            let region = (patch.bounds.0 + x, patch.bounds.1 + y, w, h);
            (Operation::Edit, single_input_prompt(spec, region, cut.rect), None)
        }
        Step::NativeMask => {
            let mask = coverage(&patch.picked, patch.bounds, cut, spec.settings.expansion, step)?;
            (Operation::Fill, local_prompt(), Some(mask))
        }
        Step::Img2Img => (Operation::Refine, local_prompt(), None),
        Step::MarkedReference | Step::ReferenceOnly => {
            let mask = coverage(&patch.picked, patch.bounds, cut, spec.settings.expansion, step)?;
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
        request.source = Some(Source { image: canonical, strength: if cloud { 1.0 } else { options.strength } });
    }
    request.negative = options.negative.clone();
    request.guidance = options.guidance;
    request.sampler = options.sampler.clone();
    request.scheduler = options.scheduler.clone();
    request.raw = options.raw.clone();
    if cloud {
        // Keep the crop's aspect and choose only tiers declared by this model.
        for param in &model.family.params {
            let distance = |v: &str| -> Option<f64> {
                let (actual, wanted) = match param.key.as_str() {
                    "aspect_ratio" => {
                        let (w, h) = v.split_once(':')?;
                        (w.parse::<f64>().ok()? / h.parse::<f64>().ok()?, f64::from(width) / f64::from(height))
                    }
                    // Auto leaves the provider tier unset. The input crop grid
                    // is not a request for the same output resolution.
                    "resolution" if spec.settings.target_long_side.is_some() => {
                        let side = if let Some(n) = v.strip_suffix('K') { n.parse::<f64>().ok()? * 1024.0 } else { v.parse::<f64>().ok()? };
                        (side, f64::from(width.max(height)))
                    }
                    _ => return None,
                };
                (actual.is_finite() && actual > 0.0).then(|| (actual / wanted).ln().abs())
            };
            if let Some((value, _)) = param.choices.iter().filter_map(|v| Some((v, distance(v)?))).min_by(|a,b| a.1.total_cmp(&b.1)) {
                request.raw.entry(param.key.clone()).or_insert_with(|| json!(value));
            }
        }
    }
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

/// Materialize the same crop, optional second (marked) image and settings as the queue.
/// Only hashes and prices survive this pass, not a second copy of the pixels.
pub(crate) fn cloud_inputs(
    deps: &Deps, work: &str, selection: &QueuedMask, spec: &RegionSpec, session: &cloud_generation::Session,
) -> Result<Vec<(cloud_generation::Item, art_engine_cloud::ConfirmedRequestQuote)>, RegionError> {
    let original = deps.library.image(work)?;
    let size = file_size(&original)?;
    let (model, step) = supported(deps, &selection.mask, size, spec)?;
    if model.place != Place::Cloud || !spec.options.loras.is_empty() { return Err(RegionError::invalid("cloud edit")); }
    let path = if let Some(input) = &selection.source_input { deps.library.input(input)? } else { original };
    require_size(file_size(&path)?, size)?;
    let source = library::read_pixels(&path, 4)?;
    require_rgba(&source)?;
    let seed = spec.options.seed.ok_or_else(|| RegionError::invalid("seed"))?;
    let mut items = Vec::new();
    for patch in plan_areas(&source, &selection.mask, spec, &model, step, &|| Ok(()))? {
        let mut request = region_request(&source, &patch?, spec, &model, step, seed)?;
        create::prepare_canvas_request(deps, &spec.options.model, &mut request, &[])?;
        items.push(cloud_generation::priced(session, &request).ok_or_else(|| RegionError::invalid("cloud_price_unknown"))?);
    }
    Ok(items)
}

pub(crate) fn run_region(
    deps: &Deps, source: &Pixels, selection: &Mask, spec: &RegionSpec, progress: &ProgressFn,
) -> Result<RegionRun, RegionError> {
    run_approved(deps, source, selection, spec, progress, &[])
}

fn run_approved(
    deps: &Deps, source: &Pixels, selection: &Mask, spec: &RegionSpec, progress: &ProgressFn, permits: &[Permit],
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
    let (model, step) = supported(deps, selection, (source.width, source.height), spec)?;
    let patches = plan_areas(source, selection, spec, &model, step, &check_cancel)?;
    if (model.place == Place::Cloud && permits.len() != patches.len()) || (model.place != Place::Cloud && !permits.is_empty()) {
        return Err(RegionError::invalid("cloud_confirmation_required"));
    }
    let mut union = vec![0; selection.data().len()];
    let loras: Vec<_> = spec.options.loras.iter().map(|lora| (lora.asset.clone(), lora.weight)).collect();
    let base_seed = spec.options.seed.map_or_else(|| create::new_model_seed(&spec.options.model), |seed| create::seed_of(seed, 0));
    let mut engine_result = None;
    let mut billed = Some(0_u64);
    let mut timings = Timings::default();
    let mut sink = RegionProgress { progress, pass: 0, passes: patches.len(), step };
    let mut merged = source.clone();
    let mut best = vec![0.0; selection.data().len()];
    for (index, patch) in patches.enumerate() {
        let patch = patch?;
        check_cancel()?;
        // Dilation distributes over union: no full-canvas distance map is needed.
        let (x, y, w, _) = patch.bounds;
        for (row, values) in patch.redraw.data().chunks_exact(w as usize).enumerate() {
            let start = (y as usize + row) * source.width as usize + x as usize;
            for (target, &value) in union[start..].iter_mut().zip(values) {
                *target |= value;
            }
        }
        let mut request = region_request(source, &patch, spec, &model, step, base_seed)?;
        let current = create::prepare_canvas_request(deps, &spec.options.model, &mut request, &loras)?;
        if current.model.engine != model.model.engine || current.model.set != model.model.set || current.family != model.family {
            return Err(RegionError::failed(&spec.options.model));
        }
        progress(json!({ "stage": "waiting_card", "region_step": step.name() }));
        deps.engines.plan(&model.model, &request).map_err(CreateError::from)?;
        let started = || progress(json!({ "stage": "starting_engine", "region_step": step.name() }));
        let (output, version) = if let Some(permit) = permits.get(index) {
            started();
            permit.run(&model.model.set, &request, &cancel, &mut sink)
        } else {
            deps.engines.run_phased_with_build(&model.model, &request, &cancel, &mut sink, &started)
        }.map_err(CreateError::from)?;
        check_cancel()?;
        billed = billed.and_then(|sum| sum.checked_add(output.settings.get("actual_microusd")?.as_u64()?));
        engine_result = Some((version, output.seed, output.settings));
        timings.load_ms += output.timings.load_ms;
        timings.steps_ms += output.timings.steps_ms;
        timings.decode_ms += output.timings.decode_ms;

        let original = pixels_in_rect(source, patch.bounds);
        // Providers return their own resolution tier. Map it directly to the
        // original crop, never rescale the rest of the user's canvas.
        let mut cut = patch.cut;
        if model.place == Place::Cloud { cut.target = (output.image.width, output.image.height); }
        let generated = redraw_pixels(output.image, &cut, patch.bounds)?;
        let matched = match_patch_colour(&original, generated, &patch.redraw, &patch.picked)?;
        let stitched = stitch(&original, &matched, &patch.weights)?;
        merge_patch(&mut merged, &stitched, &patch, &mut best);
        sink.pass += 1;
    }
    check_cancel()?;
    // Only enforce the mask contract. High-contrast edges and the subject are artistic choices.
    let entire_area = Mask::new(source.width, source.height, union)?;
    let outside = untouched_outside(source, &merged, &entire_area)?;
    if !outside.passed {
        return Err(RegionError::failed("region outside mask"));
    }
    let attempts = vec![RegionAttempt { step: step.name(), checks: vec![outside] }];
    let mut options = spec.options.clone();
    options.seed = Some(base_seed);
    options.steps = Some(options.steps.unwrap_or(model.family.defaults.steps));
    let recipe = json!({
        "kind": "region_edit",
        "model": options.model, "prompt": options.prompt, "negative": options.negative,
        "operation": spec.operation, "options": options, "area": spec.settings, "point": spec.point,
        "ladder_lora": spec.ladder_lora, "attempts": attempts,
    });
    let (engine_version, seed, mut settings) = engine_result.ok_or_else(|| RegionError::failed("engine result"))?;
    // A partial charge for the last patch is not the cost of the work.
    if let Some(total) = billed {
        settings.insert("actual_microusd".into(), json!(total));
    } else {
        settings.remove("actual_microusd");
    }
    let origin = Origin {
        engine: model.model.engine, engine_version, model: spec.options.model.clone(), family: model.family.id,
        place: match model.place { Place::Local => "local", Place::Cloud => "cloud" }.into(), seed, settings,
    };
    Ok(RegionRun { image: merged, attempts, recipe, origin, timings })
}

pub(crate) async fn enqueue_region(
    deps: &Deps, source_work: String, pid: Option<String>, selection: impl Into<QueuedMask>, spec: RegionSpec,
) -> Result<String, RegionError> {
    enqueue_region_request(deps, source_work, pid, selection.into(), spec, None, true).await
}

pub(crate) async fn enqueue_region_request(
    deps: &Deps, source_work: String, pid: Option<String>, selection: QueuedMask, spec: RegionSpec, feed_task: Option<String>, first: bool,
) -> Result<String, RegionError> {
    let QueuedMask { mask: selection, input, source_input, permits } = selection;
    let preflight = deps.clone();
    let work_id = source_work.clone();
    let (path, size, selection, spec, input, source_input) = tokio::task::spawn_blocking(crate::app::carry(move || {
        let path = preflight.library.image(&work_id)?;
        let size = file_size(&path)?;
        supported(&preflight, &selection, size, &spec)?;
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
    let meta = JobMeta::new(JobKind::Edit, pid.as_deref()).with_info(info);
    let meta = if first { meta.ahead() } else { meta };
    let deps = deps.clone();
    let queue = deps.jobs.clone();
    let work = move |progress: ProgressFn| {
        let pixels = library::read_pixels(&path, 4)?;
        require_size((pixels.width, pixels.height), size)?;
        let mut run = run_approved(&deps, &pixels, &selection, &spec, &progress, &permits)?;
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
    progress(json!({ "stage": "saving", "pct": 100 }));
    if jobs::current().is_some_and(|job| job.is_cancelled()) {
        return Err(CreateError::from(EngineError::Cancelled).into());
    }
    run.recipe["source_work"] = json!(source_work);
    let prompt = spec.options.prompt;
    let work = library.add(NewWork {
        image: run.image, shared_text: prompt.clone(), recipe: run.recipe, prompt, operation: spec.operation.name().into(),
        origin: run.origin, timings: run.timings, parent: Some(Parent { work: source_work, relation: "region_edit".into() }),
        task: feed_task, project, purpose: None,
    })?;
    let status = "accepted";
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
