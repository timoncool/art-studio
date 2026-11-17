//! The registered engines and the one owner of the loaded model. Every heavy run of an engine goes through
//! here: one at a time, with a budget from the arbiter, with whatever else is loaded leaving the card first.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use art_engine_api::{validate, CancelFlag, EngineError, Fit, MemoryBudget, ModelSet, Output, Plan, Progress, Request, Sink, Stage};
use serde::Serialize;

use super::{arbiter, hw, registry, Entry};
use crate::runs::Runs;

/// A model set and the engine that runs it.
#[derive(Clone, Debug)]
pub(crate) struct Model {
    pub(crate) engine: String,
    pub(crate) set: ModelSet,
}

struct Held {
    engine: String,
    last_used: Instant,
    /// The card's memory other programs held when the model was loaded: what is above it during a run is ours.
    others: u64,
}

struct PeakWatch {
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    /// The card's memory in use, by every program.
    peak: std::sync::Arc<std::sync::atomic::AtomicU64>,
    /// What the driver counts this process holding; stays at `NOT_SEEN` where it does not say.
    process: std::sync::Arc<std::sync::atomic::AtomicU64>,
    thread: std::thread::JoinHandle<()>,
}

impl PeakWatch {
    const EVERY: Duration = Duration::from_millis(250);
    const NOT_SEEN: u64 = u64::MAX;

    fn start() -> Self {
        use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
        let stop = std::sync::Arc::new(AtomicBool::new(false));
        let peak = std::sync::Arc::new(AtomicU64::new(arbiter::card_used()));
        let process = std::sync::Arc::new(AtomicU64::new(Self::NOT_SEEN));
        let (stopped, seen, mine) = (stop.clone(), peak.clone(), process.clone());
        let thread = std::thread::spawn(move || {
            while !stopped.load(Ordering::Relaxed) {
                Self::sample(&seen, &mine);
                std::thread::sleep(Self::EVERY);
            }
        });
        PeakWatch { stop, peak, process, thread }
    }

    fn sample(card: &std::sync::atomic::AtomicU64, process: &std::sync::atomic::AtomicU64) {
        use std::sync::atomic::Ordering;
        card.fetch_max(arbiter::card_used(), Ordering::Relaxed);
        if let Some(held) = hw::process_vram() {
            let before = process.load(Ordering::Relaxed);
            process.store(if before == Self::NOT_SEEN { held } else { before.max(held) }, Ordering::Relaxed);
        }
    }

    /// The peak of the run and how it was seen: the driver's count of this process where it gives one, else the
    /// card's memory in use above what other programs held (`others`).
    fn finish(self, others: u64) -> (u64, &'static str) {
        use std::sync::atomic::Ordering;
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.thread.join();
        Self::sample(&self.peak, &self.process);
        match self.process.load(Ordering::Relaxed) {
            Self::NOT_SEEN => (self.peak.load(Ordering::Relaxed).saturating_sub(others), "card"),
            held => (held, "process"),
        }
    }
}

pub(crate) struct Engines {
    /// The folder the program keeps its downloads in.
    root: PathBuf,
    entries: Vec<Entry>,
    /// Held for the whole of a run: two runs never share the card.
    run: Mutex<()>,
    held: Mutex<Option<Held>>,
    /// Tells the component of an engine's build whose download is not finished; set once by the app.
    updating: std::sync::OnceLock<Updating>,
    /// What every run took: the plans of later requests are measured from it.
    runs: std::sync::Arc<Runs>,
}

type Updating = Box<dyn Fn(&str) -> Option<String> + Send + Sync>;

#[derive(Serialize)]
pub(crate) struct Status {
    /// A run is going now.
    pub(crate) busy: bool,
    pub(crate) loaded: Option<LoadedModel>,
}

#[derive(Serialize)]
pub(crate) struct LoadedModel {
    pub(crate) engine: String,
    pub(crate) set: String,
    pub(crate) family: String,
    pub(crate) vram_bytes: Option<u64>,
    pub(crate) idle_seconds: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Busy;

/// Why the files of an engine's build cannot be replaced now.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum LibraryHeld {
    /// A picture is being made (by any engine), and the run lock is the one that guards the library.
    RunGoing,
    /// The library is mapped into the process for the rest of the run.
    Mapped,
}

