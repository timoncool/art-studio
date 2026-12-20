use art_engine_api::Pixels;

use super::{require_rgba, require_size, Mask, RegionError};

#[derive(Debug, PartialEq)]
pub(crate) struct CheckResult {
    pub(crate) passed: bool,
    pub(crate) value: f64,
    pub(crate) limit: f64,
    pub(crate) name: &'static str,
}

pub(crate) fn untouched_outside(source: &Pixels, result: &Pixels, area: &Mask) -> Result<CheckResult, RegionError> {
    require_rgba(source)?;
    require_rgba(result)?;
    require_size((source.width, source.height), area.size())?;
    require_size((result.width, result.height), area.size())?;

    let (source_pixels, _) = source.data.as_chunks::<4>();
    let (result_pixels, _) = result.data.as_chunks::<4>();
    let changed = source_pixels
        .iter()
        .zip(result_pixels)
        .zip(area.data())
        .filter(|&((before, after), &covered)| covered == 0 && before != after)
        .count();
    Ok(CheckResult { passed: changed == 0, value: changed as f64, limit: 0.0, name: "untouched_outside" })
}
