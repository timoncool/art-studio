use super::*;
use art_engine_api::{Engine, EngineManifest, Loaded, MemoryBudget, ModelFile, ModelSet, ParamKind, ParamSpec, Plan};
use art_engine_mock::MockEngine;

fn engines() -> Arc<Engines> {
    Arc::new(Engines::bare())
}

#[derive(Clone, Copy, Debug)]
enum Readback {
    Opposite,
    Identical,
    Missing,
    Different(&'static str),
}

struct PathEngine {
    mock: MockEngine,
    readback: Readback,
    requested: std::sync::Mutex<Vec<bool>>,
}

impl Engine for PathEngine {
    fn describe(&self) -> EngineManifest {
        let mut manifest = self.mock.describe();
        manifest.families[0].params.push(ParamSpec {
            key: "flash_attention".into(),
            kind: ParamKind::Bool,
            min: None,
            max: None,
            step: None,
            default: json!(true),
            choices: Vec::new(),
        });
        manifest
    }

    fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
        self.mock.probe(path)
    }

    fn plan(&self, set: &ModelSet, request: &Request, budget: &MemoryBudget) -> Result<Plan, EngineError> {
        let mut request = request.clone();
        request.raw.remove("flash_attention");
        self.mock.plan(set, &request, budget)
    }

    fn load(&self, set: &ModelSet, budget: &MemoryBudget) -> Result<(), EngineError> {
        self.mock.load(set, budget)
    }

    fn unload(&self) {
        self.mock.unload();
    }

    fn loaded(&self) -> Option<Loaded> {
        self.mock.loaded()
    }

    fn run_build(&self, output: &Output) -> Option<String> {
        output.settings.get("test_build")?.as_str().map(str::to_owned)
    }

    fn run(&self, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        let mut request = request.clone();
        let toggle = request.raw.remove("flash_attention").unwrap().as_bool().unwrap();
        let mut requested = self.requested.lock().unwrap();
        requested.push(toggle);
        let warmed = requested.len().is_multiple_of(2);
        let mut output = self.mock.run(&request, cancel, sink)?;
        output.timings.steps_ms = if toggle { 2000 } else { 400 };
        output.settings.insert("test_build".into(), json!("test-build"));
        let mut resolved = json!({
            "backend": "test-backend",
            "recipe": "test-recipe",
            "steps": request.steps,
            "timing_interval": "sampling",
        });
        match self.readback {
            // Deliberately disagree on the warmup to check that only the warmed sample supplies evidence.
            Readback::Opposite => resolved["applied"] = json!({ "flash_attention": if warmed { toggle } else { !toggle } }),
            Readback::Identical => resolved["applied"] = json!({ "flash_attention": true }),
            Readback::Missing => (),
            Readback::Different(field) => {
                resolved["applied"] = json!({ "flash_attention": toggle });
                if !toggle {
                    match field {
                        "build" => { output.settings.insert("test_build".into(), json!("other-build")); }
                        "seed" => output.seed += 1,
                        "width" => output.image.width += 8,
                        "steps" => resolved["steps"] = json!(request.steps + 1),
                        _ => resolved[field] = json!("different"),
                    }
                }
            }
        }
        output.settings.insert("resolved".into(), resolved);
        Ok(output)
    }
}

#[test]
fn a_path_is_slow_only_when_the_other_way_is_clearly_faster() {
    assert!(path_is_slow(500.0, 100.0), "the RDNA2 case: steps about five times faster without it");
    assert!(path_is_slow(130.0, 100.0));
    assert!(!path_is_slow(129.0, 100.0), "inside the noise");
    assert!(!path_is_slow(100.0, 500.0), "a path that is faster stays");
    assert!(!path_is_slow(0.0, 100.0));
    assert!(!path_is_slow(100.0, 0.0));
}

#[test]
fn the_short_run_is_a_legal_size_near_512_with_at_most_four_steps() {
    let engines = engines();
    for card in crate::models::cards(&engines) {
        let (width, height, steps) = short_run(&card);
        assert_eq!(card.size.nearest(width, height), (width, height), "{} runs at a size its family accepts", card.id);
        assert!((1..=4).contains(&steps), "{}: {steps}", card.id);
    }
}

