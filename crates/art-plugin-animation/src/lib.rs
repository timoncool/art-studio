//! Deterministic CPU sampling for the Animation plugin.

mod deforum;
mod formula;
mod mcp;
mod parseq;
pub(crate) mod preview_sequence;
pub(crate) mod render_plan;
mod schedule;

pub use deforum::parse_deforum;
pub use mcp::serve;
pub use parseq::parse_parseq;
pub use preview_sequence::{PreviewFrame, PreviewSequence, PreviewSequenceError};
pub use render_plan::{FrameRate, RenderPlan, RenderPlanError};

pub use schedule::{
    sample, sample_with_audio, AudioFeatures, AudioTrack, Channel, FrameSample, Interpolation,
    Keyframe, PromptKeyframe, Schedule, ScheduleError,
};
