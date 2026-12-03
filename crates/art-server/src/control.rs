mod preprocess;
#[cfg_attr(not(test), expect(dead_code, reason = "viewpoint callers are not registered yet"))]
mod viewpoint;

#[allow(unused_imports, reason = "the viewpoint service consumes the depth contract")]
pub(crate) use preprocess::DepthMap;
pub(crate) use preprocess::{pixel_count, prepare_map, ControlError, Kind, Map, Preprocessor};
#[cfg_attr(not(test), allow(unused_imports, reason = "viewpoint callers are not registered yet"))]
pub(crate) use viewpoint::{project_viewpoint, CameraCalibration, CameraPose, ViewpointProjection};

#[cfg(test)]
mod tests;