#[test]
fn the_check_measures_every_model_that_runs_here_and_adds_nothing_to_the_library() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let engines = engines();
    let told = Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
    let sink = told.clone();
    let report = run(&engines, root.path(), &move |event| sink.lock().unwrap().push(event), &CancelFlag::new()).unwrap();
    assert!(!report.results.is_empty(), "the test engine's model runs here");
    for result in &report.results {
        assert!(result.failure.is_none(), "{result:?}");
        let run = &result.runs[0];
        assert!(run.steps >= 1 && run.ms_per_step >= 0.0);
        assert!(report.text.contains(&result.model), "{}", report.text);
    }
    assert!(report.text.starts_with("Art Studio "), "{}", report.text);
    assert!(report.text.contains("GPU:") && report.text.contains("CPU floor"));
    assert!(told.lock().unwrap().iter().any(|event| event["stage"] == "benchmark"), "progress is told");
    assert!(!root.path().join("data").exists(), "no work, no project, nothing of the library was made");
    assert_eq!(load(root.path()).unwrap().unwrap(), report, "the report is kept for the next look");
}

#[test]
fn a_cancel_ends_the_whole_check_as_cancelled() {
    let root = tempfile::tempdir().unwrap();
    let cancel = CancelFlag::new();
    cancel.request(CancelKind::Abandon);
    let error = run(&engines(), root.path(), &|_| {}, &cancel).unwrap_err();
    assert_eq!(error, crate::jobs::CANCELLED);
    assert!(load(root.path()).unwrap().is_none(), "nothing is kept of a check that did not end");
}

#[test]
fn only_a_matched_warmed_pair_can_change_an_implicit_request() {
    let root = tempfile::tempdir().unwrap();
    let plain = Request::new(art_engine_mock::FAMILY, Operation::Create, "x", 64, 64, 1, 1);
    let mut chosen = plain.clone();
    chosen.raw.insert("flash_attention".into(), json!(true));
    let other = Request::new("another", Operation::Create, "x", 64, 64, 1, 1);
    for readback in [
        Readback::Opposite, Readback::Identical, Readback::Missing,
        Readback::Different("build"), Readback::Different("backend"), Readback::Different("recipe"),
        Readback::Different("width"), Readback::Different("seed"), Readback::Different("steps"),
        Readback::Different("timing_interval"),
    ] {
        let engine = Arc::new(PathEngine {
            mock: MockEngine::new(std::time::Duration::ZERO),
            readback,
            requested: std::sync::Mutex::new(Vec::new()),
        });
        let engines = Arc::new(Engines::bare().with_replaced(crate::engines::Entry {
            id: art_engine_mock::ENGINE_ID.into(),
            engine: engine.clone(),
            own_sets: vec![MockEngine::set()],
        }));
        let report = run(&engines, root.path(), &|_| {}, &CancelFlag::new()).unwrap();
        let measured = report.results.iter().find(|result| result.family == plain.family).unwrap();
        assert!(measured.failure.is_none(), "{measured:?}");
        assert_eq!(*engine.requested.lock().unwrap(), [true, true, false, false]);
        assert_eq!(measured.runs.len(), 2);
        assert_eq!(measured.runs[0].steps_ms, 2000);
        assert_eq!(measured.runs[1].steps_ms, 400);
        let verified = matches!(readback, Readback::Opposite);
        let off = json!(false);
        let expected = verified.then_some(&off);
        assert_eq!(measured.runs[1].path_verified, Some(verified), "{readback:?}");
        assert_eq!(measured.switched_off.get("flash_attention"), expected, "{readback:?}");
        assert_eq!(load(root.path()).unwrap().unwrap(), report);
        assert_eq!(with_decisions(root.path(), &plain).raw.get("flash_attention"), expected, "{readback:?}");
        assert!(matches!(with_decisions(root.path(), &chosen), Cow::Borrowed(_)));
        assert!(matches!(with_decisions(root.path(), &other), Cow::Borrowed(_)));
    }
}

