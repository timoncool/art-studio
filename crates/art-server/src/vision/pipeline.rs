use std::{path::Path, sync::Arc};

use image::{DynamicImage, ImageDecoder, ImageReader, RgbaImage};
use serde::Serialize;
use serde_json::json;

use super::*;
use crate::library::{Library, NewWork, Origin, Parent, Work};

#[derive(Debug, Serialize)]
pub(crate) struct Selection {
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) masks: Vec<Instance>,
    pub(crate) union_input_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub(crate) struct Instance {
    pub(crate) input_id: String,
    pub(crate) bounds: BoxPrompt,
}

#[derive(Debug, Serialize)]
pub(crate) struct Depth {
    pub(crate) input_id: String,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) cached: bool,
}

impl Vision {
    pub(crate) fn select(&self, library: &Library, id: &str, points: &[Point], area: Option<BoxPrompt>) -> Result<Selection, VisionError> {
        self.select_image(library, SourceRef::Work(id), points, area)
    }

    pub(crate) fn select_input(&self, library: &Library, input: &str, points: &[Point], area: Option<BoxPrompt>) -> Result<Selection, VisionError> {
        self.select_image(library, SourceRef::Input(input), points, area)
    }

    fn select_image(&self, library: &Library, origin: SourceRef, points: &[Point], area: Option<BoxPrompt>) -> Result<Selection, VisionError> {
        if points.len() > MAX_POINTS || area.is_none() && !points.iter().any(|point| point.label == PointLabel::Positive) {
            return Err(VisionError::invalid("points / box"));
        }
        let backend = self.backend(self.status.capabilities.points)?;
        let source = origin.read(library)?;
        validate_geometry(source.size(), points, area)?;
        let embedding = self.encode(backend, &source)?;
        store_masks(library, source.size(), backend.select(&embedding, points, area)?, false)
    }

    pub(crate) fn text(&self, library: &Library, id: &str, text: &str) -> Result<Selection, VisionError> {
        self.text_image(library, SourceRef::Work(id), text)
    }

    pub(crate) fn text_input(&self, library: &Library, input: &str, text: &str) -> Result<Selection, VisionError> {
        self.text_image(library, SourceRef::Input(input), text)
    }

    fn text_image(&self, library: &Library, origin: SourceRef, text: &str) -> Result<Selection, VisionError> {
        let text = validate_text(text)?;
        let backend = self.text_backend()?;
        let source = origin.read(library)?;
        let embedding = self.encode(backend, &source)?;
        store_masks(library, source.size(), backend.text(&embedding, text)?, false)
    }

    pub(crate) fn background(&self, library: &Library, id: &str, mode: BackgroundMode, text: Option<&str>) -> Result<Selection, VisionError> {
        if mode == BackgroundMode::Text {
            return self.text(library, id, text.ok_or_else(|| VisionError::invalid("text"))?);
        }
        if text.is_some() {
            return Err(VisionError::invalid("mode / text"));
        }
        let backend = self.backend(self.status.capabilities.background)?;
        let source = Source::read(library, id)?;
        let foreground = backend.foreground(&source.pixels, mode)?;
        store_masks(library, source.size(), vec![foreground], true)
    }

    pub(crate) fn cutout(&self, library: &Library, id: &str, text: &str) -> Result<Work, VisionError> {
        let text = validate_text(text)?;
        let backend = self.text_backend()?;
        let original = library.get(id)?.work;
        let mut rgba = read_image(library, id)?.into_rgba8();
        let source = Source::from_rgba(&rgba);
        let size = source.size();
        let embedding = self.encode(backend, &source)?;
        let scores = backend.text(&embedding, text)?;
        if scores.len() > MAX_MASKS {
            return Err(VisionError::failed("mask count"));
        }

        let mut keep = vec![false; rgba.len() / 4];
        for MaskScores(mut grid) in scores {
            for (keep, covered) in keep.iter_mut().zip(registered_mask(&mut grid, size)?) {
                *keep |= covered;
            }
        }
        let mut visible = false;
        for (pixel, keep) in rgba.pixels_mut().zip(keep) {
            if keep {
                visible |= pixel[3] != 0;
            } else {
                pixel[3] = 0;
            }
        }
        if !visible {
            return Err(VisionError::invalid("selection has no visible pixels"));
        }

        library.add(NewWork {
            image: Pixels { width: size.0, height: size.1, channels: 4, data: rgba.into_raw() },
            shared_text: text.into(),
            recipe: json!({ "source_work": id, "mode": "text", "text": text, "create_work": true }),
            prompt: text.into(),
            operation: "vision_background".into(),
            origin: Origin {
                engine: "vision".into(),
                engine_version: backend.identity().into(),
                model: String::new(),
                family: "vision".into(),
                place: "local".into(),
                seed: 0,
                settings: Default::default(),
            },
            timings: Default::default(),
            parent: Some(Parent { work: original.id, relation: "edit".into() }),
            task: None,
            project: original.project,
            purpose: None,
        }).map_err(|_| VisionError::failed("cutout work storage"))
    }

