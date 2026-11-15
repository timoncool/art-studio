//! The registered engines and the one owner of the loaded model. Every heavy run of an engine goes through
//! here: one at a time, with a budget from the arbiter, with whatever else is loaded leaving the card first.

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
}

pub(crate) struct Engines {
    entries: Vec<Entry>,
    /// Held for the whole of a run: two runs never share the card.
    run: Mutex<()>,
    held: Mutex<Option<Held>>,
}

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

impl Engines {
    /// The engines of this build, in the order of the registry.
    pub(crate) fn new() -> Self {
        Engines { entries: registry::build(), run: Mutex::new(()), held: Mutex::new(None) }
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

    /// Runs one request on its model: plans, frees the card of another model, loads and runs.
    pub(crate) fn run(&self, model: &Model, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        let _run = self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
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
        if entry.engine.loaded().map(|loaded| loaded.set) != Some(model.set.id.clone()) {
            sink.progress(Progress { stage: Stage::Loading, step: 0, steps: 0, fraction: 0.0 });
            entry.engine.unload();
            *self.held() = None;
            entry.engine.load(&model.set, &budget)?;
        }
        *self.held() = Some(Held { engine: model.engine.clone(), last_used: Instant::now() });
        // a stop asked for while the model was loading: the steps do not start
        if cancel.requested().is_some() {
            return Err(EngineError::Cancelled);
        }
        let output = entry.engine.run(request, cancel, sink);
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
        let entry = engines.entries().first().expect("the test engine is registered in tests");
        Model { engine: entry.id.clone(), set: entry.own_sets[0].clone() }
    }

    fn request(model: &Model) -> Request {
        Request::new(model.set.family.clone(), Operation::Create, "a red kite", 64, 64, 2, 7)
    }

    #[test]
    fn a_run_loads_the_model_and_leaves_it_loaded_until_it_is_unloaded() {
        let engines = Engines::new();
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
        let engines = std::sync::Arc::new(Engines::new());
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
        let engines = Engines::new();
        let model = test_model(&engines);
        let mut wrong = request(&model);
        wrong.width = 65;
        assert_eq!(engines.run(&model, &wrong, &CancelFlag::new(), &mut Quiet).unwrap_err().code(), "geometry_refused");
        assert_eq!(engines.plan(&model, &wrong).unwrap_err().code(), "geometry_refused");
        assert!(engines.status().loaded.is_none());
    }

    #[test]
    fn an_engine_that_is_not_registered_is_an_error_with_its_name() {
        let engines = Engines::new();
        let model = Model { engine: "nothing".into(), set: test_model(&engines).set };
        let error = engines.run(&model, &request(&model), &CancelFlag::new(), &mut Quiet).unwrap_err();
        assert_eq!(error, EngineError::Unavailable { code: "engine_not_registered".into(), detail: "nothing".into() });
    }

    #[test]
    fn a_stop_asked_before_the_run_ends_it_as_cancelled() {
        let engines = Engines::new();
        let model = test_model(&engines);
        let cancel = CancelFlag::new();
        cancel.request(art_engine_api::CancelKind::Abandon);
        assert_eq!(engines.run(&model, &request(&model), &cancel, &mut Quiet).unwrap_err(), EngineError::Cancelled);
    }
}
