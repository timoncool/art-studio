//! The contract tests of an engine adapter. An adapter's own test calls [`check`] with a set it can load and a
//! small request it can run; every adapter passes the same checks, which is what makes an engine replaceable.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use art_engine_api::{CancelFlag, CancelKind, Engine, EngineError, Fit, MemoryBudget, ModelSet, Pixels, Progress, Request, Sink};

/// Records what an engine reports during a run.
#[derive(Default)]
pub struct Recorder {
    pub progress: Vec<Progress>,
    pub previews: usize,
    /// Called on every progress report, to cancel from inside a run.
    pub on_progress: Option<Box<dyn FnMut(&Progress) + Send>>,
}

impl Sink for Recorder {
    fn progress(&mut self, progress: Progress) {
        if let Some(hook) = self.on_progress.as_mut() {
            hook(&progress);
        }
        self.progress.push(progress);
    }

    fn preview(&mut self, _image: &Pixels) {
        self.previews += 1;
    }
}

fn budget() -> MemoryBudget {
    MemoryBudget { vram_bytes: None, ram_bytes: u64::MAX }
}

/// Runs every contract check; panics with the name of the one that failed.
pub fn check(engine: &dyn Engine, set: &ModelSet, request: &Request) {
    manifest_is_whole(engine, set);
    a_run_needs_a_loaded_model(engine, request);
    engine.load(set, &budget()).expect("load");
    assert_eq!(engine.loaded().map(|loaded| loaded.set), Some(set.id.clone()), "loaded() names the loaded set");
    the_plan_is_honest(engine, set, request);
    progress_never_goes_back(engine, request);
    the_same_seed_gives_the_same_picture(engine, request);
    another_seed_gives_another_picture(engine, request);
    a_run_cancelled_before_it_starts_makes_nothing(engine, request);
    a_run_cancelled_during_a_step_stops_within_it(engine, request);
    what_the_family_cannot_do_is_refused_by_code(engine, request);
    engine.unload();
    assert!(engine.loaded().is_none(), "unload() leaves nothing loaded");
}

fn manifest_is_whole(engine: &dyn Engine, set: &ModelSet) {
    let manifest = engine.describe();
    assert!(!manifest.id.is_empty() && !manifest.name.is_empty() && !manifest.version.is_empty(), "the manifest names the engine");
    assert!(!manifest.about.license.is_empty() && !manifest.about.url.is_empty(), "the manifest says whose engine it is");
    assert!(!manifest.backends.is_empty(), "the manifest lists its backends");
    assert!(manifest.family(&set.family).is_some(), "the manifest describes the family of the set under test");
    for family in &manifest.families {
        assert!(family.size.accepts(family.defaults.width, family.defaults.height), "{}: the default size is one the family accepts", family.id);
    }
}

fn a_run_needs_a_loaded_model(engine: &dyn Engine, request: &Request) {
    engine.unload();
    let refused = engine.run(request, &CancelFlag::new(), &mut Recorder::default());
    assert!(matches!(refused, Err(EngineError::NotLoaded)), "a run without a model is refused: {:?}", refused.map(|_| ()));
}

fn the_plan_is_honest(engine: &dyn Engine, set: &ModelSet, request: &Request) {
    let plan = engine.plan(set, request, &budget()).expect("plan");
    assert_ne!(plan.fit, Fit::DoesNotFit, "the request under test fits an unlimited budget");
    assert!(!plan.strategy.is_empty(), "a plan says how it runs");
}

fn progress_never_goes_back(engine: &dyn Engine, request: &Request) {
    let mut recorder = Recorder::default();
    let mut with_preview = request.clone();
    with_preview.preview_every = if engine.describe().family(&request.family).is_some_and(|family| family.caps.preview) { 1 } else { 0 };
    let output = engine.run(&with_preview, &CancelFlag::new(), &mut recorder).expect("run");
    assert_eq!((output.image.width, output.image.height), (request.width, request.height), "the picture is the size asked for");
    assert!(!recorder.progress.is_empty(), "a run reports progress");
    for pair in recorder.progress.windows(2) {
        assert!(pair[1].fraction >= pair[0].fraction, "progress went back: {:?} then {:?}", pair[0], pair[1]);
        assert!(pair[1].stage >= pair[0].stage, "stages went back: {:?} then {:?}", pair[0], pair[1]);
    }
    let last = recorder.progress.last().expect("progress");
    assert!((last.fraction - 1.0).abs() < 1e-3, "a finished run ends at 1: {last:?}");
    if with_preview.preview_every > 0 && request.steps > 1 {
        assert!(recorder.previews > 0, "an engine that offers previews sends them");
    }
}

