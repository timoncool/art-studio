//! Upscaling: tiles with overlap and seams, and detection layouts for detailing zones.

#[allow(dead_code)]
mod calibration;
mod openmodeldb;
mod service;
mod tiles;
mod yolo;

#[allow(unused_imports)]
pub(crate) use calibration::{Calibration, CalibrationCrop, CalibrationRequest};
#[allow(unused_imports)]
pub(crate) use service::calibrate;
pub(crate) use openmodeldb::{CatalogueQuery, catalogue};
pub(crate) use service::{Enlargement, Failure, RequestKind, UpscaleZones, enqueue, replay};
pub(crate) use service::{UpscaleRecord, enqueue_recorded};

#[cfg(test)]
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
    pub(crate) fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self { code, detail: detail.into() }
    }
}

impl crate::app::Localize for UpscaleError {
    fn localize(&self) -> String {
        let detail = self.detail.clone();
        match self.code {
            "upscale_request_failed" | "upscale_invalid_tiles" => t!("upscale-request-failed", detail = detail),
            "upscale_method_unavailable" => t!("upscale-method-unavailable", detail = detail),
            "upscale_zone_invalid" | "yolo_unknown_layout" => t!("upscale-zone-invalid", detail = detail),
            "upscale_zone_review" => t!("upscale-zone-review", detail = detail),
            "upscale_catalogue_invalid" => t!("upscale-catalogue-invalid", detail = detail),
            "upscale_catalogue_unsupported" => t!("upscale-catalogue-unsupported", detail = detail),
            _ => t!("upscale-request-invalid", detail = detail),
        }
    }
}

#[cfg(test)]
mod tests;
