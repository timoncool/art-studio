use std::collections::BTreeMap;

use art_plugin_animation::{
    sample, Channel, Interpolation, Keyframe, PromptKeyframe, Schedule, ScheduleError,
};
use serde_json::json;

fn schedule() -> Schedule {
    Schedule {
        max_frames: 60,
        tracks: BTreeMap::new(),
        prompts: Vec::new(),
    }
}

fn key(frame: u32, value: f64, interpolation: Interpolation) -> Keyframe {
    Keyframe {
        frame,
        value,
        interpolation,
    }
}

fn approximate(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-12,
        "expected {expected}, got {actual}"
    );
}

#[test]
fn defaults_and_frame_limits() {
    let mut schedule = schedule();
    let frame = sample(&schedule, 59).unwrap();
    assert_eq!(frame.translation, [0.0; 3]);
    assert_eq!(frame.rotation_degrees, [0.0; 3]);
    assert_eq!(frame.angle_degrees, 0.0);
    assert_eq!(frame.zoom, 1.0);
    assert_eq!(frame.prompt, None);
    assert_eq!(
        frame.camera,
        [
            [1.0, 0.0, 0.0, 0.0],
            [0.0, 1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ]
    );
    assert_eq!(
        sample(&schedule, 60),
        Err(ScheduleError::SampleFrame {
            frame: 60,
            max_frames: 60
        })
    );
    schedule.max_frames = 10_000;
    assert!(sample(&schedule, 9_999).is_ok());
    for count in [0, 10_001] {
        schedule.max_frames = count;
        assert_eq!(schedule.validate(), Err(ScheduleError::FrameCount(count)));
    }
}

#[test]
fn three_exact_keys_clamp_and_use_the_outgoing_interpolation() {
    let mut schedule = schedule();
    schedule.tracks.insert(
        Channel::TranslationX,
        vec![
            key(5, 5.0, Interpolation::Step),
            key(20, 20.0, Interpolation::Linear),
            key(50, 50.0, Interpolation::Step),
        ],
    );
    schedule.prompts = vec![
        PromptKeyframe {
            frame: 5,
            prompt: "first".into(),
        },
        PromptKeyframe {
            frame: 20,
            prompt: "second".into(),
        },
        PromptKeyframe {
            frame: 50,
            prompt: "third".into(),
        },
    ];
    for frame in 0..60 {
        let sampled = sample(&schedule, frame).unwrap();
        assert_eq!(sampled.frame, frame);
        let expected = match frame {
            0..=19 => 5.0,
            20..=50 => f64::from(frame),
            _ => 50.0,
        };
        approximate(sampled.translation[0], expected);
        let prompt = match frame {
            0..=4 => None,
            5..=19 => Some("first"),
            20..=49 => Some("second"),
            _ => Some("third"),
        };
        assert_eq!(sampled.prompt.as_deref(), prompt);
    }
}

#[test]
fn cubic_bezier_inverts_time_and_keeps_the_exact_endpoints() {
    let mut schedule = schedule();
    let middle = |schedule: &Schedule| sample(schedule, 10).unwrap().translation[0];
    let symmetric = Interpolation::Bezier {
        x1: 0.25,
        y1: 0.1,
        x2: 0.75,
        y2: 0.9,
    };
    let asymmetric = Interpolation::Bezier {
        x1: 0.0,
        y1: 1.0 / 3.0,
        x2: 0.0,
        y2: 2.0 / 3.0,
    };
    for (curve, expected) in [(symmetric, 0.5), (asymmetric, 0.5_f64.cbrt())] {
        schedule.tracks.insert(
            Channel::TranslationX,
            vec![key(0, 0.0, curve), key(20, 1.0, Interpolation::Step)],
        );
        approximate(middle(&schedule), expected);
        assert_eq!(sample(&schedule, 0).unwrap().translation[0], 0.0);
        assert_eq!(sample(&schedule, 20).unwrap().translation[0], 1.0);
    }
}

#[test]
fn camera_applies_scale_then_x_y_z_rotations_then_translation() {
    let mut schedule = schedule();
    let values = [
        (Channel::TranslationX, 7.0),
        (Channel::TranslationY, 8.0),
        (Channel::TranslationZ, 9.0),
        (Channel::Rotation3dX, 30.0),
        (Channel::Rotation3dY, 90.0),
        (Channel::Rotation3dZ, 20.0),
        (Channel::Angle, 70.0),
        (Channel::Zoom, 2.0),
    ];
    for (channel, value) in values {
        schedule
            .tracks
            .insert(channel, vec![key(0, value, Interpolation::Linear)]);
    }
    let frame = sample(&schedule, 0).unwrap();
    let sqrt3 = 3.0_f64.sqrt();
    let expected = [
        [0.0, -sqrt3, 0.5, 7.0],
        [0.0, 1.0, sqrt3 / 2.0, 8.0],
        [-2.0, 0.0, 0.0, 9.0],
        [0.0, 0.0, 0.0, 1.0],
    ];
    for (actual, expected) in frame
        .camera
        .into_iter()
        .flatten()
        .zip(expected.into_iter().flatten())
    {
        approximate(actual, expected);
    }
}

#[test]
fn validates_order_ranges_finite_values_zoom_and_prompt_limits() {
    let mut schedule = schedule();
    let track = Channel::Zoom;
    assert_eq!(schedule.tracks.insert(track, vec![]), None);
    assert_eq!(schedule.validate(), Err(ScheduleError::EmptyTrack(track)));
    for frames in [[5, 5], [10, 5], [5, 60]] {
        schedule.tracks.insert(
            track,
            frames
                .map(|frame| key(frame, 1.0, Interpolation::Linear))
                .into(),
        );
        assert_eq!(
            schedule.validate(),
            Err(ScheduleError::TrackFrame {
                channel: track,
                frame: frames[1]
            })
        );
    }
    for value in [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        0.0,
        -1.0,
        1_000_001.0,
    ] {
        schedule
            .tracks
            .insert(track, vec![key(0, value, Interpolation::Linear)]);
        assert_eq!(
            sample(&schedule, 0),
            Err(ScheduleError::TrackValue {
                channel: track,
                frame: 0
            })
        );
    }
    let tiny = f64::from_bits(1);
    schedule.tracks.insert(
        track,
        vec![
            key(0, tiny, Interpolation::Linear),
            key(2, tiny, Interpolation::Linear),
        ],
    );
    assert_eq!(sample(&schedule, 1).unwrap().zoom, tiny);
    schedule.prompts = vec![PromptKeyframe {
        frame: 0,
        prompt: "é".repeat(2048),
    }];
    assert!(schedule.validate().is_ok());
    schedule.prompts.push(PromptKeyframe {
        frame: 0,
        prompt: "again".into(),
    });
    assert_eq!(schedule.validate(), Err(ScheduleError::PromptFrame(0)));
    schedule.prompts.pop();
    for prompt in [" ".into(), "é".repeat(2049)] {
        schedule.prompts[0].prompt = prompt;
        assert_eq!(schedule.validate(), Err(ScheduleError::Prompt(0)));
    }
}

#[test]
fn rejects_bad_bezier_coordinates_and_unsupported_wire_syntax() {
    let mut schedule = schedule();
    for [x1, y1, x2, y2] in [
        [0.75, 0.0, 0.25, 1.0],
        [0.0, f64::NAN, 1.0, 1.0],
        [0.0, 0.0, 1.0, 1.1],
    ] {
        schedule.tracks.insert(
            Channel::Angle,
            vec![key(0, 0.0, Interpolation::Bezier { x1, y1, x2, y2 })],
        );
        assert_eq!(
            schedule.validate(),
            Err(ScheduleError::Bezier {
                channel: Channel::Angle,
                frame: 0
            })
        );
    }
    let parse = |tracks| {
        serde_json::from_value::<Schedule>(
            json!({ "max_frames": 60, "prompts": [], "tracks": tracks }),
        )
    };
    let decoded = parse(json!({ "rotation_3d_x": [{"frame": 0, "value": 8}] })).unwrap();
    assert_eq!(
        decoded.tracks[&Channel::Rotation3dX][0].interpolation,
        Interpolation::Linear
    );
    assert!(parse(json!({"unsupported": [{"frame": 0, "value": 8}]})).is_err());
    assert!(parse(json!({"angle": [{"frame": 0, "value": "sin(t)"}]})).is_err());
    for (mode, interpolation) in [
        ("linear", Interpolation::Linear),
        ("step", Interpolation::Step),
    ] {
        let wire = json!({"type": mode});
        assert_eq!(serde_json::to_value(interpolation).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<Interpolation>(wire).unwrap(),
            interpolation
        );
        assert!(parse(
            json!({"angle": [{"frame": 0, "value": 8, "interpolation": {"type": mode, "expr": "t"}}]})
        )
        .is_err());
    }
}
