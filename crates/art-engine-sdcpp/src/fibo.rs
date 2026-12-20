//! Fibo 2.0 conditions on a masked *reference*, not on a mask in latent space.
//! Equivalent to leejet/stable-diffusion.cpp#2215, before VAE and vision crops.
use super::{bad, BTreeMap, EngineError, Operation, PathBuf, Request};

pub(super) const THRESHOLD: u8 = 128;

/// The region picker must distinguish model conditioning from generic latent masking.
/// Use the resolved slots of this actual quantization, not just the catalogue entry.
pub fn model_specific_inpaint(family: &str, vision_projector: bool) -> bool {
    vision_projector && is_fibo_family(family)
}

fn is_fibo_family(family: &str) -> bool {
    matches!(family, "fibo2-dev" | "fibo2-edit-turbo")
}

pub(super) fn is_fibo(request: &Request) -> bool {
    is_fibo_family(&request.family)
}

pub(super) fn masked_reference(request: &Request, parts: &BTreeMap<String, PathBuf>) -> Result<bool, EngineError> {
    if !is_fibo(request) || request.operation != Operation::Fill {
        return Ok(false);
    }
    let source = &request.source.as_ref().ok_or_else(|| bad("source", "Fibo fill needs a source"))?.image;
    let mask = &request.mask.as_ref().ok_or_else(|| bad("mask", "Fibo fill needs a mask"))?.image;
    if (source.width, source.height) != (request.width, request.height) {
        return Err(bad("source", "the source is not the size of the request"));
    }
    let pixels = (source.width as usize).checked_mul(source.height as usize);
    if mask.channels != 1 || (mask.width, mask.height) != (source.width, source.height) || pixels != Some(mask.data.len()) {
        return Err(bad("mask", "one byte per pixel, the size of the source"));
    }
    if !matches!(source.channels, 1 | 3 | 4)
        || pixels.and_then(|n| n.checked_mul(source.channels as usize)) != Some(source.data.len())
    {
        return Err(bad("source", "invalid Fibo source raster"));
    }
    // The Studio GGUF encoder uses a separate vision projector. Preserve the
    // existing latent fill if it is missing, if there are additional references
    // or if thresholding a faint selection would remove it entirely.
    Ok(model_specific_inpaint(&request.family, parts.contains_key("llm_vision")) && request.references.is_empty() && mask.data.iter().any(|&v| v >= THRESHOLD))
}

pub(super) fn prepare(rgb: &mut [u8], mask: &[u8]) {
    for (pixel, &value) in rgb.as_chunks_mut::<3>().0.iter_mut().zip(mask) {
        if value >= THRESHOLD {
            pixel.fill(128);
        }
    }
}

#[test]
fn fibo_threshold_and_grey_are_exact() {
    let mut pixels = [13; 12];
    prepare(&mut pixels, &[0, 127, 128, 255]);
    assert_eq!(pixels, [13, 13, 13, 13, 13, 13, 128, 128, 128, 128, 128, 128]);
}
