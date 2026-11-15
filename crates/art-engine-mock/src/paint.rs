//! Pictures from arithmetic: layered value noise coloured by a palette taken from the prompt.

use art_engine_api::Pixels;

fn mix(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

fn text_hash(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ byte as u64).wrapping_mul(0x0000_0100_0000_01b3))
}

fn lattice(seed: u64, x: i64, y: i64) -> f32 {
    let hash = mix(seed ^ mix(x as u64).rotate_left(21) ^ mix(y as u64).rotate_left(43));
    (hash >> 40) as f32 / (1u64 << 24) as f32
}

fn smooth(t: f32) -> f32 {
    t * t * (3.0 - 2.0 * t)
}

fn noise(seed: u64, x: f32, y: f32) -> f32 {
    let (x0, y0) = (x.floor(), y.floor());
    let (tx, ty) = (smooth(x - x0), smooth(y - y0));
    let (xi, yi) = (x0 as i64, y0 as i64);
    let top = lattice(seed, xi, yi) * (1.0 - tx) + lattice(seed, xi + 1, yi) * tx;
    let bottom = lattice(seed, xi, yi + 1) * (1.0 - tx) + lattice(seed, xi + 1, yi + 1) * tx;
    top * (1.0 - ty) + bottom * ty
}

fn layered(seed: u64, x: f32, y: f32, octaves: u32) -> f32 {
    let (mut sum, mut weight, mut scale, mut total) = (0.0, 1.0, 1.0, 0.0);
    for octave in 0..octaves {
        sum += noise(seed.wrapping_add(octave as u64 * 7919), x * scale, y * scale) * weight;
        total += weight;
        weight *= 0.5;
        scale *= 2.0;
    }
    sum / total
}

fn hue(h: f32, s: f32, v: f32) -> [f32; 3] {
    let h = h.rem_euclid(1.0) * 6.0;
    let c = v * s;
    let x = c * (1.0 - (h % 2.0 - 1.0).abs());
    let (r, g, b) = match h as u32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let m = v - c;
    [r + m, g + m, b + m]
}

/// The finished picture of `seed` and `prompt`: the same bytes for the same inputs.
pub fn picture(seed: u64, prompt: &str, width: u32, height: u32, octaves: u32) -> Pixels {
    let words = text_hash(prompt);
    let base = (words % 1000) as f32 / 1000.0;
    let palette = [hue(base, 0.55, 0.22), hue(base + 0.08, 0.75, 0.78), hue(base + 0.45, 0.45, 0.98)];
    let field = mix(seed ^ words);
    let unit = 3.0 / width.max(height) as f32;
    let mut data = Vec::with_capacity(width as usize * height as usize * 3);
    for y in 0..height {
        for x in 0..width {
            let (fx, fy) = (x as f32 * unit, y as f32 * unit);
            let warp = layered(field ^ 0x51, fx * 0.7, fy * 0.7, 2) * 2.0;
            let value = layered(field, fx + warp, fy + warp * 0.6, octaves);
            let light = (value * 2.0).clamp(0.0, 2.0);
            let (from, to, t) = if light < 1.0 { (palette[0], palette[1], light) } else { (palette[1], palette[2], light - 1.0) };
            for channel in 0..3 {
                data.push(((from[channel] * (1.0 - t) + to[channel] * t).clamp(0.0, 1.0) * 255.0) as u8);
            }
        }
    }
    Pixels { width, height, channels: 3, data }
}

/// `target` as it looks `done` of the way through sampling: the rest is coloured grain, a value of its own for
/// every channel of every pixel.
pub fn unfinished(target: &Pixels, seed: u64, done: f32) -> Pixels {
    let keep = done.clamp(0.0, 1.0);
    let mut out = target.clone();
    for (at, byte) in out.data.iter_mut().enumerate() {
        let grain = (mix(seed ^ at as u64) >> 56) as f32;
        *byte = (*byte as f32 * keep + grain * (1.0 - keep)) as u8;
    }
    out
}

/// Bilinear resampling.
pub fn resize(source: &Pixels, width: u32, height: u32) -> Pixels {
    let channels = source.channels as usize;
    let mut data = Vec::with_capacity(width as usize * height as usize * channels);
    let (sx, sy) = (source.width as f32 / width as f32, source.height as f32 / height as f32);
    for y in 0..height {
        let fy = ((y as f32 + 0.5) * sy - 0.5).clamp(0.0, (source.height - 1) as f32);
        let (y0, ty) = (fy.floor() as u32, fy - fy.floor());
        let y1 = (y0 + 1).min(source.height - 1);
        for x in 0..width {
            let fx = ((x as f32 + 0.5) * sx - 0.5).clamp(0.0, (source.width - 1) as f32);
            let (x0, tx) = (fx.floor() as u32, fx - fx.floor());
            let x1 = (x0 + 1).min(source.width - 1);
            let (a, b, c, d) = (source.pixel(x0, y0), source.pixel(x1, y0), source.pixel(x0, y1), source.pixel(x1, y1));
            for channel in 0..channels {
                let top = a[channel] as f32 * (1.0 - tx) + b[channel] as f32 * tx;
                let bottom = c[channel] as f32 * (1.0 - tx) + d[channel] as f32 * tx;
                data.push((top * (1.0 - ty) + bottom * ty).round() as u8);
            }
        }
    }
    Pixels { width, height, channels: source.channels, data }
}

/// `source` moved towards `target` by `strength`, only where `mask` is set when there is one. A pixel the mask
/// keeps is the source's byte for byte.
pub fn blend(source: &Pixels, target: &Pixels, mask: Option<&Pixels>, strength: f32) -> Pixels {
    let channels = source.channels as usize;
    let mut out = source.clone();
    for pixel in 0..(source.width as usize * source.height as usize) {
        let cover = mask.map_or(255, |mask| mask.data[pixel]);
        if cover == 0 {
            continue;
        }
        let amount = strength.clamp(0.0, 1.0) * cover as f32 / 255.0;
        for channel in 0..channels.min(3) {
            let at = pixel * channels + channel;
            let to = target.data[pixel * target.channels as usize + channel] as f32;
            out.data[at] = (source.data[at] as f32 * (1.0 - amount) + to * amount).round() as u8;
        }
    }
    out
}
