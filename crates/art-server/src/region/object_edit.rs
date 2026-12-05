#![allow(dead_code)]

use art_engine_api::Pixels;

use super::{require_rgba, require_size, Mask, RegionError};

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ObjectPlacement {
    // Each rectangle is (left, top, right-exclusive, bottom-exclusive).
    pub(crate) source: (u32, u32, u32, u32),
    pub(crate) destination: (u32, u32, u32, u32),
}

pub(crate) fn plan_object_placement(
    source: &Pixels,
    selection: &Mask,
    (left, top): (i64, i64),
    target_size: Option<(u32, u32)>,
) -> Result<ObjectPlacement, RegionError> {
    require_rgba(source)?;
    require_size(selection.size(), (source.width, source.height))?;
    let (x, y, width, height) = selection.bounds().ok_or_else(RegionError::empty_selection)?;
    let (target_width, target_height) = target_size.unwrap_or((width, height));
    if target_width == 0 || target_height == 0 {
        return Err(RegionError::invalid("Object placement requires a nonzero target size"));
    }

    let outside = || RegionError::invalid("Object placement must fit entirely inside the source canvas");
    let left = u32::try_from(left).map_err(|_| outside())?;
    let top = u32::try_from(top).map_err(|_| outside())?;
    let right = left.checked_add(target_width).ok_or_else(outside)?;
    let bottom = top.checked_add(target_height).ok_or_else(outside)?;
    if right > source.width || bottom > source.height {
        return Err(outside());
    }

    Ok(ObjectPlacement {
        source: (x, y, x + width, y + height),
        destination: (left, top, right, bottom),
    })
}

#[cfg(test)]
mod tests;