#[test]
fn an_old_report_with_timings_but_no_applied_evidence_cannot_change_a_request() {
    let root = tempfile::tempdir().unwrap();
    let (machine, results) = sample();
    let mut legacy = json!({ "at": 1, "program": "1", "machine": machine, "results": results, "text": "" });
    for run in legacy["results"][0]["runs"].as_array_mut().unwrap() {
        let run = run.as_object_mut().unwrap();
        run.remove("path_evidence");
        run.remove("path_verified");
    }
    crate::platform::fs::write_atomic(&root.path().join(FILE), &serde_json::to_vec(&legacy).unwrap()).unwrap();
    let loaded = load(root.path()).unwrap().unwrap();
    assert_eq!(loaded.results[0].runs.len(), 2);
    assert!(loaded.results[0].switched_off.is_empty());
    let plain = Request::new("f1", Operation::Create, "x", 64, 64, 1, 1);
    assert!(matches!(with_decisions(root.path(), &plain), Cow::Borrowed(_)));
}

fn sample() -> (Value, Vec<FamilyResult>) {
    let machine = json!({ "gpu": "Test GPU", "vram_total": 8_589_934_592u64, "ram_total": 17_179_869_184u64, "cpu_ok": true, "cpu_missing": [] });
    let mut off = Map::new();
    off.insert("flash_attention".into(), json!(false));
    let slow = FamilyResult {
        model: "m1".into(),
        family: "f1".into(),
        engine: "e".into(),
        runs: vec![
            Run { path: None, path_evidence: None, path_verified: None, width: 512, height: 512, steps: 4, load_ms: 3200, steps_ms: 2000, decode_ms: 400, ms_per_step: 500.0, peak_vram_bytes: Some(5_368_709_120) },
            Run { path: Some("flash_attention=false".into()), path_evidence: None, path_verified: None, width: 512, height: 512, steps: 4, load_ms: 0, steps_ms: 400, decode_ms: 400, ms_per_step: 100.0, peak_vram_bytes: None },
        ],
        switched_off: off,
        failure: None,
    };
    let failed = FamilyResult { model: "m2".into(), family: "f2".into(), engine: "e".into(), runs: vec![], switched_off: Map::new(), failure: Some(Failure { code: "engine_failed".into(), text: "it stopped".into() }) };
    (machine, vec![slow, failed])
}

#[test]
fn the_text_names_a_failed_model_and_a_switched_off_path() {
    let _language = crate::i18n::test_language("en");
    let (machine, results) = sample();
    let text = render_text("1.0.0", &machine, &results);
    assert!(text.starts_with("Art Studio 1.0.0 - check of this machine\n"), "{text}");
    assert!(text.contains("Test GPU - VRAM 8.0 GB - RAM 16.0 GB - CPU floor: ok"), "{text}");
    assert!(text.contains("m1: 512x512, steps: 4 - load 3.2 s, step 500 ms, decode 0.4 s, peak 5.0 GB"), "{text}");
    assert!(text.contains("m1 [flash_attention=false]"), "{text}");
    assert!(text.contains("flash_attention is switched to false"), "{text}");
    assert!(text.contains("m2: failed - it stopped (engine_failed)"), "{text}");
    let short = render_text("1.0.0", &json!({ "cpu_ok": false, "cpu_missing": ["avx2", "bmi2"] }), &[]);
    assert!(short.contains("GPU: none - VRAM ? - RAM ? - CPU floor: missing avx2, bmi2"), "{short}");
    assert!(short.contains("No model is installed"), "{short}");
}

#[test]
fn the_text_is_in_the_language_of_the_window() {
    let _language = crate::i18n::test_language("ru");
    let (machine, results) = sample();
    let text = render_text("1.0.0", &machine, &results);
    assert!(text.starts_with("Art Studio 1.0.0 - проверка этого компьютера\n"), "{text}");
    assert!(text.contains("видеопамять 8.0 ГБ") && text.contains("шагов: 4") && text.contains("сбой - it stopped"), "{text}");
    for english in ["GPU:", "CPU floor", "steps", "load ", "decode", ": failed", "switched", " GB"] {
        assert!(!text.contains(english), "{english} in {text}");
    }
    for lang in crate::i18n::LANGUAGES {
        crate::i18n::set_language(lang).unwrap();
        let text = render_text("1.0.0", &machine, &results);
        assert!(!text.contains("machine-report-") && text.contains("m1 [flash_attention=false]"), "{lang}: {text}");
    }
}

