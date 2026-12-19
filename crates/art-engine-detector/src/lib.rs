//! Detector engine: image detection for Art Studio's library and general use.
//! It returns signals only (vector, NSFW levels, and in later passes labels and boxes);
//! it never makes moderation decisions.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use ort::session::Session;
use ort::value::Tensor;
use serde::Serialize;

mod builtins;
mod labels;
mod presets;
mod text;

pub use text::TextEncoder;
pub use labels::{CategoryScore, Labels, LevelSignals, Signals, TagHit};
pub use builtins::{builtin, builtins};
pub use presets::{Checks, CustomLabel, LabelSet, Limits, Preset, PresetStore};

const S2_SIZE: u32 = 256;
const FREEPIK_SIZE: u32 = 448;
const NUDENET_SIZE: u32 = 640;
const NUDENET_SCORE: f32 = 0.2;
const NMS_SCORE: f32 = 0.25;
const NMS_IOU: f32 = 0.45;
const NUDENET_CLASSES: [&str; 18] = [
    "FEMALE_GENITALIA_COVERED", "FACE_FEMALE", "BUTTOCKS_EXPOSED", "FEMALE_BREAST_EXPOSED",
    "FEMALE_GENITALIA_EXPOSED", "MALE_BREAST_EXPOSED", "ANUS_EXPOSED", "FEET_EXPOSED", "BELLY_COVERED",
    "FEET_COVERED", "ARMPITS_COVERED", "ARMPITS_EXPOSED", "FACE_MALE", "BELLY_EXPOSED",
    "MALE_GENITALIA_EXPOSED", "ANUS_COVERED", "FEMALE_BREAST_COVERED", "BUTTOCKS_COVERED",
];

#[derive(Clone, Debug, Serialize)]
pub struct BoxHit {
    pub label: String,
    pub score: f32,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Debug)]
pub enum DetectorError {
    Unavailable(String),
    Failed(String),
}

#[derive(Clone, Debug, Serialize)]
pub struct NsfwLevels {
    pub safe: f32,
    pub light: f32,
    pub medium: f32,
    pub explicit: f32,
}

