use art_engine_api::Pixels;
use image::{imageops, ImageBuffer, Rgba, RgbaImage};

use super::{pixel_count, require_rgba, require_size, RegionError};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Context {
    Auto,
    SelectionBounds(u32),
    Whole,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Cut {
    pub(crate) rect: (u32, u32, u32, u32),
    pub(crate) target: (u32, u32),
}

#[cfg(test)]
pub(crate) fn plan_cut(
    canvas: (u32, u32),
    area: &super::Mask,
    context: Context,
    target_long_side: u32,
    step: u32,
) -> Result<Cut, RegionError> {
    require_size(area.size(), canvas)?;
    let bounds = area.bounds().ok_or_else(RegionError::empty_selection)?;
    plan_cut_bounds(canvas, bounds, context, target_long_side, step)
}

pub(super) fn plan_cut_bounds(
    canvas: (u32, u32),
    (x, y, width, height): (u32, u32, u32, u32),
    context: Context,
    target_long_side: u32,
    step: u32,
) -> Result<Cut, RegionError> {
    let rect = match context {
        Context::Auto => {
            let bbox_margin = ((u64::from(width) + u64::from(height)) / 4) as u32;
            let margin = (canvas.0.max(canvas.1) / 16).max(bbox_margin);
            let (left, right) = context_span(x, width, margin, canvas.0);
            let (top, bottom) = context_span(y, height, margin, canvas.1);
            (left, top, right - left, bottom - top)
        }
        Context::SelectionBounds(padding) => {
            // Clip each side independently. Unlike Auto, do not reallocate
            // missing context to the opposite edge or enforce a minimum crop.
            let left = x.saturating_sub(padding);
            let top = y.saturating_sub(padding);
            let right = (x + width).saturating_add(padding).min(canvas.0);
            let bottom = (y + height).saturating_add(padding).min(canvas.1);
            (left, top, right - left, bottom - top)
        }
        Context::Whole => (0, 0, canvas.0, canvas.1),
    };

    if step == 0 || target_long_side < step {
        return Err(RegionError::too_small(format!("Target side {target_long_side} cannot fit a nonzero step of {step}")));
    }
    let step = u64::from(step);
    let long_steps = (u64::from(target_long_side) + step / 2) / step;
    let long_side = u64::from(rect.2.max(rect.3));
    let short_side = u64::from(rect.2.min(rect.3));
    let short_steps = ((short_side * long_steps + long_side / 2) / long_side).max(1);
    let target_long = u32::try_from(long_steps * step).map_err(|_| {
        RegionError::size_mismatch("Rounded native size exceeds the pixel dimension range".into())
    })?;
    let target_short = (short_steps * step) as u32;
    let target = if rect.2 >= rect.3 { (target_long, target_short) } else { (target_short, target_long) };
    require_raster_size(target)?;
    Ok(Cut { rect, target })
}

fn context_span(start: u32, len: u32, margin: u32, canvas: u32) -> (u32, u32) {
    let left = start.saturating_sub(margin);
    let right = (start + len).saturating_add(margin).min(canvas);
    let minimum = 512.min(canvas);
    let extra = minimum.saturating_sub(right - left);
    let left = left.saturating_sub(extra / 2).min(canvas - minimum);
    (left, right.max(left + minimum))
}

pub(crate) fn crop(pixels: &Pixels, cut: &Cut) -> Result<Pixels, RegionError> {
    require_rgba(pixels)?;
    let (x, y, width, height) = cut.rect;
    require_raster_size((width, height))?;
    require_raster_size(cut.target)?;
    if x.checked_add(width).is_none_or(|right| right > pixels.width)
        || y.checked_add(height).is_none_or(|bottom| bottom > pixels.height)
    {
        return Err(RegionError::size_mismatch(format!(
            "Cut {x},{y} {width}x{height} does not fit a {}x{} source", pixels.width, pixels.height
        )));
    }

    let image = ImageBuffer::<Rgba<u8>, _>::from_raw(pixels.width, pixels.height, pixels.data.as_slice())
        .expect("validated RGBA buffer");
    let fragment = imageops::crop_imm(&image, x, y, width, height);
    Ok(resized_pixels(&*fragment, cut.target))
}

pub(crate) fn uncrop(generated: &Pixels, cut: &Cut) -> Result<Pixels, RegionError> {
    require_rgba(generated)?;
    require_size((generated.width, generated.height), cut.target)?;
    let (_, _, width, height) = cut.rect;
    require_raster_size((width, height))?;
    let image = ImageBuffer::<Rgba<u8>, _>::from_raw(generated.width, generated.height, generated.data.as_slice())
        .expect("validated RGBA buffer");
    Ok(resized_pixels(&image, (width, height)))
}

fn require_raster_size(size: (u32, u32)) -> Result<(), RegionError> {
    if size.0 == 0 || size.1 == 0 {
        return Err(RegionError::too_small("A cut must have nonzero width and height"));
    }
    let bytes = pixel_count(size).and_then(|count| count.checked_mul(4));
    if bytes.is_none_or(|bytes| bytes > isize::MAX as usize) {
        return Err(RegionError::size_mismatch(format!("{}x{} does not fit an RGBA buffer", size.0, size.1)));
    }
    Ok(())
}

fn resized_pixels(image: &impl image::GenericImageView<Pixel = Rgba<u8>>, (width, height): (u32, u32)) -> Pixels {
    let resized: RgbaImage = imageops::resize(image, width, height, imageops::FilterType::Lanczos3);
    Pixels { width, height, channels: 4, data: resized.into_raw() }
}
