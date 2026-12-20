//! Offline vision and the reusable resources belonging to one app state.

mod cache;
mod device;
pub(crate) use device::{DeviceRequest, DeviceSettings};
pub(crate) mod edge;
pub(crate) mod erase;
#[cfg(any(test, debug_assertions))]
mod fixture;
mod pipeline;
mod sam3;
mod session;
mod vulkan;
#[cfg(test)]
mod tests;

use std::{borrow::Cow, path::{Path, PathBuf}, sync::Arc};

use art_engine_api::Pixels;
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;

use crate::{app::Localize, library::LibraryError};

use self::cache::{DepthCache, Encodings};

// External tensor data of an approved graph lives beside it, listed in `data` with exact length and SHA-256.
#[derive(Clone, Eq, PartialEq)]
pub(crate) struct DataFile {
    pub(crate) name: &'static str,
    pub(crate) byte_len: u64,
    pub(crate) sha256: [u8; 32],
}

#[derive(Clone)]
pub(crate) struct Graph {
    pub(crate) role: &'static str,
    pub(crate) revision: &'static str,
    pub(crate) path: PathBuf,
    pub(crate) byte_len: u64,
    pub(crate) sha256: [u8; 32],
    pub(crate) data: Vec<DataFile>,
}

pub(crate) enum TensorValues {
    F32(Vec<f32>),
    I64(Vec<i64>),
}

impl From<Vec<f32>> for TensorValues {
    fn from(values: Vec<f32>) -> Self {
        Self::F32(values)
    }
}

impl From<Vec<i64>> for TensorValues {
    fn from(values: Vec<i64>) -> Self {
        Self::I64(values)
    }
}

pub(crate) struct TensorInput {
    pub(crate) name: &'static str,
    pub(crate) shape: Vec<usize>,
    pub(crate) values: TensorValues,
}

pub(crate) type TensorOutput = (Vec<usize>, Vec<f32>);
pub(crate) type RunGraph = dyn Fn(&str, Vec<TensorInput>, &[&str]) -> Result<Vec<TensorOutput>, VisionError> + Send + Sync;

pub(crate) type GraphAdapter = Box<dyn FnOnce(Box<RunGraph>) -> Box<dyn VisionBackend> + Send>;

pub(crate) struct VettedGraphs {
    pub(crate) capabilities: Capabilities,
    pub(crate) graphs: Vec<Graph>,
    pub(crate) adapter: GraphAdapter,
}

// File lengths are a cheap completeness check at startup. The session loader
// still verifies the exact SHA-256 before any graph or external data is used.
fn installed(path: &Path, bytes: u64) -> bool {
    path.metadata().is_ok_and(|m| m.is_file() && m.len() == bytes)
}

impl VettedGraphs {
    fn complete(&self) -> bool {
        self.graphs.iter().all(|graph| installed(&graph.path, graph.byte_len)
            && graph.data.iter().all(|data| graph.path.parent()
                .is_some_and(|dir| installed(&dir.join(data.name), data.byte_len))))
    }
}

pub(crate) struct Vision {
    backend: Option<Box<dyn VisionBackend>>,
    text_backend: Option<Box<dyn VisionBackend>>,
    status: Status,
    encodings: Encodings,
    depth_cache: DepthCache,
    pub(crate) admission: Arc<Semaphore>,
}

impl Vision {
    pub(crate) fn new(approved: Option<VettedGraphs>) -> Self {
        Self::configured(
            approved,
            cfg!(any(test, debug_assertions)) && std::env::var_os("ART_STUDIO_MOCK_ENGINE").is_some_and(|value| value == "1"),
        )
    }

    #[cfg(test)]
    pub(crate) fn load_on(models_root: &Path, cuda: bool) -> Self {
        Self::load_plan(models_root, Arc::new(session::SessionPlan::new(cuda, false)))
    }

