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
    // A candidate is not a library work. Never persist its embedding or intermediate masks.
    pub(crate) fn point_mask(&self, pixels: &Pixels, (x, y): (u32, u32)) -> Result<Vec<u8>, VisionError> {
        let _permit = self.admission.try_acquire().map_err(|_| VisionError::busy())?;
        let backend = self.backend(self.supports_points())?;
        let points = [Point { x, y, label: PointLabel::Positive }];
        let size = (pixels.width, pixels.height);
        validate_geometry(size, &points, None)?;
        if pixels.channels != 4 || pixel_count(size.0, size.1).and_then(|n| n.checked_mul(4)) != Some(pixels.data.len()) {
            return Err(VisionError::invalid("expected RGBA candidate"));
        }
        let source = Source::from_rgba_bytes(size, &pixels.data);
        let embedding = self.encode(backend, &source)?;
        let scores = backend.select(&embedding, &points, None)?;
        if scores.len() > MAX_MASKS {
            return Err(VisionError::failed("mask count"));
        }
        let mut mask = vec![0; size.0 as usize * size.1 as usize];
        for MaskScores(mut grid) in scores {
            for (pixel, covered) in mask.iter_mut().zip(registered_mask(&mut grid, size)?) {
                if covered {
                    *pixel = 255;
                }
            }
        }
        Ok(mask)
    }

    pub(crate) fn select(&self, library: &Library, id: &str, points: &[Point], area: Option<BoxPrompt>) -> Result<Selection, VisionError> {
        self.select_image(library, SourceRef::Work(id), points, area)
    }

    pub(crate) fn select_input(&self, library: &Library, input: &str, points: &[Point], area: Option<BoxPrompt>) -> Result<Selection, VisionError> {
        self.select_image(library, SourceRef::Input(input), points, area)
    }

    fn select_image(&self, library: &Library, origin: SourceRef, points: &[Point], area: Option<BoxPrompt>) -> Result<Selection, VisionError> {
        let (size, masks) = self.point_scores(library, origin, points, area)?;
        store_masks(library, size, masks, false)
    }

    pub(crate) fn preview(
        &self, library: &Library, work: &str, input: Option<&str>, points: &[Point], area: Option<BoxPrompt>,
    ) -> Result<Option<Vec<u8>>, VisionError> {
        let origin = input.map_or(SourceRef::Work(work), SourceRef::Input);
        let (size, masks) = self.point_scores(library, origin, points, area)?;
        let rendered = render_masks(size, masks, false, false)?;
        Ok(rendered.union)
    }

    fn point_scores(
        &self, library: &Library, origin: SourceRef, points: &[Point], area: Option<BoxPrompt>,
    ) -> Result<((u32, u32), Vec<MaskScores>), VisionError> {
        if points.len() > MAX_POINTS || area.is_none() && !points.iter().any(|point| point.label == PointLabel::Positive) {
            return Err(VisionError::invalid("points / box"));
        }
        let backend = self.backend(self.status.capabilities.points)?;
        let embedding = self.file_encoding(backend, library, origin, |size| validate_geometry(size, points, area))?;
        Ok((embedding.source_size, backend.select(&embedding, points, area)?))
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
        let embedding = self.file_encoding(backend, library, origin, |_| Ok(()))?;
        store_masks(library, embedding.source_size, backend.text(&embedding, text)?, false)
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

    fn file_encoding(
        &self, backend: &dyn VisionBackend, library: &Library, origin: SourceRef,
        validate: impl FnOnce((u32, u32)) -> Result<(), VisionError>,
    ) -> Result<Arc<Embedding>, VisionError> {
        // Resolve through the library on every request so a cached mask never revives a deleted work.
        let path = match origin {
            SourceRef::Work(id) => library.image(id)?,
            SourceRef::Input(id) => library.input(id)?,
        };
        let file = || -> Result<blake3::Hash, VisionError> {
            let mut digest = blake3::Hasher::new();
            digest.update(path.as_os_str().as_encoded_bytes());
            digest.update(&[0]);
            let input = std::fs::File::open(&path).map_err(|_| VisionError::failed("vision source"))?;
            digest.update_reader(input).map_err(|_| VisionError::failed("vision source"))?;
            Ok(cache::key(digest.finalize(), backend.identity()))
        };
        let fingerprint = file()?;
        if let Some(embedding) = self.encodings.by_file(fingerprint)? {
            validate(embedding.source_size)?;
            return Ok(embedding);
        }
        let source = Source::from_image(decode_picture(&path)?);
        validate(source.size())?;
        if file()? != fingerprint {
            return Err(VisionError::failed("vision source changed"));
        }
        let embedding = self.encode(backend, &source)?;
        self.encodings.remember_file(fingerprint, cache::key(source.hash, backend.identity()))?;
        Ok(embedding)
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

struct Source {
    pixels: Pixels,
    hash: blake3::Hash,
}

impl Source {
    fn read(library: &Library, id: &str) -> Result<Self, VisionError> {
        Ok(Self::from_image(read_image(library, id)?))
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
        Self::from_rgba_bytes(rgba.dimensions(), rgba.as_raw())
    }

    fn from_rgba_bytes(size: (u32, u32), rgba: &[u8]) -> Self {
        let mut rgb = Vec::with_capacity(rgba.len() / 4 * 3);
        for pixel in rgba.chunks_exact(4) {
            let [red, green, blue] = [pixel[0], pixel[1], pixel[2]];
            let alpha = u16::from(pixel[3]);
            rgb.extend([red, green, blue].map(|channel| ((u16::from(channel) * alpha + 127) / 255) as u8));
        }
        Self::from_rgb_data(size.0, size.1, rgb)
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
    let RenderedMasks { rendered, union } = render_masks(size, scores, invert, true)?;
    let store = |bytes: &[u8]| {
        library.add_input(bytes).map(|input| input.id).map_err(|_| VisionError::failed("mask input storage"))
    };
    let masks: Vec<Instance> = rendered.into_iter().map(|(bytes, bounds)| {
        Ok(Instance { input_id: store(&bytes)?, bounds })
    }).collect::<Result<_, VisionError>>()?;
    let union_input_id = match masks.as_slice() {
        [only] => Some(only.input_id.clone()),
        _ => union.as_deref().map(store).transpose()?,
    };
    Ok(Selection { width: size.0, height: size.1, masks, union_input_id })
}

struct RenderedMasks {
    rendered: Vec<(Vec<u8>, BoxPrompt)>,
    union: Option<Vec<u8>>,
}

fn render_masks(size: (u32, u32), scores: Vec<MaskScores>, invert: bool, instances: bool) -> Result<RenderedMasks, VisionError> {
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
        if instances {
            rendered.push((png(&mask, size, png::BitDepth::Eight)?, bounds));
        }
        if let Some(union) = &mut union {
            for (pixel, instance) in union.iter_mut().zip(mask) {
                *pixel |= instance;
            }
        } else {
            union = Some(mask);
        }
    }
    let union = if rendered.len() == 1 {
        None
    } else {
        union.map(|mask| png(&mask, size, png::BitDepth::Eight)).transpose()?
    };
    Ok(RenderedMasks { rendered, union })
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
