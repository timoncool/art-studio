use art_engine_api::Pixels;

use super::{rgb, unit_byte};

const DOWN: usize = 8;
const MAX_RADIUS: isize = 48;

pub(super) fn apply(picture: &mut Pixels, amount: f32) {
    let (width, height) = (picture.width as usize, picture.height as usize);
    let (low_width, low_height) = (width.div_ceil(DOWN), height.div_ceil(DOWN));
    let mut plane = Vec::with_capacity(low_width * low_height);
    for y in 0..low_height {
        for x in 0..low_width {
            let mut sum = 0.0;
            for dy in 0..DOWN {
                let row = (y * DOWN + dy).min(height - 1) * width;
                for dx in 0..DOWN {
                    let column = (x * DOWN + dx).min(width - 1);
                    sum += luma(rgb(&picture.data[4 * (row + column)..]));
                }
            }
            plane.push([store_lobe(sum / (DOWN * DOWN) as f32); 2]);
        }
    }

    let wide = (0.04 * width.max(height) as f32 / DOWN as f32).clamp(2.0, 16.0);
    let sigmas = [(wide / 8.0).max(0.75), wide];
    let radii = sigmas.map(|sigma| (3.0 * sigma).ceil().clamp(1.0, MAX_RADIUS as f32) as isize);
    let radius = radii[0].max(radii[1]);
    let weights: Vec<[f32; 2]> = (-radius..=radius)
        .map(|offset| {
            std::array::from_fn(|lobe| {
                if offset.abs() > radii[lobe] {
                    0.0
                } else {
                    let x = offset as f32;
                    let sigma = sigmas[lobe];
                    (-(x * x) / (2.0 * sigma * sigma)).exp()
                }
            })
        })
        .collect();
    let sums = weights.iter().fold([0.0; 2], |[narrow, wide], weight| [narrow + weight[0], wide + weight[1]]);
    let horizontal = blur(&plane, low_width, low_height, &weights, sums, true);
    let vertical = blur(&horizontal, low_width, low_height, &weights, sums, false);

    let gain = amount * 2.0;
    let (pixels, _) = picture.data.as_chunks_mut::<4>();
    for (index, pixel) in pixels.iter_mut().enumerate() {
        let x = (index % width) as f32;
        let y = (index / width) as f32;
        let [narrow, wide] = sample_plane(&vertical, low_width, low_height, x, y);
        let colour = rgb(pixel);
        let t = (2.0 * luma(colour) - 1.0).abs();
        let delta = (narrow - wide) * gain * (1.0 - t * t);
        pixel[..3].copy_from_slice(&colour.map(|channel| unit_byte(channel + delta)));
    }
}

fn luma([red, green, blue]: [f32; 3]) -> f32 {
    0.2126 * red + 0.7152 * green + 0.0722 * blue
}

fn store_lobe(value: f32) -> f32 {
    // The shader stores its nonnegative lobes as binary16 after each plane pass.
    const MIN_NORMAL: f32 = 1.0 / 16_384.0;
    let exponent = value.max(MIN_NORMAL).to_bits() & 0x7f80_0000;
    let step = f32::from_bits(exponent - (10 << 23));
    (value / step).round_ties_even() * step
}

fn blur(plane: &[[f32; 2]], width: usize, height: usize, weights: &[[f32; 2]], sums: [f32; 2], horizontal: bool) -> Vec<[f32; 2]> {
    let centre = (weights.len() / 2) as isize;
    let (dx, dy) = if horizontal { (1, 0) } else { (0, 1) };
    let mut result = Vec::with_capacity(plane.len());
    for y in 0..height as isize {
        for x in 0..width as isize {
            let mut totals = [0.0; 2];
            for (index, weight) in weights.iter().enumerate() {
                let offset = index as isize - centre;
                let source = plane[plane_index(x + dx * offset, y + dy * offset, width, height)];
                totals[0] += weight[0] * source[0];
                totals[1] += weight[1] * source[1];
            }
            result.push([store_lobe(totals[0] / sums[0]), store_lobe(totals[1] / sums[1])]);
        }
    }
    result
}

fn plane_index(x: isize, y: isize, width: usize, height: usize) -> usize {
    let x = x.clamp(0, width as isize - 1) as usize;
    let y = y.clamp(0, height as isize - 1) as usize;
    y * width + x
}

fn sample_plane(plane: &[[f32; 2]], width: usize, height: usize, x: f32, y: f32) -> [f32; 2] {
    let fx = (x + 0.5) / DOWN as f32 - 0.5;
    let fy = (y + 0.5) / DOWN as f32 - 0.5;
    let (x0, y0) = (fx.floor() as isize, fy.floor() as isize);
    let (tx, ty) = (fx - fx.floor(), fy - fy.floor());
    let a = plane[plane_index(x0, y0, width, height)];
    let b = plane[plane_index(x0 + 1, y0, width, height)];
    let c = plane[plane_index(x0, y0 + 1, width, height)];
    let d = plane[plane_index(x0 + 1, y0 + 1, width, height)];
    std::array::from_fn(|lobe| {
        let top = a[lobe] * (1.0 - tx) + b[lobe] * tx;
        let bottom = c[lobe] * (1.0 - tx) + d[lobe] * tx;
        top * (1.0 - ty) + bottom * ty
    })
}