impl Engines {
    /// The engines of this build, in the order of the registry.
    pub(crate) fn new(root: &Path) -> Self {
        Engines {
            root: root.to_path_buf(),
            entries: registry::build(root),
            run: Mutex::new(()),
            held: Mutex::new(None),
            updating: std::sync::OnceLock::new(),
            runs: std::sync::Arc::new(Runs::open(root)),
        }
    }

    /// Gives the engines the way to ask which build of an engine is being downloaded; a picture with such an engine
    /// is refused until the download is published.
    pub(crate) fn watch_updates(&self, probe: impl Fn(&str) -> Option<String> + Send + Sync + 'static) {
        if self.updating.set(Box::new(probe)).is_err() {
            tracing::error!("[ERROR] the engines already watch their downloads");
        }
    }

    /// Runs `act` while no run is going and the engine's library is not mapped, with the run lock held so that no
    /// picture loads the library between the check and `act`. `Err` when either does not hold.
    pub(crate) fn while_library_free<T>(&self, engine: &str, act: impl FnOnce() -> T) -> Result<T, LibraryHeld> {
        let _run = match self.run.try_lock() {
            Ok(run) => run,
            Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return Err(LibraryHeld::RunGoing),
        };
        if self.entry(engine).is_some_and(|entry| entry.engine.library_in_use()) {
            return Err(LibraryHeld::Mapped);
        }
        Ok(act())
    }

    /// Engines with nothing on the disk: the test engine alone can run.
    #[cfg(test)]
    pub(crate) fn bare() -> Self {
        Engines { runs: std::sync::Arc::new(Runs::memory()), ..Self::new(Path::new("no-such-root")) }
    }

    pub(crate) fn runs(&self) -> &Runs {
        &self.runs
    }

    /// The engines of `bare` and one more.
    #[cfg(test)]
    pub(crate) fn bare_with(entry: Entry) -> Self {
        let mut engines = Self::bare();
        engines.entries.push(entry);
        engines
    }

    /// The same engines with the one of `entry`'s id swapped for `entry`.
    #[cfg(test)]
    pub(crate) fn with_replaced(mut self, entry: Entry) -> Self {
        let slot = self.entries.iter_mut().find(|e| e.id == entry.id).expect("an engine of that id");
        *slot = entry;
        self
    }

    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn entries(&self) -> &[Entry] {
        &self.entries
    }

    fn entry(&self, id: &str) -> Option<&Entry> {
        self.entries.iter().find(|entry| entry.id == id)
    }

    fn held(&self) -> MutexGuard<'_, Option<Held>> {
        self.held.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// What the program holds on the card now and can give back.
    fn freeable(&self) -> u64 {
        let held = self.held();
        held.as_ref().and_then(|held| self.entry(&held.engine)).and_then(|entry| entry.engine.loaded()).and_then(|loaded| loaded.vram_bytes).unwrap_or(0)
    }

    fn checked(&self, model: &Model, request: &Request) -> Result<(&Entry, MemoryBudget), EngineError> {
        let entry = self
            .entry(&model.engine)
            .ok_or_else(|| EngineError::Unavailable { code: "engine_not_registered".into(), detail: model.engine.clone() })?;
        let manifest = entry.engine.describe();
        if manifest.place == art_engine_api::Place::Local {
            if let Some(component) = self.updating.get().and_then(|probe| probe(&model.engine)) {
                return Err(EngineError::Unavailable { code: "engine_updating".into(), detail: component });
            }
            let floor = super::failures::floor();
            if !floor.ok {
                return Err(EngineError::Unavailable { code: "cpu_unsupported".into(), detail: floor.missing.join(", ") });
            }
        }
        if manifest.usable_backend().is_none() {
            let why = manifest.backends.iter().find_map(|backend| backend.unavailable.clone());
            return Err(match why {
                Some(why) => EngineError::Unavailable { code: why.code, detail: why.detail },
                None => EngineError::Unavailable { code: "no_backend".into(), detail: manifest.id.clone() },
            });
        }
        let family = manifest.family(&request.family).ok_or_else(|| EngineError::UnknownFamily { family: request.family.clone() })?;
        validate(family, request)?;
        Ok((entry, arbiter::budget(&manifest, self.freeable())))
    }

    /// Memory and time of a request before anything is loaded.
    pub(crate) fn plan(&self, model: &Model, request: &Request) -> Result<Plan, EngineError> {
        let (entry, budget) = self.checked(model, request)?;
        let mut plan = entry.engine.plan(&model.set, request, &budget)?;
        if plan.seconds.is_none() {
            plan.seconds = self.measured_seconds(entry, request);
        }
        Ok(plan)
    }

