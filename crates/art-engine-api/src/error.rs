use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Geometry {
    pub width: u32,
    pub height: u32,
}

/// Why an engine refused or failed. Every variant has a stable code the window translates; an engine never
/// answers a request it cannot honour by quietly doing something else.
#[derive(Clone, Debug, Serialize, Deserialize, thiserror::Error, PartialEq)]
pub enum EngineError {
    #[error("{family} cannot {feature}")]
    Unsupported { family: String, feature: String },
    #[error("the engine does not know the family {family}")]
    UnknownFamily { family: String },
    #[error("{requested:?} is not a size {family} accepts; {alternative:?} is")]
    GeometryRefused { family: String, requested: Geometry, alternative: Geometry },
    #[error("bad request: {field}: {detail}")]
    BadRequest { field: String, detail: String },
    /// A number outside what its field takes; a bound that is `None` is not one of the field's.
    #[error("bad request: {field}: outside {min:?} to {max:?}")]
    OutOfRange { field: String, min: Option<f64>, max: Option<f64> },
    #[error("no model is loaded")]
    NotLoaded,
    #[error("the model file is missing: {path}")]
    MissingFile { path: String },
    #[error("this is not a file the engine reads: {path}: {detail}")]
    UnreadableFile { path: String, detail: String },
    #[error("not enough memory: {needed_bytes} bytes needed, {budget_bytes} in the budget")]
    OutOfMemory { needed_bytes: u64, budget_bytes: u64 },
    #[error("cancelled")]
    Cancelled,
    #[error("the engine is not available: {code}: {detail}")]
    Unavailable { code: String, detail: String },
    #[error("the LoRA {path} does not fit {family}: {detail}")]
    LoraNotMatching { path: String, family: String, detail: String },
    #[error("the engine applied no tensor of the LoRA {path}")]
    LoraNotApplied { path: String },
    #[error("the engine failed: {code}: {detail}")]
    Backend { code: String, detail: String },
}

impl EngineError {
    pub fn code(&self) -> &'static str {
        match self {
            EngineError::Unsupported { .. } => "unsupported",
            EngineError::UnknownFamily { .. } => "unknown_family",
            EngineError::GeometryRefused { .. } => "geometry_refused",
            EngineError::BadRequest { .. } | EngineError::OutOfRange { .. } => "bad_request",
            EngineError::NotLoaded => "not_loaded",
            EngineError::MissingFile { .. } => "missing_file",
            EngineError::UnreadableFile { .. } => "unreadable_file",
            EngineError::OutOfMemory { .. } => "out_of_memory",
            EngineError::Cancelled => "cancelled",
            EngineError::Unavailable { .. } => "engine_unavailable",
            EngineError::LoraNotMatching { .. } => "lora_not_matching",
            EngineError::LoraNotApplied { .. } => "lora_not_applied",
            EngineError::Backend { code, .. } if code == "device_lost" => "device_lost",
            EngineError::Backend { .. } => "engine_failed",
        }
    }
}
