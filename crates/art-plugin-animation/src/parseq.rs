use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;

use crate::{Channel, Interpolation, Keyframe, PromptKeyframe, Schedule, ScheduleError};

fn invalid(detail: impl Into<String>) -> ScheduleError {
    ScheduleError::Import {
        format: "Parseq",
        detail: detail.into(),
    }
}

fn frame_number(value: Value) -> Option<u32> {
    value.as_u64().and_then(|value| u32::try_from(value).ok())
}

/// Import already rendered Parseq rows as step keys in the supported interchange format.
pub fn parse_parseq(value: Value) -> Result<Schedule, ScheduleError> {
    let Value::Object(mut document) = value else {
        return Err(invalid("expected an object"));
    };
    let max_frames = document
        .remove("max_frames")
        .and_then(frame_number)
        .ok_or_else(|| invalid("max_frames must be an integer"))?;
    let Some(Value::Array(rows)) = document.remove("rendered_frames") else {
        return Err(invalid("rendered_frames must be an array"));
    };
    if let Some(field) = document.keys().next() {
        return Err(invalid(format!("unknown field {field}")));
    }
    let mut schedule = Schedule {
        max_frames,
        tracks: BTreeMap::new(),
        prompts: Vec::new(),
    };
    schedule
        .validate()
        .map_err(|error| invalid(error.to_string()))?;
    if rows.len() > max_frames as usize {
        return Err(invalid(format!(
            "rendered_frames has more than {max_frames} rows"
        )));
    }

    let mut seen = BTreeSet::new();
    for (index, row) in rows.into_iter().enumerate() {
        let Value::Object(mut row) = row else {
            return Err(invalid(format!("row {} must be an object", index + 1)));
        };
        let frame = row
            .remove("frame")
            .and_then(frame_number)
            .filter(|frame| *frame < max_frames)
            .ok_or_else(|| {
                invalid(format!(
                    "row {} frame must be an integer in 0..{max_frames}",
                    index + 1
                ))
            })?;
        if !seen.insert(frame) {
            return Err(invalid(format!("duplicate row for frame {frame}")));
        }
        if let Some(prompt) = row.remove("deforum_prompt") {
            let Value::String(prompt) = prompt else {
                return Err(invalid(format!(
                    "frame {frame} deforum_prompt must be a string"
                )));
            };
            schedule.prompts.push(PromptKeyframe { frame, prompt });
        }
        for (field, value) in row {
            let channel: Channel = serde_json::from_value(Value::String(field.clone()))
                .map_err(|_| invalid(format!("frame {frame} unknown channel {field}")))?;
            let value = value
                .as_f64()
                .filter(|value| value.is_finite())
                .ok_or_else(|| invalid(format!("frame {frame} {field} must be a finite number")))?;
            schedule.tracks.entry(channel).or_default().push(Keyframe {
                frame,
                value,
                interpolation: Interpolation::Step,
            });
        }
    }

    for keys in schedule.tracks.values_mut() {
        keys.sort_unstable_by_key(|key| key.frame);
    }
    schedule.prompts.sort_unstable_by_key(|key| key.frame);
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
    fn sorts_rows_and_holds_independent_track_and_prompt_updates() {
        let schedule = parse_parseq(json!({
            "max_frames": 60, "rendered_frames": [
                {"frame": 20, "translation_y": 4, "deforum_prompt": "after"},
                {"frame": 9, "zoom": 2},
                {"frame": 3, "translation_y": 0.5, "zoom": 1, "deforum_prompt": "before"}
            ]
        }))
        .unwrap();
        let first = sample(&schedule, 2).unwrap();
        assert_eq!(first.zoom, 1.0);
        assert_eq!(first.prompt, None);
        let held = sample(&schedule, 19).unwrap();
        assert_eq!(held.translation[1], 0.5);
        assert_eq!(held.zoom, 2.0);
        assert_eq!(held.prompt.as_deref(), Some("before"));
        let last = sample(&schedule, 20).unwrap();
        assert_eq!(last.translation[1], 4.0);
        assert_eq!(last.prompt.as_deref(), Some("after"));
    }

    #[test]
    fn refuses_bad_rows_and_editor_documents() {
        for rows in [
            json!([{"frame": 0}, {"frame": 0, "zoom": 1}]),
            json!([{"frame": 60}]),
            json!([{"frame": 1.5}]),
            json!([{"frame": 4294967296_u64}]),
            json!([{"frame": 0, "zoom": "1+f"}]),
            json!([{"frame": 0, "zoom": 1_000_001}]),
            json!([{"frame": 0, "deforum_prompt": null}]),
            json!([{"frame": 0, "interpolator": "linear"}]),
            json!([{"frame": 0, "not_a_channel": 1}]),
        ] {
            assert!(parse_parseq(json!({"max_frames": 60, "rendered_frames": rows})).is_err());
        }
        assert!(
            parse_parseq(json!({"max_frames": 60, "rendered_frames": [], "editor": {}})).is_err()
        );
        assert!(parse_parseq(json!({"max_frames": 10_001, "rendered_frames": []})).is_err());
        assert!(
            parse_parseq(json!({"max_frames": 10_000, "rendered_frames": [{"frame": 9_999}]}))
                .is_ok()
        );
    }
}
