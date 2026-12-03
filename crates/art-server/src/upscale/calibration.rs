use std::{
    fs::File,
    io::{BufReader, Seek},
};

use image::{DynamicImage, ImageDecoder, ImageReader, imageops::FilterType};
use serde::{Deserialize, Serialize};

use super::{UpscaleError, service::Failure};
use crate::library::{Input, Library, LibraryError};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub(crate) struct CalibrationCrop {
    pub(crate) x: u32,
    pub(crate) y: u32,
    pub(crate) width: u32,
    pub(crate) height: u32,
}

pub(crate) struct CalibrationRequest {
    pub(crate) model_id: String,
    pub(crate) source_input: Input,
    pub(crate) result_input: Input,
    pub(crate) result_crop: CalibrationCrop,
    pub(crate) engine_version: String,
}

#[derive(Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct Calibration {
    pub(crate) id: String,
    pub(crate) model_id: String,
    pub(crate) model_sha256: String,
    pub(crate) source_input: String,
    pub(crate) result_input: String,
    pub(crate) result_crop: CalibrationCrop,
    pub(crate) agreement_db: f64,
    pub(crate) engine_version: String,
}

fn invalid(detail: impl Into<String>) -> UpscaleError {
    UpscaleError::new("upscale_request_invalid", detail)
}

fn read_input(library: &Library, input: &Input) -> Result<(DynamicImage, Option<Vec<u8>>), Failure> {
    let path = library.input(&input.id)?;
    let io_error = |error: std::io::Error| LibraryError::Io(format!("{}: {error}", input.id));
    let image_error = |error: image::ImageError| LibraryError::Image(format!("{}: {error}", input.id));
    let mut file = BufReader::new(File::open(&path).map_err(io_error)?);
    let mut hasher = blake3::Hasher::new();
    hasher.update_reader(&mut file).map_err(io_error)?;
    if &hasher.finalize().to_hex()[..32] != input.id.as_str() {
        return Err(invalid(format!("input {} no longer matches its stored identity", input.id)).into());
    }
    file.rewind().map_err(io_error)?;
    let mut decoder = ImageReader::new(file)
        .with_guessed_format()
        .map_err(io_error)?
        .into_decoder()
        .map_err(image_error)?;
    if decoder.dimensions() != (input.width, input.height) {
        return Err(invalid(format!("input {}: width, height do not match the image", input.id)).into());
    }
    let profile = decoder.icc_profile().map_err(image_error)?;
    let image = DynamicImage::from_decoder(decoder).map_err(image_error)?;
    Ok((image, profile))
}

pub(super) fn agreement(
    library: &Library,
    asked: &CalibrationRequest,
    bounded: impl Fn((u32, u32)) -> bool,
) -> Result<f64, Failure> {
    let source = &asked.source_input;
    let result = &asked.result_input;
    let crop = asked.result_crop;
    if asked.engine_version.trim().is_empty() {
        return Err(invalid("engine_version: nonempty").into());
    }
    if !bounded((source.width, source.height)) || !bounded((result.width, result.height)) {
        return Err(invalid("source_input, result_input: dimensions out of bounds").into());
    }
    if crop.width < source.width
        || crop.height < source.height
        || u64::from(crop.x) + u64::from(crop.width) > u64::from(result.width)
        || u64::from(crop.y) + u64::from(crop.height) > u64::from(result.height)
        || u64::from(crop.width) * u64::from(source.height)
            != u64::from(crop.height) * u64::from(source.width)
    {
        return Err(invalid("result_crop: in bounds, at least source size and matching its aspect ratio").into());
    }

    let (source, source_profile) = read_input(library, source)?;
    let (result, result_profile) = read_input(library, result)?;
    if source.color() != result.color()
        || source.color_space() != result.color_space()
        || source_profile != result_profile
    {
        return Err(invalid("source_input, result_input: colour formats and profiles must match").into());
    }
    let crop = result.crop_imm(crop.x, crop.y, crop.width, crop.height);
    drop(result);
    let sampled = crop.resize_exact(source.width(), source.height(), FilterType::Lanczos3);
    drop(crop);
    let squared_error = |a: f64, b: f64| (a - b).powi(2);
    let (sum, count, peak) = match (source.as_flat_samples_u8(), sampled.as_flat_samples_u8()) {
        (Some(source), Some(sampled)) => (
            source.samples.iter().zip(sampled.samples)
                .map(|(&a, &b)| squared_error(f64::from(a), f64::from(b)))
                .sum::<f64>(),
            source.samples.len(),
            f64::from(u8::MAX),
        ),
        _ => match (source.as_flat_samples_u16(), sampled.as_flat_samples_u16()) {
            (Some(source), Some(sampled)) => (
                source.samples.iter().zip(sampled.samples)
                    .map(|(&a, &b)| squared_error(f64::from(a), f64::from(b)))
                    .sum::<f64>(),
                source.samples.len(),
                f64::from(u16::MAX),
            ),
            _ => return Err(invalid(format!("source_input: unsupported colour format {:?}", source.color())).into()),
        },
    };
    let mse = sum / count as f64;
    // One squared sample level gives exact matches the finite PSNR ceiling of this bit depth.
    Ok(10.0 * (peak.powi(2) / mse.max(1.0)).log10())
}

#[cfg(test)]
mod tests;
