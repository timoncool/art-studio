use art_engine_api::Pixels;

use super::{rgb, unit_byte};

const LIMIT: f32 = 0.25 - 1.0 / 16.0;
const RCAS_PIVOT: f32 = 1536.0;

pub(super) fn apply(picture: &mut Pixels, amount: f32) {
    let (width, height) = (picture.width as usize, picture.height as usize);
    let radius = (width.max(height) as f32 / RCAS_PIVOT).round().clamp(1.0, 3.0) as usize;
    let source = picture.data.as_slice();
    let mut output = picture.data.clone();
    let load = |x, y| rgb(&source[4 * (y * width + x)..]);
    let (pixels, _) = output.as_chunks_mut::<4>();
    for (index, pixel) in pixels.iter_mut().enumerate() {
        let (x, y) = (index % width, index / width);
        let above = load(x, y.saturating_sub(radius));
        let left = load(x.saturating_sub(radius), y);
        let centre = rgb(pixel);
        let right = load((x + radius).min(width - 1), y);
        let below = load(x, (y + radius).min(height - 1));

        let mut lobe = -LIMIT;
        for channel in 0..3 {
            let min = above[channel].min(left[channel]).min(right[channel].min(below[channel]));
            let max = above[channel].max(left[channel]).max(right[channel].max(below[channel]));
            let hit_min = min / (4.0 * max).max(1e-5);
            let hit_max = (1.0 - max) / (4.0 * min - 4.0).min(-1e-5);
            lobe = lobe.max((-hit_min).max(hit_max));
        }
        lobe = lobe.min(0.0) * amount;

        for channel in 0..3 {
            let sample = above[channel] * lobe + left[channel] * lobe + right[channel] * lobe + below[channel] * lobe + centre[channel];
            pixel[channel] = unit_byte(sample / (4.0 * lobe + 1.0));
        }
    }
    picture.data = output;
}
