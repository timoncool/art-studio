//! Check the Animation plugin's preview reply before the process host exposes it.
use super::process::ProcessError;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct PreviewFrame {
    sample: FrameSample,
    dimensions: [u32; 2],
    time_numerators: [u64; 2],
    time_denominator: u32,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct FrameSample {
    frame: u32,
    translation: [f64; 3],
    rotation_degrees: [f64; 3],
    angle_degrees: f64,
    zoom: f64,
    camera: [[f64; 4]; 4],
    prompt: Value,
}

pub(super) struct Expected {
    start: u32,
    count: u32,
    window: bool,
    dimensions: [u32; 2],
    fps: u32,
    tick: u32,
}

impl Expected {
    pub(super) fn from_call(
        plugin: &str,
        name: &str,
        args: &Map<String, Value>,
    ) -> Result<Option<Self>, ProcessError> {
        if plugin != "animation" {
            return Ok(None);
        }
        let window = match name {
            "animation_schedule_preview" => false,
            "animation_schedule_preview_window" => true,
            _ => return Ok(None),
        };
        let number = |key: &str| {
            args.get(key)
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok())
                .ok_or(ProcessError::Protocol)
        };
        let start = number(if window { "start" } else { "frame" })?;
        let count = if window { number("count")? } else { 1 };
        let dimensions = [number("width")?, number("height")?];
        let fps = number("fps_numerator")?;
        let tick = number("fps_denominator")?;
        let frames = args
            .get("schedule")
            .and_then(|s| s.get("max_frames"))
            .and_then(Value::as_u64)
            .ok_or(ProcessError::Protocol)?;
        if !(1..=120).contains(&count)
            || start
                .checked_add(count)
                .is_none_or(|end| u64::from(end) > frames)
            || dimensions.contains(&0)
            || fps == 0
            || tick == 0
        {
            return Err(ProcessError::Protocol);
        }
        Ok(Some(Self {
            start,
            count,
            window,
            dimensions,
            fps,
            tick,
        }))
    }

    pub(super) fn validate(&self, result: &Value) -> Result<(), ProcessError> {
        let fail = ProcessError::Protocol;
        let Some([item]) = result["content"].as_array().map(Vec::as_slice) else {
            return Err(fail);
        };
        if item["type"] != "text" {
            return Err(fail);
        }
        let text = item["text"].as_str().ok_or(ProcessError::Protocol)?;
        let frames: Vec<PreviewFrame> = if self.window {
            serde_json::from_str(text).map_err(|_| ProcessError::Protocol)?
        } else {
            vec![serde_json::from_str(text).map_err(|_| ProcessError::Protocol)?]
        };
        let tick = u64::from(self.tick);
        if frames.len() != self.count as usize
            || frames.iter().enumerate().any(|(offset, frame)| {
                let index = u64::from(self.start) + offset as u64;
                u64::from(frame.sample.frame) != index
                    || frame.dimensions != self.dimensions
                    || frame.time_denominator != self.fps
                    || frame.time_numerators != [index * tick, (index + 1) * tick]
                    || !(frame.sample.prompt.is_null() || frame.sample.prompt.is_string())
            })
        {
            return Err(fail);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn checks_window_order_dimensions_and_exact_fractional_times() {
        let mut input = json!({"schedule":{"max_frames":5},"width":256,"height":128,
            "fps_numerator":30000,"fps_denominator":1001,"start":2,"count":2});
        let expected = |v: &Value| {
            Expected::from_call(
                "animation",
                "animation_schedule_preview_window",
                v.as_object().unwrap(),
            )
        };
        let check = expected(&input).unwrap().unwrap();
        let frame = |n: u64| {
            json!({"sample":{"frame":n,"translation":[0,0,0],"rotation_degrees":[0,0,0],
            "angle_degrees":0,"zoom":1,"camera":([[0;4];4]),"prompt":null},"dimensions":[256,128],
            "time_numerators":[n*1001,(n+1)*1001],"time_denominator":30000})
        };
        let reply = |v: Value| json!({"content":[{"type":"text","text":v.to_string()}]});
        check.validate(&reply(json!([frame(2), frame(3)]))).unwrap();
        assert!(check.validate(&reply(json!([frame(3), frame(2)]))).is_err());
        for key in ["time_numerators", "dimensions"] {
            let mut bad = frame(3);
            bad[key] = json!([1, 2]);
            assert!(check.validate(&reply(json!([frame(2), bad]))).is_err());
        }
        input["count"] = json!(121);
        assert!(expected(&input).is_err());
    }
}
