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

#[tokio::test]
async fn a_saved_member_replays_its_own_recipe_not_the_last_form_or_the_first_seed() {
    use super::{Assets, Deps, Engines, JobQueue, Library, Previews, Prompts, Tasks};
    use crate::engines::testing;
    use std::sync::Arc;

    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    let library = Arc::new(Library::new(data.clone()));
    let jobs = JobQueue::new();
    let (tasks, _) = Tasks::open(&data, &library);
    tasks.attach(&jobs);
    let deps = Deps {
        vision: std::sync::Arc::new(crate::vision::Vision::new(None)),
        jobs, library, tasks, previews: Previews::default(),
        engines: Arc::new(Engines::bare_with(testing::without_negative())),
        assets: Arc::new(Assets::new(root.path())),
        prompts: Arc::new(Prompts::new(data)),
    };
    let mut saved = Vec::new();
    for (model, size, cfg, sampler, scheduler, detail, seed_mode) in [
        ("mock", (96, 64), 3.25_f32, "euler", "karras", 5, "up"),
        (testing::MODEL, (64, 80), 1.0, "dpm++2m", "simple", 2, "random"),
        ("mock", (72, 88), 4.5, "euler", "normal", 3, "locked"),
    ] {
        let mut asked = json!({
            "model": model, "prompt": "a {red|blue} kite # private", "seed": 42103,
            "count": 2, "seed_mode": seed_mode, "steps": 2, "width": size.0, "height": size.1,
            "guidance": cfg, "sampler": sampler, "scheduler": scheduler, "raw": { "detail": detail }
        });
        if model == "mock" {
            asked["negative"] = json!("{blur|grain} # private");
        }
        let task = super::submit(&deps, serde_json::from_value(asked).unwrap(), false).await.unwrap();
        assert_eq!(task.units.len(), 2);
        for unit in &task.units {
            let done = deps.jobs.wait(&unit.job_id, 30).await.unwrap();
            assert_eq!(done["status"], "done", "{done}");
            let id = done["result"]["work"].as_str().unwrap();
            let work = deps.library.get(id).unwrap().work;
            let file = std::io::BufReader::new(std::fs::File::open(deps.library.image(id).unwrap()).unwrap());
            let (_, _, record) = art_media::read_master(file, Some(id)).unwrap();
            assert_eq!(record["recipe"], work.recipe);
            let recipe: Recipe = serde_json::from_value(record["recipe"].clone()).unwrap();
            assert_eq!(recipe.model, model);
            assert_eq!(work.origin.model, model);
            assert_eq!(recipe.seed, Some(unit.seed));
            assert_eq!(work.origin.seed, unit.seed);
            assert_eq!((recipe.count, recipe.batch_size, recipe.loopback_count, recipe.seed_mode), (1, 1, 1, None));
            assert_eq!((work.width, work.height), size);
            assert_eq!((recipe.width, recipe.height), (Some(size.0), Some(size.1)));
            assert_eq!((recipe.steps, recipe.guidance), (Some(2), Some(cfg)));
            assert_eq!(recipe.sampler.as_deref(), Some(sampler));
            assert_eq!(recipe.scheduler.as_deref(), Some(scheduler));
            assert_eq!(recipe.raw["detail"], detail);
            assert_eq!(work.origin.settings["detail"], detail);
            assert_eq!(recipe.template.as_deref(), Some("a {red|blue} kite"));
            assert!(matches!(recipe.prompt.as_str(), "a red kite" | "a blue kite"));
            assert_eq!(recipe.prompt, work.prompt);
            if model == "mock" {
                assert_eq!(recipe.negative_template.as_deref(), Some("{blur|grain}"));
                assert!(matches!(recipe.negative.as_deref(), Some("blur" | "grain")));
            } else {
                assert!(recipe.negative.is_none() && recipe.negative_template.is_none());
            }
            saved.push((work, recipe));
        }
    }

    // Replay after switching models. No task-level seed or mutable prompt template drives this pass.
    for (original, recipe) in saved.into_iter().rev() {
        let repeated = super::submit(&deps, recipe, false).await.unwrap();
        assert_eq!(repeated.units.len(), 1);
        let done = deps.jobs.wait(&repeated.units[0].job_id, 30).await.unwrap();
        assert_eq!(done["status"], "done", "{done}");
        let id = done["result"]["work"].as_str().unwrap();
        assert_ne!(id, original.id);
        let work = deps.library.get(id).unwrap().work;
        assert_eq!(work.recipe, original.recipe);
        assert_eq!(work.origin.seed, original.origin.seed);
        assert_eq!(deps.library.pixels(id).unwrap(), deps.library.pixels(&original.id).unwrap());
    }
}
