mod preprocess;

#[allow(unused_imports, reason = "the viewpoint service consumes the depth contract")]
pub(crate) use preprocess::DepthMap;
pub(crate) use preprocess::{pixel_count, prepare_map, ControlError, Kind, Map, Preprocessor};

#[cfg(test)]
mod tests;
