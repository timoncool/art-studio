//! Deterministic CPU sampling for the Animation plugin.

mod deforum;
mod mcp;
mod parseq;
pub(crate) mod preview_sequence;
pub(crate) mod render_plan;
mod schedule;

pub use deforum::parse_deforum;
pub use mcp::serve;
pub use parseq::parse_parseq;

pub use schedule::{
    sample, Channel, FrameSample, Interpolation, Keyframe, PromptKeyframe, Schedule, ScheduleError,
};
