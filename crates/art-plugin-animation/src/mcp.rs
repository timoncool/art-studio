use std::io::{self, BufRead, Write};

use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::formula::MAX_SOURCE_BYTES;
use crate::preview_sequence::{PreviewFrame, PreviewSequence};
use crate::render_plan::{FrameRate, RenderPlan};
use crate::schedule::{sample_frame, LAST_FRAME};
use crate::{parse_deforum, parse_parseq, AudioFeatures, AudioTrack, Schedule};

const LINE_LIMIT: usize = 1024 * 1024;
const MAX_PREVIEW_WINDOW: u32 = 120;

enum Line {
    End,
    Message,
    Oversized,
}

fn read_line(input: &mut impl BufRead, line: &mut Vec<u8>) -> io::Result<Line> {
    line.clear();
    let mut oversized = false;
    loop {
        let chunk = input.fill_buf()?;
        if chunk.is_empty() {
            return Ok(if oversized {
                Line::Oversized
            } else if line.is_empty() {
                Line::End
            } else {
                Line::Message
            });
        }
        let newline = chunk.iter().position(|byte| *byte == b'\n');
        let length = newline.unwrap_or(chunk.len());
        if !oversized {
            oversized = length > LINE_LIMIT - line.len();
            if !oversized {
                line.extend_from_slice(&chunk[..length]);
            }
        }
        input.consume(length + usize::from(newline.is_some()));
        if newline.is_some() {
            return Ok(if oversized {
                Line::Oversized
            } else {
                Line::Message
            });
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ToolCall {
    name: String,
    arguments: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Format {
    Deforum,
    Parseq,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ParseArgs {
    format: Format,
    document: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SampleArgs {
    schedule: Map<String, Value>,
    frame: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewArgs {
    schedule: Map<String, Value>,
    frame: u32,
    fps_numerator: u32,
    fps_denominator: u32,
    width: u32,
    height: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewWindowArgs {
    schedule: Map<String, Value>,
    start: u32,
    count: u32,
    fps_numerator: u32,
    fps_denominator: u32,
    width: u32,
    height: u32,
}

fn decode_audio(value: Value) -> Result<AudioTrack, Value> {
    let Value::Object(rows) = value else {
        return Err(json!({"field": "audio", "reason": "expected_object"}));
    };
    let mut audio = AudioTrack::new();
    for (key, features) in rows {
        let Some(frame) = key
            .parse::<u32>()
            .ok()
            .filter(|frame| *frame <= LAST_FRAME && frame.to_string() == key)
        else {
            return Err(json!({
                "field": "audio",
                "reason": "invalid_frame_key",
                "key": key,
                "minimum": 0,
                "maximum": LAST_FRAME
            }));
        };
        let features = serde_json::from_value::<AudioFeatures>(features).map_err(|error| {
            json!({
                "field": "audio",
                "reason": "invalid_features",
                "key": key,
                "detail": error.to_string()
            })
        })?;
        audio.insert(frame, features);
    }
    Ok(audio)
}

fn with_preview<T>(
    args: PreviewArgs,
    audio: Option<&AudioTrack>,
    evaluate: impl FnOnce(&PreviewSequence<'_>, u32) -> Result<T, String>,
) -> Result<T, String> {
    let schedule: Schedule =
        serde_json::from_value(Value::Object(args.schedule)).map_err(|error| error.to_string())?;
    let rate = FrameRate::new(args.fps_numerator, args.fps_denominator)
        .map_err(|error| error.to_string())?;
    let plan = RenderPlan::new(&schedule, rate, args.width, args.height)
        .map_err(|error| error.to_string())?;
    let sequence = PreviewSequence::new_with_audio(&schedule, plan, audio)
        .map_err(|error| error.to_string())?;
    evaluate(&sequence, args.frame)
}

fn preview_window(
    args: PreviewWindowArgs,
    audio: Option<&AudioTrack>,
) -> Result<Vec<PreviewFrame>, String> {
    if !(1..=MAX_PREVIEW_WINDOW).contains(&args.count) {
        return Err(format!("count must be between 1 and {MAX_PREVIEW_WINDOW}"));
    }
    let end = args
        .start
        .checked_add(args.count)
        .ok_or("frame range overflow")?;
    let first = PreviewArgs {
        schedule: args.schedule,
        frame: args.start,
        fps_numerator: args.fps_numerator,
        fps_denominator: args.fps_denominator,
        width: args.width,
        height: args.height,
    };
    with_preview(first, audio, |sequence, start| {
        if end as usize > sequence.frames().len() {
            return Err("preview window outside the schedule".into());
        }
        (start..end)
            .map(|index| sequence.frame(index).map_err(|error| error.to_string()))
            .collect()
    })
}

fn tools() -> Value {
    let keyframe = json!({
        "type": "object", "required": ["frame", "value"], "additionalProperties": false,
        "properties": {
            "frame": {"type": "integer", "minimum": 0, "maximum": 9999},
            "value": {"type": "number", "minimum": -1000000, "maximum": 1000000},
            "interpolation": {
                "oneOf": [
                    {"type": "object", "required": ["type"], "additionalProperties": false,
                     "properties": {"type": {"enum": ["linear", "step"]}}},
                    {"type": "object", "required": ["type", "x1", "y1", "x2", "y2"], "additionalProperties": false,
                     "properties": {
                        "type": {"const": "bezier"},
                        "x1": {"type": "number", "minimum": 0, "maximum": 1},
                        "y1": {"type": "number", "minimum": 0, "maximum": 1},
                        "x2": {"type": "number", "minimum": 0, "maximum": 1},
                        "y2": {"type": "number", "minimum": 0, "maximum": 1}
                     }},
                    {"type": "object", "required": ["type", "expression"], "additionalProperties": false,
                     "properties": {
                        "type": {"const": "formula"},
                        "expression": {
                            "type": "string", "minLength": 1, "maxLength": MAX_SOURCE_BYTES,
                            "description": "Absolute channel value between keys. Use numeric literals, parentheses, +, -, *, / and frame, t (0 to 1), start_frame, end_frame, start_value, end_value, bpm, beat (0 or 1), volume, pitch."
                        }
                     }}
                ]
            }
        }
    });
    let schedule = json!({
        "type": "object", "required": ["max_frames", "tracks", "prompts"], "additionalProperties": false,
        "properties": {
            "max_frames": {"type": "integer", "minimum": 1, "maximum": 10000},
            "tracks": {
                "type": "object",
                "propertyNames": {"enum": [
                    "translation_x", "translation_y", "translation_z", "rotation_3d_x",
                    "rotation_3d_y", "rotation_3d_z", "angle", "zoom"
                ]},
                "additionalProperties": {"type": "array", "minItems": 1, "maxItems": 10000, "items": keyframe}
            },
            "prompts": {
                "type": "array", "maxItems": 10000,
                "items": {
                    "type": "object", "required": ["frame", "prompt"], "additionalProperties": false,
                    "properties": {
                        "frame": {"type": "integer", "minimum": 0, "maximum": 9999},
                        "prompt": {"type": "string", "minLength": 1, "maxLength": 4096}
                    }
                }
            }
        }
    });
    let frame = json!({"type": "integer", "minimum": 0, "maximum": 9999});
    let positive_u32 = json!({"type": "integer", "minimum": 1, "maximum": u32::MAX});
    let audio = json!({
        "type": "object",
        "description": "Optional music features indexed by zero-based frame. Use null for an unavailable measurement; a formula needs only the measurements it references.",
        "propertyNames": {"pattern": "^(0|[1-9][0-9]{0,3})$"},
        "additionalProperties": {
            "type": "object", "required": ["bpm", "beat", "volume", "pitch"],
            "additionalProperties": false,
            "properties": {
                "bpm": {"type": ["number", "null"]},
                "beat": {"type": ["boolean", "null"]},
                "volume": {"type": ["number", "null"], "description": "RMS amplitude."},
                "pitch": {"type": ["number", "null"], "description": "Fundamental frequency in Hz."}
            }
        }
    });
    json!({"tools": [
        {
            "name": "animation_schedule_parse",
            "description": "Import the numeric Deforum or rendered-row Parseq interchange profile.",
            "inputSchema": {
                "type": "object", "required": ["format", "document"], "additionalProperties": false,
                "properties": {
                    "format": {"enum": ["deforum", "parseq"]},
                    "document": {"type": "object"}
                }
            }
        },
        {
            "name": "animation_schedule_sample",
            "description": "Evaluate the camera and prompt for one zero-based frame of a canonical schedule.",
            "inputSchema": {
                "type": "object", "required": ["schedule", "frame"], "additionalProperties": false,
                "properties": {
                    "frame": frame,
                    "schedule": schedule,
                    "audio": audio
                }
            }
        },
        {
            "name": "animation_schedule_preview",
            "description": "Preview one scheduled frame and its exact playback extent in seconds.",
            "annotations": {"readOnlyHint": true},
            "inputSchema": {
                "type": "object",
                "required": ["schedule", "frame", "fps_numerator", "fps_denominator", "width", "height"],
                "additionalProperties": false,
                "properties": {
                    "schedule": schedule,
                    "frame": frame,
                    "fps_numerator": positive_u32,
                    "fps_denominator": positive_u32,
                    "width": positive_u32,
                    "height": positive_u32,
                    "audio": audio
                }
            }
        },
        {
            "name": "animation_schedule_preview_window",
            "description": "Preview consecutive scheduled frames with exact playback extents, starting at a zero-based index.",
            "annotations": {"readOnlyHint": true},
            "inputSchema": {
                "type": "object",
                "required": ["schedule", "start", "count", "fps_numerator", "fps_denominator", "width", "height"],
                "additionalProperties": false,
                "properties": {
                    "schedule": schedule, "start": frame,
                    "count": {"type": "integer", "minimum": 1, "maximum": MAX_PREVIEW_WINDOW},
                    "fps_numerator": positive_u32, "fps_denominator": positive_u32,
                    "width": positive_u32, "height": positive_u32, "audio": audio
                }
            }
        }
    ]})
}

fn content<T: serde::Serialize>(result: Result<T, impl std::fmt::Display>) -> Value {
    match result
        .map_err(|error| error.to_string())
        .and_then(|value| serde_json::to_string(&value).map_err(|error| error.to_string()))
    {
        Ok(text) => json!({"content": [{"type": "text", "text": text}], "isError": false}),
        Err(text) => json!({"content": [{"type": "text", "text": text}], "isError": true}),
    }
}

fn rpc_error(id: Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

fn dispatch(message: Value) -> Option<Value> {
    let Value::Object(mut request) = message else {
        return Some(rpc_error(Value::Null, -32600, "Invalid Request"));
    };
    let id = request.remove("id");
    let valid_id = id
        .as_ref()
        .is_none_or(|value| value.is_string() || value.is_number());
    let method = request.remove("method");
    let protocol = request.remove("jsonrpc");
    let params = request.remove("params");
    if !valid_id
        || protocol.as_ref().and_then(Value::as_str) != Some("2.0")
        || !method.as_ref().is_some_and(Value::is_string)
    {
        let id = id.filter(|_| valid_id).unwrap_or(Value::Null);
        return Some(rpc_error(id, -32600, "Invalid Request"));
    }
    let id = id?;
    let params = params.unwrap_or_else(|| json!({}));
    let invalid_params = || rpc_error(id.clone(), -32602, "Invalid params");
    if !params.is_object() {
        return Some(invalid_params());
    }
    let result = match method.as_ref().and_then(Value::as_str) {
        Some("initialize") => {
            if params
                .get("protocolVersion")
                .is_some_and(|value| !value.is_string())
            {
                return Some(invalid_params());
            }
            json!({
                "protocolVersion": "2024-11-05", "capabilities": {"tools": {}},
                "serverInfo": {"name": "art-plugin-animation", "version": env!("CARGO_PKG_VERSION")}
            })
        }
        Some("ping") => json!({}),
        Some("tools/list") => tools(),
        Some("tools/call") => {
            let Ok(mut call) = serde_json::from_value::<ToolCall>(params) else {
                return Some(invalid_params());
            };
            let audio = if matches!(
                call.name.as_str(),
                "animation_schedule_sample"
                    | "animation_schedule_preview"
                    | "animation_schedule_preview_window"
            ) {
                match call.arguments.remove("audio").map(decode_audio).transpose() {
                    Ok(audio) => audio,
                    Err(data) => {
                        let mut error = invalid_params();
                        error["error"]["data"] = data;
                        return Some(error);
                    }
                }
            } else {
                None
            };
            match call.name.as_str() {
                "animation_schedule_parse" | "animation_schedule" => {
                    let Ok(args) =
                        serde_json::from_value::<ParseArgs>(Value::Object(call.arguments))
                    else {
                        return Some(invalid_params());
                    };
                    let parse = match args.format {
                        Format::Deforum => parse_deforum,
                        Format::Parseq => parse_parseq,
                    };
                    content(parse(Value::Object(args.document)))
                }
                "animation_schedule_sample" => {
                    let Ok(args) =
                        serde_json::from_value::<SampleArgs>(Value::Object(call.arguments))
                    else {
                        return Some(invalid_params());
                    };
                    let result = serde_json::from_value::<Schedule>(Value::Object(args.schedule))
                        .map_err(|error| error.to_string())
                        .and_then(|schedule| {
                            sample_frame(&schedule, args.frame, audio.as_ref())
                                .map_err(|error| error.to_string())
                        });
                    content(result)
                }
                "animation_schedule_preview" => {
                    let Ok(args) =
                        serde_json::from_value::<PreviewArgs>(Value::Object(call.arguments))
                    else {
                        return Some(invalid_params());
                    };
                    content(with_preview(args, audio.as_ref(), |sequence, index| {
                        sequence.frame(index).map_err(|error| error.to_string())
                    }))
                }
                "animation_schedule_preview_window" => {
                    let Ok(args) =
                        serde_json::from_value::<PreviewWindowArgs>(Value::Object(call.arguments))
                    else {
                        return Some(invalid_params());
                    };
                    let result = content(preview_window(args, audio.as_ref()));
                    // The host reads one bounded JSON-RPC line, including the escaped text payload.
                    let reply = json!({"jsonrpc": "2.0", "id": id, "result": result});
                    if reply.to_string().len() >= LINE_LIMIT {
                        content::<()>(Err("preview too large; request fewer frames"))
                    } else {
                        return Some(reply);
                    }
                }
                _ => return Some(invalid_params()),
            }
        }
        _ => return Some(rpc_error(id, -32601, "Method not found")),
    };
    Some(json!({"jsonrpc": "2.0", "id": id, "result": result}))
}

/// Serve single JSON-RPC messages over newline-delimited UTF-8 input and output.
pub fn serve(mut input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    let mut line = Vec::with_capacity(LINE_LIMIT);
    loop {
        let reply = match read_line(&mut input, &mut line)? {
            Line::End => return Ok(()),
            Line::Oversized => Some(rpc_error(
                Value::Null,
                -32700,
                "Parse error: message exceeds 1 MiB",
            )),
            Line::Message => match serde_json::from_slice(&line) {
                Ok(request) => dispatch(request),
                Err(_) => Some(rpc_error(Value::Null, -32700, "Parse error")),
            },
        };
        if let Some(reply) = reply {
            serde_json::to_writer(&mut output, &reply)?;
            output.write_all(b"\n")?;
            output.flush()?;
        }
    }
}
