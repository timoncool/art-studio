//! Deterministic CPU sampling for the Animation plugin.

mod deforum;
mod parseq;
mod schedule;

pub use deforum::parse_deforum;
pub use parseq::parse_parseq;

pub use schedule::{
    sample, Channel, FrameSample, Interpolation, Keyframe, PromptKeyframe, Schedule, ScheduleError,
};