    pub(crate) fn load_configured(models_root: &Path, device: &DeviceSettings) -> Self {
        Self::load_plan(models_root, device.plan.clone())
    }

    fn load_plan(models_root: &Path, plan: Arc<session::SessionPlan>) -> Self {
        let edge = edge::vetted_on(models_root, plan.uses_cuda()).filter(VettedGraphs::complete);
        let sam3 = sam3::vetted(models_root).filter(|graphs| graphs.complete() && sam3::tokenizer_installed(models_root));
        if edge.is_none() && sam3.is_none() {
            return Self::new(None);
        }
        let mut capabilities = Capabilities::default();
        let mut backend = None;
        let mut text_backend = None;
        for approved in [edge, sam3].into_iter().flatten() {
            let granted = approved.capabilities;
            capabilities.points |= granted.points;
            capabilities.text |= granted.text;
            capabilities.background |= granted.background;
            capabilities.depth |= granted.depth;
            let bound = approved.bind_plan(plan.clone());
            if granted.text && backend.is_some() {
                text_backend = Some(bound);
            } else if backend.is_none() {
                backend = Some(bound);
            } else {
                return Self::with_backend(None, EngineMode::Unavailable, Capabilities::default());
            }
        }
        Self::with_backends(backend, text_backend, EngineMode::Onnx, capabilities)
    }

    fn configured(approved: Option<VettedGraphs>, mock: bool) -> Self {
        let live = approved.is_some();
        if let Some(approved) = approved.filter(|approved| !approved.graphs.is_empty()) {
            let capabilities = approved.capabilities;
            return Self::with_backend(Some(approved.bind()), EngineMode::Onnx, capabilities);
        }
        #[cfg(any(test, debug_assertions))]
        if !live && mock {
            return Self::with_backend(Some(Box::new(fixture::FixtureBackend)), EngineMode::Fixture, Capabilities {
                points: true, text: true, background: true, depth: true,
            });
        }
        let _ = (live, mock);
        Self::with_backend(None, EngineMode::Unavailable, Capabilities::default())
    }

    fn with_backend(backend: Option<Box<dyn VisionBackend>>, mode: EngineMode, capabilities: Capabilities) -> Self {
        Self::with_backends(backend, None, mode, capabilities)
    }

    fn with_backends(
        backend: Option<Box<dyn VisionBackend>>,
        text_backend: Option<Box<dyn VisionBackend>>,
        mode: EngineMode,
        capabilities: Capabilities,
    ) -> Self {
        Self {
            backend,
            text_backend,
            status: Status { backend: mode, capabilities },
            encodings: Encodings::default(),
            depth_cache: DepthCache::default(),
            admission: Arc::new(Semaphore::new(2)),
        }
    }

