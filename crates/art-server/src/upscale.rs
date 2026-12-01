//! Upscaling: tiles with overlap and seams, and detection layouts for detailing zones.

mod tiles;
mod yolo;

#[cfg_attr(not(test), expect(unused_imports, reason = "facade for art-upscale-svc"))]
pub(crate) use self::{
    tiles::{Scale, Tile, assemble, plan, seam_weights, target_size},
    yolo::{Detection, Layout, Letterbox, decode, layout, letterbox},
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct UpscaleError {
    pub(crate) code: &'static str,
    pub(crate) detail: String,
}

impl UpscaleError {
    fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self { code, detail: detail.into() }
    }
}

#[cfg(test)]
mod tests;
