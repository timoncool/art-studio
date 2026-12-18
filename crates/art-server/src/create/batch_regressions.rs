//! Batch grouping and preview accounting without any installed engine.
use super::{preview::Slot, recipe::Recipe};
use art_engine_api::Pixels;
use serde_json::json;

#[test]
fn legacy_count_never_opted_in_and_reblocking_preserves_the_entire_seed_stream() {
    let legacy: Recipe = serde_json::from_value(json!({"model":"mock","count":64})).unwrap();
    assert!(!legacy.auto_batch);
    assert_eq!(legacy.batch_size, 1);
    assert_eq!(legacy.seed_groups(17, 64).len(), 64);
    let first = (1u64 << 53) - 3;
    for mode in ["random", "up", "locked"] {
        let mut recipe: Recipe = serde_json::from_value(json!({
            "model":"mock","count":64,"seed":first,"seed_mode":mode
        })).unwrap();
        let expected: Vec<_> = recipe.seed_groups(first, 64).into_iter().flatten().collect();
        assert_eq!(expected[0], first);
        assert_eq!(expected.iter().collect::<std::collections::HashSet<_>>().len(),
                   if mode == "locked" { 1 } else { 64 });
        for size in [2, 4, 8, 16, 32, 64] {
            recipe.batch_size = size;
            recipe.count = 64 / size;
            let saved: Recipe = serde_json::from_value(serde_json::to_value(&recipe).unwrap()).unwrap();
            assert!(!saved.auto_batch);
            let actual: Vec<_> = saved.seed_groups(first, saved.count).into_iter().flatten().collect();
            assert_eq!(actual, expected, "{mode}, size {size}");
        }
    }
}

#[test]
fn counters_cover_the_whole_pass_not_just_the_ring_or_the_animation() {
    let slot = Slot::for_pass(64, 1);
    for _ in 0..4 {
        for index in (0..64).rev() {
            let channels = [1, 3, 4, 4][index as usize % 4];
            slot.put_indexed(Some(index), Pixels::filled(4, 3, channels, index as u8)).unwrap();
        }
    }
    let mut bad = Pixels::filled(4, 3, 3, 11);
    bad.data.pop();
    assert!(slot.put_indexed(Some(2), bad).is_none());
    assert_eq!(slot.stats(), json!({
        "frames":256,"members":64,"raw_bytes":9216,"live_bytes":9216,"rejected":1
    }));
    assert_eq!(slot.latest_number(), 256);
}
