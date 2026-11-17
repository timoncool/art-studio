//! Test engines: one whose family takes no negative prompt, like every family of the real engine, and a heavy
//! one that takes memory of a machine a test describes.

use std::path::Path;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use art_engine_api::{CancelFlag, Engine, EngineError, EngineManifest, Fit, Loaded, MemoryBudget, ModelFile, ModelSet, Output, Plan, Request, Sink};
use art_engine_mock::MockEngine;

use super::arbiter::{CardNow, Machine, Probe};
use super::Entry;

/// The id of the model this engine brings.
pub(crate) const MODEL: &str = "mock-plain";

struct Plain(MockEngine);

impl Engine for Plain {
    fn describe(&self) -> EngineManifest {
        let mut manifest = self.0.describe();
        manifest.id = MODEL.into();
        for family in &mut manifest.families {
            family.caps.negative_prompt = false;
        }
        manifest
    }

    fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
        self.0.probe(path)
    }

    fn plan(&self, set: &ModelSet, request: &Request, budget: &MemoryBudget) -> Result<Plan, EngineError> {
        self.0.plan(set, request, budget)
    }

    fn load(&self, set: &ModelSet, budget: &MemoryBudget) -> Result<(), EngineError> {
        self.0.load(set, budget)
    }

    fn unload(&self) {
        self.0.unload()
    }

    fn loaded(&self) -> Option<Loaded> {
        self.0.loaded()
    }

    fn run(&self, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        self.0.run(request, cancel, sink)
    }
}

/// A machine a test describes: its cards and memory, changed by the heavy engine as it loads and unloads.
pub(crate) struct FakeMachine {
    pub(crate) machine: Mutex<Machine>,
    /// How many times the machine still answers the numbers of before an unload: a driver gives memory back late.
    pub(crate) lag: AtomicU32,
    late: Mutex<u64>,
    /// The clock steps are timed by: moved on by the heavy engine as its steps take their counted time.
    clock_ms: AtomicU64,
}

impl FakeMachine {
    pub(crate) fn new(cards: Vec<CardNow>, free_ram: u64) -> Arc<Self> {
        Arc::new(FakeMachine { machine: Mutex::new(Machine { cards, total_ram: free_ram, free_ram }), lag: AtomicU32::new(0), late: Mutex::new(0), clock_ms: AtomicU64::new(0) })
    }

    pub(crate) fn card(total: u64, free: u64) -> CardNow {
        CardNow { index: 0, name: "test card".into(), total, free, shared: false, live: true }
    }

    pub(crate) fn take(&self, bytes: u64) {
        let mut machine = self.machine.lock().unwrap();
        if let Some(card) = machine.cards.first_mut() {
            card.free = card.free.saturating_sub(bytes);
        }
    }

    pub(crate) fn give(&self, bytes: u64) {
        if self.lag.load(Ordering::SeqCst) > 0 {
            *self.late.lock().unwrap() += bytes;
            return;
        }
        let mut machine = self.machine.lock().unwrap();
        if let Some(card) = machine.cards.first_mut() {
            card.free += bytes;
        }
    }
}

impl Probe for FakeMachine {
    fn now(&self, on_card: bool) -> Machine {
        let waiting = self.lag.load(Ordering::SeqCst);
        if waiting > 0 && self.lag.fetch_sub(1, Ordering::SeqCst) == 1 {
            let late = std::mem::take(&mut *self.late.lock().unwrap());
            self.give(late);
        }
        let mut machine = self.machine.lock().unwrap().clone();
        if !on_card {
            machine.cards.clear();
        }
        machine
    }

    fn clock_ms(&self) -> f64 {
        self.clock_ms.load(Ordering::SeqCst) as f64
    }
}

/// Moves the fake machine's clock on by the counted time of each step it passes on.
struct Counted<'a> {
    sink: &'a mut dyn Sink,
    machine: &'a FakeMachine,
    step_ms: u64,
}

