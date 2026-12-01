use art_engine_api::Pixels;

use super::area::{nearest_pixels, squared_distance};
use super::{require_rgba, require_size, Mask, RegionError};

#[derive(Debug, PartialEq)]
pub(crate) struct CheckResult {
    pub(crate) passed: bool,
    pub(crate) value: f64,
    pub(crate) limit: f64,
    pub(crate) name: &'static str,
}

pub(crate) fn removed(old: &Mask, new_at_point: &Mask) -> Result<CheckResult, RegionError> {
    require_size(new_at_point.size(), old.size())?;
    let mut old_coverage = 0_u64;
    let mut overlap = 0_u64;
    for (&old, &new) in old.data().iter().zip(new_at_point.data()) {
        old_coverage += u64::from(old);
        overlap += u64::from(old.min(new));
    }
    if old_coverage == 0 {
        return Err(RegionError::empty_selection());
    }
    let value = overlap as f64 / old_coverage as f64;
    let limit = 0.20;
    Ok(CheckResult { passed: value < limit, value, limit, name: "removed" })
}

pub(crate) fn seamless(result: &Pixels, area: &Mask) -> Result<CheckResult, RegionError> {
    require_rgba(result)?;
    require_size((result.width, result.height), area.size())?;
    if area.bounds().is_none() {
        return Err(RegionError::empty_selection());
    }

    let width = result.width as usize;
    let mut differences = 0_u64;
    let mut channels = 0_u64;
    for find_inside in [true, false] {
        let nearest = nearest_pixels(area, find_inside);
        for (index, (&covered, site)) in area.data().iter().zip(nearest).enumerate() {
            if (covered != 0) == find_inside || squared_distance(index, site, width) > 8 * 8 {
                continue;
            }
            let from = &result.data[index * 4..index * 4 + 3];
            let to = &result.data[site * 4..site * 4 + 3];
            differences += from.iter().zip(to).map(|(&a, &b)| u64::from(a.abs_diff(b))).sum::<u64>();
            channels += 3;
        }
    }
    // An area that covers the canvas has no border between source and patch to check.
    let value = if channels == 0 { 0.0 } else { differences as f64 / channels as f64 };
    let limit = 6.0;
    Ok(CheckResult { passed: value <= limit, value, limit, name: "seamless" })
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
