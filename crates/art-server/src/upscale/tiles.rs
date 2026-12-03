use art_engine_api::Pixels;

use super::UpscaleError;

const MAX_SIDE: f64 = 16_384.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Scale {
    Factor(f32),
    ToWidth(u32),
    ToSize(u32, u32),
}

pub(crate) fn target_size(source: (u32, u32), scale: &Scale, step: u32) -> Result<(u32, u32), UpscaleError> {
    if source.0 == 0 || source.1 == 0 || step == 0 {
        return Err(UpscaleError::new("upscale_invalid_size", "Source dimensions and rounding step must be positive"));
    }
    let (width, height) = (f64::from(source.0), f64::from(source.1));
    let (width, height) = match *scale {
        Scale::Factor(factor) if factor <= 1.0 => {
            return Err(UpscaleError::new("upscale_not_larger", format!("Scale factor {factor} must be greater than 1")));
        }
        Scale::Factor(factor) => (width * f64::from(factor), height * f64::from(factor)),
        Scale::ToWidth(target) => (f64::from(target), height * f64::from(target) / width),
        Scale::ToSize(target_width, target_height) => {
            let (target_width, target_height) = (f64::from(target_width), f64::from(target_height));
            if target_width * height <= target_height * width {
                (target_width, height * target_width / width)
            } else {
                (width * target_height / height, target_height)
            }
        }
    };
    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return Err(UpscaleError::new("upscale_invalid_size", "Target dimensions and scale must be positive and finite"));
    }
    let step = f64::from(step);
    let round = |side: f64| (side / step).round().max(1.0) * step;
    let (width, height) = (round(width), round(height));
    if width > MAX_SIDE || height > MAX_SIDE {
        return Err(UpscaleError::new("upscale_too_large", format!("Rounded target {width}x{height} exceeds {MAX_SIDE} pixels per side")));
    }
    Ok((width as u32, height as u32))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Tile {
    pub(crate) x: u32,
    pub(crate) y: u32,
    pub(crate) w: u32,
    pub(crate) h: u32,
}

pub(crate) fn plan(size: (u32, u32), tile: u32, overlap: u32) -> Vec<Tile> {
    assert!(size.0 > 0 && size.1 > 0 && tile > 0, "Picture and tile dimensions must be positive");
    let (w, h) = (size.0.min(tile), size.1.min(tile));
    let columns = starts(size.0 - w, tile, overlap);
    let rows = starts(size.1 - h, tile, overlap);
    rows.into_iter().flat_map(|y| columns.iter().map(move |&x| Tile { x, y, w, h })).collect()
}

fn starts(last: u32, tile: u32, overlap: u32) -> Vec<u32> {
    if last == 0 {
        return vec![0];
    }
    assert!(overlap < tile, "Overlap must be smaller than the tile when splitting a picture");
    let stride = tile - overlap;
    let mut starts = vec![0];
    let mut start = 0u32;
    while start < last {
        start = start.saturating_add(stride).min(last);
        starts.push(start);
    }
    starts
}

impl Tile {
    fn fits(&self, size: (u32, u32)) -> bool {
        self.w > 0 && self.h > 0 && self.w <= size.0 && self.h <= size.1 && self.x <= size.0 - self.w && self.y <= size.1 - self.h
    }
}

fn axis_weights(start: u32, length: u32, edge: u32, overlap: u32) -> Vec<f32> {
    let ramp = |distance: u32| {
        if distance >= overlap {
            return 1.0;
        }
        // Pixel-centre samples keep the mask positive even at the first pixel of a ramp.
        let angle = std::f64::consts::FRAC_PI_2 * (f64::from(distance) + 0.5) / f64::from(overlap);
        (angle.sin().powi(2)) as f32
    };
    (0..length)
        .map(|offset| {
            let leading = if start > 0 { ramp(offset) } else { 1.0 };
            let trailing = if start + length < edge { ramp(length - 1 - offset) } else { 1.0 };
            leading * trailing
        })
        .collect()
}