impl Sink for Counted<'_> {
    fn progress(&mut self, progress: art_engine_api::Progress) {
        if progress.stage == art_engine_api::Stage::Sampling {
            self.machine.clock_ms.fetch_add(self.step_ms, Ordering::SeqCst);
        }
        self.sink.progress(progress);
    }

    fn preview(&mut self, image: &art_engine_api::Pixels) {
        self.sink.preview(image);
    }
}

/// The id of the heavy engine and of its one model.
pub(crate) const HEAVY: &str = "mock-heavy";

/// A test engine that weighs: `weights` bytes of model, work that grows with the picture, a plan made the way
/// a real engine makes it from the budget, a load that takes the card's memory of the fake machine and a run
/// that reports the peak it took. With weights off the card a step takes `slow` times longer.
pub(crate) struct Heavy {
    inner: MockEngine,
    machine: Arc<FakeMachine>,
    pub(crate) weights: u64,
    /// Bytes of work per pixel, above `WORK_BASE`.
    pub(crate) work_per_pixel: u64,
    pub(crate) slow: u32,
    pub(crate) tiles: bool,
    /// Memory a run takes on the card beside what it fits to the budget, as a real engine's context does.
    pub(crate) beside_budget: u64,
    /// The budgets the engine was loaded with, in order.
    pub(crate) loads: Mutex<Vec<MemoryBudget>>,
    on_card: Mutex<u64>,
    /// Fails the next run at decoding with an out-of-memory.
    pub(crate) fail_decode: std::sync::atomic::AtomicBool,
    /// The engine names its own peak; sd.cpp does not, and the host measures it where the driver can.
    pub(crate) own_peak: bool,
    /// The next run says nothing until it is stopped, as a run crawling through the computer's memory does.
    pub(crate) hang: std::sync::atomic::AtomicBool,
}

pub(crate) const WORK_BASE: u64 = 512 << 20;

impl Heavy {
    pub(crate) fn new(machine: Arc<FakeMachine>, weights: u64) -> Self {
        Heavy {
            inner: MockEngine::new(Duration::from_millis(2)),
            machine,
            weights,
            work_per_pixel: 512,
            slow: 3,
            tiles: false,
            beside_budget: 0,
            loads: Mutex::new(Vec::new()),
            on_card: Mutex::new(0),
            fail_decode: std::sync::atomic::AtomicBool::new(false),
            own_peak: true,
            hang: std::sync::atomic::AtomicBool::new(false),
        }
    }

    fn work(&self, request: &Request) -> u64 {
        WORK_BASE + request.width as u64 * request.height as u64 * self.work_per_pixel
    }

    fn weights_on_card(&self, budget: &MemoryBudget, work: u64) -> u64 {
        budget.vram_bytes.map_or(0, |card| self.weights.min(card.saturating_sub(work)))
    }
}

impl Engine for Heavy {
    fn describe(&self) -> EngineManifest {
        let mut manifest = self.inner.describe();
        manifest.id = HEAVY.into();
        manifest.backends = vec![art_engine_api::Backend { id: art_engine_api::BackendId::Cuda12, unavailable: None }];
        for family in &mut manifest.families {
            family.caps.tiled_decode = self.tiles;
            if self.tiles {
                family.params.push(art_engine_api::ParamSpec {
                    key: "tiled_decode".into(),
                    kind: art_engine_api::ParamKind::Bool,
                    min: None,
                    max: None,
                    step: None,
                    default: serde_json::Value::Bool(false),
                    choices: Vec::new(),
                });
            }
        }
        manifest
    }

    fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
        self.inner.probe(path)
    }

    fn plan(&self, set: &ModelSet, request: &Request, budget: &MemoryBudget) -> Result<Plan, EngineError> {
        let mut plain = request.clone();
        plain.raw.remove("tiled_decode");
        self.inner.plan(set, &plain, budget)?;
        let (weights, work) = (self.weights, self.work(request));
        let (fit, vram, strategy) = match budget.vram_bytes {
            Some(card) if weights + work <= card => (Fit::Fits, weights + work, "the whole model on the card"),
            Some(card) if work <= card && weights <= budget.ram_bytes => (Fit::WithOffload, card, "weights in memory, fed to the card in parts"),
            Some(card) => (Fit::DoesNotFit, card.max(work), "weights in memory, fed to the card in parts"),
            None if weights + work <= budget.ram_bytes => (Fit::Fits, 0, "on the processor"),
            None => (Fit::DoesNotFit, 0, "on the processor"),
        };
        Ok(Plan { fit, vram_bytes: vram, ram_bytes: weights + work, seconds: None, strategy: strategy.into() })
    }

    fn load(&self, set: &ModelSet, budget: &MemoryBudget) -> Result<(), EngineError> {
        self.inner.load(set, budget)?;
        self.loads.lock().unwrap().push(*budget);
        let taken = self.weights_on_card(budget, WORK_BASE);
        *self.on_card.lock().unwrap() = taken;
        self.machine.take(taken);
        Ok(())
    }

    fn unload(&self) {
        self.inner.unload();
        let held = std::mem::take(&mut *self.on_card.lock().unwrap());
        self.machine.give(held);
    }

    fn loaded(&self) -> Option<Loaded> {
        self.inner.loaded().map(|loaded| Loaded { vram_bytes: Some(*self.on_card.lock().unwrap()), ..loaded })
    }

    fn run(&self, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        let budget = *self.loads.lock().unwrap().last().ok_or(EngineError::NotLoaded)?;
        if self.hang.swap(false, Ordering::SeqCst) {
            while cancel.requested().is_none() {
                std::thread::sleep(Duration::from_millis(5));
            }
            return Err(EngineError::Cancelled);
        }
        let work = self.work(request);
        let on_card = self.weights_on_card(&budget, work);
        let offloaded = budget.vram_bytes.is_some() && on_card < self.weights;
        let mut plain = request.clone();
        plain.raw.remove("tiled_decode");
        // a step of the test engine takes 2 ms: counted as a second each, so the times of a plan are whole numbers
        let step_ms = 1000 * if offloaded { self.slow as u64 } else { 1 };
        let mut output = self.inner.run(&plain, cancel, &mut Counted { sink, machine: &self.machine, step_ms })?;
        if self.fail_decode.swap(false, Ordering::SeqCst) {
            return Err(EngineError::OutOfMemory { needed_bytes: 0, budget_bytes: 0 });
        }
        output.timings.steps_ms = request.steps as u64 * step_ms;
        output.timings.decode_ms = 0;
        output.peak_vram_bytes = budget.vram_bytes.filter(|_| self.own_peak).map(|_| on_card + work + self.beside_budget);
        Ok(output)
    }
}

/// The heavy engine as an entry, with its one model.
pub(crate) fn heavy(engine: Arc<Heavy>) -> Entry {
    let mut set = MockEngine::set();
    set.id = HEAVY.into();
    Entry { id: HEAVY.into(), engine, own_sets: vec![set] }
}

/// The entry to add to an engine list: one model, `mock-plain`, that takes no negative prompt.
pub(crate) fn without_negative() -> Entry {
    let mut set = MockEngine::set();
    set.id = MODEL.into();
    Entry { id: MODEL.into(), engine: Arc::new(Plain(MockEngine::new(Duration::from_millis(2)))), own_sets: vec![set] }
}

/// `without_negative` whose steps take `step` each: a run that lasts and reports every step.
pub(crate) fn stepping(step: Duration) -> Entry {
    let mut set = MockEngine::set();
    set.id = MODEL.into();
    Entry { id: MODEL.into(), engine: Arc::new(Plain(MockEngine::new(step))), own_sets: vec![set] }
}