    pub(crate) fn selection_models(&self) -> Vec<&'static str> {
        if self.status.backend != EngineMode::Onnx { return Vec::new(); }
        [&self.backend, &self.text_backend].into_iter().filter_map(|item| {
            match item.as_deref()?.identity() {
                edge::IDENTITY => Some("EdgeTAM"),
                edge::TINY => Some("SAM 2.1 Tiny"),
                sam3::IDENTITY => Some("SAM 3"),
                _ => None,
            }
        }).collect()
    }

    pub(crate) fn supports_points(&self) -> bool {
        self.status.capabilities.points
    }

    #[cfg(test)]
    pub(crate) fn fixture() -> Self {
        Self::configured(None, true)
    }

    pub(crate) fn status(&self) -> &Status {
        &self.status
    }

    fn backend(&self, supported: bool) -> Result<&dyn VisionBackend, VisionError> {
        self.backend.as_deref().filter(|_| supported).ok_or_else(VisionError::unavailable)
    }

    fn text_backend(&self) -> Result<&dyn VisionBackend, VisionError> {
        self.text_backend.as_deref().or(self.backend.as_deref()).filter(|_| self.status.capabilities.text)
            .ok_or_else(VisionError::unavailable)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum EngineMode {
    Fixture,
    Onnx,
    Unavailable,
}

#[derive(Clone, Copy, Default, Serialize)]
pub(crate) struct Capabilities {
    pub(crate) points: bool,
    pub(crate) text: bool,
    pub(crate) background: bool,
    pub(crate) depth: bool,
}

#[derive(Serialize)]
pub(crate) struct Status {
    backend: EngineMode,
    #[serde(flatten)]
    capabilities: Capabilities,
}

pub(crate) trait VisionBackend: Send + Sync {
    fn identity(&self) -> &str;
    fn encode(&self, pixels: &Pixels) -> Result<Embedding, VisionError>;
    fn select(&self, embedding: &Embedding, points: &[Point], area: Option<BoxPrompt>) -> Result<Vec<MaskScores>, VisionError>;
    fn text(&self, embedding: &Embedding, text: &str) -> Result<Vec<MaskScores>, VisionError>;
    fn foreground(&self, pixels: &Pixels, mode: BackgroundMode) -> Result<MaskScores, VisionError>;
    fn depth(&self, pixels: &Pixels) -> Result<DepthScores, VisionError>;
}

pub(crate) struct Grid {
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) values: Vec<f32>,
}

pub(crate) struct Embedding {
    pub(crate) source_size: (u32, u32),
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) values: Box<[f32]>,
}

// Score grids span the unpadded source extent, even when their resolution differs.
pub(crate) struct MaskScores(pub(crate) Grid);

pub(crate) struct DepthScores {
    pub(crate) grid: Grid,
    pub(crate) near_is_high: bool,
}

pub(crate) const MAX_POINTS: usize = 32;
pub(crate) const MAX_TEXT_BYTES: usize = 512;
const MAX_SIDE: u32 = 4096;
const MAX_PIXELS: usize = 16_777_216;
const MAX_MASKS: usize = 32;

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Point {
    pub(crate) x: u32,
    pub(crate) y: u32,
    pub(crate) label: PointLabel,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PointLabel {
    Positive,
    Negative,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BoxPrompt {
    pub(crate) x: u32,
    pub(crate) y: u32,
    pub(crate) width: u32,
    pub(crate) height: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum BackgroundMode {
    Fast,
    Precise,
    Text,
}

#[derive(Clone, Debug)]
pub(crate) struct VisionError {
    pub(crate) code: &'static str,
    detail: Cow<'static, str>,
}

impl VisionError {
    pub(crate) fn invalid(detail: impl Into<Cow<'static, str>>) -> Self {
        Self { code: "vision_invalid", detail: detail.into() }
    }

    pub(crate) fn failed(detail: &'static str) -> Self {
        Self { code: "vision_failed", detail: detail.into() }
    }

    pub(crate) fn busy() -> Self {
        Self { code: "vision_busy", detail: "admission".into() }
    }

    pub(crate) fn unavailable() -> Self {
        Self { code: "vision_unavailable", detail: "backend".into() }
    }
}

impl Localize for VisionError {
    fn localize(&self) -> String {
        match self.code {
            "vision_invalid" => t!("vision-invalid", detail = self.detail.to_string()),
            "vision_unavailable" => t!("vision-unavailable"),
            "vision_busy" => t!("vision-busy"),
            "work_not_found" => LibraryError::NotFound(self.detail.to_string()).localize(),
            _ => t!("vision-failed", detail = self.detail.to_string()),
        }
    }
}

impl From<LibraryError> for VisionError {
    fn from(error: LibraryError) -> Self {
        match error {
            LibraryError::NotFound(id) => Self { code: "work_not_found", detail: id.into() },
            _ => Self::failed("library image"),
        }
    }
}

fn pixel_count(width: u32, height: u32) -> Option<usize> {
    let count = (width as usize).checked_mul(height as usize)?;
    (width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE && count <= MAX_PIXELS).then_some(count)
}
