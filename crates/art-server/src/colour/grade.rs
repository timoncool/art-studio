use art_engine_api::Pixels;

use super::{rgb, unit_byte, Sliders};

const MID_L: f32 = 0.5981;
const WB_RANGE: f32 = 0.06;
const VIBRANCE_KNEE: f32 = 0.2;
const TONE_RANGE: f32 = 0.25;

pub(super) fn apply(picture: &mut Pixels, sliders: &Sliders) {
    let (hue_sin, hue_cos) = (sliders.hue * std::f32::consts::PI).sin_cos();
    let exposure = (sliders.lightness * 0.5).exp2();
    let contrast = sliders.contrast.exp2();

    let (pixels, _) = picture.data.as_chunks_mut::<4>();
    for pixel in pixels {
        let [mut lightness, mut a, mut b] = linear_to_oklab(rgb(pixel).map(srgb_to_linear));
        b += sliders.temperature * WB_RANGE * lightness;
        a += sliders.tint * WB_RANGE * lightness;

        lightness *= exposure;
        lightness = MID_L + (lightness - MID_L) * contrast;
        lightness += sliders.highlights * TONE_RANGE * smoothstep(0.5, 1.0, lightness);
        lightness += sliders.shadows * TONE_RANGE * (1.0 - smoothstep(0.0, 0.5, lightness));
        lightness = lightness.clamp(0.0, 1.0);

        let muted = 1.0 - smoothstep(0.0, VIBRANCE_KNEE, (a * a + b * b).sqrt());
        let vibrance = 1.0 + sliders.vibrance * muted;
        let saturation = 1.0 + sliders.saturation;
        let chroma_a = a * vibrance * saturation;
        let chroma_b = b * vibrance * saturation;
        a = chroma_a * hue_cos - chroma_b * hue_sin;
        b = chroma_a * hue_sin + chroma_b * hue_cos;

        pixel[..3].copy_from_slice(&oklab_to_linear([lightness, a, b]).map(|value| unit_byte(linear_to_srgb(value))));
    }
}

fn smoothstep(low: f32, high: f32, value: f32) -> f32 {
    let t = ((value - low) / (high - low)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn srgb_to_linear(value: f32) -> f32 {
    if value <= 0.04045 { value / 12.92 } else { ((value + 0.055) / 1.055).powf(2.4) }
}

fn linear_to_srgb(value: f32) -> f32 {
    let value = value.clamp(0.0, 1.0);
    if value <= 0.0031308 { value * 12.92 } else { 1.055 * value.powf(1.0 / 2.4) - 0.055 }
}

#[allow(clippy::excessive_precision)]
fn linear_to_oklab([r, g, b]: [f32; 3]) -> [f32; 3] {
    let l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
    let m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
    let s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
    let [l, m, s] = [l, m, s].map(|value| value.max(0.0).powf(1.0 / 3.0));
    [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ]
}

#[allow(clippy::excessive_precision)]
fn oklab_to_linear([lightness, a, b]: [f32; 3]) -> [f32; 3] {
    let l = lightness + 0.3963377774 * a + 0.2158037573 * b;
    let m = lightness - 0.1055613458 * a - 0.0638541728 * b;
    let s = lightness - 0.0894841775 * a - 1.2914855480 * b;
    let [l, m, s] = [l, m, s].map(|value| value * value * value);
    [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ]
}