#[derive(Clone, Debug, Serialize)]
pub struct Quality {
    pub mos: f32,
    pub defects: Vec<f32>,
    pub attrs: Vec<f32>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Detection {
    pub model_version: String,
    pub labels_version: String,
    pub dim: usize,
    pub embedding: Vec<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nsfw: Option<NsfwLevels>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signals: Option<Signals>,
    pub categories: Vec<CategoryScore>,
    pub tags: Vec<TagHit>,
    pub boxes: Vec<BoxHit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quality: Option<Quality>,
}

pub struct Detector {
    dir: PathBuf,
    labels: Labels,
    s2: Mutex<Session>,
    freepik: Mutex<Session>,
    nudenet: Option<Mutex<Session>>,
    lumina: Option<Mutex<Session>>,
}

/// L2-normalized text embedding in the shared MobileCLIP2-S2 space, cached per models folder and prompt.
pub fn text_embedding(dir: &Path, text: &str) -> Result<Vec<f32>, DetectorError> {
    static ENCODERS: OnceLock<Mutex<HashMap<PathBuf, Arc<TextEncoder>>>> = OnceLock::new();
    static EMBEDDINGS: OnceLock<Mutex<HashMap<(PathBuf, String), Vec<f32>>>> = OnceLock::new();
    let key = (dir.to_path_buf(), text.to_string());
    if let Some(found) = EMBEDDINGS.get_or_init(|| Mutex::new(HashMap::new())).lock().ok().and_then(|cache| cache.get(&key).cloned()) {
        return Ok(found);
    }
    let encoder = {
        let mut map = ENCODERS.get_or_init(|| Mutex::new(HashMap::new())).lock()
            .map_err(|_| DetectorError::Failed("text encoder lock".into()))?;
        if let Some(existing) = map.get(dir) {
            existing.clone()
        } else {
            let opened = Arc::new(TextEncoder::open(dir)?);
            map.insert(dir.to_path_buf(), opened.clone());
            opened
        }
    };
    let values = encoder.embed(text)?;
    if let Ok(mut cache) = EMBEDDINGS.get_or_init(|| Mutex::new(HashMap::new())).lock() {
        cache.insert(key, values.clone());
    }
    Ok(values)
}

/// A label's text embedding: prompt and alternatives are encoded separately, averaged and normalized
/// (CLIP prompt ensembling).
fn label_embedding(dir: &Path, label: &CustomLabel) -> Result<Vec<f32>, DetectorError> {
    let mut sum: Option<Vec<f32>> = None;
    for text in std::iter::once(&label.prompt).chain(label.alternatives.iter()) {
        let vector = text_embedding(dir, text)?;
        match &mut sum {
            Some(acc) => for (slot, value) in acc.iter_mut().zip(&vector) { *slot += value; },
            None => sum = Some(vector),
        }
    }
    let mut sum = sum.ok_or_else(|| DetectorError::Failed("custom label prompt".into()))?;
    let norm = sum.iter().map(|value| value * value).sum::<f32>().sqrt();
    if !norm.is_finite() || norm <= 0.0 {
        return Err(DetectorError::Failed("custom label text norm".into()));
    }
    for value in &mut sum { *value /= norm; }
    Ok(sum)
}

/// Applies user label sets to one normalized image embedding. Cosine similarity equals the dot product.
pub(crate) fn custom_tag_hits(
    sets: &[LabelSet],
    embedding: &[f32],
    mut text_of: impl FnMut(&CustomLabel) -> Result<Vec<f32>, DetectorError>,
) -> Result<Vec<TagHit>, DetectorError> {
    let mut hits = Vec::new();
    for set in sets {
        let mut passed = Vec::new();
        for label in &set.labels {
            let text = text_of(label)?;
            if text.len() != embedding.len() {
                return Err(DetectorError::Failed("custom label embedding shape".into()));
            }
            let score = embedding.iter().zip(text.iter()).map(|(a, b)| a * b).sum::<f32>();
            if score.is_finite() && score >= label.threshold {
                passed.push((score, label.id.clone()));
            }
        }
        if set.multi {
            passed.sort_by(|a, b| b.0.total_cmp(&a.0));
            if let Some(max) = set.max_labels { passed.truncate(max); }
            for (score, tag) in passed {
                hits.push(TagHit { facet: set.id.clone(), tag, score });
            }
        } else if let Some((score, tag)) = passed.into_iter().max_by(|a, b| a.0.total_cmp(&b.0)) {
            hits.push(TagHit { facet: set.id.clone(), tag, score });
        }
    }
    Ok(hits)
}

pub(crate) fn open_session(bytes: &[u8]) -> Result<Session, DetectorError> {
    dub_core::runtime::ensure_ort_dylib();
    let environment = dub_core::runtime::ort_env().map_err(|_| DetectorError::Failed("onnxruntime".into()))?;
    Session::builder(&environment)
        .map_err(|_| DetectorError::Failed("onnx session builder".into()))?
        .with_intra_threads(1)
        .map_err(|_| DetectorError::Failed("onnx threads".into()))?
        .with_inter_threads(1)
        .map_err(|_| DetectorError::Failed("onnx threads".into()))?
        .with_intra_op_spinning(false)
        .map_err(|_| DetectorError::Failed("onnx threads".into()))?
        .with_inter_op_spinning(false)
        .map_err(|_| DetectorError::Failed("onnx threads".into()))?
        .with_no_environment_execution_providers()
        .map_err(|_| DetectorError::Failed("onnx cpu options".into()))?
        .with_execution_providers([ort::ep::CPU::default().build().error_on_failure()])
        .map_err(|_| DetectorError::Failed("onnx cpu provider".into()))?
        .commit_from_memory(bytes)
        .map_err(|_| DetectorError::Failed("onnx graph".into()))
}

fn needs_image_embedding(preset: &Preset) -> bool {
    let checks = &preset.checks;
    checks.embedding || checks.signals || checks.categories || checks.tags || !preset.label_sets.is_empty()
}

impl Detector {
    /// Opens the models and labels from `dir`: `mobileclip2_s2_vision.onnx`,
    /// `freepik_nsfw_int8.onnx`, `labels.json`.
    pub fn open(dir: &Path) -> Result<Self, DetectorError> {
        let text = std::fs::read_to_string(dir.join("labels.json"))
            .map_err(|_| DetectorError::Unavailable("labels.json".into()))?;
        let labels = Labels::parse(&text).map_err(|error| DetectorError::Failed(format!("labels.json: {error:?}")))?;
        let s2_bytes = std::fs::read(dir.join("mobileclip2_s2_vision.onnx"))
            .map_err(|_| DetectorError::Unavailable("mobileclip2_s2_vision.onnx".into()))?;
        let freepik_bytes = std::fs::read(dir.join("freepik_nsfw_int8.onnx"))
            .map_err(|_| DetectorError::Unavailable("freepik_nsfw_int8.onnx".into()))?;
        let nudenet = match std::fs::read(dir.join("nudenet_640m.onnx")) {
            Ok(bytes) => Some(Mutex::new(open_session(&bytes)?)),
            Err(_) => None,
        };
        let lumina = match std::fs::read(dir.join("lumina_v2.int8.onnx")) {
            Ok(bytes) => Some(Mutex::new(open_session(&bytes)?)),
            Err(_) => None,
        };
        Ok(Self {
            dir: dir.to_path_buf(),
            labels,
            s2: Mutex::new(open_session(&s2_bytes)?),
            freepik: Mutex::new(open_session(&freepik_bytes)?),
            nudenet,
            lumina,
        })
    }

