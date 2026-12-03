mod projection;

pub(crate) use projection::{project, Camera, EncodedProjection, ProjectionError};

#[cfg(test)]
mod tests;
