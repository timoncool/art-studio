use super::{pixel_count, RegionError};

/// Geometry treats nonzero coverage as selected; overlap checks use the original coverage.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Mask {
    width: u32,
    height: u32,
    data: Vec<u8>,
}

impl Mask {
    pub(crate) fn new(width: u32, height: u32, data: Vec<u8>) -> Result<Self, RegionError> {
        if pixel_count((width, height)) != Some(data.len()) {
            return Err(RegionError::size_mismatch(format!("{width}x{height} mask does not match {} bytes", data.len())));
        }
        Ok(Self { width, height, data })
    }

    pub(crate) fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    pub(crate) fn data(&self) -> &[u8] {
        &self.data
    }

    pub(super) fn bounds(&self) -> Option<(u32, u32, u32, u32)> {
        let width = self.width as usize;
        let (mut left, mut top) = (self.width, self.height);
        let (mut right, mut bottom) = (0, 0);
        for (index, value) in self.data.iter().enumerate() {
            if *value != 0 {
                let x = (index % width) as u32;
                let y = (index / width) as u32;
                left = left.min(x);
                top = top.min(y);
                right = right.max(x + 1);
                bottom = bottom.max(y + 1);
            }
        }
        (right > 0).then(|| (left, top, right - left, bottom - top))
    }
}

pub(crate) struct AreaSettings {
    pub(crate) expansion: u32,
    pub(crate) blend: u32,
    pub(crate) softness: u32,
}

impl Default for AreaSettings {
    fn default() -> Self {
        Self { expansion: 4, blend: 25, softness: 0 }
    }
}

pub(crate) struct Weights {
    pub(super) size: (u32, u32),
    pub(super) data: Vec<f32>,
}

pub(crate) fn extent(settings: &AreaSettings) -> u32 {
    let blur_reach = settings.softness.saturating_mul(3).saturating_add(8);
    settings.expansion.saturating_add(settings.blend.max(blur_reach))
}

pub(crate) fn grow(mask: &Mask, px: u32) -> Mask {
    let data = dilated_data(mask, px, |_| 255);
    Mask { width: mask.width, height: mask.height, data }
}

pub(super) fn dilated_data(mask: &Mask, px: u32, coverage: impl Fn(usize) -> u8) -> Vec<u8> {
    let width = mask.width as usize;
    let limit = u64::from(px).pow(2);
    nearest_pixels(mask, true)
        .into_iter()
        .enumerate()
        .map(|(index, nearest)| {
            if squared_distance(index, nearest, width) <= limit { coverage(nearest) } else { 0 }
        })
        .collect()
}

pub(crate) fn area(mask: &Mask, settings: &AreaSettings) -> Mask {
    grow(mask, extent(settings))
}

/// Selection coverage scales the inner weight after outward blending and blur:
/// 1 at full strength, otherwise min(1, d/f), where edge pixels have depth d = 0 and
/// f = max(32, round(0.10 × the longer selection side × strength)).
pub(crate) fn blend_weights(mask: &Mask, settings: &AreaSettings, strength: f32) -> Weights {
    assert!(strength > 0.0 && strength <= 1.0, "strength must be in (0, 1]");
    let (width, height) = (mask.width as usize, mask.height as usize);
    let nearest = nearest_pixels(mask, true);
    let expansion = u64::from(settings.expansion);
    let expansion_limit = expansion.pow(2);
    let area_limit = u64::from(extent(settings)).pow(2);
    let mut data: Vec<_> = nearest
        .iter()
        .enumerate()
        .map(|(index, &site)| {
            let distance = squared_distance(index, site, width);
            if distance <= expansion_limit {
                1.0
            } else if distance > area_limit || settings.blend == 0 {
                0.0
            } else {
                let ramp = (distance as f64).sqrt() - expansion as f64;
                (1.0 - ramp / f64::from(settings.blend)).max(0.0) as f32
            }
        })
        .collect();

    if settings.softness > 0 {
        gaussian_blur(&mut data, width, height, settings.softness);
    }

    if strength == 1.0 {
        for (weight, &coverage) in data.iter_mut().zip(&mask.data) {
            if coverage != 0 {
                *weight = f32::from(coverage) / 255.0;
            }
        }
    } else if let Some((_, _, selection_width, selection_height)) = mask.bounds() {
        let falloff = (0.10 * selection_width.max(selection_height) as f64 * f64::from(strength)).round().max(32.0);
        let nearest_outside = nearest_pixels(mask, false);
        for (index, (weight, &coverage)) in data.iter_mut().zip(&mask.data).enumerate() {
            if coverage != 0 {
                let (x, y) = (index % width, index / width);
                let canvas_depth = x.min(width - 1 - x).min(y.min(height - 1 - y)) as f64;
                let selection_depth = (squared_distance(index, nearest_outside[index], width) as f64).sqrt() - 1.0;
                let depth_weight = (canvas_depth.min(selection_depth) / falloff).min(1.0) as f32;
                *weight = depth_weight * (f32::from(coverage) / 255.0);
            }
        }
    }

    for (index, (weight, site)) in data.iter_mut().zip(nearest).enumerate() {
        if squared_distance(index, site, width) > area_limit {
            *weight = 0.0;
        }
    }
    Weights { size: mask.size(), data }
}

