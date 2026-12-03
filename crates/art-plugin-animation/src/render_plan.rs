//! Pure preflight for a render using one sample per scheduled frame.

use std::{num::NonZeroU32, ops::Range};

use thiserror::Error;

use crate::{Schedule, ScheduleError};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FrameRate {
    pub numerator: NonZeroU32,
    pub denominator: NonZeroU32,
}

impl FrameRate {
    pub fn new(numerator: u32, denominator: u32) -> Result<Self, RenderPlanError> {
        Ok(Self {
            numerator: NonZeroU32::new(numerator).ok_or(RenderPlanError::FrameRate)?,
            denominator: NonZeroU32::new(denominator).ok_or(RenderPlanError::FrameRate)?,
        })
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum RenderPlanError {
    #[error(transparent)]
    Schedule(#[from] ScheduleError),
    #[error("frame rate numerator and denominator must be positive")]
    FrameRate,
    #[error("render width and height must be positive")]
    Dimensions,
    #[error("total pixel work exceeds the supported range")]
    PixelWorkOverflow,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RenderPlan {
    frame_count: u32,
    frame_rate: FrameRate,
    dimensions: [NonZeroU32; 2],
    total_pixels: u64,
}

impl RenderPlan {
    pub fn new(
        schedule: &Schedule,
        frame_rate: FrameRate,
        width: u32,
        height: u32,
    ) -> Result<Self, RenderPlanError> {
        schedule.validate()?;
        let dimensions = [
            NonZeroU32::new(width).ok_or(RenderPlanError::Dimensions)?,
            NonZeroU32::new(height).ok_or(RenderPlanError::Dimensions)?,
        ];
        let frame_count = schedule.max_frames;
        // A single frame fits in u64 because both dimensions are u32.
        let total_pixels = (u64::from(width) * u64::from(height))
            .checked_mul(u64::from(frame_count))
            .ok_or(RenderPlanError::PixelWorkOverflow)?;
        Ok(Self {
            frame_count,
            frame_rate,
            dimensions,
            total_pixels,
        })
    }

    pub fn frame_count(&self) -> u32 {
        self.frame_count
    }

    pub fn sample_frames(&self) -> Range<u32> {
        0..self.frame_count
    }

    pub fn frame_rate(&self) -> FrameRate {
        self.frame_rate
    }

    /// The exact duration in seconds as a numerator and a nonzero denominator.
    #[cfg(test)]
    pub fn duration_seconds(&self) -> (u64, NonZeroU32) {
        (
            u64::from(self.frame_count) * u64::from(self.frame_rate.denominator.get()),
            self.frame_rate.numerator,
        )
    }

    pub fn dimensions(&self) -> [NonZeroU32; 2] {
        self.dimensions
    }

    #[cfg(test)]
    pub fn total_pixels(&self) -> u64 {
        self.total_pixels
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{parse_deforum, sample};
    use serde_json::json;

    fn three_key_schedule() -> Schedule {
        parse_deforum(json!({
            "max_frames": 60,
            "angle": "0:(0), 20:(40), 59:(60)",
            "rotation_3d_x": "0:(-10), 20:(5), 59:(9)",
            "translation_y": "0:(2), 59:(3)",
            "zoom": "0:(1), 59:(2)",
            "animation_prompts": {"0": "early", "20": "late"}
        }))
        .unwrap()
    }

    #[test]
    fn plans_and_samples_all_sixty_frames_at_exact_rate() {
        let schedule = three_key_schedule();
        let rate = FrameRate::new(30_000, 1001).unwrap();
        let plan = RenderPlan::new(&schedule, rate, 1920, 1080).unwrap();
        assert_eq!(plan.frame_count(), 60);
        assert_eq!(plan.sample_frames(), 0..60);
        assert_eq!(plan.frame_rate(), rate);
        assert_eq!(plan.duration_seconds(), (60_060, rate.numerator));
        assert_eq!(plan.dimensions().map(NonZeroU32::get), [1920, 1080]);
        assert_eq!(plan.total_pixels(), 124_416_000);

        let samples: Vec<_> = plan
            .sample_frames()
            .map(|frame| sample(&schedule, frame).unwrap())
            .collect();
        assert_eq!(samples[0].angle_degrees, 0.0);
        assert_eq!(samples[19].prompt.as_deref(), Some("early"));
        assert_eq!(samples[20].angle_degrees, 40.0);
        assert_eq!(samples[20].prompt.as_deref(), Some("late"));
        assert_eq!(samples[59].angle_degrees, 60.0);
        assert!(matches!(
            sample(&schedule, plan.frame_count()),
            Err(ScheduleError::SampleFrame { frame: 60, .. })
        ));
    }

    #[test]
    fn rejects_invalid_schedule_rate_and_dimensions() {
        assert_eq!(FrameRate::new(0, 1), Err(RenderPlanError::FrameRate));
        assert_eq!(FrameRate::new(24, 0), Err(RenderPlanError::FrameRate));
        let rate = FrameRate::new(24, 1).unwrap();
        let mut schedule = three_key_schedule();
        for (width, height) in [(0, 1), (1, 0)] {
            assert_eq!(
                RenderPlan::new(&schedule, rate, width, height),
                Err(RenderPlanError::Dimensions)
            );
        }
        for count in [0, 10_001] {
            schedule.max_frames = count;
            assert_eq!(
                RenderPlan::new(&schedule, rate, 1, 1),
                Err(RenderPlanError::Schedule(ScheduleError::FrameCount(count)))
            );
        }
    }

    #[test]
    fn checks_total_pixel_work_across_frames() {
        let mut schedule = Schedule {
            max_frames: 1,
            tracks: Default::default(),
            prompts: Vec::new(),
        };
        let rate = FrameRate::new(1, 1).unwrap();
        let side = u32::MAX;
        let plan = RenderPlan::new(&schedule, rate, side, side).unwrap();
        assert_eq!(plan.total_pixels(), u64::from(side).pow(2));
        schedule.max_frames = 2;
        assert_eq!(
            RenderPlan::new(&schedule, rate, side, side),
            Err(RenderPlanError::PixelWorkOverflow)
        );
    }
}