    pub fn labels_version(&self) -> &str {
        &self.labels.version
    }

    pub fn dim(&self) -> usize {
        self.labels.dim
    }

    /// Detects a decoded RGB image (3 channels, tightly packed rows) with the library preset.
    pub fn detect(&self, rgb: &[u8], width: u32, height: u32) -> Result<Detection, DetectorError> {
        self.detect_with_preset(rgb, width, height, &Preset::builtin_library())
    }

    /// Runs the checks enabled by `preset` and applies its limits.
    pub fn detect_with_preset(&self, rgb: &[u8], width: u32, height: u32, preset: &Preset) -> Result<Detection, DetectorError> {
        let mut detections = self.detect_with_presets(rgb, width, height, std::slice::from_ref(preset))?;
        detections.pop().ok_or_else(|| DetectorError::Failed("preset missing".into()))
    }

    /// Runs every active preset against one image, encoding the image once and sharing the model
    /// passes (levels, boxes, quality) between presets.
    pub fn detect_with_presets(&self, rgb: &[u8], width: u32, height: u32, presets: &[Preset]) -> Result<Vec<Detection>, DetectorError> {
        let image = image::RgbImage::from_raw(width, height, rgb.to_vec())
            .ok_or_else(|| DetectorError::Failed("image layout".into()))?;
        let embedding = if presets.iter().any(needs_image_embedding) {
            self.encode(&image)?
        } else {
            Vec::new()
        };
        let probs = if presets.iter().any(|preset| preset.checks.levels) { Some(self.freepik(&image)?) } else { None };
        let boxes = if presets.iter().any(|preset| preset.checks.boxes) { Some(self.boxes(&image)?) } else { None };
        let quality = if presets.iter().any(|preset| preset.checks.quality) { self.quality(&image)? } else { None };
        let mut out = Vec::with_capacity(presets.len());
        for preset in presets {
            let nsfw = probs.filter(|_| preset.checks.levels).map(|[safe, light, medium, explicit]| {
                NsfwLevels { safe, light, medium, explicit }
            });
            let signals = preset.checks.signals.then(|| self.labels.signals(&embedding));
            let categories = if preset.checks.categories { self.labels.categories(&embedding) } else { Vec::new() };
            // The tags flag governs the built-in vocabulary, not custom label sets.
            let mut tags = if preset.label_sets.is_empty() {
                Vec::new()
            } else {
                custom_tag_hits(&preset.label_sets, &embedding, |label| label_embedding(&self.dir, label))?
            };
            if preset.checks.tags {
                tags.extend(self.labels.tags(&embedding, preset.site.as_deref(), preset.tag_threshold_scale));
            }
            tags.truncate(preset.limits.max_tags);
            let chosen_boxes = boxes.as_deref().filter(|_| preset.checks.boxes)
                .unwrap_or_default().iter().take(preset.limits.max_boxes).cloned().collect();
            out.push(Detection {
                model_version: "2026.11.1".into(),
                labels_version: self.labels.version.clone(),
                dim: self.labels.dim,
                embedding: if preset.checks.embedding { embedding.clone() } else { Vec::new() },
                nsfw,
                signals,
                categories,
                tags,
                boxes: chosen_boxes,
                quality: if preset.checks.quality { quality.clone() } else { None },
            });
        }
        Ok(out)
    }