    /// The seconds the request should take from what earlier runs took here; `None` before any was measured.
    fn measured_seconds(&self, entry: &Entry, request: &Request) -> Option<f32> {
        if Self::tuned(entry, request) {
            return None;
        }
        let backend = Self::backend_of(entry)?;
        self.runs.seconds(&request.family, &backend, request.width, request.height, crate::runs::reference_count(request), request.steps)
    }

    /// Whether the request carries LoRAs or settings of the model's own that differ from their defaults (a second
    /// pass, a step cache): such a run takes a time of its own, which no run of the plain request says (a LoRA
    /// made Klein's steps half as slow again on the card: 4.5 against 3.0 a second).
    pub(crate) fn tuned(entry: &Entry, request: &Request) -> bool {
        if !request.loras.is_empty() {
            return true;
        }
        let manifest = entry.engine.describe();
        let Some(family) = manifest.family(&request.family) else { return !request.raw.is_empty() };
        request.raw.iter().any(|(key, value)| {
            let Some(param) = family.params.iter().find(|param| &param.key == key) else { return true };
            match (value.as_f64(), param.default.as_f64()) {
                (Some(asked), Some(default)) => asked != default,
                _ => *value != param.default,
            }
        })
    }

    /// `tuned` for the engine a model runs on, for the journal of its runs.
    pub(crate) fn tuned_on(&self, engine: &str, request: &Request) -> bool {
        self.entry(engine).is_some_and(|entry| Self::tuned(entry, request))
    }

    /// The build of an engine that runs on this computer, by the name the journal keeps (`cuda12`, `vulkan`).
    pub(crate) fn backend_of(entry: &Entry) -> Option<String> {
        let id = entry.engine.describe().usable_backend()?.id;
        serde_json::to_value(id).ok()?.as_str().map(str::to_string)
    }

    /// The build a model's engine runs on, for the journal of its runs.
    pub(crate) fn backend_named(&self, engine: &str) -> Option<String> {
        self.entry(engine).and_then(Self::backend_of)
    }

    #[cfg(test)]
    pub(crate) fn run(&self, model: &Model, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        self.run_phased(model, request, cancel, sink, &|| {})
    }

    /// `run`, telling `started` once the card is this run's and before anything is loaded.
    pub(crate) fn run_phased(&self, model: &Model, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink, started: &dyn Fn()) -> Result<Output, EngineError> {
        let request = &*super::benchmark::with_decisions(&self.root, request);
        let _run = self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if cancel.requested().is_some() {
            return Err(EngineError::Cancelled);
        }
        started();
        let (entry, budget) = self.checked(model, request)?;
        let plan = entry.engine.plan(&model.set, request, &budget)?;
        if plan.fit == Fit::DoesNotFit {
            return Err(EngineError::OutOfMemory {
                needed_bytes: plan.vram_bytes.max(plan.ram_bytes),
                budget_bytes: budget.vram_bytes.unwrap_or(budget.ram_bytes),
            });
        }
        let other = self.held().as_ref().filter(|held| held.engine != model.engine).map(|held| held.engine.clone());
        if let Some(other) = other.as_deref().and_then(|id| self.entry(id)) {
            other.engine.unload();
            *self.held() = None;
        }
        let on_card = budget.vram_bytes.is_some();
        let mut others = self.held().as_ref().map_or(0, |held| held.others);
        if entry.engine.loaded().map(|loaded| loaded.set) != Some(model.set.id.clone()) {
            sink.progress(Progress { stage: Stage::Loading, step: 0, steps: 0, fraction: 0.0 });
            entry.engine.unload();
            *self.held() = None;
            others = if on_card { arbiter::card_used() } else { 0 };
            entry.engine.load(&model.set, &budget)?;
        }
        *self.held() = Some(Held { engine: model.engine.clone(), last_used: Instant::now(), others });
        // a stop asked for while the model was loading: the steps do not start
        if cancel.requested().is_some() {
            return Err(EngineError::Cancelled);
        }
        let watch = on_card.then(PeakWatch::start);
        let mut output = entry.engine.run(request, cancel, sink);
        let peak = watch.map(|watch| watch.finish(others));
        if let (Ok(output), Some((peak, source))) = (output.as_mut(), peak) {
            if output.peak_vram_bytes.is_none() {
                output.peak_vram_bytes = Some(peak);
                output.peak_source = Some(source);
            }
        }
        if let Some(held) = self.held().as_mut() {
            held.last_used = Instant::now();
        }
        output
    }