    pub(crate) fn depth(&self, library: &Library, id: &str, project_dir: &Path) -> Result<Depth, VisionError> {
        let backend = self.backend(self.status.capabilities.depth)?;
        let source = Source::read(library, id)?;
        let size = source.size();
        let key = cache::key(source.hash, backend.identity());
        let (bytes, cached) = self.depth_cache.get(project_dir, key, size, || {
            depth_png(backend.depth(&source.pixels)?, size)
        })?;
        let input = library.add_input(&bytes).map_err(|_| VisionError::failed("depth input storage"))?;
        Ok(Depth { input_id: input.id, width: size.0, height: size.1, cached })
    }

    fn encode(&self, backend: &dyn VisionBackend, source: &Source) -> Result<Arc<Embedding>, VisionError> {
        self.encodings.get(cache::key(source.hash, backend.identity()), || {
            let embedding = backend.encode(&source.pixels)?;
            if embedding.source_size != source.size() {
                return Err(VisionError::failed("encoding source geometry"));
            }
            validate_embedding(embedding.width, embedding.height, &embedding.values)?;
            Ok(embedding)
        })
    }
}

enum SourceRef<'a> {
    Work(&'a str),
    Input(&'a str),
}

impl SourceRef<'_> {
    fn read(&self, library: &Library) -> Result<Source, VisionError> {
        match self {
            Self::Work(id) => Source::read(library, id),
            Self::Input(id) => Source::read_input(library, id),
        }
    }
}

struct Source {
    pixels: Pixels,
    hash: blake3::Hash,
}

impl Source {
    fn read(library: &Library, id: &str) -> Result<Self, VisionError> {
        Ok(Self::from_image(read_image(library, id)?))
    }

    fn read_input(library: &Library, id: &str) -> Result<Self, VisionError> {
        let path = library.input(id)?;
        Ok(Self::from_image(decode_picture(&path)?))
    }

    fn from_image(image: DynamicImage) -> Self {
        if image.color().has_alpha() {
            Self::from_rgba(&image.into_rgba8())
        } else {
            let rgb = image.into_rgb8();
            Self::from_rgb_data(rgb.width(), rgb.height(), rgb.into_raw())
        }
    }

    fn from_rgba(rgba: &RgbaImage) -> Self {
        let mut rgb = Vec::with_capacity(rgba.len() / 4 * 3);
        for pixel in rgba.pixels() {
            let [red, green, blue, alpha] = pixel.0;
            let alpha = u16::from(alpha);
            rgb.extend([red, green, blue].map(|channel| ((u16::from(channel) * alpha + 127) / 255) as u8));
        }
        Self::from_rgb_data(rgba.width(), rgba.height(), rgb)
    }

    fn from_rgb_data(width: u32, height: u32, data: Vec<u8>) -> Self {
        let hash = blake3::Hasher::new()
            .update(&width.to_le_bytes()).update(&height.to_le_bytes()).update(&data).finalize();
        Self { pixels: Pixels { width, height, channels: 3, data }, hash }
    }

    fn size(&self) -> (u32, u32) {
        (self.pixels.width, self.pixels.height)
    }
}

fn read_image(library: &Library, id: &str) -> Result<DynamicImage, VisionError> {
    let path = library.image(id)?;
    decode_picture(&path)
}

