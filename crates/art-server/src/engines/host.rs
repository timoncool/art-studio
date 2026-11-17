//! The registered engines and the one owner of the loaded model. Every heavy run of an engine goes through
//! here: one at a time, with a budget from the arbiter, with whatever else is loaded leaving the card first.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use art_engine_api::{validate, CancelFlag, EngineError, Fit, MemoryBudget, ModelSet, Output, Plan, Progress, Request, Sink, Stage};
use serde::Serialize;

use super::{arbiter, registry, Entry};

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

/// The most memory of the card in use while a run goes, sampled from a thread of its own. An engine that
/// measures its own peak is believed first; this is for the ones that do not.
struct PeakWatch {
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    peak: std::sync::Arc<std::sync::atomic::AtomicU64>,
    thread: std::thread::JoinHandle<()>,
}

impl PeakWatch {
    const EVERY: Duration = Duration::from_millis(250);

    fn start() -> Self {
        use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
        let stop = std::sync::Arc::new(AtomicBool::new(false));
        let peak = std::sync::Arc::new(AtomicU64::new(arbiter::card_used()));
        let (stopped, seen) = (stop.clone(), peak.clone());
        let thread = std::thread::spawn(move || {
            while !stopped.load(Ordering::Relaxed) {
                seen.fetch_max(arbiter::card_used(), Ordering::Relaxed);
                std::thread::sleep(Self::EVERY);
            }
        });
        PeakWatch { stop, peak, thread }
    }

    fn finish(self) -> u64 {
        use std::sync::atomic::Ordering;
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.thread.join();
        self.peak.fetch_max(arbiter::card_used(), Ordering::Relaxed);
        self.peak.load(Ordering::Relaxed)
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
        Engines { root: root.to_path_buf(), entries: registry::build(root), run: Mutex::new(()), held: Mutex::new(None), updating: std::sync::OnceLock::new() }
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
        Self::new(Path::new("no-such-root"))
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
        entry.engine.plan(&model.set, request, &budget)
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
        let peak = watch.map(PeakWatch::finish);
        if let (Ok(output), Some(peak)) = (output.as_mut(), peak) {
            if output.peak_vram_bytes.is_none() {
                output.peak_vram_bytes = Some(peak.saturating_sub(others));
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
}
