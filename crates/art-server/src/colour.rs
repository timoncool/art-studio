//! Colour pipeline: OKLab grade, LUT, guided clarity, texture, dehaze, sharpness, then coverage.

use std::io::Seek;

use art_engine_api::Pixels;
use image::{DynamicImage, ImageDecoder, ImageEncoder, ImageFormat, ImageReader};
use serde::{Deserialize, Serialize};

use crate::library::{Input, Library};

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

pub(crate) use lut::parse_cube;
pub(crate) use lut::Lut;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, deny_unknown_fields)]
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

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RegisteredEdit {
    pub(crate) source_id: String,
    pub(crate) mask_id: Option<String>,
    #[serde(default)]
    pub(crate) sliders: Sliders,
    pub(crate) lut: Option<CubeEdit>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CubeEdit {
    pub(crate) cube: String,
    pub(crate) intensity: f32,
}

pub(crate) fn apply_registered(library: &Library, edit: RegisteredEdit) -> Result<Input, ColourError> {
    let look = Look {
        sliders: edit.sliders,
        lut: edit.lut.map(|lut| parse_cube(&lut.cube).map(|cube| (cube, lut.intensity))).transpose()?,
    };
    let source = read_registered(library, &edit.source_id, None)?;
    let (width, height) = (source.width, source.height);
    let mask = edit.mask_id.as_deref()
        .map(|id| read_registered(library, id, Some((width, height))))
        .transpose()?;
    let output = apply(&source, &look, mask.as_ref().map(|mask| mask.data.as_slice()))?;
    if output == source {
        return Ok(Input { id: edit.source_id, width, height });
    }

    let mut png = Vec::new();
    image::codecs::png::PngEncoder::new(&mut png)
        .write_image(&output.data, width, height, image::ExtendedColorType::Rgba8)
        .map_err(|error| ColourError::new("colour_encode_failed", error.to_string()))?;
    library.add_input(&png).map_err(|error| {
        ColourError::new("colour_publish_failed", format!("could not register the result ({})", error.code()))
    })
}

const MAX_EDIT_PIXELS: u64 = 16_777_216;

fn read_registered(library: &Library, id: &str, mask_size: Option<(u32, u32)>) -> Result<Pixels, ColourError> {
    let (label, code) = if mask_size.is_some() {
        ("mask", "colour_bad_mask")
    } else {
        ("source", "colour_bad_source")
    };
    let invalid = |detail| ColourError::new(code, detail);
    let check_size = |width, height| {
        let count = u64::from(width) * u64::from(height);
        if count == 0 || count > MAX_EDIT_PIXELS {
            return Err(invalid(format!("{label} dimensions {width}x{height} exceed the supported pixel range")));
        }
        if let Some((expected_width, expected_height)) = mask_size {
            if (width, height) != (expected_width, expected_height) {
                return Err(invalid(format!("mask must be {expected_width}x{expected_height}, got {width}x{height}")));
            }
        }
        Ok(())
    };
    let path = library.input(id).map_err(|_| {
        ColourError::new("colour_input_not_found", format!("registered {label} input not found"))
    })?;
    let reader = ImageReader::open(path).map_err(|error| {
        ColourError::new("colour_read_failed", format!("could not open registered {label}: {error}"))
    })?;
    let reader = if reader.format() == Some(ImageFormat::Png) {
        let mut file = reader.into_inner();
        let mut decoder = png::Decoder::new(&mut file);
        let header = decoder.read_header_info().map_err(|error| invalid(error.to_string()))?;
        let (width, height) = (header.width, header.height);
        check_size(width, height)?;
        if mask_size.is_some() {
            if (header.color_type, header.bit_depth) != (png::ColorType::Grayscale, png::BitDepth::Eight) {
                return Err(invalid("mask must be single-channel 8-bit grayscale".into()));
            }
            let mut decoder = decoder.read_info().map_err(|error| invalid(error.to_string()))?;
            if decoder.info().trns.is_some() || decoder.info().animation_control.is_some() {
                return Err(invalid("mask must be a single grayscale raster without transparency".into()));
            }
            let length = (width as usize).checked_mul(height as usize)
                .filter(|length| decoder.output_buffer_size() == Some(*length))
                .ok_or_else(|| invalid("invalid packed mask length".into()))?;
            let mut data = vec![0; length];
            let frame = decoder.next_frame(&mut data).map_err(|error| invalid(error.to_string()))?;
            if frame.buffer_size() != length {
                return Err(invalid("invalid packed mask frame length".into()));
            }
            decoder.finish().map_err(|error| invalid(error.to_string()))?;
            return Pixels::new(width, height, 1, data)
                .ok_or_else(|| invalid("invalid packed mask bytes".into()));
        }
        file.rewind().map_err(|error| invalid(error.to_string()))?;
        ImageReader::with_format(file, ImageFormat::Png)
    } else {
        reader
    };
    let decoder = reader.into_decoder().map_err(|error| invalid(error.to_string()))?;
    let (width, height) = decoder.dimensions();
    check_size(width, height)?;
    if mask_size.is_some() && decoder.color_type() != image::ColorType::L8 {
        return Err(invalid("mask must be single-channel 8-bit grayscale".into()));
    }
    let decoded = DynamicImage::from_decoder(decoder).map_err(|error| invalid(error.to_string()))?;
    let (channels, data) = if mask_size.is_some() {
        (1, decoded.into_luma8().into_raw())
    } else {
        (4, decoded.into_rgba8().into_raw())
    };
    Pixels::new(width, height, channels, data)
        .ok_or_else(|| invalid(format!("invalid packed {label} bytes")))
}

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

#[cfg(test)]
mod registered_tests {
    use super::*;
    use std::fs;

    const SOURCE: [u8; 8] = [32, 64, 96, 128, 123, 45, 67, 89];
    const IDENTITY_CUBE: &str = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";

    fn png(data: &[u8], width: u32, height: u32, colour: image::ExtendedColorType) -> Vec<u8> {
        let mut bytes = Vec::new();
        image::codecs::png::PngEncoder::new(&mut bytes)
            .write_image(data, width, height, colour).unwrap();
        bytes
    }

    fn fixture() -> (tempfile::TempDir, Library, RegisteredEdit) {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().to_owned());
        let source = library.add_input(&png(&SOURCE, 2, 1, image::ExtendedColorType::Rgba8)).unwrap();
        let mask = library.add_input(&png(&[255, 0], 2, 1, image::ExtendedColorType::L8)).unwrap();
        let edit = RegisteredEdit {
            source_id: source.id,
            mask_id: Some(mask.id),
            sliders: Sliders::default(),
            lut: None,
        };
        (root, library, edit)
    }

    #[test]
    fn neutral_and_fully_uncovered_edits_reuse_the_registered_source() {
        let (root, library, mut edit) = fixture();
        let source_id = edit.source_id.clone();
        edit.lut = Some(CubeEdit { cube: IDENTITY_CUBE.into(), intensity: 0.0 });
        let result = apply_registered(&library, edit).unwrap();
        assert_eq!(result, Input { id: source_id.clone(), width: 2, height: 1 });
        assert_eq!(fs::read_dir(root.path().join("inputs")).unwrap().count(), 2);

        let uncovered = library.add_input(&png(&[0, 0], 2, 1, image::ExtendedColorType::L8)).unwrap();
        let masked = RegisteredEdit {
            source_id,
            mask_id: Some(uncovered.id),
            sliders: Sliders { lightness: 1.0, ..Sliders::default() },
            lut: None,
        };
        assert_eq!(apply_registered(&library, masked).unwrap(), result);
        assert_eq!(fs::read_dir(root.path().join("inputs")).unwrap().count(), 3);
    }

    #[test]
    fn covered_pixels_change_and_uncovered_pixels_remain_exact() {
        let (root, library, mut edit) = fixture();
        let original = library.input(&edit.source_id).unwrap();
        let original_bytes = fs::read(&original).unwrap();
        edit.sliders.lightness = 1.0;
        let result = apply_registered(&library, edit).unwrap();
        assert_eq!((result.width, result.height), (2, 1));
        let output = image::open(library.input(&result.id).unwrap()).unwrap().into_rgba8().into_raw();
        assert!(output[0].abs_diff(SOURCE[0]) > 20);
        assert_eq!(output[3..], SOURCE[3..]);
        assert_eq!(fs::read(original).unwrap(), original_bytes);
        assert_eq!(fs::read_dir(root.path().join("inputs")).unwrap().count(), 3);
    }

    #[test]
    fn malformed_bodies_masks_and_luts_are_refused_even_without_an_effect() {
        let (root, library, edit) = fixture();
        for body in [
            r#"{"source_id":123}"#,
            r#"{"source_id":"input","path":"image.png"}"#,
            r#"{"source_id":"input","sliders":{"lightness":"bright"}}"#,
            r#"{"source_id":"input","sliders":{"brightness":1}}"#,
            r#"{"source_id":"input","lut":{"cube":"text"}}"#,
        ] {
            assert!(serde_json::from_str::<RegisteredEdit>(body).is_err(), "{body}");
        }
        let colour = png(&[0; 6], 2, 1, image::ExtendedColorType::Rgb8);
        let wrong_size = png(&[0; 2], 1, 2, image::ExtendedColorType::L8);
        let sixteen_bit = png(&[0; 4], 2, 1, image::ExtendedColorType::L16);
        for bytes in [colour, wrong_size, sixteen_bit] {
            let mask = library.add_input(&bytes).unwrap();
            let bad = RegisteredEdit {
                source_id: edit.source_id.clone(),
                mask_id: Some(mask.id),
                lut: None,
                ..edit
            };
            assert_eq!(apply_registered(&library, bad).unwrap_err().code, "colour_bad_mask");
        }
        let bad_mask = library.input(edit.mask_id.as_deref().unwrap()).unwrap();
        let mask_bytes = fs::read(&bad_mask).unwrap();
        fs::write(&bad_mask, &mask_bytes[..mask_bytes.len() - 12]).unwrap();
        let bad = RegisteredEdit {
            source_id: edit.source_id.clone(),
            mask_id: edit.mask_id.clone(),
            lut: None,
            ..edit
        };
        assert_eq!(apply_registered(&library, bad).unwrap_err().code, "colour_bad_mask");
        fs::write(bad_mask, mask_bytes).unwrap();

        let lut_error = |cube: &str, intensity| {
            let bad = RegisteredEdit {
                source_id: edit.source_id.clone(),
                mask_id: edit.mask_id.clone(),
                lut: Some(CubeEdit { cube: cube.into(), intensity }),
                ..edit
            };
            apply_registered(&library, bad).unwrap_err().code
        };
        assert_eq!(lut_error("LUT_3D_SIZE 2", 0.0), "lut_broken");
        assert_eq!(lut_error(IDENTITY_CUBE, f32::NAN), "colour_bad_intensity");
        let invalid = RegisteredEdit {
            sliders: Sliders { lightness: f32::INFINITY, ..Sliders::default() },
            ..edit
        };
        assert_eq!(apply_registered(&library, invalid).unwrap_err().code, "colour_bad_slider");
        assert_eq!(fs::read_dir(root.path().join("inputs")).unwrap().count(), 5);
    }

    #[test]
    fn oversized_source_is_refused_from_the_header_before_the_raster() {
        let (_root, library, edit) = fixture();
        let mut bytes = Vec::new();
        let encoder = png::Encoder::new(&mut bytes, 4097, 4096);
        drop(encoder.write_header().unwrap());
        fs::write(library.input(&edit.source_id).unwrap(), bytes).unwrap();
        let error = apply_registered(&library, edit).unwrap_err();
        assert_eq!(error.code, "colour_bad_source");
        assert!(error.detail.contains("4097x4096"));
    }

    #[test]
    fn storage_refusal_preserves_source_and_mask_without_staging_artifacts() {
        let (root, library, mut edit) = fixture();
        let source = library.input(&edit.source_id).unwrap();
        let mask = library.input(edit.mask_id.as_deref().unwrap()).unwrap();
        let source_bytes = fs::read(&source).unwrap();
        let mask_bytes = fs::read(&mask).unwrap();
        edit.sliders.lightness = 1.0;
        let pixels = Pixels::new(2, 1, 4, SOURCE.to_vec()).unwrap();
        let look = Look { sliders: edit.sliders, lut: None };
        let output = apply(&pixels, &look, Some(&[255, 0])).unwrap();
        let bytes = png(&output.data, 2, 1, image::ExtendedColorType::Rgba8);
        let id = blake3::hash(&bytes).to_hex();
        let target = root.path().join("inputs").join(format!("{}.png", &id.as_str()[..32]));
        fs::create_dir(&target).unwrap();

        let error = apply_registered(&library, edit).unwrap_err();
        assert_eq!(error.code, "colour_publish_failed");
        assert!(!error.detail.contains(&*root.path().to_string_lossy()));
        assert_eq!(fs::read(source).unwrap(), source_bytes);
        assert_eq!(fs::read(mask).unwrap(), mask_bytes);
        assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
        assert_eq!(fs::read_dir(root.path().join("inputs")).unwrap().count(), 3);
    }
}
