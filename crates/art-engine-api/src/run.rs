use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::EngineError;
use crate::manifest::{EngineManifest, Family};
use crate::pixels::Pixels;
use crate::request::Request;

/// Batch slots follow the supplied seeds exactly, including intentional duplicates.
pub fn validate_batch(request: &Request, seeds: &[u64]) -> Result<(), EngineError> {
    if !(1..=64).contains(&seeds.len()) {
        return Err(EngineError::OutOfRange { field: "batch_size".into(), min: Some(1.0), max: Some(64.0) });
    }
    if seeds[0] != request.seed {
        return Err(EngineError::BadRequest { field: "batch_seeds".into(), detail: "the first seed must match the request".into() });
    }
    Ok(())
}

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

    /// A variant of a planned request with only its active second pass removed.
    fn without_second_pass(&self, _family: &Family, _request: &Request) -> Result<Option<Request>, EngineError> {
        Ok(None)
    }

    fn load(&self, set: &ModelSet, budget: &MemoryBudget) -> Result<(), EngineError>;

    /// No user VRAM limit: adapters with native placement may query the device
    /// at allocation time instead of treating a planning snapshot as a hard cap.
    fn load_auto(&self, set: &ModelSet, estimate: &MemoryBudget) -> Result<(), EngineError> {
        self.load(set, estimate)
    }

    fn unload(&self);

    /// Whether the engine's native library is mapped into the process for the rest of the run: `unload` does not
    /// release it, and its files cannot be replaced while it is.
    fn library_in_use(&self) -> bool {
        false
    }

    fn loaded(&self) -> Option<Loaded>;

    /// Makes one picture. Progress never goes back; a cancelled run ends with [`EngineError::Cancelled`].
    fn run(&self, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError>;

    /// Request-level eligibility, without loading a model. The actual runtime
    /// may still reject an unsupported network or older native ABI.
    fn supports_batch(&self, _request: &Request) -> bool { false }
    fn batch_limit(&self, request: &Request) -> u32 { if self.supports_batch(request) { 64 } else { 1 } }

    /// One joint pass, not repeated calls to run. Results are ordered by zero-based
    /// preview index. A short successful response contains only a completed prefix.
    fn run_batch(&self, request: &Request, seeds: &[u64], cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Vec<Output>, EngineError> {
        validate_batch(request, seeds)?;
        match seeds.len() {
            1 => self.run(request, cancel, sink).map(|output| vec![output]),
            _ => Err(EngineError::Unsupported { family: request.family.clone(), feature: "batch_size".into() }),
        }
    }

    /// Identifies the loaded build that produced this output. Override when the manifest version is only a display label.
    fn run_build(&self, _output: &Output) -> Option<String> {
        let version = self.describe().version;
        (!version.trim().is_empty()).then_some(version)
    }

    /// Recovers the revision from a historical row without consulting the installed engine.
    fn recorded_build<'a>(&self, version: Option<&'a str>, _settings: Option<&'a Map<String, Value>>) -> Option<&'a str> {
        version.filter(|version| !version.trim().is_empty())
    }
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
    /// What kind of file it is, in the program's terms.
    pub role: Role,
    /// The engine's own name of the place the file takes, where a family has several files of one role
    /// (two diffusion models, a projector beside the text encoder).
    pub slot: String,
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
    /// Card memory for admission. With offload this may be the budget, not estimated consumption.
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
    /// Transfer a detached frame without another RGB copy. Borrowing sinks remain compatible.
    fn preview_owned(&mut self, image: Pixels) { self.preview(&image); }
    /// The index is local to this joint pass. Legacy viewers follow one image.
    fn preview_batch(&mut self, index: u32, image: Pixels) {
        if index == 0 { self.preview_owned(image); }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CancelKind {
    /// Stop now and drop the picture.
    Abandon,
    /// Finish what is being decoded, start nothing new.
    AfterCurrent,
}

type Told = Box<dyn Fn(CancelKind) + Send + Sync>;

#[derive(Default)]
struct CancelState {
    asked: AtomicU8,
    told: Mutex<Option<Told>>,
}

/// The cancellation of one run, shared between the caller and the engine. An engine either polls it between
/// its steps or, where its library is stopped from another thread, watches it.
#[derive(Clone, Default)]
pub struct CancelFlag(Arc<CancelState>);

impl CancelFlag {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn request(&self, kind: CancelKind) {
        let value = match kind {
            CancelKind::Abandon => 2,
            CancelKind::AfterCurrent => 1,
        };
        if self.0.asked.fetch_max(value, Ordering::SeqCst) < value {
            if let Some(told) = self.0.told.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref() {
                told(kind);
            }
        }
    }

    pub fn requested(&self) -> Option<CancelKind> {
        match self.0.asked.load(Ordering::SeqCst) {
            0 => None,
            1 => Some(CancelKind::AfterCurrent),
            _ => Some(CancelKind::Abandon),
        }
    }

    pub fn abandoned(&self) -> bool {
        self.requested() == Some(CancelKind::Abandon)
    }

    /// Calls `told` from the thread that asks for a stop, at once if one was already asked for, until the
    /// returned guard is dropped. A stop asked for while the watch is being set may reach `told` twice.
    pub fn watch(&self, told: impl Fn(CancelKind) + Send + Sync + 'static) -> Watch {
        let mut slot = self.0.told.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(kind) = self.requested() {
            told(kind);
        }
        *slot = Some(Box::new(told));
        Watch(self.clone())
    }
}

impl std::fmt::Debug for CancelFlag {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "CancelFlag({:?})", self.requested())
    }
}

/// Keeps a [`CancelFlag::watch`] alive: after the drop nothing is told.
pub struct Watch(CancelFlag);

impl Drop for Watch {
    fn drop(&mut self) {
        *self.0 .0.told.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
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
    /// How the peak was seen: `engine` (the engine counted what its own run held; the test engine does), or, set
    /// by the host for an engine that does not measure, `process` (the driver's count of the program's process)
    /// or `card` (the card's memory in use above what other programs held). `None` where there is no peak.
    pub peak_source: Option<&'static str>,
    /// The settings the engine really used, by its own keys, without any path of this computer.
    pub settings: Map<String, Value>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heard() -> (Arc<Mutex<Vec<CancelKind>>>, impl Fn(CancelKind) + Send + Sync + 'static) {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let into = heard.clone();
        (heard, move |kind| into.lock().unwrap().push(kind))
    }

    #[test]
    fn a_stronger_stop_replaces_a_weaker_one_and_never_the_other_way() {
        let cancel = CancelFlag::new();
        assert_eq!(cancel.requested(), None);
        cancel.request(CancelKind::AfterCurrent);
        assert_eq!(cancel.requested(), Some(CancelKind::AfterCurrent));
        cancel.request(CancelKind::Abandon);
        cancel.request(CancelKind::AfterCurrent);
        assert!(cancel.abandoned());
    }

    #[test]
    fn a_watch_is_told_of_a_stop_at_once_and_of_nothing_after_its_drop() {
        let cancel = CancelFlag::new();
        let (first, told) = heard();
        let watch = cancel.watch(told);
        cancel.clone().request(CancelKind::AfterCurrent);
        cancel.request(CancelKind::AfterCurrent);
        assert_eq!(*first.lock().unwrap(), [CancelKind::AfterCurrent]);
        drop(watch);
        cancel.request(CancelKind::Abandon);
        assert_eq!(first.lock().unwrap().len(), 1);

        let (late, told) = heard();
        let _watch = cancel.watch(told);
        assert_eq!(*late.lock().unwrap(), [CancelKind::Abandon]);
    }
}
