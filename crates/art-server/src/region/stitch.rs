use art_engine_api::Pixels;

use super::{require_rgba, require_size, Mask, RegionError, Weights};

pub(crate) fn match_colour(
    source: &Pixels,
    patch: &Pixels,
    area: &Mask,
    selection: &Mask,
) -> Result<Pixels, RegionError> {
    require_rgba(source)?;
    require_rgba(patch)?;
    require_size((source.width, source.height), area.size())?;
    require_size((patch.width, patch.height), area.size())?;
    require_size(selection.size(), area.size())?;
    if selection.bounds().is_none() {
        return Err(RegionError::empty_selection());
    }

    let mut source_stats = ColourStats::default();
    let mut patch_stats = ColourStats::default();
    for (index, (&covered, &selected)) in area.data().iter().zip(selection.data()).enumerate() {
        if covered == 0 && selected != 0 {
            return Err(RegionError::size_mismatch("The redraw area does not contain the selection".into()));
        }
        if covered != 0 && selected == 0 {
            let at = index * 4;
            source_stats.add(to_oklab(&source.data[at..at + 3]));
            patch_stats.add(to_oklab(&patch.data[at..at + 3]));
        }
    }
    if source_stats.count == 0 {
        return Err(RegionError::too_small("Colour matching requires a ring between the selection and the redraw border"));
    }

    let scales: [f64; 3] = std::array::from_fn(|channel| {
        let patch_variance = patch_stats.squared_deviations[channel];
        if patch_variance > 0.0 {
            // The ring supplies the same number of samples to both distributions.
            (source_stats.squared_deviations[channel] / patch_variance).sqrt()
        } else {
            // A constant ring constrains only the mean, not contrast away from the ring.
            1.0
        }
    });
    let mut matched = patch.clone();
    let (pixels, _) = matched.data.as_chunks_mut::<4>();
    for (pixel, &covered) in pixels.iter_mut().zip(area.data()) {
        if covered != 0 {
            let lab = to_oklab(pixel);
            let adjusted = std::array::from_fn(|channel| {
                source_stats.mean[channel] + (lab[channel] - patch_stats.mean[channel]) * scales[channel]
            });
            pixel[..3].copy_from_slice(&from_oklab(adjusted));
        }
    }
    Ok(matched)
}

pub(crate) fn stitch(source: &Pixels, patch_full_size: &Pixels, weights: &Weights) -> Result<Pixels, RegionError> {
    require_rgba(source)?;
    require_rgba(patch_full_size)?;
    require_size((source.width, source.height), weights.size)?;
    require_size((patch_full_size.width, patch_full_size.height), weights.size)?;

    let mut result = source.clone();
    let (result_pixels, _) = result.data.as_chunks_mut::<4>();
    let (patch_pixels, _) = patch_full_size.data.as_chunks::<4>();
    for ((pixel, patch), &weight) in result_pixels.iter_mut().zip(patch_pixels).zip(&weights.data) {
        if weight != 0.0 {
            for (original, &replacement) in pixel.iter_mut().zip(patch) {
                *original = (f32::from(*original) * (1.0 - weight) + f32::from(replacement) * weight).round() as u8;
            }
        }
    }
    Ok(result)
}

#[derive(Default)]
struct ColourStats {
    count: usize,
    mean: [f64; 3],
    squared_deviations: [f64; 3],
}

impl ColourStats {
    fn add(&mut self, value: [f64; 3]) {
        self.count += 1;
        for ((mean, deviations), value) in self.mean.iter_mut().zip(&mut self.squared_deviations).zip(value) {
            let delta = value - *mean;
            *mean += delta / self.count as f64;
            *deviations += delta * (value - *mean);
        }
    }
}

fn to_oklab(pixel: &[u8]) -> [f64; 3] {
    let [r, g, b] = std::array::from_fn(|channel| {
        let srgb = f64::from(pixel[channel]) / 255.0;
        if srgb <= 0.04045 { srgb / 12.92 } else { ((srgb + 0.055) / 1.055).powf(2.4) }
    });
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ]
}

fn from_oklab([lightness, a, b]: [f64; 3]) -> [u8; 3] {
    let l = (lightness + 0.3963377774 * a + 0.2158037573 * b).powi(3);
    let m = (lightness - 0.1055613458 * a - 0.0638541728 * b).powi(3);
    let s = (lightness - 0.0894841775 * a - 1.2914855480 * b).powi(3);
    [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ]
    .map(|linear| {
        let linear = linear.clamp(0.0, 1.0);
        let srgb = if linear <= 0.0031308 { 12.92 * linear } else { 1.055 * linear.powf(1.0 / 2.4) - 0.055 };
        (255.0 * srgb).round() as u8
    })
}
