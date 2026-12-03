//! Colour pipeline: OKLab grade, LUT, guided clarity, texture, dehaze, sharpness, then coverage.

use art_engine_api::Pixels;
use serde::{Deserialize, Serialize};

mod clarity;
mod grade {
    include!("colour/grade.rs");

    pub(super) fn read_oklab(pixel: &[u8]) -> [f32; 3] {
        linear_to_oklab(rgb(pixel).map(srgb_to_linear))
    }

    pub(super) fn write_oklab(pixel: &mut [u8], lab: [f32; 3]) {
        pixel[..3].copy_from_slice(&oklab_to_linear(lab).map(|value| unit_byte(linear_to_srgb(value))));
    }
}
mod lut;
mod sharpen;
#[cfg(test)]
mod tests;

#[cfg_attr(not(test), expect(unused_imports, reason = "wired by art-colour-api"))]
pub(crate) use lut::parse_cube;
pub(crate) use lut::Lut;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub(crate) struct Sliders {
    pub(crate) lightness: f32,
    pub(crate) contrast: f32,
    pub(crate) highlights: f32,
    pub(crate) shadows: f32,
    pub(crate) saturation: f32,
    pub(crate) vibrance: f32,
    pub(crate) hue: f32,
    pub(crate) temperature: f32,
    pub(crate) tint: f32,
    pub(crate) clarity: f32,
    pub(crate) texture: f32,
    pub(crate) dehaze: f32,
    pub(crate) sharpness: f32,
}

impl Sliders {
    pub(crate) fn is_neutral(&self) -> bool {
        *self == Self::default()
    }

    fn has_grade(&self) -> bool {
        !Self { clarity: 0.0, texture: 0.0, dehaze: 0.0, sharpness: 0.0, ..*self }.is_neutral()
    }

    fn validate(&self) -> Result<(), ColourError> {
        for (name, value) in [
            ("lightness", self.lightness),
            ("contrast", self.contrast),
            ("highlights", self.highlights),
            ("shadows", self.shadows),
            ("saturation", self.saturation),
            ("vibrance", self.vibrance),
            ("hue", self.hue),
            ("temperature", self.temperature),
            ("tint", self.tint),
            ("clarity", self.clarity),
            ("texture", self.texture),
            ("dehaze", self.dehaze),
        ] {
            if !(-1.0..=1.0).contains(&value) {
                return Err(ColourError::new("colour_bad_slider", format!("{name} must be in -1..=1, got {value}")));
            }
        }
        if !(0.0..=1.0).contains(&self.sharpness) {
            return Err(ColourError::new("colour_bad_slider", format!("sharpness must be in 0..=1, got {}", self.sharpness)));
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Look {
    pub(crate) sliders: Sliders,
    pub(crate) lut: Option<(Lut, f32)>,
}

#[derive(Debug)]
pub(crate) struct ColourError {
    pub(crate) code: &'static str,
    pub(crate) detail: String,
}

impl ColourError {
    fn new(code: &'static str, detail: String) -> Self {
        Self { code, detail }
    }
}

impl std::fmt::Display for ColourError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.detail)
    }
}

impl std::error::Error for ColourError {}

pub(crate) fn apply(picture: &Pixels, look: &Look, mask: Option<&[u8]>) -> Result<Pixels, ColourError> {
    if picture.channels != 4 {
        return Err(ColourError::new("colour_bad_channels", format!("expected RGBA, got {} channels", picture.channels)));
    }
    let expected_len = (picture.width as usize)
        .checked_mul(picture.height as usize)
        .and_then(|count| count.checked_mul(4));
    if picture.width == 0 || picture.height == 0 || expected_len != Some(picture.data.len()) {
        return Err(ColourError::new(
            "colour_bad_pixels",
            format!("invalid RGBA buffer: {}x{} with {} bytes", picture.width, picture.height, picture.data.len()),
        ));
    }
    if let Some(mask) = mask {
        let pixel_count = picture.data.len() / 4;
        if mask.len() != pixel_count {
            return Err(ColourError::new("colour_bad_mask", format!("expected {pixel_count} mask bytes, got {}", mask.len())));
        }
    }
    let sliders = &look.sliders;
    sliders.validate()?;
    if let Some((_, intensity)) = &look.lut {
        if !(0.0..=1.0).contains(intensity) {
            return Err(ColourError::new("colour_bad_intensity", format!("LUT intensity must be in 0..=1, got {intensity}")));
        }
    }

    let mut output = picture.clone();
    let lut = look.lut.as_ref().filter(|(_, intensity)| *intensity != 0.0);
    if sliders.is_neutral() && lut.is_none() {
        return Ok(output);
    }
    if sliders.has_grade() {
        grade::apply(&mut output, sliders);
    }
    if let Some((lut, intensity)) = lut {
        lut.apply(&mut output, *intensity);
    }
    clarity::apply(&mut output, sliders);
    if sliders.sharpness != 0.0 {
        sharpen::apply(&mut output, sliders.sharpness);
    }
    if let Some(mask) = mask {
        let (output_pixels, _) = output.data.as_chunks_mut::<4>();
        let (source_pixels, _) = picture.data.as_chunks::<4>();
        for ((output, source), &coverage) in output_pixels.iter_mut().zip(source_pixels).zip(mask) {
            match coverage {
                0 => output.copy_from_slice(source),
                255 => (),
                _ => {
                    let coverage = u16::from(coverage);
                    for channel in 0..3 {
                        let blend = u16::from(source[channel]) * (255 - coverage) + u16::from(output[channel]) * coverage;
                        output[channel] = ((blend + 127) / 255) as u8;
                    }
                }
            }
        }
    }
    Ok(output)
}

fn rgb(pixel: &[u8]) -> [f32; 3] {
    [pixel[0], pixel[1], pixel[2]].map(|channel| f32::from(channel) / 255.0)
}

fn unit_byte(value: f32) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round_ties_even() as u8
}
