use std::{path::Path, sync::Arc};

use image::{DynamicImage, ImageDecoder, ImageReader};
use serde::Serialize;

use super::*;
use crate::library::Library;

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
        if points.len() > MAX_POINTS || area.is_none() && !points.iter().any(|point| point.label == PointLabel::Positive) {
            return Err(VisionError::invalid("points / box"));
        }
        let backend = self.backend(self.status.capabilities.points)?;
        let source = Source::read(library, id)?;
        validate_geometry(source.size(), points, area)?;
        let embedding = self.encode(backend, &source)?;
        store_masks(library, source.size(), backend.select(&embedding, points, area)?, false)
    }

    pub(crate) fn text(&self, library: &Library, id: &str, text: &str) -> Result<Selection, VisionError> {
        let text = validate_text(text)?;
        let backend = self.backend(self.status.capabilities.text)?;
        let source = Source::read(library, id)?;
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
            validate_grid(embedding.width, embedding.height, &embedding.values)?;
            Ok(embedding)
        })
    }
}

struct Source {
    pixels: Pixels,
    hash: blake3::Hash,
}

impl Source {
    fn read(library: &Library, id: &str) -> Result<Self, VisionError> {
        let path = library.image(id)?;
        let reader = ImageReader::open(path).map_err(|_| VisionError::failed("source_work"))?;
        let decoder = reader.into_decoder().map_err(|_| VisionError::failed("source_work"))?;
        let (width, height) = decoder.dimensions();
        if pixel_count(width, height).is_none() {
            return Err(VisionError::invalid("source_work (4096 × 4096 max)"));
        }
        let image = DynamicImage::from_decoder(decoder).map_err(|_| VisionError::failed("source_work"))?;
        let data = if image.color().has_alpha() {
            let rgba = image.into_rgba8();
            let mut rgb = Vec::with_capacity(rgba.len() / 4 * 3);
            for pixel in rgba.pixels() {
                let [red, green, blue, alpha] = pixel.0;
                let alpha = u16::from(alpha);
                rgb.extend([red, green, blue].map(|channel| ((u16::from(channel) * alpha + 127) / 255) as u8));
            }
            rgb
        } else {
            image.into_rgb8().into_raw()
        };
        let hash = blake3::Hasher::new()
            .update(&width.to_le_bytes()).update(&height.to_le_bytes()).update(&data).finalize();
        Ok(Self { pixels: Pixels { width, height, channels: 3, data }, hash })
    }

    fn size(&self) -> (u32, u32) {
        (self.pixels.width, self.pixels.height)
    }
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
        validate_grid(grid.width, grid.height, &grid.values)?;
        // Accept at most two f32 epsilons of rounding noise from a normalized adapter.
        const NOISE: f32 = 2.0 * f32::EPSILON;
        if grid.values.iter().any(|value| !(-NOISE..=1.0 + NOISE).contains(value)) {
            return Err(VisionError::failed("mask scores"));
        }
        for value in &mut grid.values {
            *value = value.clamp(0.0, 1.0);
        }
        let mut mask = Vec::with_capacity(size.0 as usize * size.1 as usize);
        let mut left = size.0;
        let mut top = size.1;
        let mut right = 0;
        let mut bottom = 0;
        for (index, value) in registered(&grid, size).enumerate() {
            let covered = value >= 0.5;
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
