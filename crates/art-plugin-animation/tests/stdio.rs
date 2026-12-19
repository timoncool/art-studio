use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::{Duration, Instant};

use art_plugin_animation::{sample, FrameSample, Schedule};
use serde_json::{json, Value};

const DEADLINE: Duration = Duration::from_secs(5);

struct Peer {
    child: Child,
    input: Option<Sender<Vec<u8>>>,
    output: Receiver<String>,
}

impl Peer {
    fn start() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_art-plugin-animation"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (input, writes) = mpsc::channel::<Vec<u8>>();
        let (reads, output) = mpsc::channel();
        thread::spawn(move || {
            for bytes in writes {
                if stdin
                    .write_all(&bytes)
                    .and_then(|()| stdin.flush())
                    .is_err()
                {
                    break;
                }
            }
        });
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if reads.send(line).is_err() {
                    break;
                }
            }
        });
        Self {
            child,
            input: Some(input),
            output,
        }
    }

    fn send(&self, message: Value) {
        let mut line = serde_json::to_vec(&message).unwrap();
        line.push(b'\n');
        self.raw(line);
    }

    fn raw(&self, bytes: Vec<u8>) {
        self.input.as_ref().unwrap().send(bytes).unwrap();
    }

    fn receive(&self) -> Value {
        let line = self
            .output
            .recv_timeout(DEADLINE)
            .expect("a JSON-RPC response before the deadline");
        serde_json::from_str(&line).expect("protocol JSON on stdout")
    }

    fn request(&self, id: Value, method: &str, params: Value) -> Value {
        self.send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
        let answer = self.receive();
        assert_eq!(answer["id"], id);
        assert_eq!(answer["jsonrpc"], "2.0");
        answer
    }

    fn finish(mut self) {
        self.input.take();
        assert_eq!(
            self.output.recv_timeout(DEADLINE),
            Err(mpsc::RecvTimeoutError::Disconnected),
            "no extra reply at EOF"
        );
        let deadline = Instant::now() + DEADLINE;
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                assert!(status.success());
                return;
            }
            assert!(Instant::now() < deadline, "child exit deadline");
            thread::yield_now();
        }
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn tool_result(answer: &Value) -> Value {
    assert_eq!(answer["result"]["isError"], false, "{answer}");
    let text = answer["result"]["content"][0]["text"].as_str().unwrap();
    serde_json::from_str(text).unwrap()
}