    /// Lumina v2 perceptual quality (MOS 0..100, six defects, five attributes) for `lumina_v2.int8.onnx`.
    fn quality(&self, image: &image::RgbImage) -> Result<Option<Quality>, DetectorError> {
        let Some(session) = &self.lumina else { return Ok(None); };
        let (w, h) = image.dimensions();
        if w == 0 || h == 0 { return Ok(None); }
        let scale = (512.0 / w.max(h) as f32).min(384.0 / w.min(h) as f32);
        let nw = ((w as f32 * scale).round() as u32).max(1);
        let nh = ((h as f32 * scale).round() as u32).max(1);
        let rgb = resize_rgb_to(image, nw, nh, fast_image_resize::ResizeAlg::Convolution(fast_image_resize::FilterType::Bilinear))?;
        let pixels = (nw * nh) as usize;
        let mut input = vec![0.0f32; pixels * 3];
        for (i, px) in rgb.chunks_exact(3).enumerate() {
            for c in 0..3 { input[c * pixels + i] = px[c] as f32; }
        }
        let tensor = Tensor::from_array(([1usize, 3, nh as usize, nw as usize], input))
            .map_err(|_| DetectorError::Failed("lumina input".into()))?;
        let mut session = session.lock().map_err(|_| DetectorError::Failed("lumina lock".into()))?;
        let outputs = session.run(ort::inputs![tensor]).map_err(|_| DetectorError::Failed("lumina inference".into()))?;
        let read = |index: usize| -> Result<Vec<f32>, DetectorError> {
            let (_, values) = outputs[index].try_extract_tensor::<f32>().map_err(|_| DetectorError::Failed("lumina output".into()))?;
            Ok(values.to_vec())
        };
        let mos = *read(0)?.first().ok_or_else(|| DetectorError::Failed("lumina mos".into()))?;
        let defects = read(3)?;
        let attrs = read(5)?;
        Ok(Some(Quality { mos, defects, attrs }))
    }

