//! Editing a region of a picture: the redraw area, the cut with context, the stitch, and the checks of each step.

mod area;
mod checks;
mod cut;
mod stitch;
#[cfg(test)]
mod tests;

#[cfg_attr(not(test), expect(unused_imports, reason = "wired by art-region-pipe"))]
pub(crate) use self::{
    area::{area, blend_weights, extent, grow, AreaSettings, Mask, Weights},
    checks::{removed, seamless, untouched_outside, CheckResult},
    cut::{crop, plan_cut, uncrop, Context, Cut},
    stitch::{match_colour, stitch},
};

use art_engine_api::Pixels;

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct RegionError {
    pub(crate) code: &'static str,
    pub(crate) detail: String,
}

impl RegionError {
    fn empty_selection() -> Self {
        Self { code: "region_empty_selection", detail: "The selection has no covered pixels".into() }
    }

    fn size_mismatch(detail: String) -> Self {
        Self { code: "region_size_mismatch", detail }
    }

    fn too_small(detail: impl Into<String>) -> Self {
        Self { code: "region_too_small", detail: detail.into() }
    }
}

impl std::fmt::Display for RegionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.detail)
    }
}

impl std::error::Error for RegionError {}

fn pixel_count((width, height): (u32, u32)) -> Option<usize> {
    if width == 0 || height == 0 {
        return None;
    }
    (width as usize).checked_mul(height as usize)
}

fn require_size(actual: (u32, u32), expected: (u32, u32)) -> Result<(), RegionError> {
    if actual != expected {
        return Err(RegionError::size_mismatch(format!("Expected {}x{}, got {}x{}", expected.0, expected.1, actual.0, actual.1)));
    }
    Ok(())
}

fn require_rgba(pixels: &Pixels) -> Result<(), RegionError> {
    if pixels.channels != 4 {
        return Err(RegionError {
            code: "region_bad_channels",
            detail: format!("Expected four RGBA channels, got {}", pixels.channels),
        });
    }
    let byte_count = pixel_count((pixels.width, pixels.height)).and_then(|count| count.checked_mul(4));
    if byte_count != Some(pixels.data.len()) {
        return Err(RegionError::size_mismatch(format!(
            "{}x{} RGBA does not match {} bytes", pixels.width, pixels.height, pixels.data.len()
        )));
    }
    Ok(())
}
