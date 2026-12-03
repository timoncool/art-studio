use art_engine_api::Pixels;

use super::{grade, Sliders};

const EPSILON: f32 = 0.0064;
const DETAIL_LIMIT: f32 = 0.10;

pub(super) fn apply(picture: &mut Pixels, sliders: &Sliders) {
    let scale = picture.width.max(picture.height) as f32;
    for (amount, radius, shadow_bias) in [
        (sliders.clarity, (scale * 0.04).round().clamp(2.0, 96.0) as usize, 0.0),
        (sliders.texture, (scale * 0.008).round().clamp(1.0, 24.0) as usize, 0.0),
        (sliders.dehaze, (scale * 0.12).round().clamp(3.0, 192.0) as usize, 0.5),
    ] {
        if amount != 0.0 {
            apply_band(picture, amount, radius, shadow_bias);
        }
    }
}

fn apply_band(picture: &mut Pixels, amount: f32, radius: usize, shadow_bias: f32) {
    let (width, height) = (picture.width as usize, picture.height as usize);
    let (pixels, _) = picture.data.as_chunks_mut::<4>();
    let colours: Vec<_> = pixels.iter().map(|pixel| grade::read_oklab(pixel)).collect();
    let mut coefficients: Vec<_> = colours.iter().map(|&[lightness, _, _]| [lightness, lightness * lightness]).collect();
    let mut scratch = vec![[0.0; 2]; pixels.len()];

    box_mean(&coefficients, &mut scratch, height, width, width, 1, radius);
    box_mean(&scratch, &mut coefficients, width, height, 1, width, radius);
    for moments in &mut coefficients {
        let [mean, mean_square] = *moments;
        let variance = (mean_square - mean * mean).max(0.0);
        // For self-guidance, the covariance equals the variance of L.
        let slope = variance / (variance + EPSILON);
        *moments = [slope, mean * (1.0 - slope)];
    }
    box_mean(&coefficients, &mut scratch, height, width, width, 1, radius);
    box_mean(&scratch, &mut coefficients, width, height, 1, width, radius);

    for ((pixel, [lightness, a, b]), [slope, intercept]) in pixels.iter_mut().zip(colours).zip(coefficients) {
        let base = slope * lightness + intercept;
        let detail = (lightness - base).clamp(-DETAIL_LIMIT, DETAIL_LIMIT);
        let adjusted = lightness + amount * detail * (1.0 - shadow_bias * lightness);
        if (adjusted - lightness).abs() > 1e-6 {
            grade::write_oklab(pixel, [adjusted.clamp(0.0, 1.0), a, b]);
        }
    }
}

fn box_mean(
    input: &[[f32; 2]],
    output: &mut [[f32; 2]],
    line_count: usize,
    line_length: usize,
    line_stride: usize,
    sample_stride: usize,
    radius: usize,
) {
    for line in 0..line_count {
        let origin = line * line_stride;
        let mut totals = [0.0; 2];
        let mut start = 0;
        let mut end = (radius + 1).min(line_length);
        for position in 0..end {
            let [first, second] = input[origin + position * sample_stride];
            totals[0] += f64::from(first);
            totals[1] += f64::from(second);
        }
        for position in 0..line_length {
            let count = (end - start) as f64;
            output[origin + position * sample_stride] = [(totals[0] / count) as f32, (totals[1] / count) as f32];
            if position >= radius {
                let [first, second] = input[origin + start * sample_stride];
                totals[0] -= f64::from(first);
                totals[1] -= f64::from(second);
                start += 1;
            }
            if end < line_length {
                let [first, second] = input[origin + end * sample_stride];
                totals[0] += f64::from(first);
                totals[1] += f64::from(second);
                end += 1;
            }
        }
    }
}
