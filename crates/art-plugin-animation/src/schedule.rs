use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use thiserror::Error;

const MAX_FRAMES: u32 = 10_000;
const MAX_VALUE: f64 = 1_000_000.0;
const MAX_PROMPT_BYTES: usize = 4096;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Channel {
    TranslationX,
    TranslationY,
    TranslationZ,
    #[serde(rename = "rotation_3d_x")]
    Rotation3dX,
    #[serde(rename = "rotation_3d_y")]
    Rotation3dY,
    #[serde(rename = "rotation_3d_z")]
    Rotation3dZ,
    Angle,
    Zoom,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", from = "InterpolationWire")]
pub enum Interpolation {
    #[default]
    Linear,
    Step,
    Bezier {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
    },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum InterpolationWire {
    // Serde ignores extra tagged fields on unit variants. Empty struct variants reject them.
    Linear {},
    Step {},
    Bezier { x1: f64, y1: f64, x2: f64, y2: f64 },
}

impl From<InterpolationWire> for Interpolation {
    fn from(wire: InterpolationWire) -> Self {
        match wire {
            InterpolationWire::Linear {} => Self::Linear,
            InterpolationWire::Step {} => Self::Step,
            InterpolationWire::Bezier { x1, y1, x2, y2 } => Self::Bezier { x1, y1, x2, y2 },
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Keyframe {
    pub frame: u32,
    pub value: f64,
    #[serde(default)]
    pub interpolation: Interpolation,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PromptKeyframe {
    pub frame: u32,
    pub prompt: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Schedule {
    pub max_frames: u32,
    pub tracks: BTreeMap<Channel, Vec<Keyframe>>,
    pub prompts: Vec<PromptKeyframe>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct FrameSample {
    pub frame: u32,
    pub translation: [f64; 3],
    pub rotation_degrees: [f64; 3],
    pub angle_degrees: f64,
    pub zoom: f64,
    /// Row-major matrix for column vectors.
    pub camera: [[f64; 4]; 4],
    pub prompt: Option<String>,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ScheduleError {
    #[error("{format}: {detail}")]
    Import {
        format: &'static str,
        detail: String,
    },
    #[error("max_frames must be in 1..={MAX_FRAMES}, got {0}")]
    FrameCount(u32),
    #[error("frame {frame} is outside the schedule of {max_frames} frames")]
    SampleFrame { frame: u32, max_frames: u32 },
    #[error("track {0:?} must contain at least one key")]
    EmptyTrack(Channel),
    #[error("keys in {channel:?} must be in range and strictly increasing, got frame {frame}")]
    TrackFrame { channel: Channel, frame: u32 },
    #[error("prompt keys must be in range and strictly increasing, got frame {0}")]
    PromptFrame(u32),
    #[error("invalid value for {channel:?} at frame {frame}")]
    TrackValue { channel: Channel, frame: u32 },
    #[error("invalid Bézier controls for {channel:?} at frame {frame}")]
    Bezier { channel: Channel, frame: u32 },
    #[error("prompt at frame {0} must be nonblank and at most {MAX_PROMPT_BYTES} UTF-8 bytes")]
    Prompt(u32),
}

impl Schedule {
    /// Validate canonical key order and bounds without sorting or altering the schedule.
    pub fn validate(&self) -> Result<(), ScheduleError> {
        if !(1..=MAX_FRAMES).contains(&self.max_frames) {
            return Err(ScheduleError::FrameCount(self.max_frames));
        }
        for (&channel, keys) in &self.tracks {
            if keys.is_empty() {
                return Err(ScheduleError::EmptyTrack(channel));
            }
            let mut previous = None;
            for key in keys {
                let Keyframe {
                    frame,
                    value,
                    interpolation,
                } = *key;
                if !self.valid_key(frame, previous) {
                    return Err(ScheduleError::TrackFrame { channel, frame });
                }
                if !value.is_finite()
                    || value.abs() > MAX_VALUE
                    || (channel == Channel::Zoom && value <= 0.0)
                {
                    return Err(ScheduleError::TrackValue { channel, frame });
                }
                if !interpolation.valid() {
                    return Err(ScheduleError::Bezier { channel, frame });
                }
                previous = Some(frame);
            }
        }
        let mut previous = None;
        for key in &self.prompts {
            if !self.valid_key(key.frame, previous) {
                return Err(ScheduleError::PromptFrame(key.frame));
            }
            if key.prompt.len() > MAX_PROMPT_BYTES || key.prompt.trim().is_empty() {
                return Err(ScheduleError::Prompt(key.frame));
            }
            previous = Some(key.frame);
        }
        Ok(())
    }

    fn valid_key(&self, frame: u32, previous: Option<u32>) -> bool {
        frame < self.max_frames && previous.is_none_or(|last| frame > last)
    }
}

impl Interpolation {
    fn valid(self) -> bool {
        match self {
            Self::Bezier { x1, y1, x2, y2 } => {
                [x1, y1, x2, y2].iter().all(|v| (0.0..=1.0).contains(v)) && x1 <= x2
            }
            Self::Linear | Self::Step => true,
        }
    }

    fn weight(self, time: f64) -> f64 {
        match self {
            Self::Linear => time,
            Self::Step => 0.0,
            Self::Bezier { x1, y1, x2, y2 } => {
                let (mut low, mut high) = (0.0, 1.0);
                for _ in 0..48 {
                    let middle = (low + high) * 0.5;
                    if bezier(middle, x1, x2) < time {
                        low = middle;
                    } else {
                        high = middle;
                    }
                }
                bezier((low + high) * 0.5, y1, y2).clamp(0.0, 1.0)
            }
        }
    }
}

fn bezier(t: f64, first: f64, second: f64) -> f64 {
    let remaining = 1.0 - t;
    3.0 * remaining * remaining * t * first + 3.0 * remaining * t * t * second + t * t * t
}

fn track_value(keys: &[Keyframe], frame: u32) -> f64 {
    let after = keys.partition_point(|key| key.frame <= frame);
    if after == 0 {
        return keys[0].value;
    }
    let left = &keys[after - 1];
    if frame == left.frame || after == keys.len() {
        return left.value;
    }
    let right = &keys[after];
    let time = f64::from(frame - left.frame) / f64::from(right.frame - left.frame);
    let weight = left.interpolation.weight(time);
    if weight == 0.0 {
        return left.value;
    }
    if weight == 1.0 {
        return right.value;
    }
    let span = right.value - left.value;
    if !span.is_finite() {
        // Opposite-sign endpoints can have a span larger than f64::MAX.
        left.value * (1.0 - weight) + right.value * weight
    } else if weight <= 0.5 {
        left.value + span * weight
    } else {
        right.value + (left.value - right.value) * (1.0 - weight)
    }
}

fn camera([x, y, z]: [f64; 3], [rx, ry, rz]: [f64; 3], angle: f64, zoom: f64) -> [[f64; 4]; 4] {
    let (sx, cx) = rx.to_radians().sin_cos();
    let (sy, cy) = ry.to_radians().sin_cos();
    let z_degrees = if rz.abs() > MAX_VALUE || angle.abs() > MAX_VALUE {
        rz % 360.0 + angle % 360.0
    } else {
        rz + angle
    };
    let (sz, cz) = z_degrees.to_radians().sin_cos();
    // T * Rz * Ry * Rx * diag(zoom, zoom, 1, 1): zoom scales the first two columns only.
    [
        [
            zoom * cz * cy,
            zoom * (cz * sy * sx - sz * cx),
            cz * sy * cx + sz * sx,
            x,
        ],
        [
            zoom * sz * cy,
            zoom * (sz * sy * sx + cz * cx),
            sz * sy * cx - cz * sx,
            y,
        ],
        [-zoom * sy, zoom * cy * sx, cy * cx, z],
        [0.0, 0.0, 0.0, 1.0],
    ]
}

/// Validate the schedule and evaluate the zero-based frame.
pub fn sample(schedule: &Schedule, frame: u32) -> Result<FrameSample, ScheduleError> {
    schedule.validate()?;
    if frame >= schedule.max_frames {
        return Err(ScheduleError::SampleFrame {
            frame,
            max_frames: schedule.max_frames,
        });
    }
    let value = |channel, fallback| {
        schedule
            .tracks
            .get(&channel)
            .map_or(fallback, |keys| track_value(keys, frame))
    };
    let translation = [
        Channel::TranslationX,
        Channel::TranslationY,
        Channel::TranslationZ,
    ]
    .map(|channel| value(channel, 0.0));
    let rotation_degrees = [
        Channel::Rotation3dX,
        Channel::Rotation3dY,
        Channel::Rotation3dZ,
    ]
    .map(|channel| value(channel, 0.0));
    let angle_degrees = value(Channel::Angle, 0.0);
    let zoom = value(Channel::Zoom, 1.0);
    let prompt = schedule
        .prompts
        .partition_point(|key| key.frame <= frame)
        .checked_sub(1)
        .map(|index| schedule.prompts[index].prompt.clone());
    Ok(FrameSample {
        frame,
        translation,
        rotation_degrees,
        angle_degrees,
        zoom,
        camera: camera(translation, rotation_degrees, angle_degrees, zoom),
        prompt,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn step_keeps_exact_values_between_keys_and_at_endpoints() {
        let keys = [
            Keyframe {
                frame: 1,
                value: -0.0,
                interpolation: Interpolation::Step,
            },
            Keyframe {
                frame: 3,
                value: 1.0,
                interpolation: Interpolation::Linear,
            },
        ];
        for frame in 0..=2 {
            assert_eq!(track_value(&keys, frame).to_bits(), (-0.0_f64).to_bits());
        }
        assert_eq!(track_value(&keys, 3), 1.0);
        assert_eq!(track_value(&keys, 4), 1.0);
    }

    #[test]
    fn opposite_finite_endpoints_blend_without_overflow() {
        let mut keys = [
            Keyframe {
                frame: 0,
                value: -1e308,
                interpolation: Interpolation::Linear,
            },
            Keyframe {
                frame: 4,
                value: 1e308,
                interpolation: Interpolation::Linear,
            },
        ];
        assert_eq!(track_value(&keys, 0), -1e308);
        assert_eq!(track_value(&keys, 1), -5e307);
        assert_eq!(track_value(&keys, 2), 0.0);
        assert_eq!(track_value(&keys, 3), 5e307);
        assert_eq!(track_value(&keys, 4), 1e308);
        keys[0].interpolation = Interpolation::Step;
        assert_eq!(track_value(&keys, 2), -1e308);
        keys[0].interpolation = Interpolation::Bezier {
            x1: 0.25,
            y1: 0.25,
            x2: 0.75,
            y2: 0.75,
        };
        assert!(track_value(&keys, 2).abs() < 1e294);
    }

    #[test]
    fn camera_reduces_large_z_rotations_before_adding() {
        let degrees = 1e308;
        let combined = degrees % 360.0 + degrees % 360.0;
        let result = camera([0.0; 3], [0.0, 0.0, degrees], degrees, 1.0);
        assert_eq!(result, camera([0.0; 3], [0.0; 3], combined, 1.0));
    }
}