#[test]
fn initialization_lists_exact_tools_and_samples_the_canonical_schedule() {
    let peer = Peer::start();
    let initialized = peer.request(
        json!("initialize"),
        "initialize",
        json!({"protocolVersion": "2024-11-05"}),
    );
    assert_eq!(initialized["result"]["protocolVersion"], "2024-11-05");
    assert_eq!(
        initialized["result"]["serverInfo"]["name"],
        "art-plugin-animation"
    );
    peer.send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}));
    peer.send(json!({"jsonrpc": "2.0", "method": "tools/call", "params": {"name": "unknown"}}));
    let listed = peer.request(json!(1), "tools/list", json!({}));
    let tools = listed["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 4);
    assert_eq!(tools[3]["name"], "animation_schedule_preview_window");
    assert_eq!(
        tools[3]["inputSchema"]["properties"]["count"]["maximum"],
        120
    );
    assert_eq!(
        tools[3]["inputSchema"]["properties"]["audio"],
        tools[2]["inputSchema"]["properties"]["audio"]
    );
    assert_eq!(tools[0]["name"], "animation_schedule_parse");
    assert_eq!(
        tools[0]["inputSchema"]["required"],
        json!(["format", "document"])
    );
    assert_eq!(tools[1]["name"], "animation_schedule_sample");
    assert_eq!(
        tools[1]["inputSchema"]["required"],
        json!(["schedule", "frame"])
    );
    assert_eq!(tools[2]["name"], "animation_schedule_preview");
    assert_eq!(tools[2]["annotations"]["readOnlyHint"], true);
    assert_eq!(
        tools[2]["inputSchema"]["required"],
        json!([
            "schedule",
            "frame",
            "fps_numerator",
            "fps_denominator",
            "width",
            "height"
        ])
    );

    let parsed = tool_result(&peer.request(json!(2), "tools/call", json!({
        "name": "animation_schedule_parse",
        "arguments": {
            "format": "deforum",
            "document": {
                "max_frames": 60, "angle": "0:(0), 20:(40), 59:(60)", "rotation_3d_x": "0:(-10), 20:(5), 59:(9)",
                "translation_y": "0:(2), 59:(3)", "zoom": "0:(1), 59:(2)", "animation_prompts": {"0": "early", "20": "late"}
            }
        }
    })));
    let schedule: Schedule = serde_json::from_value(parsed.clone()).unwrap();
    for frame in 0..60 {
        let returned = tool_result(&peer.request(json!(frame + 3), "tools/call", json!({
            "name": "animation_schedule_sample", "arguments": {"schedule": parsed, "frame": frame}
        })));
        if let Some((span, prompt)) = match frame {
            19 => Some(([19019, 20020], "early")),
            20 => Some(([20020, 21021], "late")),
            _ => None,
        } {
            let preview = tool_result(&peer.request(
                json!(format!("preview-{frame}")),
                "tools/call",
                preview_call(&parsed, frame, 1920),
            ));
            assert_eq!(
                preview,
                json!({
                    "sample": returned,
                    "dimensions": [1920, 1080],
                    "time_numerators": span,
                    "time_denominator": 30000
                })
            );
            assert_eq!(preview["sample"]["prompt"], prompt);
        }
        let returned: FrameSample = serde_json::from_value(returned).unwrap();
        let direct = sample(&schedule, frame).unwrap();
        assert_eq!(returned.frame, direct.frame);
        assert_eq!(returned.prompt, direct.prompt);
        // serde_json's default floating-point decoder can differ by a ULP after a wire round trip.
        for (actual, expected) in returned
            .camera
            .into_iter()
            .flatten()
            .zip(direct.camera.into_iter().flatten())
        {
            assert!((actual - expected).abs() <= 1e-12);
        }
        for (actual, expected) in returned
            .translation
            .into_iter()
            .chain(returned.rotation_degrees)
            .chain([returned.angle_degrees, returned.zoom])
            .zip(
                direct
                    .translation
                    .into_iter()
                    .chain(direct.rotation_degrees)
                    .chain([direct.angle_degrees, direct.zoom]),
            )
        {
            assert!((actual - expected).abs() <= 1e-12);
        }
        if frame == 20 {
            assert_eq!(returned.angle_degrees, 40.0);
            assert_eq!(returned.prompt.as_deref(), Some("late"));
        }
    }
    for (frame, width, reason) in [
        (60, 1920, "outside the schedule"),
        (0, 0, "width and height must be positive"),
    ] {
        let response = peer.request(
            json!("rejected"),
            "tools/call",
            preview_call(&parsed, frame, width),
        );
        assert_eq!(response["result"]["isError"], true);
        let text = response["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains(reason), "{response}");
    }
    peer.finish();
}

fn preview_call(schedule: &Value, frame: u32, width: u32) -> Value {
    json!({
        "name": "animation_schedule_preview",
        "arguments": {
            "schedule": schedule, "frame": frame,
            "fps_numerator": 30000, "fps_denominator": 1001,
            "width": width, "height": 1080
        }
    })
}

#[test]
fn formula_sample_and_preview_use_the_same_audio_measurements() {
    let peer = Peer::start();
    let listing = peer.request(json!("list"), "tools/list", json!({}));
    let sample_properties = &listing["result"]["tools"][1]["inputSchema"]["properties"];
    let preview_properties = &listing["result"]["tools"][2]["inputSchema"]["properties"];
    assert_eq!(sample_properties["audio"], preview_properties["audio"]);
    assert_eq!(
        sample_properties["audio"]["propertyNames"]["pattern"],
        "^(0|[1-9][0-9]{0,3})$"
    );
    assert_eq!(
        sample_properties["schedule"]["properties"]["tracks"]["additionalProperties"]["items"]
            ["properties"]["interpolation"]["oneOf"][2]["properties"]["type"]["const"],
        "formula"
    );

    let schedule = json!({
        "max_frames": 9, "prompts": [],
        "tracks": {"angle": [
            {"frame": 0, "value": 0, "interpolation": {"type": "formula", "expression": "bpm / 60"}},
            {"frame": 8, "value": 8}
        ]}
    });
    let audio = json!({"4": {"bpm": 120, "beat": null, "volume": null, "pitch": null}});
    let sample = tool_result(&peer.request(
        json!("sample"),
        "tools/call",
        json!({
            "name": "animation_schedule_sample",
            "arguments": {"schedule": schedule, "frame": 4, "audio": audio}
        }),
    ));
    let mut preview = preview_call(&schedule, 4, 1920);
    preview["arguments"]["audio"] = audio.clone();
    let result = tool_result(&peer.request(json!("preview"), "tools/call", preview.clone()));
    assert_eq!(sample["angle_degrees"].as_f64(), Some(2.0));
    assert_eq!(result["sample"], sample);

    let mut window = window_call(&schedule, 4, 1);
    window["arguments"]["audio"] = audio;
    assert_eq!(
        tool_result(&peer.request(json!("audio-window"), "tools/call", window)),
        json!([result])
    );

    let mut missing_frame = preview.clone();
    missing_frame["arguments"]["frame"] = json!(5);
    let mut missing_bpm = preview;
    missing_bpm["arguments"]["audio"]["4"]["bpm"] = Value::Null;
    for (call, frame, reason) in [
        (missing_frame, 5, "missing audio features"),
        (missing_bpm, 4, "missing audio measurement for bpm"),
    ] {
        let response = peer.request(json!("missing"), "tools/call", call);
        assert_eq!(response["result"]["isError"], true, "{response}");
        let detail = response["result"]["content"][0]["text"].as_str().unwrap();
        assert!(
            detail.contains(&format!("Angle at frame {frame}")),
            "{response}"
        );
        assert!(detail.contains(reason), "{response}");
    }
    peer.finish();
}

#[test]
fn mcp_rejects_out_of_range_audio_keys_and_accepts_corrected_calls() {
    let peer = Peer::start();
    let schedule = json!({"max_frames": 1, "tracks": {}, "prompts": []});
    let features = json!({"bpm": 120, "beat": false, "volume": 0.25, "pitch": 440});
    let sample = json!({
        "name": "animation_schedule_sample",
        "arguments": {"schedule": schedule, "frame": 0}
    });
    let preview = preview_call(&schedule, 0, 1920);
    for mut call in [sample, preview] {
        call["arguments"]["audio"] = json!({"10000": features});
        let response = peer.request(json!("bad-audio"), "tools/call", call.clone());
        assert_eq!(response["error"]["code"], -32602, "{response}");
        assert_eq!(
            response["error"]["data"],
            json!({
                "field": "audio", "reason": "invalid_frame_key", "key": "10000",
                "minimum": 0, "maximum": 9999
            })
        );

        call["arguments"]["audio"] = json!({"0": features});
        let is_preview = call["name"] == "animation_schedule_preview";
        let result = tool_result(&peer.request(json!("corrected-audio"), "tools/call", call));
        let sample = if is_preview {
            &result["sample"]
        } else {
            &result
        };
        assert_eq!(sample["frame"], 0);
    }
    peer.finish();
}

#[test]
fn malformed_and_oversized_lines_resync_and_echo_valid_request_ids() {
    let peer = Peer::start();
    peer.raw(b"{malformed}\n".to_vec());
    let mut overflow = vec![b' '; 1024 * 1024 + 1];
    overflow.push(b'\n');
    peer.raw(overflow);
    for _ in 0..2 {
        let response = peer.receive();
        assert_eq!(response["error"]["code"], -32700);
        assert_eq!(response["id"], Value::Null);
    }
    let ping = peer.request(json!(12), "ping", json!({}));
    assert_eq!(ping["result"], json!({}));
    peer.send(json!([{"jsonrpc": "2.0", "id": 99, "method": "ping"}]));
    let batch = peer.receive();
    assert_eq!(batch["error"]["code"], -32600);
    assert_eq!(batch["id"], Value::Null);
    peer.send(json!({"jsonrpc": "1.0", "id": "old", "method": "ping"}));
    let old = peer.receive();
    assert_eq!(old["error"]["code"], -32600);
    assert_eq!(old["id"], "old");
    let missing = peer.request(json!("missing"), "missing", json!({}));
    assert_eq!(missing["error"]["code"], -32601);
    let invalid = peer.request(
        json!(13),
        "tools/call",
        json!({"name": "animation_schedule_sample", "arguments": {"frame": "1"}}),
    );
    assert_eq!(invalid["error"]["code"], -32602);
    let domain = peer.request(json!("domain"), "tools/call", json!({
        "name": "animation_schedule_parse",
        "arguments": {"format": "parseq", "document": {"max_frames": 4, "rendered_frames": [{"frame": 0, "angle": "a*b"}]}}
    }));
    assert_eq!(domain["result"]["isError"], true);
    assert!(domain["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("Parseq"));
    peer.finish();
}

fn window_call(schedule: &Value, start: u32, count: u32) -> Value {
    let mut call = preview_call(schedule, start, 1920);
    call["name"] = json!("animation_schedule_preview_window");
    call["arguments"].as_object_mut().unwrap().remove("frame");
    call["arguments"]["start"] = json!(start);
    call["arguments"]["count"] = json!(count);
    call
}

#[test]
fn preview_window_matches_single_frames_and_rejects_invalid_requests() {
    let peer = Peer::start();
    let mut schedule = json!({
        "max_frames": 120, "tracks": {},
        "prompts": [{"frame": 0, "prompt": "early"}, {"frame": 20, "prompt": "late"}]
    });
    let frames = tool_result(&peer.request(json!(1), "tools/call", window_call(&schedule, 0, 120)));
    assert_eq!(frames.as_array().unwrap().len(), 120);
    for frame in [0, 19, 20, 119] {
        let one = tool_result(&peer.request(
            json!(2),
            "tools/call",
            preview_call(&schedule, frame, 1920),
        ));
        assert_eq!(frames[frame as usize], one);
    }
    for (start, count) in [(0, 0), (0, 121), (119, 2), (u32::MAX, 2)] {
        let response = peer.request(json!(3), "tools/call", window_call(&schedule, start, count));
        assert_eq!(response["result"]["isError"], true);
    }
    schedule["prompts"] =
        json!([{"frame": 0, "prompt": "x".to_owned() + &"\u{0001}".repeat(4000)}]);
    let response = peer.request(json!(4), "tools/call", window_call(&schedule, 0, 120));
    assert_eq!(response["result"]["isError"], true);
    assert!(response["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("fewer frames"));
    let small = tool_result(&peer.request(json!(5), "tools/call", window_call(&schedule, 119, 1)));
    assert_eq!(small.as_array().unwrap().len(), 1);
    peer.finish();
}

#[test]
fn audio_window_keeps_absolute_frame_indices_at_the_120_frame_boundary() {
    let peer = Peer::start();
    let schedule = json!({
        "max_frames": 123, "prompts": [],
        "tracks": {"angle": [
            {"frame": 0, "value": 0, "interpolation": {"type": "formula", "expression": "bpm / 60"}},
            {"frame": 122, "value": 8}
        ]}
    });
    let mut call = window_call(&schedule, 2, 120);
    let mut audio = json!({});
    for frame in 2..122 {
        audio[frame.to_string()] = json!({"bpm": 60 + frame, "beat": null, "volume": null, "pitch": null});
    }
    call["arguments"]["audio"] = audio.clone();
    let frames = tool_result(&peer.request(json!(1), "tools/call", call));
    assert_eq!(frames.as_array().unwrap().len(), 120);
    for frame in [2, 60, 121] {
        let mut single = preview_call(&schedule, frame, 1920);
        single["arguments"]["audio"] = audio.clone();
        let one = tool_result(&peer.request(json!(frame), "tools/call", single));
        assert_eq!(frames[(frame - 2) as usize], one);
    }
    peer.finish();
}