#[cfg(test)]
pub(crate) fn seam_weights(tile: &Tile, size: (u32, u32), overlap: u32) -> Vec<f32> {
    assert!(tile.fits(size), "Tile must be contained in the picture");
    let horizontal = axis_weights(tile.x, tile.w, size.0, overlap);
    let vertical = axis_weights(tile.y, tile.h, size.1, overlap);
    vertical.into_iter().flat_map(|y| horizontal.iter().map(move |x| x * y)).collect()
}

#[derive(Clone, Default)]
struct Blend {
    channels: [f64; 4],
    weight: f64,
    shared: bool,
}

pub(crate) fn assemble(size: (u32, u32), tiles: &[(Tile, Pixels)], overlap: u32) -> Result<Pixels, UpscaleError> {
    let Some((_, first)) = tiles.first() else {
        return Err(UpscaleError::new("upscale_invalid_tiles", "No tiles to assemble"));
    };
    let channels = first.channels;
    let output_len = byte_len(size, channels)
        .ok_or_else(|| UpscaleError::new("upscale_invalid_tiles", "Invalid output dimensions or channel count"))?;
    let mut pending = Vec::with_capacity(tiles.len());
    for (tile, pixels) in tiles {
        if !tile.fits(size)
            || (pixels.width, pixels.height, pixels.channels) != (tile.w, tile.h, channels)
            || byte_len((tile.w, tile.h), channels) != Some(pixels.data.len())
        {
            return Err(UpscaleError::new("upscale_invalid_tiles", format!("Tile {tile:?} does not match the picture or its pixel data")));
        }
        let horizontal = axis_weights(tile.x, tile.w, size.0, overlap);
        let vertical = axis_weights(tile.y, tile.h, size.1, overlap);
        pending.push((tile, pixels, horizontal, vertical));
    }
    pending.sort_by_key(|(tile, ..)| tile.y);

    let stride = channels as usize;
    let mut data = vec![0; output_len];
    let mut row = vec![Blend::default(); size.0 as usize];
    let mut active = Vec::new();
    let mut pending = pending.iter().peekable();
    // Only one picture row needs floating-point accumulators, regardless of output height.
    for (y, output) in data.chunks_exact_mut(row.len() * stride).enumerate() {
        let y = y as u32;
        row.fill(Blend::default());
        while let Some(entry) = pending.next_if(|(tile, ..)| tile.y == y) {
            active.push(entry);
        }
        active.retain(|(tile, ..)| y < tile.y + tile.h);
        for (tile, pixels, horizontal, vertical) in &active {
            let local_y = (y - tile.y) as usize;
            let start = tile.x as usize;
            let tile_stride = tile.w as usize * stride;
            let source = &pixels.data[local_y * tile_stride..(local_y + 1) * tile_stride];
            for (x, source) in source.chunks_exact(stride).enumerate() {
                let blend = &mut row[start + x];
                let weight = f64::from(horizontal[x] * vertical[local_y]);
                blend.shared = blend.weight > 0.0;
                if !blend.shared {
                    let index = (start + x) * stride;
                    output[index..index + stride].copy_from_slice(source);
                }
                for (sum, &sample) in blend.channels.iter_mut().zip(source) {
                    *sum += f64::from(sample) * weight;
                }
                blend.weight += weight;
            }
        }
        for (x, (output, blend)) in output.chunks_exact_mut(stride).zip(&row).enumerate() {
            if blend.weight == 0.0 {
                return Err(UpscaleError::new("upscale_invalid_tiles", format!("No tile covers pixel ({x}, {y})")));
            }
            if blend.shared {
                for (byte, sum) in output.iter_mut().zip(blend.channels) {
                    *byte = (sum / blend.weight).round() as u8;
                }
            }
        }
    }
    Ok(Pixels { width: size.0, height: size.1, channels, data })
}

fn byte_len(size: (u32, u32), channels: u8) -> Option<usize> {
    if size.0 == 0 || size.1 == 0 || !matches!(channels, 1 | 3 | 4) {
        return None;
    }
    (size.0 as usize)
        .checked_mul(size.1 as usize)?
        .checked_mul(channels as usize)
        .filter(|&length| length <= isize::MAX as usize)
}
