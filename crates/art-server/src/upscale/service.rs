use std::{collections::BTreeMap, path::{Path, PathBuf}, sync::Arc};

use art_engine_api::{CancelFlag, CancelKind, EngineError, Operation, Pixels, Place, Progress, Request, Sink, Source, Timings};
use image::{imageops, RgbaImage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{
    calibration::{self, Calibration, CalibrationRequest},
    tiles::{assemble, plan, target_size, Scale, Tile},
    yolo::{decode, letterbox, Detection, Layout, Letterbox},
    UpscaleError,
};
use crate::{
    app::{self, Localize},
    assets::{Asset, AssetError, Assets},
    catalog::Kind,
    create::{self, CreateError, Deps},
    jobs::{self, JobKind, JobMeta, ProgressFn},
    library::{self, Library, LibraryError, NewWork, Origin, Parent},
    models,
    region::{self, Mask, RegionError, RegionOperation, RegionOptions, RegionSettings, RegionSpec},
};

mod tile_recipe;

use tile_recipe::TileRecipe;

const MAX_SIDE: u32 = 16_384;
const MAX_PIXELS: u64 = 64 * 1024 * 1024;
const MAX_TILES: usize = 256;
const MAX_ZONES: usize = 64;
const MAX_TENSOR_BYTES: usize = 12 * 1024 * 1024;
const MAX_CANDIDATES: usize = 30_000;
const MAX_CLASSES: usize = 1024;
const MAX_ZONE_OPTIONS_BYTES: usize = 1024 * 1024;
const ACCEPTED_LAYOUTS: &str = "tensor.layout: v5 [1, N, 5 + C]; v8 (v8/v11) [1, 4 + C, N]; end_to_end (v10+) [1, N, 6]";

type Size = (u32, u32);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Mode {
    Fast,
    Detail,
    Huge,
    Upscaler,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum ScaleSpec {
    Factor { factor: f64 },
    Width { width: u32 },
    Size { width: u32, height: u32 },
    SourceSize { width: u32, height: u32 },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Enlargement {
    source_work: String,
    #[serde(skip_serializing)]
    pid: Option<String>,
    mode: Mode,
    scale: ScaleSpec,
    options: Option<RegionOptions>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    upscaler_asset: Option<String>,
    tile: Option<u32>,
    overlap: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct RecordedEnlargement {
    #[serde(flatten)]
    asked: Enlargement,
    #[serde(skip_serializing_if = "Option::is_none")]
    tile_recipe: Option<TileRecipe>,
}

impl<'de> Deserialize<'de> for RecordedEnlargement {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let mut fields = serde_json::Map::<String, Value>::deserialize(deserializer)?;
        let tile_recipe = fields.remove("tile_recipe").map(serde_json::from_value).transpose()
            .map_err(serde::de::Error::custom)?;
        let asked = serde_json::from_value(Value::Object(fields)).map_err(serde::de::Error::custom)?;
        Ok(Self { asked, tile_recipe })
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Tensor {
    shape: [i64; 3],
    values: Vec<f32>,
    input_width: u32,
    input_height: u32,
    classes: Option<usize>,
    layout: Option<TensorLayout>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum TensorLayout {
    V5,
    V8,
    EndToEnd,
}

impl Tensor {
    fn layout(&self, rows: usize, columns: usize) -> Result<Layout, UpscaleError> {
        let unknown = || UpscaleError::new("yolo_unknown_layout", format!("{:?}; {ACCEPTED_LAYOUTS}", self.shape));
        let has_classes = |axis: usize, fields: usize| {
            axis.checked_sub(fields).is_some_and(|count| {
                (1..=MAX_CLASSES).contains(&count) && self.classes.is_none_or(|declared| declared == count)
            })
        };
        let possible = [
            (Layout::V5, has_classes(columns, 5)),
            (Layout::V8, has_classes(rows, 4)),
            (Layout::EndToEnd, columns == 6),
        ];
        if let Some(asked) = self.layout {
            let requested = match asked {
                TensorLayout::V5 => Layout::V5,
                TensorLayout::V8 => Layout::V8,
                TensorLayout::EndToEnd => Layout::EndToEnd,
            };
            return possible.contains(&(requested, true)).then_some(requested).ok_or_else(unknown);
        }
        let mut matches = possible.into_iter().filter_map(|(layout, fits)| fits.then_some(layout));
        match (matches.next(), matches.next()) {
            (Some(layout), None) => Ok(layout),
            _ => Err(unknown()),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Zone {
    class: usize,
    options: RegionOptions,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct UpscaleZones {
    source_work: String,
    pid: Option<String>,
    tensor: Tensor,
    zones: Vec<Zone>,
    min_score: Option<f32>,
    iou: Option<f32>,
    margin: Option<u32>,
}

pub(crate) enum RequestKind {
    Enlarge(Enlargement),
    EnlargeTiles(RecordedEnlargement),
    Zones(UpscaleZones),
    ReplayZones(ZoneReplay),
}

impl RequestKind {
    pub(crate) fn project(&self) -> Option<&str> {
        match self {
            Self::Enlarge(asked) => asked.pid.as_deref(),
            Self::EnlargeTiles(record) => record.asked.pid.as_deref(),
            Self::Zones(asked) => asked.pid.as_deref(),
            Self::ReplayZones(asked) => asked.pid.as_deref(),
        }
    }

    pub(crate) async fn enqueue_duplicate(
        self,
        deps: Deps,
        task: String,
    ) -> Result<Value, Failure> {
        self.enqueue_fresh_task(deps, task, false).await
    }

    pub(crate) async fn enqueue_fresh_task(
        self,
        deps: Deps,
        task: String,
        first: bool,
    ) -> Result<Value, Failure> {
        let project = self.project().map(str::to_owned);
        let record = UpscaleRecord::new(&deps, self)?;
        let recipe = record.recipe();
        let seed = record.seed();
        let unit = StoredUnit {
            task: task.clone(),
            first,
            record,
            fresh: true,
            validate_settings: true,
        };
        let job_id = enqueue_job(deps, unit.record.request(project), Some(unit)).await?;
        Ok(
            json!({ "id": task, "recipe": recipe, "units": [{ "index": 0, "job_id": job_id, "seed": seed }] }),
        )
    }

    pub(crate) fn replay_saved(
        work: &library::Work,
        project: Option<String>,
    ) -> Result<Self, UpscaleError> {
        if work.operation != "upscale"
            || work.recipe.get("kind").and_then(Value::as_str) != Some("image_upscale")
        {
            return Err(invalid("work_id: saved image_upscale result"));
        }
        let record = saved_enlargement(&work.recipe, project)?;
        let asked = &record.asked;
        let matches_parent = work
            .parent
            .as_ref()
            .is_some_and(|parent| parent.relation == "upscale" && parent.work == asked.source_work);
        if !matches_parent || asked.source_work == work.id {
            return Err(invalid("work_id: saved upscale source lineage"));
        }
        match (asked.mode, &asked.options, &asked.upscaler_asset) {
            (Mode::Fast, None, None) => {}
            (Mode::Detail | Mode::Huge, Some(options), None)
                if options.seed.is_some() && options.steps.is_some_and(|steps| steps > 0) => {}
            (Mode::Upscaler, None, Some(asset)) if !asset.trim().is_empty() => {}
            _ => {
                return Err(invalid(
                    "work_id: exact saved options.seed and options.steps or upscaler_asset",
                ))
            }
        }
        if matches!(asked.mode, Mode::Huge | Mode::Upscaler) && (asked.tile.is_none() || asked.overlap.is_none()) {
            return Err(invalid("work_id: exact saved tile and overlap"));
        }
        if let Some(recipe) = &record.tile_recipe {
            recipe.check_resolved(asked)?;
        }
        Ok(record.into_request())
    }
}

#[derive(Debug)]
pub(crate) struct Failure {
    pub(crate) code: &'static str,
    pub(crate) detail: String,
    details: Value,
}

impl From<UpscaleError> for Failure {
    fn from(error: UpscaleError) -> Self {
        Self { code: error.code, detail: error.localize(), details: json!({ "code": error.code }) }
    }
}

impl From<CreateError> for Failure {
    fn from(error: CreateError) -> Self {
        Self { code: error.code(), detail: error.localize(), details: error.details() }
    }
}

impl From<LibraryError> for Failure {
    fn from(error: LibraryError) -> Self {
        CreateError::from(error).into()
    }
}

fn invalid(detail: impl Into<String>) -> UpscaleError {
    UpscaleError::new("upscale_request_invalid", detail)
}

fn failed(detail: impl Into<String>) -> UpscaleError {
    UpscaleError::new("upscale_request_failed", detail)
}

fn zone_invalid(detail: impl Into<String>) -> UpscaleError {
    UpscaleError::new("upscale_zone_invalid", detail)
}

fn check_cancel() -> Result<(), Failure> {
    if jobs::current().is_some_and(|job| job.is_cancelled()) {
        return Err(CreateError::from(EngineError::Cancelled).into());
    }
    Ok(())
}

fn bounded((width, height): Size, max_side: u32, max_pixels: u64) -> bool {
    (1..=max_side).contains(&width)
        && (1..=max_side).contains(&height)
        && u64::from(width) * u64::from(height) <= max_pixels
}

#[allow(dead_code)]
pub(crate) fn calibrate(
    assets: &Assets,
    library: &Library,
    data: &Path,
    asked: CalibrationRequest,
) -> Result<Calibration, Failure> {
    let asset = assets.get(&asked.model_id).map_err(|error| match error {
        AssetError::NotFound(_) => invalid(format!("model_id: {}", asked.model_id)),
        _ => failed(format!("model_id: {}; {}", asked.model_id, error.details())),
    })?;
    if asset.kind != Kind::Upscaler {
        return Err(invalid(format!("model_id: {} is not an installed upscaler", asset.id)).into());
    }

    let agreement_db = calibration::agreement(library, &asked, |size| bounded(size, MAX_SIDE, MAX_PIXELS))?;
    let sha256 = crate::setup::sha256_file(&assets.file(&asset), &|| false)
        .map_err(|error| failed(format!("model_id: {}; {error}", asset.id)))?
        .ok_or_else(|| failed(format!("model_id: {}; SHA-256 interrupted", asset.id)))?;
    if sha256 != asset.sha256 {
        return Err(invalid(format!("model_id: {} no longer matches its installed SHA-256", asset.id)).into());
    }

    let record = Calibration {
        id: uuid::Uuid::new_v4().simple().to_string(),
        model_id: asset.id,
        model_sha256: sha256,
        source_input: asked.source_input.id,
        result_input: asked.result_input.id,
        result_crop: asked.result_crop,
        agreement_db,
        engine_version: asked.engine_version,
    };
    let directory = data.join("upscale-calibrations");
    let path = directory.join(format!("{}.json", record.id));
    let bytes = serde_json::to_vec(&record).map_err(|error| failed(format!("calibration: {error}")))?;
    std::fs::create_dir_all(&directory)
        .map_err(|error| failed(format!("calibration: {}: {error}", directory.display())))?;
    crate::platform::fs::write_atomic(&path, &bytes).map_err(failed)?;
    Ok(record)
}

impl ScaleSpec {
    fn target(self, source: Size, reference: Size) -> Result<Size, UpscaleError> {
        let scale = match self {
            Self::Factor { factor } if matches!(factor, 1.5 | 2.0 | 4.0) => Scale::Factor(factor as f32),
            Self::Factor { .. } => return Err(invalid("scale.factor: 1.5 | 2 | 4")),
            Self::Width { width } => Scale::ToWidth(width),
            Self::Size { width, height } => Scale::ToSize(width, height),
            Self::SourceSize { width, height } => {
                if (width, height) != reference {
                    return Err(invalid(format!("scale.source_size: {} x {}", reference.0, reference.1)));
                }
                if !bounded(reference, MAX_SIDE, MAX_PIXELS) {
                    return Err(UpscaleError::new("upscale_too_large", format!("{width} x {height}; <= {MAX_PIXELS} px")));
                }
                return Ok(reference);
            }
        };
        let target = target_size(source, &scale, 1).map_err(|error| {
            UpscaleError::new(error.code, format!("scale; 1..={MAX_SIDE} px"))
        })?;
        if target == source || target.0 < source.0 || target.1 < source.1 {
            return Err(UpscaleError::new("upscale_not_larger", format!("{} x {} -> {} x {}", source.0, source.1, target.0, target.1)));
        }
        if !bounded(target, MAX_SIDE, MAX_PIXELS) {
            return Err(UpscaleError::new("upscale_too_large", format!("{} x {}; <= {MAX_PIXELS} px", target.0, target.1)));
        }
        Ok(target)
    }
}

struct Tiled {
    tiles: Vec<Tile>,
    edge: u32,
    overlap: u32,
    recipe: Option<TileRecipe>,
}

impl Enlargement {
    pub(crate) fn deserialize_submission<'de, D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> Result<RequestKind, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct SubmittedEnlargement {
            source_work: String,
            pid: Option<String>,
            mode: Mode,
            scale: ScaleSpec,
            options: Option<RegionOptions>,
            upscaler_asset: Option<String>,
            tile: Option<u32>,
            overlap: Option<u32>,
            #[serde(default, deserialize_with = "TileRecipe::deserialize_submission")]
            tile_recipe: Option<TileRecipe>,
        }

        let SubmittedEnlargement { source_work, pid, mode, scale, options, upscaler_asset, tile, overlap, tile_recipe } =
            SubmittedEnlargement::deserialize(deserializer)?;
        let asked = Self { source_work, pid, mode, scale, options, upscaler_asset, tile, overlap };
        Ok(RecordedEnlargement { asked, tile_recipe }.into_request())
    }

    fn tiles(&self, size: Size) -> Result<Option<Tiled>, UpscaleError> {
        if self.mode == Mode::Upscaler {
            if self.options.is_some() {
                return Err(invalid("mode: upscaler; options"));
            }
            if self.upscaler_asset.as_deref().is_none_or(|asset| asset.trim().is_empty()) {
                return Err(invalid("mode: upscaler; upscaler_asset"));
            }
            if self.tile.is_some() != self.overlap.is_some() {
                return Err(invalid("tile, overlap: both or neither"));
            }
        } else {
            if self.upscaler_asset.is_some() {
                return Err(invalid("upscaler_asset: mode upscaler"));
            }
            match (self.mode, &self.options) {
                (Mode::Fast, Some(_)) => return Err(invalid("mode: fast; options")),
                (Mode::Detail | Mode::Huge, None) => return Err(invalid("mode: detail | huge; options.model, options.strength")),
                _ => {}
            }
        }
        if matches!(self.mode, Mode::Fast | Mode::Detail) {
            if self.tile.is_some() || self.overlap.is_some() {
                return Err(invalid("tile, overlap: huge"));
            }
            return Ok(None);
        }
        let edge = self.tile.unwrap_or(512);
        let overlap = self.overlap.unwrap_or(64);
        if !(1..=2048).contains(&edge) || overlap >= edge {
            return Err(invalid("tile: 1..=2048; overlap < tile"));
        }
        let count = |side: u32| 1 + side.saturating_sub(edge).div_ceil(edge - overlap);
        let total = u64::from(count(size.0)) * u64::from(count(size.1));
        let tile_pixels = u64::from(size.0.min(edge)) * u64::from(size.1.min(edge));
        if total > MAX_TILES as u64 || total * tile_pixels > 2 * MAX_PIXELS {
            return Err(invalid(format!("tiles <= {MAX_TILES}; total tile px <= {}", 2 * MAX_PIXELS)));
        }
        Ok(Some(Tiled { tiles: plan(size, edge, overlap), edge, overlap, recipe: None }))
    }
}

struct ZonePlan {
    passes: Vec<ZonePass>,
    options: BTreeMap<usize, RegionOptions>,
    settings: RegionSettings,
    min_score: f32,
    iou: Option<f32>,
}

struct ZonePass {
    class: usize,
    bounds: [u32; 4],
    score: f32,
    seed: Option<u64>,
    steps: Option<u32>,
}

impl ZonePass {
    fn check(&self, (width, height): Size, settings: &RegionSettings, options: &RegionOptions) -> Result<(), UpscaleError> {
        let [left, top, right, bottom] = self.bounds;
        if !(left < right && top < bottom && right <= width && bottom <= height && self.score.is_finite()) {
            return Err(zone_invalid(format!("zones.box: {:?}", self.bounds)));
        }
        // With no outward weight, partial strength needs a pixel at least one pixel inside both edges.
        if settings.expansion == 0 && settings.softness == 0 && settings.blend <= 1 && options.strength < 1.0
            && (right - left < 3 || bottom - top < 3)
        {
            return Err(zone_invalid(format!("zones.box: {:?}; margin >= 2 | strength = 1", self.bounds)));
        }
        Ok(())
    }
}

fn check_options_size(options: &BTreeMap<usize, RegionOptions>) -> Result<(), UpscaleError> {
    let mut bytes = 0;
    for options in options.values() {
        bytes += serde_json::to_vec(options).map_err(|_| zone_invalid("zones.options"))?.len();
        if bytes > MAX_ZONE_OPTIONS_BYTES {
            return Err(zone_invalid(format!("zones.options <= {MAX_ZONE_OPTIONS_BYTES} B")));
        }
    }
    Ok(())
}

fn overlaps(a: &Detection, b: &Detection, iou: f32) -> bool {
    let width = (a.x2.min(b.x2) - a.x1.max(b.x1)).max(0.0);
    let height = (a.y2.min(b.y2) - a.y1.max(b.y1)).max(0.0);
    let intersection = width * height;
    let area = |box_: &Detection| (box_.x2 - box_.x1) * (box_.y2 - box_.y1);
    intersection / (area(a) + area(b) - intersection) > iou
}

impl Tensor {
    fn selected(
        &self, layout: Layout, transform: &Letterbox, size: Size, min_score: f32, iou: Option<f32>,
        options: &BTreeMap<usize, RegionOptions>,
    ) -> Result<Vec<Detection>, UpscaleError> {
        let detections = if layout == Layout::EndToEnd {
            decode(&self.values, &self.shape, layout, transform, size, min_score, 0.0)
        } else {
            let rows = self.shape[1] as usize;
            let columns = self.shape[2] as usize;
            let (candidates, fields, start) = match layout {
                Layout::V5 => (rows, columns, 5),
                _ => (columns, rows, 4),
            };
            let mut selected = Vec::new();
            for candidate in 0..candidates {
                let field = |index| match layout {
                    Layout::V5 => self.values[candidate * columns + index],
                    _ => self.values[index * columns + candidate],
                };
                let mut best = start;
                for index in start + 1..fields {
                    if field(index) > field(best) {
                        best = index;
                    }
                }
                let class = best - start;
                if !options.contains_key(&class) {
                    continue;
                }
                let [x, y, half_w, half_h] = [field(0), field(1), field(2) * 0.5, field(3) * 0.5];
                let mut score = field(best);
                if layout == Layout::V5 {
                    score *= field(4);
                }
                selected.extend_from_slice(&[x - half_w, y - half_h, x + half_w, y + half_h, score, class as f32]);
            }
            // Decode the compact rows without NMS so the bounded suppression below can stop on the first excess box.
            decode(&selected, &[1, (selected.len() / 6) as i64, 6], Layout::EndToEnd, transform, size, min_score, 0.0)
        };

        let mut kept: Vec<Detection> = Vec::new();
        for detection in detections {
            if !options.contains_key(&detection.class)
                || iou.is_some_and(|iou| kept.iter().any(|prior| prior.class == detection.class && overlaps(prior, &detection, iou)))
            {
                continue;
            }
            if kept.len() == MAX_ZONES {
                return Err(zone_invalid(format!("zones <= {MAX_ZONES}")));
            }
            kept.push(detection);
        }
        Ok(kept)
    }
}

impl UpscaleZones {
    fn plan(self, size: Size) -> Result<ZonePlan, UpscaleError> {
        let min_score = self.min_score.unwrap_or(0.25);
        let margin = self.margin.unwrap_or(16);
        if !(0.0..=1.0).contains(&min_score) || self.iou.is_some_and(|iou| !(0.0..=1.0).contains(&iou)) || margin > 256 {
            return Err(zone_invalid("min_score, iou: 0..=1; margin: 0..=256"));
        }

        let tensor = self.tensor;
        let input = (tensor.input_width, tensor.input_height);
        if !bounded(input, 4096, 4096 * 4096) || tensor.classes.is_some_and(|count| !(1..=MAX_CLASSES).contains(&count)) {
            return Err(zone_invalid(format!("tensor.input_width, tensor.input_height: 1..=4096; tensor.classes: 1..={MAX_CLASSES}")));
        }
        let unknown = || UpscaleError::new("yolo_unknown_layout", format!("{:?}; {ACCEPTED_LAYOUTS}", tensor.shape));
        let [batch, rows, columns] = tensor.shape;
        let (Ok(rows), Ok(columns)) = (usize::try_from(rows), usize::try_from(columns)) else {
            return Err(unknown());
        };
        if batch != 1 || rows == 0 || columns == 0 {
            return Err(unknown());
        }
        let layout = tensor.layout(rows, columns)?;
        let iou = if layout == Layout::EndToEnd {
            if self.iou.is_some() {
                return Err(zone_invalid("iou: v5 | v8"));
            }
            None
        } else {
            Some(self.iou.unwrap_or(0.45))
        };
        let (candidates, classes) = match layout {
            Layout::V5 => (rows, Some(columns - 5)),
            Layout::V8 => (columns, Some(rows - 4)),
            Layout::EndToEnd => (rows, tensor.classes),
        };
        if candidates > MAX_CANDIDATES {
            return Err(zone_invalid(format!("tensor.shape: N <= {MAX_CANDIDATES}")));
        }
        let count = rows.checked_mul(columns).filter(|count| *count <= MAX_TENSOR_BYTES / size_of::<f32>())
            .ok_or_else(|| zone_invalid(format!("tensor.shape; <= {MAX_TENSOR_BYTES} B")))?;
        if tensor.values.len() != count || tensor.values.iter().any(|value| !value.is_finite()) {
            return Err(zone_invalid("tensor.shape / tensor.values"));
        }
        if !(1..=MAX_ZONES).contains(&self.zones.len()) {
            return Err(zone_invalid(format!("zones: 1..={MAX_ZONES}")));
        }
        let mut options = BTreeMap::new();
        let class_count = classes.unwrap_or(MAX_CLASSES);
        for zone in self.zones {
            if zone.class >= class_count {
                return Err(zone_invalid(format!("zones.class: {}; 0..{}", zone.class, class_count)));
            }
            if options.insert(zone.class, zone.options).is_some() {
                return Err(zone_invalid(format!("zones.class: {}", zone.class)));
            }
        }
        check_options_size(&options)?;

        let transform = letterbox(size, input);
        let detections = tensor.selected(layout, &transform, size, min_score, iou, &options)?;
        let settings = RegionSettings { expansion: 0, blend: margin, ..RegionSettings::default() };
        let mut passes = Vec::with_capacity(detections.len());
        for detection in detections {
            let bounds = [
                detection.x1.floor() as u32, detection.y1.floor() as u32,
                detection.x2.ceil() as u32, detection.y2.ceil() as u32,
            ];
            let pass = ZonePass { class: detection.class, bounds, score: detection.score, seed: None, steps: None };
            pass.check(size, &settings, &options[&pass.class])?;
            passes.push(pass);
        }
        options.retain(|class, _| passes.iter().any(|pass| pass.class == *class));
        Ok(ZonePlan { passes, options, settings, min_score, iou })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct ZoneReplay {
    source_work: String,
    #[serde(skip)]
    pid: Option<String>,
    settings: RegionSettings,
    min_score: f32,
    iou: Option<f32>,
    #[serde(default, deserialize_with = "read_class_options")]
    class_options: Option<BTreeMap<usize, RegionOptions>>,
    zones: Vec<SavedZone>,
}

// Untagged batch recipes buffer JSON object keys as strings. Restore numeric class IDs explicitly.
fn read_class_options<'de, D: serde::Deserializer<'de>>(d: D)
    -> Result<Option<BTreeMap<usize, RegionOptions>>, D::Error>
{
    let values = Option::<BTreeMap<String, RegionOptions>>::deserialize(d)?;
    values.map(|entries| {
        let mut result = BTreeMap::new();
        for (key, value) in entries {
            let id = key.parse::<usize>().map_err(serde::de::Error::custom)?;
            if id.to_string() != key {
                return Err(serde::de::Error::custom("invalid class ID"));
            }
            result.insert(id, value);
        }
        Ok(result)
    }).transpose()
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct SavedZone {
    class: usize,
    #[serde(rename = "box")]
    bounds: [u32; 4],
    score: f32,
    seed: Option<u64>,
    steps: Option<u32>,
    region: Option<OldZoneRegion>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct OldZoneRegion {
    options: RegionOptions,
}

impl ZoneReplay {
    fn plan(self, size: Size) -> Result<ZonePlan, UpscaleError> {
        if !(1..=MAX_ZONES).contains(&self.zones.len()) || !(0.0..=1.0).contains(&self.min_score)
            || self.iou.is_some_and(|iou| !(0.0..=1.0).contains(&iou))
        {
            return Err(zone_invalid("recipe.zones / min_score / iou"));
        }
        let legacy = self.class_options.is_none();
        let mut options = self.class_options.unwrap_or_default();
        let mut passes = Vec::with_capacity(self.zones.len());
        for zone in self.zones {
            if zone.class >= MAX_CLASSES {
                return Err(zone_invalid("recipe.zones.class"));
            }
            let (seed, steps) = match (legacy, zone.region) {
                (false, None) => (zone.seed, zone.steps),
                (true, Some(region)) if zone.seed.is_none() && zone.steps.is_none() => {
                    let mut asked = region.options;
                    let settings = (asked.seed.take(), asked.steps.take());
                    if let Some(saved) = options.get(&zone.class) {
                        if serde_json::to_value(saved).map_err(|_| zone_invalid("recipe.zones.options"))?
                            != serde_json::to_value(&asked).map_err(|_| zone_invalid("recipe.zones.options"))?
                        {
                            return Err(zone_invalid("recipe.zones.options"));
                        }
                    } else {
                        options.insert(zone.class, asked);
                    }
                    settings
                }
                _ => return Err(zone_invalid("recipe.zones")),
            };
            if seed.is_none() || steps.is_none() {
                return Err(zone_invalid("recipe.zones.seed / steps"));
            }
            let pass = ZonePass { class: zone.class, bounds: zone.bounds, score: zone.score, seed, steps };
            let options = options.get(&pass.class).ok_or_else(|| zone_invalid("recipe.class_options"))?;
            pass.check(size, &self.settings, options)?;
            passes.push(pass);
        }
        check_options_size(&options)?;
        Ok(ZonePlan { passes, options, settings: self.settings, min_score: self.min_score, iou: self.iou })
    }
}

fn saved_enlargement(recipe: &Value, project: Option<String>) -> Result<RecordedEnlargement, UpscaleError> {
    let fields = ["source_work", "mode", "scale", "options", "upscaler_asset", "tile", "overlap", "tile_recipe"];
    let mut record: RecordedEnlargement = serde_json::from_value(Value::Object(
        fields.into_iter().filter_map(|key| Some((key.to_string(), recipe.get(key)?.clone()))).collect()
    )).map_err(|_| invalid("recipe: source_work, mode, scale, options, tile_recipe"))?;
    record.asked.pid = project;
    Ok(record)
}

impl RecordedEnlargement {
    fn into_request(self) -> RequestKind {
        if self.tile_recipe.is_some() {
            RequestKind::EnlargeTiles(self)
        } else {
            RequestKind::Enlarge(self.asked)
        }
    }

    fn resolve_tiles(&mut self, deps: &Deps) -> Result<(), Failure> {
        let recipe = self.tile_recipe.as_mut().ok_or_else(|| invalid("tile_recipe"))?;
        recipe.resolve(deps, &mut self.asked)
    }
}

pub(crate) fn replay(recipe: &Value, project: Option<String>, seed: Option<u64>) -> Result<RequestKind, UpscaleError> {
    match recipe.get("kind").and_then(Value::as_str) {
        Some("image_upscale") => {
            if recipe.get("tile_recipe").is_some() {
                return Err(invalid("tile_recipe: replay a saved work or repeat a recorded task"));
            }
            let mut asked = saved_enlargement(recipe, project)?.asked;
            if let (Some(seed), Some(options)) = (seed, &mut asked.options) {
                options.seed = Some(seed);
            }
            Ok(RequestKind::Enlarge(asked))
        }
        Some("image_detail_zones") => {
            let mut asked = ZoneReplay::deserialize(recipe).map_err(|_| zone_invalid("recipe: source_work, settings, zones"))?;
            asked.pid = project;
            Ok(RequestKind::ReplayZones(asked))
        }
        _ => Err(invalid("recipe.kind")),
    }
}

#[allow(clippy::large_enum_variant)]
enum Planned {
    Enlarge(Enlargement, Size, Option<Tiled>),
    Zones(ZonePlan),
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", content = "request", rename_all = "snake_case")]
#[allow(clippy::large_enum_variant)]
pub(crate) enum UpscaleRecord {
    ImageUpscale(RecordedEnlargement),
    ImageDetailZones(ZoneReplay),
}

impl UpscaleRecord {
    fn new(deps: &Deps, asked: RequestKind) -> Result<Self, Failure> {
        match asked {
            RequestKind::Enlarge(mut asked) => {
                if let Some(options) = &mut asked.options {
                    options.seed.get_or_insert_with(create::new_seed);
                }
                Ok(Self::ImageUpscale(RecordedEnlargement { asked, tile_recipe: None }))
            }
            RequestKind::EnlargeTiles(mut record) => {
                record.resolve_tiles(deps)?;
                Ok(Self::ImageUpscale(record))
            }
            RequestKind::ReplayZones(asked) => Ok(Self::ImageDetailZones(asked)),
            RequestKind::Zones(_) => Err(zone_invalid("recipe: saved zones are required").into()),
        }
    }

    pub(crate) fn request(&self, project: Option<String>) -> RequestKind {
        match self {
            Self::ImageUpscale(record) => {
                let mut record = record.clone();
                record.asked.pid = project;
                record.into_request()
            }
            Self::ImageDetailZones(asked) => RequestKind::ReplayZones(ZoneReplay { pid: project, ..asked.clone() }),
        }
    }

    fn seed(&self) -> u64 {
        match self {
            Self::ImageUpscale(record) => record.asked.options.as_ref().and_then(|options| options.seed).unwrap_or(0),
            Self::ImageDetailZones(asked) => match asked.zones.as_slice() {
                [zone] => zone.seed.or_else(|| zone.region.as_ref().and_then(|region| region.options.seed)).unwrap_or(0),
                _ => 0,
            },
        }
    }

    pub(crate) fn recipe(&self) -> Value {
        let (kind, operation, source, mut recipe) = match self {
            Self::ImageUpscale(record) => ("image_upscale", "upscale", &record.asked.source_work, json!(record)),
            Self::ImageDetailZones(asked) => ("image_detail_zones", "refine", &asked.source_work, json!(asked)),
        };
        recipe["kind"] = json!(kind);
        recipe["operation"] = json!(operation);
        recipe["source"] = json!({ "work": source });
        recipe
    }
}

fn preflight(library: &Library, asked: RequestKind) -> Result<(String, PathBuf, Size, Planned), Failure> {
    let source_work = match &asked {
        RequestKind::Enlarge(asked) => asked.source_work.clone(),
        RequestKind::EnlargeTiles(record) => record.asked.source_work.clone(),
        RequestKind::Zones(asked) => asked.source_work.clone(),
        RequestKind::ReplayZones(asked) => asked.source_work.clone(),
    };
    let path = library.image(&source_work)?;
    let size = crate::library::dimensions(&path).map_err(|error| LibraryError::Image(error.to_string()))?;
    if !bounded(size, MAX_SIDE, MAX_PIXELS) {
        return Err(invalid(format!("source_work: {} x {}", size.0, size.1)).into());
    }
    let plan_enlargement = |asked: Enlargement, recipe: Option<TileRecipe>| -> Result<Planned, Failure> {
        let mut reference = size;
        if matches!(asked.scale, ScaleSpec::SourceSize { .. }) {
            if let Some(parent) = library.get(&source_work)?.work.parent {
                let original = library.get(&parent.work)?.work;
                if original.width >= size.0 && original.height >= size.1 {
                    reference = (original.width, original.height);
                }
            }
        }
        let target = asked.scale.target(size, reference)?;
        let mut tiles = asked.tiles(target)?;
        if let Some(recipe) = recipe {
            recipe.check_resolved(&asked)?;
            let tiled = tiles.as_mut().ok_or_else(|| invalid("tile_recipe: huge"))?;
            recipe.check_layout(&source_work, &tiled.tiles)?;
            tiled.recipe = Some(recipe);
        }
        Ok(Planned::Enlarge(asked, target, tiles))
    };
    let plan = match asked {
        RequestKind::Enlarge(asked) => plan_enlargement(asked, None)?,
        RequestKind::EnlargeTiles(record) => {
            let recipe = record.tile_recipe.ok_or_else(|| invalid("tile_recipe"))?;
            plan_enlargement(record.asked, Some(recipe))?
        }
        RequestKind::Zones(asked) => {
            if !bounded(size, 8192, 16 * 1024 * 1024) {
                return Err(zone_invalid("source_work: <= 8192 px; <= 16777216 px total").into());
            }
            Planned::Zones(asked.plan(size)?)
        }
        RequestKind::ReplayZones(asked) => {
            if !bounded(size, 8192, 16 * 1024 * 1024) {
                return Err(zone_invalid("source_work: <= 8192 px; <= 16777216 px total").into());
            }
            Planned::Zones(asked.plan(size)?)
        }
    };
    Ok((source_work, path, size, plan))
}

pub(crate) async fn enqueue(deps: Deps, asked: RequestKind, feed: Option<(String, bool)>) -> Result<String, Failure> {
    let pid = asked.project().map(str::to_owned);
    match feed {
        Some((task, first)) => {
            let record = UpscaleRecord::new(&deps, asked)?;
            enqueue_job(deps, record.request(pid), Some(StoredUnit { task, first, record, fresh: true, validate_settings: false })).await
        }
        None => {
            let mut asked = asked;
            if let RequestKind::EnlargeTiles(record) = &mut asked {
                record.resolve_tiles(&deps)?;
            }
            enqueue_job(deps, asked, None).await
        }
    }
}

pub(crate) async fn enqueue_recorded(
    deps: Deps, record: UpscaleRecord, task: String, project: Option<String>, first: bool,
) -> Result<String, Failure> {
    enqueue_job(deps, record.request(project), Some(StoredUnit { task, first, record, fresh: false, validate_settings: false })).await
}

struct StoredUnit {
    task: String,
    first: bool,
    record: UpscaleRecord,
    fresh: bool,
    validate_settings: bool,
}

async fn enqueue_job(deps: Deps, asked: RequestKind, feed: Option<StoredUnit>) -> Result<String, Failure> {
    let pid = asked.project().map(str::to_owned);
    let library = deps.library.clone();
    let checks = deps.clone();
    let validate_settings = feed.as_ref().is_some_and(|unit| unit.validate_settings);
    let (source_work, path, size, plan) = tokio::task::spawn_blocking(app::carry(move || {
        let prepared = preflight(&library, asked)?;
        if let Planned::Enlarge(asked, size, tiles) = &prepared.3 {
            if asked.mode == Mode::Upscaler {
                check_upscaler(&checks, asked)?;
            } else if validate_settings {
                if let Some(options) = asked.options.as_ref().filter(|_| tiles.as_ref().is_none_or(|tiled| tiled.recipe.is_none())) {
                    check_enlargement(&checks, options, *size, tiles.as_ref())?;
                }
            }
        }
        Ok::<_, Failure>(prepared)
    }))
        .await.map_err(|_| failed("source_work"))??;
    let mut meta = JobMeta::new(JobKind::Upscale, pid.as_deref()).with_info(json!({ "source_work": source_work }));
    let task = match &feed {
        Some(unit) => {
            let seed = unit.record.seed();
            if unit.fresh {
                deps.tasks.create_upscale(&unit.task, unit.record.clone(), pid.clone(), unit.first, seed)
                    .map_err(CreateError::Queue)?;
            }
            let info = json!({ "source_work": source_work, "task": unit.task, "index": 0, "count": 1, "seed": seed, "project": pid });
            let args = json!({ "task": unit.task, "index": 0, "recipe": unit.record });
            meta = meta.with_task(&unit.task).with_unit(0).with_info(info).stored(deps.tasks.upscale_unit_dir(&unit.task), args);
            if unit.first {
                meta = meta.ahead();
            }
            Some(unit.task.clone())
        }
        None => {
            meta = meta.ahead();
            None
        }
    };
    let queue = deps.jobs.clone();
    let tasks = deps.tasks.clone();
    let result = queue.enqueue_with_admission(meta, Box::new(move |progress| {
        let work = || {
            check_cancel()?;
            if let Planned::Zones(zones) = &plan {
                if zones.passes.is_empty() {
                    return Ok(json!({ "work": null, "work_id": null, "width": size.0, "height": size.1, "mode": "zones", "zones": 0 }));
                }
            }
            progress(json!({ "stage": "preparing", "pct": 0 }));
            let source = library::read_pixels(&path, 4)?;
            if (source.width, source.height) != size {
                return Err(failed("source_work: width, height").into());
            }
            let (rendered, mode, operation, relation, zones) = match plan {
                Planned::Enlarge(asked, target, tiles) => {
                    (enlarge(&deps, source, &asked, target, tiles, &progress)?, json!(asked.mode), "upscale", "upscale", None)
                }
                Planned::Zones(plan) => {
                    let count = plan.passes.len();
                    (detail_zones(&deps, source, plan, &progress)?, json!("zones"), RegionOperation::Refine.name(), "refine", Some(count))
                }
            };
            progress(json!({ "stage": "saving", "pct": 100 }));
            check_cancel()?;
            let mut recipe = rendered.recipe;
            recipe["source_work"] = json!(source_work);
            let work = deps.library.add(NewWork {
                image: rendered.image, shared_text: rendered.prompt.clone(), recipe, prompt: rendered.prompt,
                operation: operation.into(), origin: rendered.origin, timings: rendered.timings,
                parent: Some(Parent { work: source_work, relation: relation.into() }),
                task, project: pid, purpose: None,
            })?;
            app::publish(json!({ "changed": "works", "work": work.id, "task": work.task }));
            let mut result = json!({ "work": work.id, "work_id": work.id, "width": work.width, "height": work.height, "mode": mode });
            if work.task.is_some() {
                result["seed"] = json!(work.origin.seed);
            }
            if let Some(count) = zones {
                result["zones"] = json!(count);
            }
            Ok(result)
        };
        work().map_err(|error: Failure| {
            if error.code == EngineError::Cancelled.code() {
                return jobs::CANCELLED.to_owned();
            }
            jobs::fail_details(error.details);
            error.detail
        })
    })).await.map_err(|error| match error {
        jobs::AdmissionError::Project(error) => CreateError::Project(error.into()).into(),
        jobs::AdmissionError::Queue(_) => failed("queue").into(),
    });
    if let Some(unit) = feed {
        match &result {
            Ok(job) => tasks.set_upscale_job(&unit.task, job),
            Err(_) if unit.fresh => tasks.discard_upscale(&unit.task),
            Err(_) => {}
        }
    }
    result
}

struct Rendered {
    image: Pixels,
    origin: Origin,
    recipe: Value,
    timings: Timings,
    prompt: String,
}

fn studio_origin(family: &str) -> Origin {
    Origin {
        engine: "art-studio".into(), engine_version: env!("CARGO_PKG_VERSION").into(), model: String::new(),
        family: family.into(), place: "local".into(), seed: 0, settings: Default::default(),
    }
}

fn add_timings(total: &mut Timings, pass: Timings) {
    total.load_ms += pass.load_ms;
    total.steps_ms += pass.steps_ms;
    total.decode_ms += pass.decode_ms;
}

fn resize_rgba(source: RgbaImage, size: Size) -> RgbaImage {
    let filter = imageops::FilterType::Lanczos3;
    if source.dimensions() == size {
        return source;
    }
    if source.pixels().all(|pixel| pixel[3] == 255) {
        return imageops::resize(&source, size.0, size.1, filter);
    }
    let premultiplied = image::ImageBuffer::from_fn(source.width(), source.height(), |x, y| {
        let [red, green, blue, alpha] = source.get_pixel(x, y).0.map(u16::from);
        image::Rgba([red * alpha, green * alpha, blue * alpha, 255 * alpha])
    });
    drop(source);
    let resized = imageops::resize(&premultiplied, size.0, size.1, filter);
    drop(premultiplied);
    RgbaImage::from_fn(size.0, size.1, |x, y| {
        let [red, green, blue, alpha] = resized.get_pixel(x, y).0.map(f32::from);
        let coverage = (alpha / 255.0).round() as u8;
        if coverage == 0 {
            return image::Rgba([0; 4]);
        }
        let straight = |channel: f32| (255.0 * channel / alpha).round() as u8;
        image::Rgba([straight(red), straight(green), straight(blue), coverage])
    })
}

fn refine_geometry(
    deps: &Deps, options: &RegionOptions, size: Size, tiled: Option<&Tiled>,
) -> Result<(models::Resolved, Size), Failure> {
    let model = models::resolve(&deps.engines, &options.model).ok_or_else(|| CreateError::UnknownModel(options.model.clone()))?;
    if !model.family.caps.refine {
        return Err(UpscaleError::new("upscale_method_unavailable", format!("{}: refine", options.model)).into());
    }
    let rule = &model.family.size;
    let multiple = rule.multiple.max(1);
    let native_size = match tiled {
        None => size,
        Some(Tiled { tiles, edge, .. }) => {
            let tile = tiles.first().ok_or_else(|| failed("tiles"))?;
            let round_up = |side: u32| {
                side.max(rule.min_side).div_ceil(multiple).checked_mul(multiple).ok_or_else(|| invalid("tile: native width, height"))
            };
            let native = (round_up(tile.w)?, round_up(tile.h)?);
            if (native.0 != tile.w && tile.w != size.0) || (native.1 != tile.h && tile.h != size.1) {
                return Err(UpscaleError::new("upscale_method_unavailable", format!("{}: tile {edge} / {} x {}", options.model, native.0, native.1)).into());
            }
            native
        }
    };
    if !rule.accepts(native_size.0, native_size.1) || !bounded(native_size, MAX_SIDE, MAX_PIXELS) {
        let (width, height) = rule.nearest(native_size.0, native_size.1);
        return Err(CreateError::from(EngineError::GeometryRefused {
            family: model.family.id.clone(),
            requested: art_engine_api::Geometry { width: native_size.0, height: native_size.1 },
            alternative: art_engine_api::Geometry { width, height },
        }).into());
    }
    Ok((model, native_size))
}

fn refine_request(
    deps: &Deps, model: &models::Resolved, options: &RegionOptions, size: Size, image: Pixels, seed: u64, steps: u32,
) -> Result<Request, Failure> {
    let mut request = Request::new(model.family.id.clone(), Operation::Refine, options.prompt.clone(), size.0, size.1, steps, seed);
    request.source = Some(Source { image, strength: options.strength });
    request.negative = options.negative.clone();
    request.guidance = options.guidance;
    request.sampler = options.sampler.clone();
    request.scheduler = options.scheduler.clone();
    request.raw = options.raw.clone();
    let loras: Vec<_> = options.loras.iter().map(|lora| (lora.asset.clone(), lora.weight)).collect();
    let current = create::prepare_canvas_request(deps, &options.model, &mut request, &loras)?;
    if current.model.engine != model.model.engine || current.model.set != model.model.set || current.family != model.family {
        return Err(failed(&options.model).into());
    }
    Ok(request)
}

fn upscaler_asset(deps: &Deps, asked: &Enlargement) -> Result<(Asset, PathBuf), Failure> {
    let id = asked.upscaler_asset.as_deref().ok_or_else(|| invalid("mode: upscaler; upscaler_asset"))?;
    let asset = deps.assets.get(id).map_err(|error| match error {
        AssetError::NotFound(_) => invalid(format!("upscaler_asset: {id}")),
        _ => failed(format!("upscaler_asset: {id}; {}", error.details())),
    })?;
    if asset.kind != Kind::Upscaler {
        return Err(invalid(format!("upscaler_asset: {} is not an installed upscaler", asset.id)).into());
    }
    let path = deps.assets.file(&asset);
    if path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("onnx")) {
        return Err(UpscaleError::new("upscale_method_unavailable", format!("upscaler_asset: {} (ONNX)", asset.id)).into());
    }
    Ok((asset, path))
}

fn check_upscaler(deps: &Deps, asked: &Enlargement) -> Result<(), Failure> {
    if asked.mode == Mode::Upscaler {
        upscaler_asset(deps, asked)?;
        let engine = deps.engines.upscaler_engine().ok_or_else(|| {
            UpscaleError::new("upscale_method_unavailable", "upscale engine")
        })?;
        if deps.engines.upscale_family(&engine).is_none() {
            return Err(UpscaleError::new("upscale_method_unavailable", format!("{engine}: upscale")).into());
        }
    }
    Ok(())
}

fn check_enlargement(deps: &Deps, options: &RegionOptions, size: Size, tiled: Option<&Tiled>) -> Result<(), Failure> {
    let (model, native_size) = refine_geometry(deps, options, size, tiled)?;
    let steps = options.steps.unwrap_or(model.family.defaults.steps);
    // Refine settings validation uses the requested geometry and strength without reading source pixels.
    refine_request(deps, &model, options, native_size, Pixels::filled(1, 1, 3, 0), options.seed.unwrap_or(0), steps)?;
    Ok(())
}

fn refine_source(canvas: &RgbaImage, crop: Tile, native: Size) -> Pixels {
    let pixels = image::RgbImage::from_fn(native.0, native.1, |x, y| {
        let pixel = canvas.get_pixel(crop.x + x.min(crop.w - 1), crop.y + y.min(crop.h - 1));
        image::Rgb([pixel[0], pixel[1], pixel[2]])
    });
    Pixels { width: native.0, height: native.1, channels: 3, data: pixels.into_raw() }
}

/// Keep the output sampling grid anchored to the full picture. A source
/// crop rounds outwards, so its extra edge pixels must be trimmed, not
/// squeezed back into the tile (which moves details inside overlaps).
fn fit_upscale_tile(image: RgbaImage, tile: Tile, crop: Tile, source: Size, target: Size) -> RgbaImage {
    let project = |p: u32, from: u32, to: u32| ((u64::from(p) * u64::from(to) + u64::from(from / 2)) / u64::from(from)) as u32;
    let left = project(crop.x, source.0, target.0);
    let top = project(crop.y, source.1, target.1);
    let width = project(crop.x + crop.w, source.0, target.0) - left;
    let height = project(crop.y + crop.h, source.1, target.1) - top;
    let scaled = resize_rgba(image, (width, height));
    if (width, height) == (tile.w, tile.h) {
        scaled
    } else {
        imageops::crop_imm(&scaled, tile.x - left, tile.y - top, tile.w, tile.h).to_image()
    }
}

fn enlarge_upscaler(
    deps: &Deps,
    source: Pixels,
    asked: &Enlargement,
    size: Size,
    tiled: Option<Tiled>,
    progress: &ProgressFn,
) -> Result<Rendered, Failure> {
    let (asset, model_path) = upscaler_asset(deps, asked)?;
    let engine = deps.engines.upscaler_engine().ok_or_else(|| {
        UpscaleError::new("upscale_method_unavailable", "upscale engine")
    })?;
    let family = deps.engines.upscale_family(&engine).ok_or_else(|| {
        UpscaleError::new("upscale_method_unavailable", format!("{engine}: upscale"))
    })?;
    let source_image = RgbaImage::from_raw(source.width, source.height, source.data).ok_or_else(|| failed("RGBA"))?;
    let (sw, sh) = (source.width, source.height);
    let (tw, th) = size;
    let rx = f64::from(tw) / f64::from(sw);
    let ry = f64::from(th) / f64::from(sh);
    let mut recipe = json!({
        "kind": "image_upscale", "mode": asked.mode, "scale": asked.scale, "width": tw, "height": th,
        "upscaler_asset": asked.upscaler_asset,
        "upscaler": { "asset": asset.id, "file": asset.file, "sha256": asset.sha256, "engine": engine.clone(), "family": family },
    });
    let (tiles, overlap) = match tiled {
        None => (vec![Tile { x: 0, y: 0, w: tw, h: th }], 0),
        Some(Tiled { tiles, edge, overlap, .. }) => {
            recipe["tile"] = json!(edge);
            recipe["overlap"] = json!(overlap);
            (tiles, overlap)
        }
    };
    let cancel = CancelFlag::new();
    let told = cancel.clone();
    jobs::on_cancel(move || told.request(CancelKind::Abandon));
    let mut outputs = Vec::with_capacity(tiles.len());
    let mut timings = Timings::default();
    let mut passes = Vec::with_capacity(tiles.len());
    let mut origin = None;
    progress(json!({ "stage": "preparing", "pct": 0 }));
    for (index, tile) in tiles.iter().enumerate() {
        check_cancel()?;
        let sx0 = ((f64::from(tile.x) / rx).floor() as u32).min(sw - 1);
        let sy0 = ((f64::from(tile.y) / ry).floor() as u32).min(sh - 1);
        let sx1 = (((f64::from(tile.x + tile.w) / rx).ceil() as u32).max(sx0 + 1)).min(sw);
        let sy1 = (((f64::from(tile.y + tile.h) / ry).ceil() as u32).max(sy0 + 1)).min(sh);
        let crop = imageops::crop_imm(&source_image, sx0, sy0, sx1 - sx0, sy1 - sy0).to_image();
        let fx = (f64::from(tile.w) / f64::from(crop.width())).ceil() as u32;
        let fy = (f64::from(tile.h) / f64::from(crop.height())).ceil() as u32;
        let factor = fx.max(fy).max(2);
        let rgb: Vec<u8> = crop.pixels().flat_map(|pixel| [pixel[0], pixel[1], pixel[2]]).collect();
        let image = Pixels::new(crop.width(), crop.height(), 3, rgb).ok_or_else(|| failed("source"))?;
        let mut request = Request::new(family.clone(), Operation::Upscale, "", crop.width(), crop.height(), 1, 0);
        request.source = Some(Source { image, strength: 1.0 });
        request.upscale = Some(art_engine_api::Upscale { factor, model: Some(model_path.clone()) });
        let mut sink = TileProgress { progress, index, total: tiles.len() };
        sink.report("waiting_card", 0, 0, 0.0);
        let (output, engine_version) = deps.engines.upscale(&engine, &family, &request, &cancel, &mut sink, &|| {
            progress(json!({ "stage": "starting_engine", "tile": index + 1, "tiles": tiles.len() }));
        }).map_err(CreateError::from)?;
        check_cancel()?;
        let (ow, oh) = (output.image.width, output.image.height);
        if (ow, oh) != (crop.width() * factor, crop.height() * factor)
            || output.image.channels != 3
            || output.image.data.len() != ow as usize * oh as usize * 3
        {
            return Err(UpscaleError::new(
                "upscale_request_failed",
                format!("upscaler returned {}x{} {} channels, expected {}x{} RGB", ow, oh, output.image.channels, crop.width() * factor, crop.height() * factor),
            ).into());
        }
        let alpha = crop.pixels().any(|pixel| pixel[3] != 255).then(|| {
            let channel = image::GrayImage::from_fn(crop.width(), crop.height(), |x, y| image::Luma([crop.get_pixel(x, y)[3]]));
            imageops::resize(&channel, ow, oh, imageops::FilterType::Lanczos3).into_raw()
        });
        let mut rgba = Vec::with_capacity(ow as usize * oh as usize * 4);
        for (index, pixel) in output.image.data.chunks_exact(3).enumerate() {
            rgba.extend_from_slice(pixel);
            rgba.push(alpha.as_ref().map_or(255, |values| values[index]));
        }
        let bigger = RgbaImage::from_raw(ow, oh, rgba).ok_or_else(|| failed("upscaler"))?;
        let bounds = Tile { x: sx0, y: sy0, w: sx1 - sx0, h: sy1 - sy0 };
        let sized = fit_upscale_tile(bigger, *tile, bounds, (sw, sh), size);
        outputs.push((*tile, Pixels { width: tile.w, height: tile.h, channels: 4, data: sized.into_raw() }));
        add_timings(&mut timings, output.timings);
        let pass = Origin {
            engine: engine.clone(), engine_version, model: asset.id.clone(), family: family.clone(),
            place: "local".into(), seed: 0, settings: output.settings,
        };
        passes.push(json!({ "x": tile.x, "y": tile.y, "width": tile.w, "height": tile.h, "origin": pass }));
        origin = Some(pass);
    }
    check_cancel()?;
    let image = if tiles.len() > 1 {
        assemble(size, &outputs, overlap)?
    } else {
        outputs.pop().ok_or_else(|| failed("upscaler"))?.1
    };
    recipe["passes"] = json!(passes);
    let origin = origin.ok_or_else(|| failed("upscaler.origin"))?;
    Ok(Rendered { image, origin, recipe, timings, prompt: String::new() })
}

fn enlarge(deps: &Deps, source: Pixels, asked: &Enlargement, size: Size, tiled: Option<Tiled>, progress: &ProgressFn) -> Result<Rendered, Failure> {
    if asked.mode == Mode::Upscaler {
        return enlarge_upscaler(deps, source, asked, size, tiled, progress);
    }
    let resize = || -> Result<RgbaImage, Failure> {
        check_cancel()?;
        let source = RgbaImage::from_raw(source.width, source.height, source.data).ok_or_else(|| failed("RGBA"))?;
        progress(json!({ "stage": "upscaling", "pct": 0 }));
        let canvas = resize_rgba(source, size);
        check_cancel()?;
        Ok(canvas)
    };
    let mut recipe = json!({ "kind": "image_upscale", "mode": asked.mode, "scale": asked.scale, "width": size.0, "height": size.1 });
    let Some(options) = &asked.options else {
        let canvas = resize()?;
        recipe["filter"] = json!("lanczos3");
        return Ok(Rendered {
            image: Pixels { width: size.0, height: size.1, channels: 4, data: canvas.into_raw() },
            origin: studio_origin("lanczos3"), recipe, timings: Timings::default(), prompt: String::new(),
        });
    };
    let custom = tiled.as_ref().and_then(|tiled| tiled.recipe.as_ref().map(|recipe| (tiled, recipe)));
    let uniform = if custom.is_none() {
        Some(refine_geometry(deps, options, size, tiled.as_ref())?)
    } else {
        None
    };
    let canvas = resize()?;
    let mut options = options.clone();
    let mut prepared = match custom {
        Some((tiled, settings)) => {
            recipe["tile_recipe"] = json!(settings);
            settings.prepare(deps, &options, size, tiled, &canvas)?
        }
        None => Vec::new(),
    }.into_iter();
    let (tiles, overlap) = match tiled {
        None => (vec![Tile { x: 0, y: 0, w: size.0, h: size.1 }], 0),
        Some(Tiled { tiles, edge, overlap, .. }) => {
            recipe["tile"] = json!(edge);
            recipe["overlap"] = json!(overlap);
            (tiles, overlap)
        }
    };
    if let Some((model, _)) = &uniform {
        options.seed.get_or_insert_with(create::new_seed);
        options.steps.get_or_insert(model.family.defaults.steps);
    }
    let seed = options.seed.ok_or_else(|| failed("options.seed"))?;
    let steps = options.steps.ok_or_else(|| failed("options.steps"))?;
    recipe["options"] = json!(options);
    recipe["negative"] = json!(options.negative);
    let cancel = CancelFlag::new();
    let told = cancel.clone();
    jobs::on_cancel(move || told.request(CancelKind::Abandon));
    let mut outputs = Vec::with_capacity(tiles.len());
    let mut timings = Timings::default();
    let mut passes = Vec::with_capacity(tiles.len());
    let mut origin = None;
    for (index, tile) in tiles.iter().enumerate() {
        check_cancel()?;
        let mut sink = TileProgress { progress, index, total: tiles.len() };
        let configured;
        let (model, model_id, request) = match &uniform {
            Some((model, native_size)) => {
                let image = refine_source(&canvas, *tile, *native_size);
                let request = refine_request(deps, model, &options, *native_size, image, seed, steps)?;
                (model, &options.model, request)
            }
            None => {
                configured = prepared.next().ok_or_else(|| failed("tile_recipe.tiles"))?;
                (&configured.model, &configured.model_id, configured.request)
            }
        };
        sink.report("waiting_card", 0, 0, 0.0);
        if uniform.is_some() {
            deps.engines.plan(&model.model, &request).map_err(CreateError::from)?;
        }
        let (output, engine_version) = deps.engines.run_phased_with_build(&model.model, &request, &cancel, &mut sink, &|| {
            progress(json!({ "stage": "starting_engine", "tile": index + 1, "tiles": tiles.len() }));
        }).map_err(CreateError::from)?;
        check_cancel()?;
        outputs.push((*tile, crop_output(&output.image, &canvas, *tile, (request.width, request.height))?));
        add_timings(&mut timings, output.timings);
        let pass = Origin {
            engine: model.model.engine.clone(), engine_version, model: model_id.clone(), family: model.family.id.clone(),
            place: match model.place { Place::Local => "local", Place::Cloud => "cloud" }.into(),
            seed: output.seed, settings: output.settings,
        };
        passes.push(json!({ "x": tile.x, "y": tile.y, "width": tile.w, "height": tile.h, "origin": pass }));
        origin = Some(pass);
    }
    let image = match asked.mode {
        Mode::Huge => assemble(size, &outputs, overlap)?,
        _ => outputs.pop().ok_or_else(|| failed("refine"))?.1,
    };
    recipe["passes"] = json!(passes);
    let origin = origin.ok_or_else(|| failed("refine.origin"))?;
    Ok(Rendered { image, origin, recipe, timings, prompt: options.prompt })
}

fn crop_output(output: &Pixels, canvas: &RgbaImage, tile: Tile, size: Size) -> Result<Pixels, UpscaleError> {
    if (output.width, output.height) != size || !matches!(output.channels, 3 | 4)
        || output.data.len() != size.0 as usize * size.1 as usize * usize::from(output.channels)
    {
        return Err(failed(format!("refine: {} x {} RGB(A)", size.0, size.1)));
    }
    let image = RgbaImage::from_fn(tile.w, tile.h, |x, y| {
        let rgb = output.pixel(x, y);
        image::Rgba([rgb[0], rgb[1], rgb[2], canvas.get_pixel(tile.x + x, tile.y + y)[3]])
    });
    Ok(Pixels { width: tile.w, height: tile.h, channels: 4, data: image.into_raw() })
}

struct TileProgress<'a> {
    progress: &'a ProgressFn,
    index: usize,
    total: usize,
}

impl TileProgress<'_> {
    fn report(&self, stage: &str, step: u32, steps: u32, fraction: f32) {
        let pct = 100.0 * (self.index as f32 + fraction.clamp(0.0, 1.0)) / self.total as f32;
        (self.progress)(json!({ "stage": stage, "step": step, "steps": steps, "pct": pct, "tile": self.index + 1, "tiles": self.total }));
    }
}

impl Sink for TileProgress<'_> {
    fn progress(&mut self, progress: Progress) {
        self.report(create::stage_name(progress.stage), progress.step, progress.steps, progress.fraction);
    }

    fn preview(&mut self, _: &Pixels) {}
}

fn detail_zones(deps: &Deps, mut source: Pixels, plan: ZonePlan, progress: &ProgressFn) -> Result<Rendered, Failure> {
    let count = plan.passes.len();
    let mut records = Vec::with_capacity(count);
    let mut timings = Timings::default();
    let mut origin = None;
    for (index, pass) in plan.passes.into_iter().enumerate() {
        check_cancel()?;
        let zone = index + 1;
        let ZonePass { class, bounds, score, seed, steps } = pass;
        let mut options = plan.options[&class].clone();
        if let Some(seed) = seed {
            options.seed = Some(seed);
        }
        if let Some(steps) = steps {
            options.steps = Some(steps);
        }
        let [left, top, right, bottom] = bounds.map(|side| side as usize);
        let mut pixels = vec![0; source.width as usize * source.height as usize];
        for row in pixels.chunks_exact_mut(source.width as usize).take(bottom).skip(top) {
            row[left..right].fill(255);
        }
        let failure = |error: RegionError| {
            let detail = if error.code == EngineError::Cancelled.code() {
                jobs::CANCELLED.to_owned()
            } else {
                format!("#{zone} / {class}: {}", error.localize())
            };
            Failure { code: error.code, detail, details: json!({ "code": error.code, "zone": zone, "class": class, "box": bounds }) }
        };
        let mask = Mask::new(source.width, source.height, pixels).map_err(failure)?;
        let spec = RegionSpec {
            operation: RegionOperation::Refine, settings: plan.settings.clone(),
            options, point: None, ladder_lora: None,
        };
        let report = progress.clone();
        let zone_progress: ProgressFn = Arc::new(move |mut update| {
            let local = update.get("pct").and_then(Value::as_f64).unwrap_or(0.0);
            update["pct"] = json!((100.0 * index as f64 + local) / count as f64);
            update["zone"] = json!(zone);
            update["zones"] = json!(count);
            report(update);
        });
        let run = region::run_region(deps, &source, &mask, &spec, &zone_progress).map_err(failure)?;
        if !run.accepted {
            let mut error = Failure::from(UpscaleError::new("upscale_zone_review", format!("#{zone} / {class} / {bounds:?} / {}", run.recipe["review"]["check"])));
            error.details["zone"] = json!(zone);
            error.details["class"] = json!(class);
            error.details["box"] = json!(bounds);
            error.details["attempts"] = json!(run.attempts);
            return Err(error);
        }
        source = run.image;
        add_timings(&mut timings, run.timings);
        records.push(json!({
            "class": class, "box": bounds, "score": score,
            "seed": run.recipe["options"]["seed"], "steps": run.recipe["options"]["steps"],
            "attempts": run.attempts,
            "origin": {
                "engine": run.origin.engine, "engine_version": run.origin.engine_version, "family": run.origin.family,
                "place": run.origin.place, "seed": run.origin.seed,
            },
        }));
        origin = Some(run.origin);
    }
    let origin = if count == 1 {
        origin.ok_or_else(|| failed("zones.origin"))?
    } else {
        let mut composite = studio_origin("zone_detail");
        if records.iter().any(|record| record["origin"]["place"] == "cloud") {
            composite.place = "cloud".into();
        }
        composite
    };
    let recipe = json!({
        "kind": "image_detail_zones", "settings": plan.settings, "min_score": plan.min_score, "iou": plan.iou,
        "class_options": plan.options, "zones": records,
    });
    Ok(Rendered { image: source, origin, recipe, timings, prompt: String::new() })
}

#[cfg(test)]
mod tests;