fn decode_picture(path: &Path) -> Result<DynamicImage, VisionError> {
    if matches!(path.extension().and_then(|s| s.to_str()), Some("jph" | "jxl")) {
        let (width, height) = crate::library::dimensions(path).map_err(|_| VisionError::failed("source_work"))?;
        if pixel_count(width, height).is_none() {
            return Err(VisionError::invalid("source_work (4096 × 4096 max)"));
        }
        return crate::library::open_picture(path).map_err(|_| VisionError::failed("source_work"));
    }
    let reader = ImageReader::open(path).map_err(|_| VisionError::failed("source_work"))?;
    let decoder = reader.into_decoder().map_err(|_| VisionError::failed("source_work"))?;
    let (width, height) = decoder.dimensions();
    if pixel_count(width, height).is_none() {
        return Err(VisionError::invalid("source_work (4096 × 4096 max)"));
    }
    DynamicImage::from_decoder(decoder).map_err(|_| VisionError::failed("source_work"))
}

pub(super) fn validate_geometry((width, height): (u32, u32), points: &[Point], area: Option<BoxPrompt>) -> Result<(), VisionError> {
    if points.iter().any(|point| point.x >= width || point.y >= height) {
        return Err(VisionError::invalid("points"));
    }
    if let Some(area) = area {
        if area.x >= width || area.y >= height || area.width == 0 || area.height == 0
            || area.width > width - area.x || area.height > height - area.y
        {
            return Err(VisionError::invalid("box"));
        }
    }
    Ok(())
}

fn validate_text(text: &str) -> Result<&str, VisionError> {
    if text.len() > MAX_TEXT_BYTES {
        return Err(VisionError::invalid(t!("vision-text-too-long", limit = MAX_TEXT_BYTES.to_string())));
    }
    let text = text.trim();
    if text.is_empty() {
        return Err(VisionError::invalid(t!("vision-text-blank")));
    }
    if text.contains('\0') {
        return Err(VisionError::invalid(t!("vision-text-nul")));
    }
    Ok(text)
}

fn validate_embedding(width: u32, height: u32, values: &[f32]) -> Result<(), VisionError> {
    let expected = usize::try_from(width).ok().and_then(|width| usize::try_from(height).ok().and_then(|height| width.checked_mul(height)));
    if width == 0 || height == 0 || expected != Some(values.len()) || values.iter().any(|value| !value.is_finite()) {
        return Err(VisionError::failed("output grid"));
    }
    Ok(())
}

fn validate_grid(width: u32, height: u32, values: &[f32]) -> Result<(), VisionError> {
    if pixel_count(width, height) != Some(values.len()) || values.iter().any(|value| !value.is_finite()) {
        return Err(VisionError::failed("output grid"));
    }
    Ok(())
}

pub(super) fn store_masks(library: &Library, size: (u32, u32), scores: Vec<MaskScores>, invert: bool) -> Result<Selection, VisionError> {
    if scores.len() > MAX_MASKS {
        return Err(VisionError::failed("mask count"));
    }
    let mut rendered = Vec::with_capacity(scores.len());
    let mut union: Option<Vec<u8>> = None;
    for MaskScores(mut grid) in scores {
        let mut mask = Vec::with_capacity(size.0 as usize * size.1 as usize);
        let mut left = size.0;
        let mut top = size.1;
        let mut right = 0;
        let mut bottom = 0;
        for (index, covered) in registered_mask(&mut grid, size)?.enumerate() {
            if covered == invert {
                mask.push(0);
                continue;
            }
            mask.push(255);
            let x = index as u32 % size.0;
            let y = index as u32 / size.0;
            left = left.min(x);
            top = top.min(y);
            right = right.max(x + 1);
            bottom = bottom.max(y + 1);
        }
        if right == 0 {
            continue;
        }
        let bounds = BoxPrompt { x: left, y: top, width: right - left, height: bottom - top };
        rendered.push((png(&mask, size, png::BitDepth::Eight)?, bounds));
        if let Some(union) = &mut union {
            for (pixel, instance) in union.iter_mut().zip(mask) {
                *pixel |= instance;
            }
        } else {
            union = Some(mask);
        }
    }
    let union = union.map(|mask| png(&mask, size, png::BitDepth::Eight)).transpose()?;
    let store = |bytes: &[u8]| {
        library.add_input(bytes).map(|input| input.id).map_err(|_| VisionError::failed("mask input storage"))
    };
    let masks = rendered.into_iter().map(|(bytes, bounds)| {
        Ok(Instance { input_id: store(&bytes)?, bounds })
    }).collect::<Result<_, VisionError>>()?;
    let union_input_id = union.as_deref().map(store).transpose()?;
    Ok(Selection { width: size.0, height: size.1, masks, union_input_id })
}