    fn boxes(&self, image: &image::RgbImage) -> Result<Vec<BoxHit>, DetectorError> {
        let Some(session) = &self.nudenet else { return Ok(Vec::new()); };
        let (w, h) = image.dimensions();
        let side = w.max(h);
        let mut padded = image::RgbImage::new(side, side);
        image::imageops::replace(&mut padded, image, 0, 0);
        let rgb = resize_rgb(&padded, NUDENET_SIZE, fast_image_resize::ResizeAlg::Interpolation(fast_image_resize::FilterType::Bilinear))?;
        let input = to_chw(&rgb, NUDENET_SIZE, 0.0, 1.0);
        let tensor = Tensor::from_array(([1usize, 3, NUDENET_SIZE as usize, NUDENET_SIZE as usize], input))
            .map_err(|_| DetectorError::Failed("nudenet input".into()))?;
        let mut session = session.lock().map_err(|_| DetectorError::Failed("nudenet lock".into()))?;
        let outputs = session.run(ort::inputs![tensor]).map_err(|_| DetectorError::Failed("nudenet inference".into()))?;
        let (shape, values) = outputs[0].try_extract_tensor::<f32>().map_err(|_| DetectorError::Failed("nudenet output".into()))?;
        let channels = *shape.get(1).ok_or_else(|| DetectorError::Failed("nudenet shape".into()))? as usize;
        let rows = *shape.get(2).ok_or_else(|| DetectorError::Failed("nudenet shape".into()))? as usize;
        if channels != NUDENET_CLASSES.len() + 4 {
            return Err(DetectorError::Failed("nudenet channels".into()));
        }
        let scale = side as f32 / NUDENET_SIZE as f32;
        let mut candidates: Vec<(usize, f32, [f32; 4])> = Vec::new();
        for row in 0..rows {
            let at = |c: usize| values[c * rows + row];
            let (mut best, mut best_score) = (0usize, f32::NEG_INFINITY);
            for class in 0..NUDENET_CLASSES.len() {
                if at(4 + class) > best_score {
                    best_score = at(4 + class);
                    best = class;
                }
            }
            if best_score < NUDENET_SCORE {
                continue;
            }
            let (cw, ch) = (at(2) * scale, at(3) * scale);
            let x = (at(0) * scale - cw / 2.0).clamp(0.0, w as f32);
            let y = (at(1) * scale - ch / 2.0).clamp(0.0, h as f32);
            candidates.push((best, best_score, [x, y, cw.min(w as f32 - x), ch.min(h as f32 - y)]));
        }
        Ok(nms(candidates).into_iter().filter(|c| c.1 >= NMS_SCORE).map(|(class, score, b)| BoxHit {
            label: NUDENET_CLASSES[class].to_string(),
            score,
            x: b[0],
            y: b[1],
            w: b[2],
            h: b[3],
        }).collect())
    }

    fn encode(&self, image: &image::RgbImage) -> Result<Vec<f32>, DetectorError> {
        let small = resize_bilinear(image, S2_SIZE)?;
        let input = to_chw(&small, S2_SIZE, 0.0, 1.0);
        let tensor = Tensor::from_array(([1usize, 3, S2_SIZE as usize, S2_SIZE as usize], input))
            .map_err(|_| DetectorError::Failed("s2 input".into()))?;
        let mut session = self.s2.lock().map_err(|_| DetectorError::Failed("s2 lock".into()))?;
        let outputs = session.run(ort::inputs![tensor]).map_err(|_| DetectorError::Failed("s2 inference".into()))?;
        let (_, values) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|_| DetectorError::Failed("s2 output".into()))?;
        if values.len() != self.labels.dim || values.iter().any(|v| !v.is_finite()) {
            return Err(DetectorError::Failed("s2 shape".into()));
        }
        let norm = values.iter().map(|v| v * v).sum::<f32>().sqrt();
        if norm <= 0.0 {
            return Err(DetectorError::Failed("s2 norm".into()));
        }
        Ok(values.iter().map(|v| v / norm).collect())
    }

    fn freepik(&self, image: &image::RgbImage) -> Result<[f32; 4], DetectorError> {
        let big = resize_bilinear(image, FREEPIK_SIZE)?;
        let input = to_chw(&big, FREEPIK_SIZE, 0.5, 0.5);
        let tensor = Tensor::from_array(([1usize, 3, FREEPIK_SIZE as usize, FREEPIK_SIZE as usize], input))
            .map_err(|_| DetectorError::Failed("freepik input".into()))?;
        let mut session = self.freepik.lock().map_err(|_| DetectorError::Failed("freepik lock".into()))?;
        let outputs = session.run(ort::inputs![tensor]).map_err(|_| DetectorError::Failed("freepik inference".into()))?;
        let (_, logits) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|_| DetectorError::Failed("freepik output".into()))?;
        if logits.len() != 4 || logits.iter().any(|v| !v.is_finite()) {
            return Err(DetectorError::Failed("freepik shape".into()));
        }
        let max = logits.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        let exp: Vec<f32> = logits.iter().map(|v| (v - max).exp()).collect();
        let sum: f32 = exp.iter().sum();
        Ok([exp[0] / sum, exp[1] / sum, exp[2] / sum, exp[3] / sum])
    }
}