fn gaussian_blur(data: &mut [f32], width: usize, height: usize, sigma: u32) {
    let radius = (sigma.saturating_mul(3) as usize).min(width.max(height) - 1);
    let kernel: Vec<_> = (0..=2 * radius)
        .map(|i| {
            let distance = i.abs_diff(radius) as f32 / sigma as f32;
            (-0.5 * distance * distance).exp()
        })
        .collect();
    let mut horizontal = vec![0.0; data.len()];
    blur_axis(data, &mut horizontal, width, 1, &kernel);
    blur_axis(&horizontal, data, height, width, &kernel);
}

fn blur_axis(input: &[f32], output: &mut [f32], line_len: usize, stride: usize, kernel: &[f32]) {
    let radius = kernel.len() / 2;
    for (index, value) in output.iter_mut().enumerate() {
        let position = (index / stride) % line_len;
        let start = position.saturating_sub(radius);
        let end = position.saturating_add(radius).min(line_len - 1);
        let first = index - (position - start) * stride;
        let kernel_start = radius - (position - start);
        let mut weighted = 0.0;
        let mut total = 0.0;
        for (sample, &weight) in kernel[kernel_start..=kernel_start + end - start].iter().enumerate() {
            weighted += input[first + sample * stride] * weight;
            total += weight;
        }
        *value = weighted / total;
    }
}

const NO_PIXEL: usize = usize::MAX;

pub(super) fn squared_distance(index: usize, nearest: usize, width: usize) -> u64 {
    if nearest == NO_PIXEL {
        return u64::MAX;
    }
    let dx = (index % width).abs_diff(nearest % width) as u64;
    let dy = (index / width).abs_diff(nearest / width) as u64;
    dx.pow(2).saturating_add(dy.pow(2))
}

pub(super) fn nearest_pixels(mask: &Mask, inside: bool) -> Vec<usize> {
    let (width, height) = (mask.width as usize, mask.height as usize);
    let mut nearest = vec![NO_PIXEL; mask.data.len()];
    let mut costs = Vec::with_capacity(width.max(height));
    let mut envelope = Vec::with_capacity(width.max(height));
    for (row, (coverage, sites)) in mask.data.chunks_exact(width).zip(nearest.chunks_exact_mut(width)).enumerate() {
        costs.clear();
        costs.extend(coverage.iter().map(|&value| if (value != 0) == inside { 0 } else { u64::MAX }));
        transform_line(&costs, &mut envelope, |x, site| {
            if site != NO_PIXEL {
                sites[x] = row * width + site;
            }
        });
    }

    let mut column = Vec::with_capacity(height);
    for x in 0..width {
        column.clear();
        column.extend(nearest[x..].iter().step_by(width).copied());
        costs.clear();
        costs.extend(column.iter().map(|&site| {
            if site == NO_PIXEL { u64::MAX } else { (x.abs_diff(site % width) as u64).pow(2) }
        }));
        transform_line(&costs, &mut envelope, |y, site| {
            nearest[y * width + x] = if site == NO_PIXEL { NO_PIXEL } else { column[site] };
        });
    }
    nearest
}

fn transform_line(costs: &[u64], envelope: &mut Vec<(usize, usize)>, mut write: impl FnMut(usize, usize)) {
    envelope.clear();
    for (site, &cost) in costs.iter().enumerate().filter(|&(_, &cost)| cost != u64::MAX) {
        let mut start = 0;
        while let Some(&(previous, previous_start)) = envelope.last() {
            // Each parabola enters the integer lower envelope at its first strict win.
            let q = site as i128;
            let p = previous as i128;
            let crossing = (i128::from(cost) + q * q - i128::from(costs[previous]) - p * p).div_euclid(2 * (q - p));
            start = (crossing + 1).clamp(0, costs.len() as i128) as usize;
            if start > previous_start {
                break;
            }
            envelope.pop();
        }
        if envelope.is_empty() {
            start = 0;
        }
        if start < costs.len() {
            envelope.push((site, start));
        }
    }
    let mut active = 0;
    for position in 0..costs.len() {
        if envelope.get(active + 1).is_some_and(|&(_, start)| start == position) {
            active += 1;
        }
        write(position, envelope.get(active).map_or(NO_PIXEL, |&(site, _)| site));
    }
}