fn the_same_seed_gives_the_same_picture(engine: &dyn Engine, request: &Request) {
    let first = engine.run(request, &CancelFlag::new(), &mut Recorder::default()).expect("run");
    let second = engine.run(request, &CancelFlag::new(), &mut Recorder::default()).expect("run");
    assert!(first.image == second.image, "the same seed gives the same picture");
    assert_eq!(first.seed, request.seed, "the output names its seed");
}

fn another_seed_gives_another_picture(engine: &dyn Engine, request: &Request) {
    let first = engine.run(request, &CancelFlag::new(), &mut Recorder::default()).expect("run");
    let mut other = request.clone();
    other.seed = request.seed.wrapping_add(1);
    let second = engine.run(&other, &CancelFlag::new(), &mut Recorder::default()).expect("run");
    assert!(first.image != second.image, "another seed gives another picture");
}

fn a_run_cancelled_before_it_starts_makes_nothing(engine: &dyn Engine, request: &Request) {
    let cancel = CancelFlag::new();
    cancel.request(CancelKind::Abandon);
    let mut recorder = Recorder::default();
    let refused = engine.run(request, &cancel, &mut recorder);
    assert!(matches!(refused, Err(EngineError::Cancelled)), "a run cancelled before it starts is cancelled");
    assert!(recorder.progress.iter().all(|progress| progress.step == 0), "a run cancelled before it starts takes no step");
}

fn a_run_cancelled_during_a_step_stops_within_it(engine: &dyn Engine, request: &Request) {
    let mut long = request.clone();
    long.steps = request.steps.max(4) * 4;
    let cancel = CancelFlag::new();
    let seen: Arc<Mutex<Vec<Instant>>> = Arc::default();
    let (flag, times) = (cancel.clone(), seen.clone());
    let mut recorder = Recorder {
        on_progress: Some(Box::new(move |progress| {
            times.lock().unwrap().push(Instant::now());
            if progress.step >= 2 {
                flag.request(CancelKind::Abandon);
            }
        })),
        ..Default::default()
    };
    let started = Instant::now();
    let refused = engine.run(&long, &cancel, &mut recorder);
    let stopped = Instant::now();
    assert!(matches!(refused, Err(EngineError::Cancelled)), "a run abandoned during its steps is cancelled");
    let times = seen.lock().unwrap();
    let steps: Vec<Duration> = times.windows(2).map(|pair| pair[1] - pair[0]).collect();
    let longest = steps.iter().max().copied().unwrap_or_else(|| stopped - started);
    let after = stopped - *times.last().expect("progress before the cancel");
    assert!(after <= longest * 2 + Duration::from_millis(50), "the run stopped {after:?} after the cancel; a step takes {longest:?}");
    assert!(recorder.progress.last().is_some_and(|progress| progress.step < long.steps), "an abandoned run does not finish its steps");
}

fn what_the_family_cannot_do_is_refused_by_code(engine: &dyn Engine, request: &Request) {
    let manifest = engine.describe();
    let family = manifest.family(&request.family).expect("family");
    let mut unknown = request.clone();
    unknown.family = "no-such-family".into();
    let refused = engine.run(&unknown, &CancelFlag::new(), &mut Recorder::default());
    assert!(matches!(refused, Err(EngineError::UnknownFamily { .. })), "an unknown family is refused");
    if !family.caps.lora {
        let mut with_lora = request.clone();
        with_lora.loras.push(art_engine_api::Lora { path: "missing.safetensors".into(), weight: 1.0 });
        let refused = engine.run(&with_lora, &CancelFlag::new(), &mut Recorder::default());
        assert!(matches!(refused, Err(EngineError::Unsupported { .. })), "a LoRA the family cannot take is refused, not ignored");
    }
    let mut odd = request.clone();
    odd.width = request.width + 1;
    if !family.size.accepts(odd.width, odd.height) {
        let refused = engine.run(&odd, &CancelFlag::new(), &mut Recorder::default());
        assert!(matches!(refused, Err(EngineError::GeometryRefused { .. })), "a size the family does not accept is refused with another");
    }
}