/// Same bilinear resize as the package (PIL `Image.resize(size, BILINEAR)`).
fn resize_bilinear(image: &image::RgbImage, size: u32) -> Result<Vec<u8>, DetectorError> {
    resize_rgb(image, size, fast_image_resize::ResizeAlg::Convolution(fast_image_resize::FilterType::Bilinear))
}

fn resize_rgb(image: &image::RgbImage, size: u32, alg: fast_image_resize::ResizeAlg) -> Result<Vec<u8>, DetectorError> {
    resize_rgb_to(image, size, size, alg)
}

fn resize_rgb_to(image: &image::RgbImage, width: u32, height: u32, alg: fast_image_resize::ResizeAlg) -> Result<Vec<u8>, DetectorError> {
    use fast_image_resize::{images::{Image as FirImage, ImageRef}, PixelType, ResizeOptions, Resizer};
    let source = ImageRef::new(image.width(), image.height(), image.as_raw(), PixelType::U8x3)
        .map_err(|_| DetectorError::Failed("resize source".into()))?;
    let mut target = FirImage::new(width, height, PixelType::U8x3);
    Resizer::new()
        .resize(&source, &mut target, &ResizeOptions::new().resize_alg(alg))
        .map_err(|_| DetectorError::Failed("resize".into()))?;
    Ok(target.into_vec())
}

fn iou(a: &[f32; 4], b: &[f32; 4]) -> f32 {
    let (x1, y1) = (a[0].max(b[0]), a[1].max(b[1]));
    let (x2, y2) = ((a[0] + a[2]).min(b[0] + b[2]), (a[1] + a[3]).min(b[1] + b[3]));
    let inter = (x2 - x1).max(0.0) * (y2 - y1).max(0.0);
    let union = a[2] * a[3] + b[2] * b[3] - inter;
    if union > 0.0 { inter / union } else { 0.0 }
}

fn nms(mut candidates: Vec<(usize, f32, [f32; 4])>) -> Vec<(usize, f32, [f32; 4])> {
    candidates.retain(|c| c.1 >= NMS_SCORE);
    candidates.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut kept = Vec::new();
    for c in candidates {
        if kept.iter().all(|k: &(usize, f32, [f32; 4])| iou(&k.2, &c.2) <= NMS_IOU) {
            kept.push(c);
        }
    }
    kept
}

