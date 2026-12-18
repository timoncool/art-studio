//! Contract between Art Studio and an image engine.
//!
//! The program knows only this crate: the window, the queue, the MCP tools and every subsystem of the service
//! work with [`Engine`] and the data it describes. Everything specific to one engine lives in its adapter crate.
//! A new engine is a new adapter crate and one line in the service's engine registry.

mod error;
mod manifest;
mod pixels;
mod request;
mod run;
mod validate;

pub use error::{EngineError, Geometry};
pub use manifest::{
    About, Backend, BackendId, Capabilities, ControlKind, Defaults, EngineManifest, Family, MaskSupport, ParamKind, ParamPredicate, ParamSpec, Place, PredicateValue,
    SizeRule, Unavailable,
};
pub use pixels::{Pixels, PreviewLayout};
pub use request::{Control, ExactColour, Lora, Mask, Operation, Reference, RegionCondition, Request, SketchHint, Source, Upscale};
pub use run::{validate_batch, CancelFlag, CancelKind, Engine, Fit, Loaded, MemoryBudget, ModelFile, ModelPart, ModelSet, Output, Plan, Progress, Role, Sink, Stage, Timings, Watch};
pub use validate::validate;
