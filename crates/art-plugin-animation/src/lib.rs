//! Deterministic CPU sampling for the Animation plugin.

mod schedule;

pub use schedule::{
    sample, Channel, FrameSample, Interpolation, Keyframe, PromptKeyframe, Schedule, ScheduleError,
};