/// HWC bytes to CHW floats: `(value / 255 - mean) / std`.
fn to_chw(rgb: &[u8], size: u32, mean: f32, std: f32) -> Vec<f32> {
    let pixels = (size * size) as usize;
    let mut out = vec![0.0f32; pixels * 3];
    let scale = 1.0 / 255.0 / std;
    let offset = mean / std;
    for (i, px) in rgb.chunks_exact(3).enumerate() {
        for c in 0..3 {
            out[c * pixels + i] = px[c] as f32 * scale - offset;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quality_and_box_only_skip_s2_but_custom_labels_need_it() {
        let mut preset = Preset::builtin_library();
        preset.checks.tags = false;
        preset.checks.signals = false;
        preset.checks.categories = false;
        preset.checks.embedding = false;
        assert!(!needs_image_embedding(&preset));
        preset.label_sets = builtin("builtin-style").unwrap().label_sets;
        assert!(needs_image_embedding(&preset));
    }

    #[test]
    fn chw_normalization_matches_package() {
        let rgb = [255u8, 0, 51];
        let out = to_chw(&rgb, 1, 0.0, 1.0);
        assert!((out[0] - 1.0).abs() < 1e-6 && out[1].abs() < 1e-6 && (out[2] - 0.2).abs() < 1e-6);
        let out = to_chw(&rgb, 1, 0.5, 0.5);
        assert!((out[0] - 1.0).abs() < 1e-6 && (out[1] + 1.0).abs() < 1e-6 && (out[2] + 0.6).abs() < 1e-6);
    }

    #[test]
    fn nms_keeps_best_and_drops_overlap() {
        let kept = nms(vec![
            (0, 0.9, [0.0, 0.0, 10.0, 10.0]),
            (1, 0.8, [1.0, 1.0, 10.0, 10.0]),
            (2, 0.7, [50.0, 50.0, 5.0, 5.0]),
            (3, 0.21, [90.0, 90.0, 5.0, 5.0]),
        ]);
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].0, 0);
        assert_eq!(kept[1].0, 2);
    }

    #[test]
    fn preset_defaults_and_invalid_parse() {
        let preset = Preset::builtin_library();
        assert_eq!(preset.site, None);
        assert!(preset.checks.tags && preset.checks.embedding);
        assert!(Preset::parse(r#"{"id":"x"}"#).is_err());
        let parsed = Preset::parse(r#"{"id":"custom","title":"Custom","site":"sfw","checks":{"boxes":false}}"#).unwrap();
        assert!(!parsed.checks.boxes && parsed.checks.levels);
    }

    #[test]
    fn custom_labels_score_and_respect_multi_and_thresholds() {
        let data = crate::presets::Preset::parse(r#"{
            "id":"animals","title":"Animals",
            "checks":{"tags":false,"levels":false,"categories":false,"signals":false,"embedding":false,"boxes":false,"quality":false},
            "label_sets":[
                {"id":"animals","labels":[
                    {"id":"sheep","prompt":"sheep","threshold":0.5},
                    {"id":"cat","prompt":"cat","threshold":0.5},
                    {"id":"dog","prompt":"dog","threshold":0.5}
                ]},
                {"id":"colors","multi":false,"labels":[
                    {"id":"white","prompt":"white","threshold":0.1},
                    {"id":"black","prompt":"black","threshold":0.1}
                ]}
            ]
        }"#).unwrap();
        let embedding = [1.0f32, 0.0, 0.0];
        let vectors: std::collections::HashMap<&str, [f32; 3]> = [
            ("sheep", [0.8, 0.6, 0.0]), ("cat", [0.6, 0.8, 0.0]), ("dog", [0.2, 0.8, 0.5]),
            ("white", [0.7, 0.7, 0.0]), ("black", [0.9, 0.1, 0.0]),
        ].into_iter().collect();
        let hits = custom_tag_hits(&data.label_sets, &embedding, |label| Ok(vectors[label.prompt.as_str()].to_vec())).unwrap();
        assert!(hits.iter().any(|hit| hit.facet == "animals" && hit.tag == "sheep"));
        assert!(hits.iter().any(|hit| hit.facet == "animals" && hit.tag == "cat"));
        assert!(!hits.iter().any(|hit| hit.tag == "dog"));
        assert_eq!(hits.iter().filter(|hit| hit.facet == "colors").count(), 1);
        assert_eq!(hits.iter().find(|hit| hit.facet == "colors").unwrap().tag, "black");
    }

    #[test]
    fn builtin_presets_parse_and_have_distinct_ids() {
        let presets = builtins();
        assert!(presets.len() >= 7);
        let mut ids = std::collections::HashSet::new();
        for preset in presets {
            let parsed = crate::presets::Preset::parse(&serde_json::to_string(preset).unwrap()).unwrap();
            assert!(ids.insert(parsed.id.clone()));
            assert!(!parsed.label_sets.is_empty());
        }
        assert!(builtin("builtin-style").is_some());
        assert!(builtin("builtin-photorealism").is_some());
        assert!(builtin("builtin-anime").is_some());
    }

    #[test]
    fn preset_rejects_invalid_custom_labels() {
        assert!(crate::presets::Preset::parse(r#"{"id":"x","title":"X","label_sets":[{"id":"set","labels":[]}]}"#).is_err());
        assert!(crate::presets::Preset::parse(r#"{"id":"x","title":"X","label_sets":[{"id":"set","labels":[{"id":"a","prompt":"  ","threshold":0.3}]}]}"#).is_err());
        assert!(crate::presets::Preset::parse(r#"{"id":"x","title":"X","label_sets":[{"id":"set","labels":[{"id":"a","prompt":"a cat","threshold":1.5}]}]}"#).is_err());
        assert!(crate::presets::Preset::parse(r#"{"id":"x","title":"X","label_sets":[{"id":"set","labels":[{"id":"a","prompt":"a cat"}]}]}"#).is_ok());
    }
}