    pub(crate) fn status(&self) -> Status {
        let busy = matches!(self.run.try_lock(), Err(std::sync::TryLockError::WouldBlock));
        let held = self.held();
        let loaded = held.as_ref().and_then(|held| {
            let loaded = self.entry(&held.engine)?.engine.loaded()?;
            Some(LoadedModel {
                engine: held.engine.clone(),
                set: loaded.set,
                family: loaded.family,
                vram_bytes: loaded.vram_bytes,
                idle_seconds: held.last_used.elapsed().as_secs(),
            })
        });
        Status { busy, loaded }
    }

    /// Frees the card of the loaded model. `Err` while a run is going; `Ok(false)` when nothing was loaded.
    pub(crate) fn unload(&self) -> Result<bool, Busy> {
        let _run = match self.run.try_lock() {
            Ok(run) => run,
            Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return Err(Busy),
        };
        let Some(was) = self.held().take() else { return Ok(false) };
        if let Some(entry) = self.entry(&was.engine) {
            entry.engine.unload();
        }
        Ok(true)
    }

    /// Frees the card of a model nothing has used for `after`.
    pub(crate) fn unload_idle(&self, after: Duration) {
        let idle = self.held().as_ref().is_some_and(|held| held.last_used.elapsed() >= after);
        if idle && self.unload() == Ok(true) {
            tracing::info!("the model left the memory after {} s without work", after.as_secs());
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use art_engine_api::{Operation, Pixels};

    pub(crate) struct Quiet;

    impl Sink for Quiet {
        fn progress(&mut self, _progress: Progress) {}
        fn preview(&mut self, _image: &Pixels) {}
    }

    fn test_model(engines: &Engines) -> Model {
        let entry = engines.entries().iter().find(|entry| entry.id == art_engine_mock::ENGINE_ID).expect("the test engine is registered in tests");
        Model { engine: entry.id.clone(), set: entry.own_sets[0].clone() }
    }

    fn request(model: &Model) -> Request {
        Request::new(model.set.family.clone(), Operation::Create, "a red kite", 64, 64, 2, 7)
    }

    #[test]
    fn a_run_loads_the_model_and_leaves_it_loaded_until_it_is_unloaded() {
        let engines = Engines::bare();
        let model = test_model(&engines);
        assert!(engines.status().loaded.is_none());
        let output = engines.run(&model, &request(&model), &CancelFlag::new(), &mut Quiet).unwrap();
        assert_eq!((output.image.width, output.image.height), (64, 64));
        assert_eq!(engines.status().loaded.map(|loaded| loaded.set), Some(model.set.id.clone()));
        engines.unload_idle(Duration::from_secs(3600));
        assert!(engines.status().loaded.is_some(), "a model in use is not idle");
        assert_eq!(engines.unload(), Ok(true));
        assert!(engines.status().loaded.is_none());
        assert_eq!(engines.unload(), Ok(false));
    }

    #[test]
    fn the_card_is_not_freed_under_a_run() {
        let engines = std::sync::Arc::new(Engines::bare());
        let model = test_model(&engines);
        let mut long = request(&model);
        long.steps = 4000;
        let cancel = CancelFlag::new();
        let (running, stop) = (engines.clone(), cancel.clone());
        let run = std::thread::spawn(move || running.run(&model, &long, &stop, &mut Quiet));
        while !engines.status().busy {
            std::thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(engines.unload(), Err(Busy));
        cancel.request(art_engine_api::CancelKind::Abandon);
        assert_eq!(run.join().unwrap().unwrap_err(), EngineError::Cancelled);
        assert_eq!(engines.unload(), Ok(true));
    }

    #[test]
    fn a_request_the_family_cannot_honour_is_refused_before_anything_runs() {
        let engines = Engines::bare();
        let model = test_model(&engines);
        let mut wrong = request(&model);
        wrong.width = 65;
        assert_eq!(engines.run(&model, &wrong, &CancelFlag::new(), &mut Quiet).unwrap_err().code(), "geometry_refused");
        assert_eq!(engines.plan(&model, &wrong).unwrap_err().code(), "geometry_refused");
        assert!(engines.status().loaded.is_none());
    }

    #[test]
    fn an_engine_that_is_not_registered_is_an_error_with_its_name() {
        let engines = Engines::bare();
        let model = Model { engine: "nothing".into(), set: test_model(&engines).set };
        let error = engines.run(&model, &request(&model), &CancelFlag::new(), &mut Quiet).unwrap_err();
        assert_eq!(error, EngineError::Unavailable { code: "engine_not_registered".into(), detail: "nothing".into() });
    }

    #[test]
    fn a_stop_asked_before_the_run_ends_it_as_cancelled() {
        let engines = Engines::bare();
        let model = test_model(&engines);
        let cancel = CancelFlag::new();
        cancel.request(art_engine_api::CancelKind::Abandon);
        assert_eq!(engines.run(&model, &request(&model), &cancel, &mut Quiet).unwrap_err(), EngineError::Cancelled);
    }

    #[test]
    fn a_picture_waits_for_the_download_of_its_engine_build_and_goes_on_after_it() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let engines = Engines::bare();
        let fetching = std::sync::Arc::new(AtomicBool::new(true));
        let flag = fetching.clone();
        engines.watch_updates(move |engine| flag.load(Ordering::SeqCst).then(|| format!("{engine}-build")));
        let model = test_model(&engines);
        let refused = engines.run(&model, &request(&model), &CancelFlag::new(), &mut Quiet).unwrap_err();
        assert_eq!(refused, EngineError::Unavailable { code: "engine_updating".into(), detail: format!("{}-build", model.engine) });
        assert_eq!(engines.plan(&model, &request(&model)).unwrap_err(), refused);
        assert!(engines.status().loaded.is_none(), "the library was never asked to load");
        fetching.store(false, Ordering::SeqCst);
        assert!(engines.run(&model, &request(&model), &CancelFlag::new(), &mut Quiet).is_ok());
    }

    #[test]
    fn the_library_is_free_only_between_runs_and_before_it_is_mapped() {
        let engines = std::sync::Arc::new(Engines::bare());
        let model = test_model(&engines);
        assert_eq!(engines.while_library_free(&model.engine, || 7), Ok(7));
        let mut long = request(&model);
        long.steps = 4000;
        let cancel = CancelFlag::new();
        let (running, stop, other) = (engines.clone(), cancel.clone(), model.clone());
        let run = std::thread::spawn(move || running.run(&other, &long, &stop, &mut Quiet));
        while !engines.status().busy {
            std::thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(engines.while_library_free(&model.engine, || 7), Err(LibraryHeld::RunGoing));
        cancel.request(art_engine_api::CancelKind::Abandon);
        assert_eq!(run.join().unwrap().unwrap_err(), EngineError::Cancelled);
        assert_eq!(engines.while_library_free(&model.engine, || 7), Err(LibraryHeld::Mapped), "the mock engine keeps its library once a model was loaded");
    }

    #[test]
    fn a_request_with_settings_of_the_model_s_own_that_are_not_their_defaults_is_tuned_and_has_no_measured_time() {
        let engines = Engines::bare();
        let model = test_model(&engines);
        let entry = engines.entries().iter().find(|entry| entry.id == model.engine).unwrap();
        let plain = request(&model);
        assert!(!Engines::tuned(entry, &plain));
        let mut odd = plain.clone();
        odd.raw.insert("no_such_setting".into(), serde_json::json!(1));
        assert!(Engines::tuned(entry, &odd), "a key the family does not list is not its default");
        let mut with_lora = plain.clone();
        with_lora.loras.push(art_engine_api::Lora { path: "style.safetensors".into(), weight: 1.0 });
        assert!(Engines::tuned(entry, &with_lora), "a LoRA slows every step");
        let timed = crate::runs::Run { family: plain.family.clone(), backend: engines.backend_named(&model.engine), width: 64, height: 64, steps_ms: 400, decode_ms: 100, steps: 2, ..Default::default() };
        engines.runs().record(timed).unwrap();
        assert!(engines.measured_seconds(entry, &plain).is_some(), "a plain request is timed from the runs");
        assert_eq!(engines.measured_seconds(entry, &odd), None, "a tuned one is not");
    }

    /// The real engine through the host, on the card: the plan before any run has no seconds, runs of the same
    /// request are measured, the plan after them has seconds near what a run takes, and the peak of the card's
    /// memory is within the plan. `ART_STUDIO_REAL_ROOT` is a folder with `models/engine/sd-cuda12`, `models/image`
    /// and `models/cuda12-runtime`; its `runs.jsonl` is removed first. Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_runs_within_its_plan_and_its_runs_are_measured() {
        let root = PathBuf::from(std::env::var("ART_STUDIO_REAL_ROOT").expect("ART_STUDIO_REAL_ROOT"));
        let _ = std::fs::remove_file(root.join("runs.jsonl"));
        let engines = Engines::new(&root);
        let model = crate::models::resolve(&engines, "krea2-turbo").expect("the model of the catalogue").model;
        let request = Request::new("krea2-turbo", Operation::Create, "a red fox in the snow, morning light", 768, 768, 8, 7);
        let before = engines.plan(&model, &request).expect("plan");
        assert_eq!(before.seconds, None, "nothing was measured yet");
        assert_eq!(before.fit, Fit::Fits);
        let mut measured = Vec::new();
        for seed in [7, 8, 9] {
            let mut again = request.clone();
            again.seed = seed;
            let output = engines.run(&model, &again, &CancelFlag::new(), &mut Quiet).expect("run");
            println!("run {seed}: {:?}, peak {:?} by {:?}, plan {} bytes", output.timings, output.peak_vram_bytes, output.peak_source, before.vram_bytes);
            art_engine_testkit::assert_peak_within_plan(&before, output.peak_vram_bytes.expect("the host measured the peak"));
            engines
                .runs()
                .record(crate::runs::Run {
                    family: "krea2-turbo".into(),
                    model: "krea2-turbo".into(),
                    backend: engines.backend_named(&model.engine),
                    width: 768,
                    height: 768,
                    steps: 8,
                    steps_ms: output.timings.steps_ms,
                    decode_ms: output.timings.decode_ms,
                    load_ms: output.timings.load_ms,
                    peak_vram_bytes: output.peak_vram_bytes,
                    ..Default::default()
                })
                .expect("the journal is written");
            measured.push((output.timings.steps_ms + output.timings.decode_ms) as f32 / 1000.0);
        }
        let after = engines.plan(&model, &request).expect("plan").seconds.expect("seconds after runs");
        let actual = measured[2];
        println!("plan {after:.2} s, last run {actual:.2} s");
        assert!((after - actual).abs() / actual < 0.25, "the plan says {after:.2} s, a run took {actual:.2} s");
    }

    /// FLUX.3 Image Klein with no, one, two and as many reference pictures as it offers, and an edit of a source
    /// with all of them, through the host on the card: the peak of the card's memory stays within the plan of each.
    /// The root is that of the test above. Heavy.
    #[test]
    #[ignore]
    fn the_real_engine_with_references_runs_within_its_plan() {
        let root = PathBuf::from(std::env::var("ART_STUDIO_REAL_ROOT").expect("ART_STUDIO_REAL_ROOT"));
        let engines = Engines::new(&root);
        let resolved = crate::models::resolve(&engines, "flux3-klein").expect("the model of the catalogue");
        let offered = resolved.family.caps.references as usize;
        let model = resolved.model;
        let picture = |shade: u8| art_engine_api::Pixels::new(1024, 1024, 3, (0..1024 * 1024 * 3).map(|at| shade.wrapping_add((at % 251) as u8)).collect()).unwrap();
        let mut asked = Vec::new();
        for count in [0, 1, 2, offered] {
            let mut create = Request::new("flux3-klein", Operation::Create, "the things of the pictures together on a meadow", 1024, 1024, 4, 7);
            create.references = (0..count).map(|index| art_engine_api::Reference { image: picture(index as u8 * 40), weight: 1.0 }).collect();
            asked.push((format!("create with {count}"), create));
        }
        let mut edit = asked.last().expect("a create").1.clone();
        edit.operation = Operation::Edit;
        edit.source = Some(art_engine_api::Source { image: picture(200), strength: 1.0 });
        asked.push((format!("edit with the source and {offered}"), edit));
        let mut seen = Vec::new();
        for (name, request) in &asked {
            let plan = engines.plan(&model, request).expect("plan");
            println!("{name}: plan {:?} {} bytes", plan.fit, plan.vram_bytes);
            let output = engines.run(&model, request, &CancelFlag::new(), &mut Quiet).expect("run");
            let peak = output.peak_vram_bytes.expect("the host measured the peak");
            println!("{name} references at 1024: peak {peak} by {:?}, plan {} bytes ({:+.1} %), {:?}", output.peak_source, plan.vram_bytes, (peak as f64 / plan.vram_bytes as f64 - 1.0) * 100.0, output.timings);
            seen.push((name.clone(), plan, peak));
        }
        for (name, plan, peak) in &seen {
            println!("checking {name}");
            art_engine_testkit::assert_peak_within_plan(plan, *peak);
        }
    }
}
