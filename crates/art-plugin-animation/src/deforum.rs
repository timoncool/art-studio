use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::Value;

use crate::{Channel, Interpolation, Keyframe, PromptKeyframe, Schedule, ScheduleError};

#[derive(Deserialize)]
struct Document {
    max_frames: u32,
    #[serde(default)]
    animation_prompts: BTreeMap<String, String>,
    #[serde(flatten)]
    tracks: BTreeMap<String, String>,
}

fn invalid(detail: impl Into<String>) -> ScheduleError {
    ScheduleError::Import {
        format: "Deforum",
        detail: detail.into(),
    }
}

fn decimal_frame(text: &str) -> Option<u32> {
    if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

fn parse_track(text: &str, name: &str, max_frames: u32) -> Result<Vec<Keyframe>, ScheduleError> {
    let mut keys = BTreeMap::new();
    for (index, entry) in text.split(',').enumerate() {
        let bad_entry = || invalid(format!("{name} entry {} must be frame:(number)", index + 1));
        let (frame, value) = entry.split_once(':').ok_or_else(bad_entry)?;
        let frame = decimal_frame(frame.trim()).ok_or_else(bad_entry)?;
        let value: f64 = value
            .trim()
            .strip_prefix('(')
            .and_then(|value| value.strip_suffix(')'))
            .and_then(|value| value.trim().parse().ok())
            .filter(|value: &f64| value.is_finite())
            .ok_or_else(bad_entry)?;
        if frame >= max_frames {
            return Err(invalid(format!(
                "{name} frame {frame} is outside 0..{max_frames}"
            )));
        }
        let key = Keyframe {
            frame,
            value,
            interpolation: Interpolation::Linear,
        };
        if keys.insert(frame, key).is_some() {
            return Err(invalid(format!("{name} has duplicate frame {frame}")));
        }
    }
    Ok(keys.into_values().collect())
}

/// Import numeric Deforum tracks and prompt keys from the supported interchange object.
pub fn parse_deforum(value: Value) -> Result<Schedule, ScheduleError> {
    let Document {
        max_frames,
        animation_prompts,
        tracks,
    } = serde_json::from_value(value).map_err(|error| invalid(error.to_string()))?;
    let mut schedule = Schedule {
        max_frames,
        tracks: BTreeMap::new(),
        prompts: Vec::new(),
    };
    schedule
        .validate()
        .map_err(|error| invalid(error.to_string()))?;

    for (name, text) in tracks {
        let channel: Channel = serde_json::from_value(Value::String(name.clone()))
            .map_err(|_| invalid(format!("unknown track {name}")))?;
        schedule
            .tracks
            .insert(channel, parse_track(&text, &name, max_frames)?);
    }
    let mut prompts = BTreeMap::new();
    for (frame, prompt) in animation_prompts {
        let frame = decimal_frame(&frame).ok_or_else(|| {
            invalid(format!(
                "animation_prompts key {frame:?} must be a decimal frame"
            ))
        })?;
        if frame >= max_frames {
            return Err(invalid(format!(
                "animation_prompts frame {frame} is outside 0..{max_frames}"
            )));
        }
        if prompts
            .insert(frame, PromptKeyframe { frame, prompt })
            .is_some()
        {
            return Err(invalid(format!(
                "animation_prompts has duplicate frame {frame}"
            )));
        }
    }
    schedule.prompts = prompts.into_values().collect();
    schedule
        .validate()
        .map_err(|error| invalid(error.to_string()))?;
    Ok(schedule)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sample;
    use serde_json::json;

    #[test]
    fn sorts_numeric_keys_and_accepts_signed_dotted_and_exponent_values() {
        let schedule = parse_deforum(json!({
            "max_frames": 10_000,
            "translation_x": " 10 : ( +1.5e1 ), 0 : ( -.5 ) ",
            "rotation_3d_z": "3:(+2E1)",
            "animation_prompts": {"10": "last", "2": "first"}
        }))
        .unwrap();
        assert_eq!(sample(&schedule, 0).unwrap().translation[0], -0.5);
        assert_eq!(sample(&schedule, 5).unwrap().translation[0], 7.25);
        assert_eq!(
            sample(&schedule, 9).unwrap().prompt.as_deref(),
            Some("first")
        );
        let last = sample(&schedule, 9_999).unwrap();
        assert_eq!(last.prompt.as_deref(), Some("last"));
        assert_eq!(last.rotation_degrees[2], 20.0);
    }

    #[test]
    fn rejects_noncanonical_or_unsupported_input() {
        for text in [
            "",
            "0:(1),",
            "0:(1),00:(2)",
            "0:(1",
            "0:((1))",
            "0:(sin(t))",
            "0:(inf)",
            "0:(1e999)",
            "60:(1)",
        ] {
            assert!(
                parse_deforum(json!({"max_frames": 60, "angle": text})).is_err(),
                "{text}"
            );
        }
        for value in [
            json!({"max_frames": 60, "animation_prompts": {"0": "one", "00": "two"}}),
            json!({"max_frames": 60, "unknown": "0:(1)"}),
            json!({"max_frames": 60, "zoom": "0:(0)"}),
            json!({"max_frames": 10_001}),
        ] {
            assert!(parse_deforum(value).is_err());
        }
    }
}
