use std::num::NonZeroU32;

use art_plugin_animation::{
    parse_deforum, sample, FrameRate, PreviewFrame, PreviewSequence, PreviewSequenceError,
    RenderPlan, RenderPlanError, ScheduleError,
};
use serde_json::json;

#[test]
fn public_sequence_keeps_indices_and_exact_frame_extents() {
    let schedule = parse_deforum(json!({
        "max_frames": 60,
        "angle": "0:(0), 20:(40), 59:(60)",
        "animation_prompts": {"0": "early", "20": "late"}
    }))
    .unwrap();
    let rate = FrameRate::new(30_000, 1001).unwrap();
    let plan = RenderPlan::new(&schedule, rate, 1920, 1080).unwrap();
    let sequence = PreviewSequence::new(&schedule, plan).unwrap();
    let mut frames = sequence.frames();
    let mut previous_end = 0;
    for index in 0..60 {
        assert_eq!(frames.len(), 60 - index as usize);
        let frame: PreviewFrame = frames.next().unwrap().unwrap();
        assert_eq!(frame.sample, sample(&schedule, index).unwrap());
        assert_eq!(frame.dimensions.map(NonZeroU32::get), [1920, 1080]);
        assert_eq!(frame.time_denominator.get(), 30_000);
        assert_eq!(frame.time_numerators, [previous_end, previous_end + 1001]);
        previous_end = frame.time_numerators[1];
    }
    assert_eq!(previous_end, 60_060);
    assert_eq!(frames.len(), 0);
    assert!(frames.next().is_none());
    assert_eq!(
        sequence.frame(plan.frame_count()),
        Err(ScheduleError::SampleFrame {
            frame: 60,
            max_frames: 60,
        })
    );

    let single = parse_deforum(json!({"max_frames": 1, "angle": "0:(5)"})).unwrap();
    assert!(matches!(
        PreviewSequence::new(&single, plan),
        Err(PreviewSequenceError::FrameCount {
            planned: 60,
            scheduled: 1,
        })
    ));

    let side = u32::MAX;
    let single_plan = RenderPlan::new(&single, rate, side, side).unwrap();
    let single_sequence = PreviewSequence::new(&single, single_plan).unwrap();
    let mut frames = single_sequence.frames();
    assert_eq!(frames.len(), 1);
    let frame = frames.next().unwrap().unwrap();
    assert_eq!(frame.sample, sample(&single, 0).unwrap());
    assert_eq!(frame.dimensions.map(NonZeroU32::get), [side, side]);
    assert_eq!(frame.time_numerators, [0, 1001]);
    assert_eq!(frame.time_denominator.get(), 30_000);
    assert!(frames.next().is_none());

    assert_eq!(FrameRate::new(0, 1001), Err(RenderPlanError::FrameRate));
    assert_eq!(FrameRate::new(30_000, 0), Err(RenderPlanError::FrameRate));
    assert_eq!(
        RenderPlan::new(&single, rate, 0, 1080),
        Err(RenderPlanError::Dimensions)
    );
    assert_eq!(
        RenderPlan::new(&single, rate, 1920, 0),
        Err(RenderPlanError::Dimensions)
    );
}
