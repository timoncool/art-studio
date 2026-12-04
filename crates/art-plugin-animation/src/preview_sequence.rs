//! Frame samples and their exact playback extents for an animation preview.

use std::num::NonZeroU32;

use thiserror::Error;

use crate::render_plan::RenderPlan;
use crate::schedule::{sample_validated_frame, validate_audio};
use crate::{AudioTrack, FrameSample, Schedule, ScheduleError};

#[derive(Debug, Error, PartialEq, Eq)]
pub enum PreviewSequenceError {
    #[error(transparent)]
    Schedule(#[from] ScheduleError),
    #[error("preview plan has {planned} frames but the schedule has {scheduled}")]
    FrameCount { planned: u32, scheduled: u32 },
}

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct PreviewFrame {
    pub sample: FrameSample,
    pub dimensions: [NonZeroU32; 2],
    /// The inclusive start and exclusive end in seconds over one exact denominator.
    pub time_numerators: [u64; 2],
    pub time_denominator: NonZeroU32,
}

pub struct PreviewSequence<'a> {
    schedule: &'a Schedule,
    plan: RenderPlan,
    audio: Option<&'a AudioTrack>,
}

impl<'a> PreviewSequence<'a> {
    pub fn new(schedule: &'a Schedule, plan: RenderPlan) -> Result<Self, PreviewSequenceError> {
        Self::new_with_audio(schedule, plan, None)
    }

    /// Use optional frame-aligned measurements for formulas in the preview.
    pub fn new_with_audio(
        schedule: &'a Schedule,
        plan: RenderPlan,
        audio: Option<&'a AudioTrack>,
    ) -> Result<Self, PreviewSequenceError> {
        schedule.validate()?;
        validate_audio(audio)?;
        if schedule.max_frames != plan.frame_count() {
            return Err(PreviewSequenceError::FrameCount {
                planned: plan.frame_count(),
                scheduled: schedule.max_frames,
            });
        }
        Ok(Self {
            schedule,
            plan,
            audio,
        })
    }

    pub fn frame(&self, index: u32) -> Result<PreviewFrame, ScheduleError> {
        let sample = sample_validated_frame(self.schedule, index, self.audio)?;
        let rate = self.plan.frame_rate();
        let ticks_per_frame = u64::from(rate.denominator.get());
        let start = u64::from(sample.frame) * ticks_per_frame;
        Ok(PreviewFrame {
            sample,
            dimensions: self.plan.dimensions(),
            time_numerators: [start, start + ticks_per_frame],
            time_denominator: rate.numerator,
        })
    }

    /// Sample each frame on demand in playback order without allocating frame images.
    pub fn frames(
        &self,
    ) -> impl ExactSizeIterator<Item = Result<PreviewFrame, ScheduleError>> + '_ {
        self.plan.sample_frames().map(|index| self.frame(index))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::formula::PARSE_COUNT;
    use crate::schedule::LAST_FRAME;
    use crate::{parse_deforum, render_plan::FrameRate, sample, Channel, Interpolation, Keyframe};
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
    fn lazily_replays_the_canonical_samples_without_passing_the_plan_end() {
        let schedule = three_key_schedule();
        let rate = FrameRate::new(30_000, 1001).unwrap();
        let plan = RenderPlan::new(&schedule, rate, 1920, 1080).unwrap();
        let sequence = PreviewSequence::new(&schedule, plan).unwrap();
        let mut frames = sequence.frames();
        assert_eq!(frames.len(), 60);
        for index in 0..60 {
            let frame = frames.next().unwrap().unwrap();
            assert_eq!(frame.sample, sample(&schedule, index).unwrap());
            assert_eq!(frame.dimensions.map(NonZeroU32::get), [1920, 1080]);
            assert_eq!(frame.time_denominator, rate.numerator);
            match index {
                0 => assert_eq!(frame.time_numerators[0], 0),
                19 => {
                    assert_eq!(frame.sample.prompt.as_deref(), Some("early"));
                    assert_eq!(frame.time_numerators, [19_019, 20_020]);
                }
                20 => {
                    assert_eq!(frame.sample.prompt.as_deref(), Some("late"));
                    assert_eq!(frame.time_numerators, [20_020, 21_021]);
                }
                59 => {
                    let (duration, denominator) = plan.duration_seconds();
                    assert_eq!(frame.time_numerators, [59_059, duration]);
                    assert_eq!(frame.time_denominator, denominator);
                }
                _ => {}
            }
        }
        assert_eq!(frames.len(), 0);
        assert!(frames.next().is_none());
        assert_eq!(
            sequence.frame(60),
            Err(ScheduleError::SampleFrame {
                frame: 60,
                max_frames: 60
            })
        );
    }

    #[test]
    fn dense_formula_preview_validates_once_and_does_not_reparse_exact_keys() {
        let frame_count = LAST_FRAME + 1;
        let schedule = Schedule {
            max_frames: frame_count,
            tracks: [(
                Channel::Angle,
                (0..frame_count)
                    .map(|frame| Keyframe {
                        frame,
                        value: -f64::from(frame),
                        interpolation: Interpolation::Formula {
                            expression: "bpm / 60".into(),
                        },
                    })
                    .collect(),
            )]
            .into(),
            prompts: Vec::new(),
        };
        let rate = FrameRate::new(24, 1).unwrap();
        let plan = RenderPlan::new(&schedule, rate, 1, 1).unwrap();
        let before = PARSE_COUNT.with(|count| count.get());
        let sequence = PreviewSequence::new(&schedule, plan).unwrap();
        let after_validation = PARSE_COUNT.with(|count| count.get());
        assert_eq!(after_validation - before, frame_count as usize);
        assert_eq!(sequence.frames().len(), frame_count as usize);
        for (index, frame) in (0..frame_count).zip(sequence.frames()) {
            let sample = frame.unwrap().sample;
            assert_eq!(sample.frame, index);
            assert_eq!(sample.angle_degrees.to_bits(), (-f64::from(index)).to_bits());
            assert_eq!(PARSE_COUNT.with(|count| count.get()), after_validation);
        }
    }

    #[test]
    fn rejects_a_schedule_that_no_longer_matches_the_plan() {
        let mut schedule = three_key_schedule();
        let rate = FrameRate::new(24, 1).unwrap();
        let plan = RenderPlan::new(&schedule, rate, 1, 1).unwrap();
        schedule.max_frames = 61;
        assert!(matches!(
            PreviewSequence::new(&schedule, plan),
            Err(PreviewSequenceError::FrameCount {
                planned: 60,
                scheduled: 61
            })
        ));
        schedule.max_frames = 0;
        assert!(matches!(
            PreviewSequence::new(&schedule, plan),
            Err(PreviewSequenceError::Schedule(ScheduleError::FrameCount(0)))
        ));
    }
}