fn registered_mask(grid: &mut Grid, size: (u32, u32)) -> Result<impl Iterator<Item = bool> + '_, VisionError> {
    validate_grid(grid.width, grid.height, &grid.values)?;
    // Accept at most two f32 epsilons of rounding noise from a normalized adapter.
    const NOISE: f32 = 2.0 * f32::EPSILON;
    if grid.values.iter().any(|value| !(-NOISE..=1.0 + NOISE).contains(value)) {
        return Err(VisionError::failed("mask scores"));
    }
    for value in &mut grid.values {
        *value = value.clamp(0.0, 1.0);
    }
    Ok(registered(grid, size).map(|value| value >= 0.5))
}

pub(super) fn depth_png(depth: DepthScores, size: (u32, u32)) -> Result<Vec<u8>, VisionError> {
    let DepthScores { mut grid, near_is_high } = depth;
    validate_grid(grid.width, grid.height, &grid.values)?;
    let (low, high) = grid.values.iter().fold((f32::INFINITY, f32::NEG_INFINITY), |(low, high), &value| {
        (low.min(value), high.max(value))
    });
    if low == high {
        return Err(VisionError::failed("constant depth"));
    }
    let span = f64::from(high) - f64::from(low);
    for value in &mut grid.values {
        let distance = if near_is_high { f64::from(*value) - f64::from(low) } else { f64::from(high) - f64::from(*value) };
        *value = (distance / span) as f32;
    }
    let bytes = registered(&grid, size).flat_map(|value| ((value * f64::from(u16::MAX)).round() as u16).to_be_bytes()).collect::<Vec<_>>();
    png(&bytes, size, png::BitDepth::Sixteen)
}

fn registered(grid: &Grid, (width, height): (u32, u32)) -> impl Iterator<Item = f64> + '_ {
    (0..height).flat_map(move |y| {
        let (top, bottom, vertical) = sample_axis(y, height, grid.height);
        (0..width).map(move |x| {
            let (left, right, horizontal) = sample_axis(x, width, grid.width);
            let at = |x, y| f64::from(grid.values[(y * grid.width + x) as usize]);
            let mix = |a, b, fraction| a + (b - a) * fraction;
            mix(mix(at(left, top), at(right, top), horizontal), mix(at(left, bottom), at(right, bottom), horizontal), vertical)
        })
    })
}

fn sample_axis(position: u32, size: u32, grid: u32) -> (u32, u32, f64) {
    if size == grid {
        return (position, position, 0.0);
    }
    // Align pixel centers and extend the edge sample beyond the first and last centers.
    let sample = ((f64::from(position) + 0.5) * f64::from(grid) / f64::from(size) - 0.5).clamp(0.0, f64::from(grid - 1));
    let start = sample.floor() as u32;
    (start, (start + 1).min(grid - 1), sample - f64::from(start))
}

fn png(bytes: &[u8], (width, height): (u32, u32), depth: png::BitDepth) -> Result<Vec<u8>, VisionError> {
    let mut output = Vec::new();
    let mut encoder = png::Encoder::new(&mut output, width, height);
    encoder.set_color(png::ColorType::Grayscale);
    encoder.set_depth(depth);
    let mut writer = encoder.write_header().map_err(|_| VisionError::failed("PNG header"))?;
    writer.write_image_data(bytes).map_err(|_| VisionError::failed("PNG data"))?;
    writer.finish().map_err(|_| VisionError::failed("PNG finish"))?;
    Ok(output)
}
