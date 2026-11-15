use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::EngineError;
use crate::manifest::EngineManifest;
use crate::pixels::Pixels;
use crate::request::Request;

/// An image engine behind the contract.
///
/// The service owns the order of calls: `plan` before `load`, `load` before `run`, one `run` at a time. An
/// engine never downloads anything and never starts a load on its own: reading `describe` or `loaded` loads
/// nothing.
pub trait Engine: Send + Sync {
    fn describe(&self) -> EngineManifest;

    /// What a file is, by its header and not by its name.
    fn probe(&self, path: &Path) -> Result<ModelFile, EngineError>;

    /// Memory and time of `request` on `set` before anything is loaded.
    fn plan(&self, set: &ModelSet, request: &Request, budget: &MemoryBudget) -> Result<Plan, EngineError>;

    fn load(&self, set: &ModelSet, budget: &MemoryBudget) -> Result<(), EngineError>;

    fn unload(&self);

    fn loaded(&self) -> Option<Loaded>;

    /// Makes one picture. Progress never goes back; a cancelled run ends with [`EngineError::Cancelled`].
    fn run(&self, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError>;
}

/// The files of one model as the engine loads them.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ModelSet {
    pub id: String,
    pub family: String,
    pub parts: Vec<ModelPart>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ModelPart {
    pub role: Role,
    pub path: PathBuf,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Diffusion,
    TextEncoder,
    Vae,
    PreviewDecoder,
    Upscaler,
    Lora,
    Control,
    Other,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ModelFile {
    pub family: Option<String>,
    pub role: Role,
    pub quant: Option<String>,
    pub bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Loaded {
    pub set: String,
    pub family: String,
    pub vram_bytes: Option<u64>,
}

/// What the arbiter lets the engine take. `vram_bytes` is `None` where there is no card to budget.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct MemoryBudget {
    pub vram_bytes: Option<u64>,
    pub ram_bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Plan {
    pub fit: Fit,
    pub vram_bytes: u64,
    pub ram_bytes: u64,
    /// Seconds for the request once the model is loaded, where the engine can tell.
    pub seconds: Option<f32>,
    /// How the weights are laid out, in the engine's words; shown on the plan line.
    pub strategy: String,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Fit {
    Fits,
    /// Runs, with part of the weights outside the card.
    WithOffload,
    DoesNotFit,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    Loading,
    Encoding,
    Sampling,
    Decoding,
    Upscaling,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
pub struct Progress {
    pub stage: Stage,
    pub step: u32,
    pub steps: u32,
    /// The whole run, 0 to 1, never less than the value before.
    pub fraction: f32,
}

pub trait Sink: Send {
    fn progress(&mut self, progress: Progress);
    fn preview(&mut self, image: &Pixels);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CancelKind {
    /// Stop now and drop the picture.
    Abandon,
    /// Finish what is being decoded, start nothing new.
    AfterCurrent,
}

/// The cancellation of one run, shared between the caller and the engine.
#[derive(Clone, Debug, Default)]
pub struct CancelFlag(Arc<AtomicU8>);

impl CancelFlag {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn request(&self, kind: CancelKind) {
        let value = match kind {
            CancelKind::Abandon => 2,
            CancelKind::AfterCurrent => 1,
        };
        self.0.fetch_max(value, Ordering::SeqCst);
    }

    pub fn requested(&self) -> Option<CancelKind> {
        match self.0.load(Ordering::SeqCst) {
            0 => None,
            1 => Some(CancelKind::AfterCurrent),
            _ => Some(CancelKind::Abandon),
        }
    }

    pub fn abandoned(&self) -> bool {
        self.requested() == Some(CancelKind::Abandon)
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Timings {
    pub load_ms: u64,
    pub steps_ms: u64,
    pub decode_ms: u64,
}

#[derive(Clone, Debug)]
pub struct Output {
    pub image: Pixels,
    pub seed: u64,
    pub timings: Timings,
    pub peak_vram_bytes: Option<u64>,
    /// The settings the engine really used, by its own keys, without any path of this computer.
    pub settings: Map<String, Value>,
}
