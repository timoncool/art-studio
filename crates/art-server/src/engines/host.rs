//! The registered engines and the one owner of the loaded model. Every heavy run of an engine goes through
//! here: one at a time, with a budget from the arbiter, with whatever else is loaded leaving the card first.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use art_engine_api::{validate, CancelFlag, EngineError, EngineManifest, Family, Fit, MemoryBudget, ModelSet, Operation, Output, Plan, Progress, Request, Sink, Stage};
use serde::Serialize;
use serde_json::{json, Value};

use super::advice::{self, Asked, Problem, SharedPressure, Symptom};
use super::arbiter::{self, Drivers, Machine, Probe};
use super::calibration::{self, Calibration, Key, PhasePeaks, Sample};
use super::layout;
use super::rules::{self, Mode, Rules};
use super::{registry, Entry};
use crate::models::{LocalEncoder, LOCAL_ENCODER_CHANGED, LOCAL_ENCODER_UNTRUSTED};
use crate::runs::Runs;

// A GPU can be selected even when the driver does not expose memory
// counters. Missing counters must not turn a CUDA run into a CPU RAM veto.
fn native_card_placement(engine: &str, manifest: &EngineManifest, rules: &Rules) -> bool {
    engine == art_engine_sdcpp::ENGINE_ID && rules.native_placement() && arbiter::computes_on_a_card(manifest)
}

/// A model set and the engine that runs it.
#[derive(Clone, Debug)]
pub(crate) struct Model {
    pub(crate) engine: String,
    pub(crate) set: ModelSet,
    local_encoders: Vec<LocalEncoder>,
    missing_part: Option<String>,
}

impl Model {
    pub(crate) fn new(engine: String, set: ModelSet) -> Self {
        Self { engine, set, local_encoders: Vec::new(), missing_part: None }
    }

    pub(crate) fn with_local_encoders(mut self, encoders: Vec<LocalEncoder>) -> Self {
        self.local_encoders = encoders;
        self
    }

    pub(crate) fn with_missing_part(mut self, missing: Option<String>) -> Self {
        self.missing_part = missing;
        self
    }
}

struct Held {
    engine: String,
    last_used: Instant,
    /// Estimated host share of weights from the successful load, not free RAM.
    resident_spill: u64,
    /// The card's memory other programs held when the model was loaded: what is above it during a run is ours.
    /// None for a model loaded without a card.
    others: Option<u64>,
}

struct PeakWatch {
    stop: Arc<std::sync::atomic::AtomicBool>,
    readings: Arc<Mutex<PeakReadings>>,
    probe: Arc<dyn Probe>,
    thread: Option<std::thread::JoinHandle<()>>,
}

#[derive(Default)]
struct PeakReading {
    card: Option<u64>,
    process: Option<u64>,
}

impl PeakReading {
    fn record(&mut self, card: Option<u64>, process: Option<u64>) {
        self.card = self.card.max(card);
        self.process = self.process.max(process);
    }

    fn ours(&self, others: u64) -> Option<u64> {
        self.process.or_else(|| self.card.map(|used| used.saturating_sub(others)))
    }
}

enum PeakPhase {
    BeforeDecode,
    Decode { first_poll: Instant, fraction: f32 },
}

type SharedSampler = Arc<dyn Fn() -> std::io::Result<Option<SharedSample>> + Send + Sync>;

struct SharedSample {
    adapter: u32,
    pid: u32,
    captured_at: Instant,
    bytes: u64,
}

impl SharedSample {
    fn read(sample: &SharedSampler, adapter: u32) -> Option<Self> {
        match sample() {
            Ok(Some(reading)) if reading.adapter == adapter
                && super::runtime::ours(reading.pid)
                && Instant::now().checked_duration_since(reading.captured_at).is_some_and(|age| age <= PeakWatch::EVERY) => Some(reading),
            Ok(_) | Err(_) => None,
        }
    }
}

struct SharedWatch {
    sample: SharedSampler,
    baseline: SharedSample,
    baseline_read_at: Instant,
    pressure: SharedPressure,
}

impl SharedWatch {
    fn start(sample: SharedSampler, adapter: u32) -> Option<Self> {
        let baseline = SharedSample::read(&sample, adapter)?;
        Some(Self { sample, baseline, baseline_read_at: Instant::now(), pressure: SharedPressure::Unknown })
    }

    fn record(&mut self, drawing_adapter: Option<u32>) {
        if drawing_adapter != Some(self.baseline.adapter) || self.pressure == SharedPressure::Rising {
            return;
        }
        if let Some(reading) = SharedSample::read(&self.sample, self.baseline.adapter).filter(|reading| reading.captured_at > self.baseline_read_at) {
            self.pressure = if reading.bytes > self.baseline.bytes { SharedPressure::Rising } else { SharedPressure::NoRise };
        }
    }
}

#[derive(Default)]
struct PeakReadings {
    whole: PeakReading,
    before_decode: PeakReading,
    decode: PeakReading,
    phase: Option<PeakPhase>,
    shared: Option<SharedWatch>,
}

impl PeakReadings {
    fn sample(&mut self, probe: &dyn Probe, decoder_progress: bool) {
        let now = Instant::now();
        let machine = probe.now(true);
        let card = arbiter::card_used(&machine);
        let process = probe.process_held();
        self.whole.record(card, process);
        if let Some(shared) = &mut self.shared {
            shared.record(machine.cards.first().map(|card| card.index));
        }
        match self.phase {
            Some(PeakPhase::BeforeDecode) => self.before_decode.record(card, process),
            Some(PeakPhase::Decode { first_poll, .. }) if decoder_progress || now >= first_poll => self.decode.record(card, process),
            _ => {}
        }
    }
}

impl PeakWatch {
    const EVERY: Duration = Duration::from_millis(250);
    const CALIBRATION_EVERY: Duration = Duration::from_millis(100);

    fn start(probe: Arc<dyn Probe>, track_phases: bool, shared: Option<SharedSampler>) -> Option<Self> {
        use std::sync::atomic::{AtomicBool, Ordering};
        let machine = probe.now(true);
        let card = arbiter::card_used(&machine)?;
        let mut initial = PeakReadings::default();
        initial.whole.record(Some(card), None);
        initial.shared = shared.and_then(|sample| SharedWatch::start(sample, machine.cards.first()?.index));
        if track_phases {
            initial.phase = Some(PeakPhase::BeforeDecode);
            initial.before_decode.record(Some(card), probe.process_held());
        }
        let stop = Arc::new(AtomicBool::new(false));
        let readings = Arc::new(Mutex::new(initial));
        let (stopped, sampled, probe_for_thread) = (stop.clone(), readings.clone(), probe.clone());
        let every = if track_phases { Self::CALIBRATION_EVERY } else { Self::EVERY };
        let thread = std::thread::spawn(move || {
            while !stopped.load(Ordering::Relaxed) {
                sampled.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).sample(probe_for_thread.as_ref(), false);
                std::thread::park_timeout(every);
            }
        });
        Some(PeakWatch { stop, readings, probe, thread: Some(thread) })
    }

    fn sample_now(&self) {
        self.readings.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).sample(self.probe.as_ref(), false);
    }

    fn decoding(&self, progress: f32) {
        let mut readings = self.readings.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match &mut readings.phase {
            Some(PeakPhase::BeforeDecode) => {
                // The entry callback can precede decoder allocations; start a fresh polling interval.
                readings.phase = Some(PeakPhase::Decode { first_poll: Instant::now() + Self::CALIBRATION_EVERY, fraction: progress });
                if let Some(thread) = &self.thread {
                    thread.thread().unpark();
                }
            }
            Some(PeakPhase::Decode { fraction, .. }) if progress > *fraction => {
                *fraction = progress;
                readings.sample(self.probe.as_ref(), true);
            }
            _ => {}
        }
    }

    fn end_decode(&self) {
        self.readings.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).phase = None;
    }

    fn stop_sampling(&mut self) {
        if let Some(thread) = self.thread.take() {
            self.stop.store(true, std::sync::atomic::Ordering::Relaxed);
            thread.thread().unpark();
            let _ = thread.join();
        }
    }

    /// The peak of the run and how it was seen: the driver's count of this process where it gives one, else the
    /// card's memory in use above what other programs held (`others`).
    fn finish(mut self, others: u64) -> (Peak, PhasePeaks) {
        self.end_decode();
        self.stop_sampling();
        let mut readings = self.readings.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        readings.sample(self.probe.as_ref(), false);
        let card = readings.whole.card.expect("the watch starts with a card reading");
        let ours = readings.whole.ours(others).expect("the watch starts with a card reading");
        let source = if readings.whole.process.is_some() { "process" } else { "card" };
        let phases = PhasePeaks {
            pre_decode_peak_bytes: readings.before_decode.ours(others),
            decode_peak_bytes: readings.decode.ours(others),
        };
        let shared = readings.shared.as_ref().map_or(SharedPressure::Unknown, |watch| watch.pressure);
        (Peak { ours, source, card, shared }, phases)
    }
}

impl Drop for PeakWatch {
    fn drop(&mut self) {
        self.stop_sampling();
    }
}

/// The peak a `PeakWatch` saw.
struct Peak {
    /// What the run took.
    ours: u64,
    /// `process` where the driver counted this process, `card` where it is the card's use above the others'.
    source: &'static str,
    /// The card's memory in use at its peak, by every program.
    card: u64,
    shared: SharedPressure,
}

/// A small model another part of the program keeps on the card (a prompt helper, a segmenter): it leaves
/// before a picture model that needs its room is loaded.
pub(crate) struct Helper {
    pub(crate) name: String,
    /// What it holds on the card now; 0 when it is not loaded.
    pub(crate) vram: Box<dyn Fn() -> u64 + Send + Sync>,
    pub(crate) unload: Box<dyn Fn() + Send + Sync>,
}

/// How the last finished run compared with its plan.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Check {
    pub(crate) set: String,
    pub(crate) planned_vram_bytes: u64,
    pub(crate) peak_vram_bytes: Option<u64>,
    /// The peak was at most the plan and 10 %; None where nothing measured the peak.
    pub(crate) peak_within: Option<bool>,
    pub(crate) planned_seconds: Option<f32>,
    pub(crate) seconds: f32,
    /// The time was within 25 % of the plan; None where the plan had no time measured on this computer.
    pub(crate) time_within: Option<bool>,
    pub(crate) symptom: Option<Symptom>,
}

pub(crate) struct Engines {
    /// The folder the program keeps its downloads in.
    root: PathBuf,
    entries: Vec<Entry>,
    pub(super) cloud: super::cloud_entry::Slot,
    /// Held for the whole of a run: two runs never share the card.
    run: Mutex<()>,
    held: Mutex<Option<Held>>,
    probe: Arc<dyn Probe>,
    shared_sampler: Option<SharedSampler>,
    rules: Box<dyn Fn() -> Rules + Send + Sync>,
    driver: Box<dyn Fn() -> Option<String> + Send + Sync>,
    calibration: Calibration,
    helpers: Mutex<Vec<Helper>>,
    last_check: Mutex<Option<Check>>,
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
    /// The model is kept until the program ends or a person frees the card.
    pub(crate) pinned: bool,
    /// Seconds until the idle model leaves the memory; None when it does not leave by itself.
    pub(crate) unloads_in_seconds: Option<u64>,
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

/// The memory a plan was made against.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct PlanMemory {
    /// Weight placement is determined by SDCPP at runtime. Fit is diagnostic only.
    pub(crate) native_placement: bool,
    /// What the model may take of the card; None when it computes on the processor.
    pub(crate) card_budget_bytes: Option<u64>,
    pub(crate) card_total_bytes: Option<u64>,
    pub(crate) card_free_bytes: Option<u64>,
    /// The card shares the computer's memory.
    pub(crate) card_shared: bool,
    /// The NVIDIA driver reports the card's memory now: its peak is measured.
    pub(crate) card_live: bool,
    pub(crate) ram_budget_bytes: u64,
    pub(crate) reserve_bytes: u64,
    pub(crate) limit_bytes: Option<u64>,
    pub(crate) mode: Mode,
}

/// A plan of the engine as the rules of this computer read it.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Advised {
    pub(crate) plan: Plan,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    option_memory: Vec<OptionMemory>,
    /// What stops the launch for lack of memory, with the ways out.
    pub(crate) problems: Vec<Problem>,
    pub(crate) memory: PlanMemory,
    /// `measured` when runs on this computer gave the time, `measured_other_start` when only runs that started
    /// otherwise did (a run that loaded the model planned for a loaded one, or the reverse), `engine` when the
    /// engine names it, `journal` when only the journal of finished pictures does, `unknown`. Only `measured` is
    /// checked against the time a run took.
    pub(crate) time_source: &'static str,
    /// The measures were taken on another driver.
    pub(crate) time_stale: bool,
    /// A historical peak with headroom above the current card budget. This
    /// informs admission, not where the engine plans to place its weights.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) peak_estimate_bytes: Option<u64>,
    /// With weights off the card: how far earlier runs peaked over the budget the engine fits its weights to,
    /// already counted in `plan.vram_bytes`.
    pub(crate) peak_overrun_bytes: Option<u64>,
    /// `measured` when earlier runs of the model gave the overrun, `recorded` when it is the figure of
    /// decision 85 for a model not yet run with its weights off the card.
    pub(crate) peak_overrun_source: Option<&'static str>,
    /// Where the model and its work lie: the card, the computer's memory, the disk. None on
    /// the processor and for a plan that does not run.
    pub(crate) weights_layout: Option<layout::Layout>,
    /// With the full weights chosen in the settings and a file that lists its tensors: how they lie on the card.
    pub(crate) full_weights: Option<layout::FullWeights>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum AdviceFor {
    Plan,
    PlanWithOptions,
    Calibration,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum MemoryOption {
    Reference { index: usize },
    Lora { index: usize },
    SecondPass,
}

#[derive(Clone, Debug, Serialize)]
struct OptionMemory {
    #[serde(flatten)]
    option: MemoryOption,
    delta: Option<MemoryDelta>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unavailable: Option<&'static str>,
}

#[derive(Clone, Debug, Serialize)]
struct MemoryDelta {
    ram_bytes: i128,
    vram_bytes: Option<i128>,
}

fn option_memory(
    family: &Family,
    request: &Request,
    full: &Plan,
    advised_fit: Fit,
    without_second_pass: Result<Option<Request>, EngineError>,
    plan: impl Fn(&Request) -> Result<Plan, EngineError>,
) -> Vec<OptionMemory> {
    let mut options = Vec::new();
    let compare = |option, without: Request| {
        let difference = validate(family, &without).and_then(|()| plan(&without))
            .map_err(|error| error.code())
            .and_then(|baseline| {
                if advised_fit == Fit::DoesNotFit || baseline.fit == Fit::DoesNotFit {
                    return Err("out_of_memory");
                }
                // Calibration changes admission, but does not measure the variant's option cost.
                if advised_fit != full.fit || full.fit != baseline.fit {
                    return Err("memory_estimate_unavailable");
                }
                // Offload VRAM can be an admission limit, not an estimate of resident memory.
                let vram_bytes = (full.fit == Fit::Fits)
                    .then(|| i128::from(full.vram_bytes) - i128::from(baseline.vram_bytes));
                let ram_bytes = i128::from(full.ram_bytes) - i128::from(baseline.ram_bytes);
                if ram_bytes == 0 && matches!(vram_bytes, None | Some(0)) {
                    return Err("memory_estimate_unavailable");
                }
                Ok(MemoryDelta { ram_bytes, vram_bytes })
            });
        match difference {
            Ok(delta) => OptionMemory { option, delta: Some(delta), unavailable: None },
            Err(reason) => OptionMemory { option, delta: None, unavailable: Some(reason) },
        }
    };
    for index in 0..request.references.len() {
        let mut without = request.clone();
        without.references.remove(index);
        options.push(compare(MemoryOption::Reference { index }, without));
    }
    for index in 0..request.loras.len() {
        let mut without = request.clone();
        without.loras.remove(index);
        options.push(compare(MemoryOption::Lora { index }, without));
    }
    match without_second_pass {
        Ok(Some(without)) => options.push(compare(MemoryOption::SecondPass, without)),
        Ok(None) => {}
        Err(error) => options.push(OptionMemory {
            option: MemoryOption::SecondPass,
            delta: None,
            unavailable: Some(error.code()),
        }),
    }
    options
}

/// A model's measures after a calibration.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Calibrated {
    pub(crate) set: String,
    pub(crate) runs: Vec<Sample>,
    pub(crate) driver: Option<String>,
    /// Whether decode peaks were measured for all runs. Finished runs refresh timings either way.
    pub(crate) applied: bool,
}

/// The card's memory an engine that computes on the card takes above the budget it fits its weights to (its
/// context and the buffers of a run), with 5 %: decision 85, measured on sd.cpp CUDA 12.
const RECORDED_OVERRUN_BYTES: u64 = 441 << 20;

const FREE_WAIT: Duration = Duration::from_secs(5);
const FREE_POLL: Duration = Duration::from_millis(50);

fn backend_of(manifest: &EngineManifest) -> String {
    manifest.usable_backend().and_then(|backend| serde_json::to_value(backend.id).ok()).and_then(|id| id.as_str().map(str::to_string)).unwrap_or_default()
}

/// SDCPP reports the *whole* working set in ram_bytes. Only the part
/// not assigned to discrete VRAM needs host memory. Ask the engine to
/// validate the work area against the unchanged card cap first. This is
/// only an estimate; the load still gets the actual, unmodified budget.
fn placement_plan(
    budget: MemoryBudget,
    discrete_sdcpp: bool,
    resident: u64,
    estimate: impl FnOnce(&MemoryBudget) -> Result<Plan, EngineError>,
) -> Result<(Plan, Option<u64>), EngineError> {
    let Some(card) = budget.vram_bytes.filter(|_| discrete_sdcpp) else {
        return estimate(&budget).map(|plan| (plan, None));
    };
    let mut plan = estimate(&MemoryBudget { ram_bytes: u64::MAX, ..budget })?;
    if plan.fit != Fit::WithOffload || plan.vram_bytes > card {
        return Ok((plan, None));
    }
    let extra = plan.ram_bytes.saturating_sub(plan.vram_bytes).saturating_sub(resident);
    if extra > budget.ram_bytes {
        plan.fit = Fit::DoesNotFit;
        return Ok((plan, Some(extra)));
    }
    Ok((plan, None))
}

/// The length of the set's files together; a file that cannot be read counts for nothing here and is refused
/// by the engine when it plans.
fn files_bytes(set: &ModelSet) -> u64 {
    set.parts.iter().filter_map(|part| std::fs::metadata(&part.path).ok()).map(|file| file.len()).sum()
}

fn unix_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_secs())
}

/// How a finished run went beside its output: the card's memory left at its peak, and whether the model was
/// loaded for it.
struct Ran {
    free_at_peak: Option<u64>,
    shared: SharedPressure,
    cold: bool,
    warm_step_ms: Option<f64>,
    phase_peaks: Option<PhasePeaks>,
}

/// Passes a run's progress on and times its steps from the end of the first to the end of the last: the
/// steps a warm card takes, whatever the first one spent warming it up.
struct StepClock<'a> {
    sink: &'a mut dyn Sink,
    probe: &'a dyn Probe,
    phase_watch: Option<&'a PeakWatch>,
    first: Option<(u32, f64)>,
    last: Option<(u32, f64)>,
}

impl<'a> StepClock<'a> {
    fn new(sink: &'a mut dyn Sink, probe: &'a dyn Probe, phase_watch: Option<&'a PeakWatch>) -> Self {
        StepClock { sink, probe, phase_watch, first: None, last: None }
    }

    fn warm_step_ms(&self) -> Option<f64> {
        let ((first, from), (last, to)) = (self.first?, self.last?);
        (last > first).then(|| (to - from) / (last - first) as f64)
    }
}

impl Sink for StepClock<'_> {
    fn progress(&mut self, progress: Progress) {
        let decoding = progress.stage == Stage::Decoding && progress.fraction < 1.0;
        if let Some(watch) = self.phase_watch.filter(|_| progress.stage >= Stage::Decoding && !decoding) {
            watch.end_decode();
        }
        if progress.stage == Stage::Sampling && progress.step >= 1 {
            let now = self.probe.clock_ms();
            self.first.get_or_insert((progress.step, now));
            if self.last.is_none_or(|(step, _)| progress.step > step) {
                self.last = Some((progress.step, now));
            }
        }
        self.sink.progress(progress);
        if let Some(watch) = self.phase_watch.filter(|_| decoding) {
            watch.decoding(progress.fraction);
        }
    }

    fn preview(&mut self, image: &art_engine_api::Pixels) {
        self.sink.preview(image);
    }
    fn preview_owned(&mut self, image: art_engine_api::Pixels) {
        self.sink.preview_owned(image);
    }

    fn preview_batch(&mut self, index: u32, image: art_engine_api::Pixels) {
        self.sink.preview_batch(index, image);
    }
}

/// What a run of a calibration is doing: waiting for the card, loading the model, or what the engine reported.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Doing {
    Waiting,
    Starting,
    Engine(Progress),
}

/// Where a calibration is: run `run` of `runs`, at `width`×`height`.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Measuring {
    pub(crate) run: usize,
    pub(crate) runs: usize,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) doing: Doing,
}

/// Passes what a run of a calibration reports to the one who asked for it; the picture itself is dropped.
struct Reporting<'a> {
    report: &'a (dyn Fn(Measuring) + Sync),
    at: Measuring,
}

impl Sink for Reporting<'_> {
    fn progress(&mut self, progress: Progress) {
        (self.report)(Measuring { doing: Doing::Engine(progress), ..self.at });
    }

    fn preview(&mut self, _image: &art_engine_api::Pixels) {}
}

struct Checked {
    entry: Entry,
    manifest: EngineManifest,
    family: Family,
}

impl Engines {
    /// The engines of this build, in the order of the registry.
    pub(crate) fn new(root: &Path) -> Self {
        let models_root = crate::app::models_root(root);
        let entries = registry::build(root);
        let runs = Runs::open(root, |id, version, settings| {
            entries.iter().find(|entry| entry.id == id)
                .and_then(|entry| entry.engine.recorded_build(Some(version), settings))
        });
        Engines {
            root: root.to_path_buf(),
            entries,
            cloud: super::cloud_entry::Slot::open(root),
            run: Mutex::new(()),
            held: Mutex::new(None),
            probe: Arc::new(arbiter::DrawingFirst { inner: Arc::new(Drivers), card: arbiter::drawing_card_of(std::env::var("CUDA_VISIBLE_DEVICES").ok().as_deref()) }),
            shared_sampler: None,
            rules: Box::new(move || rules::load(&models_root)),
            driver: Box::new(|| super::hw::gpu_report().driver_version),
            calibration: Calibration::open(&root.join("data").join("calibration.json")),
            helpers: Mutex::new(Vec::new()),
            last_check: Mutex::new(None),
            updating: std::sync::OnceLock::new(),
            runs: Arc::new(runs),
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
        let mut engines = Self::new(Path::new("no-such-root"));
        engines.calibration = Calibration::in_memory();
        engines.rules = Box::new(Rules::default);
        engines.runs = Arc::new(Runs::memory());
        engines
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

    /// `bare_with` on a machine a test describes, under rules a test sets.
    #[cfg(test)]
    pub(crate) fn on_machine(entry: Entry, probe: Arc<dyn Probe>, rules: impl Fn() -> Rules + Send + Sync + 'static) -> Self {
        let mut engines = Self::bare_with(entry);
        engines.probe = probe;
        engines.rules = Box::new(rules);
        engines.driver = Box::new(|| Some("test-driver".to_string()));
        engines
    }

    /// The same engines with the one of `entry`'s id swapped for `entry`.
    #[cfg(test)]
    pub(crate) fn with_replaced(mut self, entry: Entry) -> Self {
        let slot = self.entries.iter_mut().find(|e| e.id == entry.id).expect("an engine of that id");
        *slot = entry;
        self
    }

    /// Keep runs, calibration and the runtime in a disposable test profile,
    /// but resolve model part paths against the real local catalogue.
    #[cfg(test)]
    pub(crate) fn with_fixture_weights(mut self, root: &Path) -> Self {
        self.root = root.to_path_buf();
        self
    }

    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn entries(&self) -> Vec<Entry> {
        let mut entries = self.entries.clone();
        entries.extend(self.cloud.snapshot());
        entries
    }

    pub(crate) fn refresh_cloud(&self) -> Result<usize, art_engine_cloud::CloudError> {
        self.cloud.refresh(&self.root)
    }

    pub(crate) fn clear_cloud(&self) {
        self.cloud.clear();
    }

    pub(crate) fn rules(&self) -> Rules {
        (self.rules)()
    }

    /// The whole memory of the card a model is judged against before it is installed; 0 without a card.
    pub(crate) fn card_for_fit(&self) -> u64 {
        self.card_under(self.rules())
    }

    /// The card the installed quantization of a model is chosen by. The memory limit of the settings is left
    /// out: a limit makes a model stop with its ways out, it never swaps the quantization in use for a smaller one.
    pub(crate) fn card_for_choice(&self) -> u64 {
        self.card_under(Rules { limit_bytes: None, ..self.rules() })
    }

    fn card_under(&self, rules: Rules) -> u64 {
        arbiter::card_judged(self.probe.now(true), &rules, registry::any_on_a_card(&self.entries))
    }

    /// The measured seconds of a picture of the model `set` at its default size, where it was run here.
    pub(crate) fn measured_seconds(&self, set: &ModelSet, pixels: u64, steps: u32) -> Option<f32> {
        let (entries, bytes) = (self.calibration.entries(), files_bytes(set));
        let of = |offload: bool| entries.iter().find(|entry| entry.key.set == set.id && entry.key.files_bytes == bytes && entry.key.offload == offload).and_then(|entry| entry.seconds(pixels, steps, false)).map(|timed| timed.seconds);
        of(false).or_else(|| of(true))
    }

    /// A helper model takes its place among what leaves the card before a picture model is loaded. The
    /// subsystem that loads a helper registers it; this build has none yet.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn register_helper(&self, helper: Helper) {
        self.helpers().push(helper);
    }

    fn helpers(&self) -> MutexGuard<'_, Vec<Helper>> {
        self.helpers.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn entry(&self, id: &str) -> Option<Entry> {
        self.entries.iter().find(|entry| entry.id == id).cloned()
            .or_else(|| self.cloud.snapshot().filter(|entry| entry.id == id))
    }

    fn held(&self) -> MutexGuard<'_, Option<Held>> {
        self.held.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn model_bytes(&self) -> u64 {
        let held = self.held();
        held.as_ref().and_then(|held| self.entry(&held.engine)).and_then(|entry| entry.engine.loaded()).and_then(|loaded| loaded.vram_bytes).unwrap_or(0)
    }

    fn helper_bytes(&self) -> u64 {
        self.helpers().iter().map(|helper| (helper.vram)()).sum()
    }

    /// What the program holds on the card now and can give back. An engine names the weights it loaded; its
    /// context and buffers live on the card too, so the card's use above what others held at the load counts
    /// where it is more.
    fn freeable(&self, machine: &Machine) -> u64 {
        let others = self.held().as_ref().and_then(|held| held.others);
        let measured = others.zip(arbiter::card_used(machine)).map_or(0, |(others, used)| used.saturating_sub(others));
        self.model_bytes().max(measured) + self.helper_bytes()
    }

    fn checked(&self, model: &Model, request: &Request) -> Result<Checked, EngineError> {
        if let Some(path) = &model.missing_part {
            return Err(EngineError::MissingFile { path: path.clone() });
        }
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
        let family = manifest.family(&request.family).ok_or_else(|| EngineError::UnknownFamily { family: request.family.clone() })?.clone();
        validate(&family, request)?;
        Ok(Checked { entry, manifest, family })
    }

    fn budget(&self, machine: &Machine, rules: &Rules, freeable: u64) -> MemoryBudget {
        arbiter::budget_of(machine.cards.first(), machine.free_ram, freeable, rules)
    }

    fn key(checked: &Checked, model: &Model, offload: bool) -> Key {
        Key { engine: model.engine.clone(), set: model.set.id.clone(), files_bytes: files_bytes(&model.set), backend: backend_of(&checked.manifest), offload }
    }

    #[allow(clippy::too_many_arguments)]
    fn advise(&self, checked: &Checked, model: &Model, request: &Request, rules: &Rules, machine: &Machine, budget: MemoryBudget, purpose: AdviceFor) -> Result<Advised, EngineError> {
        if rules.mode == Mode::Disk && checked.manifest.place == art_engine_api::Place::Local {
            return Err(EngineError::Unsupported { family: checked.family.id.clone(), feature: "disk_weight_reads".into() });
        }
        let engine = &checked.entry.engine;
        let discrete_sdcpp = model.engine == art_engine_sdcpp::ENGINE_ID
            && arbiter::computes_on_a_card(&checked.manifest)
            && machine.cards.first().is_some_and(|card| !card.shared);
        let cold = !engine.loaded().is_some_and(|loaded| loaded.set == model.set.id && loaded.family == model.set.family);
        let resident = if discrete_sdcpp && !cold {
            self.held().as_ref().filter(|held| held.engine == model.engine)
                .map_or(0, |held| held.resident_spill.min(machine.total_ram.saturating_sub(machine.free_ram)))
        } else {
            0
        };
        let placement = |request: &Request, limit| placement_plan(limit, discrete_sdcpp, resident, |probe| engine.plan(&model.set, request, probe));
        let estimate = |request: &Request| placement(request, budget).map(|(plan, _)| plan);
        let (mut plan, missing_ram) = placement(request, budget)?;
        let raw_plan = (purpose == AdviceFor::PlanWithOptions).then(|| plan.clone());
        let calibrating = purpose == AdviceFor::Calibration;
        let pixels = request.width as u64 * request.height as u64;
        let driver = (self.driver)();
        let measured = if calibrating { None } else { self.calibration.entry(&Self::key(checked, model, plan.fit != Fit::Fits)) };
        let mut time_source = if plan.seconds.is_some() { "engine" } else { "unknown" };
        let mut time_stale = false;
        let mut peak_estimate_bytes = None;
        let mut peak_overrun_bytes = None;
        let mut peak_overrun_source = None;
        if plan.fit == Fit::WithOffload && budget.vram_bytes.is_some() {
            let measured_overrun = measured.as_ref().and_then(calibration::Entry::overrun_bytes);
            (peak_overrun_bytes, peak_overrun_source) = match measured_overrun {
                Some(over) => (Some(over), Some("measured")),
                None if arbiter::computes_on_a_card(&checked.manifest) => (Some(RECORDED_OVERRUN_BYTES), Some("recorded")),
                None => (None, None),
            };
            plan.vram_bytes += peak_overrun_bytes.unwrap_or(0);
        }
        if let Some(measured) = &measured {
            if let Some(timed) = measured.seconds(pixels, request.steps, cold) {
                plan.seconds = Some(timed.seconds);
                time_source = if timed.alike { "measured" } else { "measured_other_start" };
                time_stale = measured.driver != driver;
            }
            if plan.fit == Fit::Fits {
                if let Some(peak) = measured.peak_bytes(pixels) {
                    if budget.vram_bytes.is_some_and(|card| peak > card) {
                        // A peak includes temporary allocations and a safety margin.
                        // It is not evidence of offloaded weights. Keep the engine's
                        // strategy, layout and calibration key consistent.
                        peak_estimate_bytes = Some(peak);
                    } else {
                        plan.vram_bytes = plan.vram_bytes.max(peak);
                    }
                }
            }
        }
        // Preserve conservative admission: Auto must still refuse an over-budget
        // peak, and no option delta can be inferred for that measured run.
        let mut admission = plan.clone();
        if let Some(extra) = missing_ram {
            // Only the blocking RAM diagnosis names the incremental demand.
            // Plan.ram_bytes stays the entire footprint, including VRAM.
            admission.ram_bytes = extra;
        }
        if let Some(peak) = peak_estimate_bytes {
            admission.fit = Fit::WithOffload;
            admission.ram_bytes = peak;
        }
        let option_memory = if let Some(raw_plan) = raw_plan {
            let without_second_pass = engine.without_second_pass(&checked.family, request);
            option_memory(&checked.family, request, &raw_plan, admission.fit, without_second_pass, estimate)
        } else {
            Vec::new()
        };
        if plan.seconds.is_none() {
            if let Some(seconds) = self.journal_seconds(&checked.entry, &checked.manifest, request) {
                plan.seconds = Some(seconds);
                time_source = "journal";
            }
        }
        let offload_seconds = if calibrating {
            None
        } else {
            self.calibration.entry(&Self::key(checked, model, true)).and_then(|entry| entry.seconds(pixels, request.steps, cold)).map(|timed| timed.seconds)
        };
        let planned = |width: u32, height: u32, budget: &MemoryBudget| {
            let mut other = request.clone();
            (other.width, other.height) = (width, height);
            placement(&other, *budget).ok().map(|(plan, _)| plan)
        };
        let asked = Asked { family: &checked.family, request, budget, rules, planned: &planned, offload_seconds };
        let native_placement = native_card_placement(&model.engine, &checked.manifest, rules);
        let problems = if native_placement { Vec::new() } else { advice::before_launch(&admission, &asked) };
        let card = machine.cards.first().map(|card| arbiter::limited(card, rules));
        let memory = PlanMemory {
            native_placement,
            card_budget_bytes: budget.vram_bytes,
            card_total_bytes: card.as_ref().map(|card| card.total),
            card_free_bytes: card.as_ref().map(|card| card.free),
            card_shared: card.as_ref().is_some_and(|card| card.shared),
            card_live: card.as_ref().is_some_and(|card| card.live),
            ram_budget_bytes: arbiter::budget_of(machine.cards.first(), machine.free_ram, 0, rules).ram_bytes,
            reserve_bytes: arbiter::effective_reserve(machine.cards.first(), self.freeable(machine), rules),
            limit_bytes: rules.limit_bytes,
            mode: rules.mode,
        };
        // the engine computes on one card: a second card holds nothing of the model
        let weights_layout = budget.vram_bytes.filter(|_| !native_placement && problems.iter().all(|problem| !problem.blocks)).and_then(|_| {
            // the plan names the whole of the model with its work and what of it the card takes
            let weights_on_card = plan.vram_bytes - peak_overrun_bytes.unwrap_or(0);
            let places = layout::Places { card: weights_on_card, ram: budget.ram_bytes.min(machine.free_ram).saturating_add(resident), second_card: 0 };
            match layout::spread(plan.ram_bytes.max(weights_on_card), places, rules.mode) {
                Ok(layout) => Some(layout),
                Err(error) => {
                    tracing::error!("[ERROR] {}: the plan says it runs and its weights do not lie under memory_mode {}: {error:?}", model.set.id, rules.mode.name());
                    None
                }
            }
        });
        let full_weights = (rules.weights == rules::Weights::Full).then(|| Self::full_weights_of(model, budget)).flatten();
        Ok(Advised { plan, option_memory, problems, memory, time_source, time_stale, peak_estimate_bytes, peak_overrun_bytes, peak_overrun_source, weights_layout, full_weights })
    }

    /// How the full weights of the model lie on the card, where its diffusion file lists its tensors
    /// (safetensors): the small ones and as many large ones as the card holds, the rest fed while it computes.
    fn full_weights_of(model: &Model, budget: MemoryBudget) -> Option<layout::FullWeights> {
        let card = budget.vram_bytes?;
        let file = model.set.parts.iter().find(|part| part.role == art_engine_api::Role::Diffusion)?;
        if !file.path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("safetensors")) {
            return None;
        }
        match crate::assets::tensor_header(&file.path) {
            Ok(header) => layout::full_weights(&layout::tensor_sizes(&header), card),
            Err(error) => {
                tracing::error!("[ERROR] {}: its tensors cannot be listed ({error:?}); the layout of full weights is not shown", file.path.display());
                None
            }
        }
    }

    fn machine(&self, checked: &Checked) -> Machine {
        self.probe.now(arbiter::computes_on_a_card(&checked.manifest))
    }

    /// Memory and time of a request before anything is loaded, and what stops it under the memory rules.
    pub(crate) fn plan(&self, model: &Model, request: &Request) -> Result<Advised, EngineError> {
        self.plan_for(model, request, AdviceFor::Plan)
    }

    pub(crate) fn plan_with_options(&self, model: &Model, request: &Request) -> Result<Advised, EngineError> {
        self.plan_for(model, request, AdviceFor::PlanWithOptions)
    }

    /// Only the active Create form may rotate an idle model. Estimates for
    /// grids, the catalogue and external callers must remain side-effect free.
    pub(crate) fn plan_selection(&self, model: &Model, request: &Request) -> Result<Advised, EngineError> {
        let model = &*crate::models::with_reference_parts(model, self.root(), !request.references.is_empty());
        let checked = self.checked(model, request)?;
        let inspect = || self.plan_with_options(model, request);
        let Ok(_run) = self.run.try_lock() else { return inspect() };
        let rules = self.rules();
        if rules.pin || !arbiter::computes_on_a_card(&checked.manifest) {
            return inspect();
        }
        let owner = self.held().as_ref().map(|held| held.engine.clone());
        let Some(owner) = owner else { return inspect() };
        let Some(entry) = self.entry(&owner) else { return inspect() };
        let Some(loaded) = entry.engine.loaded() else { return inspect() };
        if owner == model.engine && loaded.set == model.set.id {
            return inspect();
        }
        let machine = self.machine(&checked);
        let beside = self.budget(&machine, &rules, 0);
        if beside.vram_bytes.is_none() || checked.entry.engine.plan(&model.set, request, &beside)?.fit == Fit::Fits {
            return inspect();
        }
        let before = machine.cards.first().map_or(0, |card| card.free);
        let released = loaded.vram_bytes.unwrap_or(0);
        entry.engine.unload();
        *self.held() = None;
        let fresh = self.wait_free(true, before.saturating_add(released));
        let budget = self.budget(&fresh, &rules, self.freeable(&fresh));
        self.advise(&checked, model, request, &rules, &fresh, budget, AdviceFor::PlanWithOptions)
    }

    fn plan_for(&self, model: &Model, request: &Request, purpose: AdviceFor) -> Result<Advised, EngineError> {
        let model = &*crate::models::with_reference_parts(model, self.root(), !request.references.is_empty());
        let checked = self.checked(model, request)?;
        let (rules, machine) = (self.rules(), self.machine(&checked));
        let budget = self.budget(&machine, &rules, self.freeable(&machine));
        self.advise(&checked, model, request, &rules, &machine, budget, purpose)
    }

    /// The seconds the request should take from what earlier pictures took here (the journal of runs); `None`
    /// before any was made.
    fn journal_seconds(&self, entry: &Entry, manifest: &EngineManifest, request: &Request) -> Option<f32> {
        if Self::tuned(entry, request) {
            return None;
        }
        let backend = backend_of(manifest);
        if backend.is_empty() || manifest.id.is_empty() || manifest.version.is_empty() {
            return None;
        }
        self.runs.seconds(
            crate::runs::TimingBuild { engine: &manifest.id, id: &manifest.version, backend: &backend },
            &request.family,
            (request.width, request.height),
            crate::runs::reference_count(request),
            request.steps,
        )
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
        self.entry(engine).as_ref().is_some_and(|entry| Self::tuned(entry, request))
    }

    /// The build of an engine that runs on this computer, by the name the journal keeps (`cuda12`, `vulkan`).
    pub(crate) fn backend_of(entry: &Entry) -> Option<String> {
        let id = entry.engine.describe().usable_backend()?.id;
        serde_json::to_value(id).ok()?.as_str().map(str::to_string)
    }

    /// The build a model's engine runs on, for the journal of its runs.
    pub(crate) fn backend_named(&self, engine: &str) -> Option<String> {
        self.entry(engine).as_ref().and_then(Self::backend_of)
    }
    #[cfg(test)]
    pub(crate) fn version_named(&self, engine: &str) -> Option<String> {
        self.entry(engine).map(|entry| entry.engine.describe().version)
    }

    #[cfg(test)]
    pub(crate) fn run(&self, model: &Model, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        self.run_phased(model, request, cancel, sink, &|| {})
    }

    /// Waits until the card answers at least `wanted` bytes free, as long as `FREE_WAIT`: a driver gives the
    /// memory of an unloaded model back a moment after the unload returns.
    fn wait_free(&self, on_card: bool, wanted: u64) -> Machine {
        let until = Instant::now() + FREE_WAIT;
        loop {
            let machine = self.probe.now(on_card);
            let free = machine.cards.first().map_or(u64::MAX, |card| card.free);
            if free >= wanted || Instant::now() >= until {
                if free < wanted {
                    tracing::warn!("the card answers {} MiB free after an unload, {} MiB were expected: the budget is taken from what is free", free >> 20, wanted >> 20);
                }
                return machine;
            }
            std::thread::sleep(FREE_POLL);
        }
    }

    fn unload_helpers(&self) -> u64 {
        let helpers = self.helpers();
        let mut freed = 0;
        for helper in helpers.iter() {
            let held = (helper.vram)();
            if held > 0 {
                (helper.unload)();
                tracing::info!("the helper {} left the card for a picture model ({} MiB)", helper.name, held >> 20);
                freed += held;
            }
        }
        freed
    }

    /// `run`, telling `started` once the card is this run's and before anything is loaded.
    pub(crate) fn run_phased(&self, model: &Model, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink, started: &dyn Fn()) -> Result<Output, EngineError> {
        self.run_phased_inner(model, request, cancel, sink, started).map(|(output, _)| output)
    }

    /// Identify the actual adapter and runtime file, not the compiled-in pin (which can differ
    /// from an installed or user-selected DLL). Never expose raw UUIDs or local paths to clients.
    pub(crate) fn batch_environment(&self, engine: &str) -> Option<(String, u64)> {
        use sha2::{Digest, Sha256};
        use super::builds::Settings;
        if engine != art_engine_sdcpp::ENGINE_ID { return None; }
        let manifest = self.entry(engine)?.engine.describe();
        let backend = manifest.usable_backend()?.id;
        if !matches!(backend, art_engine_api::BackendId::Cuda12 | art_engine_api::BackendId::Cuda13) { return None; }
        let machine = self.probe.now(true);
        let card = machine.cards.first().filter(|card| card.live && !card.shared)?;
        let nvml = nvml_wrapper::Nvml::init().ok()?;
        let device = nvml.device_by_index(card.index).ok()?;
        if let Some(bus) = super::hw::gpu_report().pci_bus_id {
            if nvml.device_by_pci_bus_id(bus.as_str()).ok()?.index().ok()? != card.index { return None; }
        } else if machine.cards.len() != 1 { return None; }
        let rules = self.rules();
        let budget = self.budget(&machine, &rules, self.freeable(&machine)).vram_bytes?;
        let settings = Settings::load(&self.root).ok()?;
        let lib = format!("{}stable-diffusion{}", std::env::consts::DLL_PREFIX, std::env::consts::DLL_SUFFIX);
        let own = settings.folders.get(engine).map(|own| (own.backend, PathBuf::from(&own.dir).join(&lib)));
        let installed = own.filter(|(_, path)| path.is_file()).or_else(|| {
            let catalog = crate::families::current();
            registry::published_runtimes(&self.root, catalog.doc, &crate::families::platform(), &catalog.builds)
                .into_iter().map(|runtime| (runtime.backend, runtime.dir.join(&lib))).find(|(_,path)| path.is_file())
        })?;
        if installed.0 != backend { return None; }
        let mut digest = Sha256::new();
        digest.update(serde_json::to_vec(&(backend, device.uuid().ok()?, (self.driver)()?, card.total, rules.mode)).ok()?);
        // Keep the ordinary profile stable. Explicit placement limits change
        // offload costs even with the same hardware and memory mode.
        if !rules.native_placement() {
            digest.update(serde_json::to_vec(&(rules.limit_bytes, rules.automatic_reserve, rules.reserve_bytes)).ok()?);
        }
        let mut file = std::fs::File::open(installed.1).ok()?;
        let mut buf = [0u8; 32768];
        loop {
            let n = std::io::Read::read(&mut file, &mut buf).ok()?;
            if n == 0 { break; }
            digest.update(&buf[..n]);
        }
        Some((digest.finalize().iter().map(|byte| format!("{byte:02x}")).collect(), budget))
    }

    pub(crate) fn batch_limit(&self, engine: &str, request: &Request) -> u32 {
        if let Some(entry) = self.entries.iter().find(|entry| entry.id == engine) {
            return entry.engine.batch_limit(request);
        }
        self.cloud.engine(engine).map_or(1, |adapter| adapter.batch_limit(request))
    }

    /// Runs an engine upscaler (an ESRGAN or MoSR file) without loading a diffusion model: one owner of the card
    /// at a time, every other engine unloaded first. `family` is any family of the engine that offers Upscale.
    pub(crate) fn upscale(
        &self,
        engine: &str,
        family: &str,
        request: &Request,
        cancel: &CancelFlag,
        sink: &mut dyn Sink,
        started: &dyn Fn(),
    ) -> Result<(Output, String), EngineError> {
        let _run = self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if cancel.requested().is_some() {
            return Err(EngineError::Cancelled);
        }
        let model = Model::new(engine.to_string(), ModelSet { id: format!("upscaler:{family}"), family: family.to_string(), parts: Vec::new() });
        let checked = self.checked(&model, request)?;
        let previous = self.held().as_ref().map(|held| held.engine.clone());
        if let Some(previous) = previous {
            if let Some(entry) = self.entry(&previous) {
                entry.engine.unload();
            }
            *self.held() = None;
        }
        checked.entry.engine.unload();
        started();
        if cancel.requested().is_some() {
            return Err(EngineError::Cancelled);
        }
        let output = checked.entry.engine.run(request, cancel, sink)?;
        let build = checked.entry.engine.run_build(&output).ok_or_else(|| EngineError::Backend {
            code: "engine_version_missing".into(),
            detail: format!("{engine} completed an upscale without identifying its loaded build"),
        })?;
        Ok((output, build))
    }

    /// The first registered engine that offers Upscale, for a standalone upscaler request.
    pub(crate) fn upscaler_engine(&self) -> Option<String> {
        let usable = |entry: &&Entry| {
            let manifest = entry.engine.describe();
            manifest.usable_backend().is_some() && manifest.families.iter().any(|family| family.caps.upscale)
        };
        if let Some(preferred) = self.entries.iter().find(|entry| entry.id == art_engine_sdcpp::ENGINE_ID && usable(entry)) {
            return Some(preferred.id.clone());
        }
        self.entries.iter().find(usable).map(|entry| entry.id.clone())
    }

    /// A family of the engine that offers Upscale, for a standalone upscaler request.
    pub(crate) fn upscale_family(&self, engine: &str) -> Option<String> {
        let entry = self.entry(engine)?;
        entry.engine.describe().families.iter().find(|family| family.caps.upscale).map(|family| family.id.clone())
    }

    pub(crate) fn run_phased_with_build(&self, model: &Model, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink, started: &dyn Fn()) -> Result<(Output, String), EngineError> {
        self.run_group_with_build(model, request, &[request.seed], cancel, sink, started)
            .map(|(mut outputs, build)| (outputs.remove(0), build))
    }

    pub(crate) fn run_group_with_build(&self, model: &Model, request: &Request, seeds: &[u64], cancel: &CancelFlag, sink: &mut dyn Sink, started: &dyn Fn()) -> Result<(Vec<Output>, String), EngineError> {
        let _run = self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let (output, build) = self.run_now(model, request, seeds, cancel, sink, started, None)?;
        let build = build.filter(|build| !build.trim().is_empty()).ok_or_else(|| EngineError::Backend {
            code: "engine_version_missing".into(),
            detail: format!("{} completed a run without identifying its loaded build", model.engine),
        })?;
        Ok((output, build))
    }

    fn run_phased_inner(&self, model: &Model, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink, started: &dyn Fn()) -> Result<(Output, Option<String>), EngineError> {
        let _run = self.run.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        self.run_now(model, request, &[request.seed], cancel, sink, started, None)
            .map(|(mut outputs, build)| (outputs.remove(0), build))
    }

    #[allow(clippy::too_many_arguments, reason = "mirrors the batch engine API, with a separate calibration sink")]
    fn run_now(&self, model: &Model, request: &Request, seeds: &[u64], cancel: &CancelFlag, sink: &mut dyn Sink, started: &dyn Fn(), calibration: Option<&mut Vec<(bool, Sample)>>) -> Result<(Vec<Output>, Option<String>), EngineError> {
        art_engine_api::validate_batch(request, seeds)?;
        let request = &*super::benchmark::with_decisions(&self.root, request);
        let model = &*crate::models::with_reference_parts(model, self.root(), !request.references.is_empty());
        let calibrating = calibration.is_some();
        if cancel.requested().is_some() {
            return Err(EngineError::Cancelled);
        }
        started();
        let checked = self.checked(model, request)?;
        crate::assets::checkpoints::verify(&self.root, &model.set)?;
        for encoder in &model.local_encoders {
            encoder.verify(&self.root, &model.set)?;
        }
        let entry = &checked.entry;
        let rules = self.rules();
        let on_card = arbiter::computes_on_a_card(&checked.manifest);
        let mut machine = self.probe.now(on_card);
        let mut budget = self.budget(&machine, &rules, self.freeable(&machine));
        let purpose = if calibrating { AdviceFor::Calibration } else { AdviceFor::Plan };
        let mut advised = self.advise(&checked, model, request, &rules, &machine, budget, purpose)?;
        if let Some(problem) = advised.problems.iter().find(|problem| problem.blocks) {
            return Err(EngineError::OutOfMemory { needed_bytes: problem.needed_bytes, budget_bytes: problem.budget_bytes });
        }
        // A remote registration holds no local weights and must not evict the GPU owner.
        let local = checked.manifest.place == art_engine_api::Place::Local;
        let other = self.held().as_ref().filter(|held| local && held.engine != model.engine).map(|held| held.engine.clone());
        let mut freed = 0;
        if let Some(other) = other.as_deref().and_then(|id| self.entry(id)) {
            freed += other.engine.loaded().and_then(|loaded| loaded.vram_bytes).unwrap_or(0);
            other.engine.unload();
            *self.held() = None;
        }
        let has_card = local && budget.vram_bytes.is_some();
        let mut others = self.held().as_ref().and_then(|held| held.others);
        let loaded_now = entry.engine.loaded().map(|loaded| loaded.set) != Some(model.set.id.clone());
        let mut watch = None;
        if loaded_now {
            sink.progress(Progress { stage: Stage::Loading, step: 0, steps: 0, fraction: 0.0 });
            freed += entry.engine.loaded().and_then(|loaded| loaded.vram_bytes).unwrap_or(0);
            entry.engine.unload();
            if local {
                *self.held() = None;
            }
            if has_card {
                let before = machine.cards.first().map_or(0, |card| card.free);
                // a helper stays while the model fits beside it whole
                let beside = self.budget(&machine, &rules, freed);
                let fits_beside = entry.engine.plan(&model.set, request, &beside).is_ok_and(|plan| plan.fit == Fit::Fits);
                if !fits_beside {
                    freed += self.unload_helpers();
                }
                // the budget is counted from what the card really answers once the unloaded memory is back
                machine = self.wait_free(on_card, before.saturating_add(freed));
                budget = self.budget(&machine, &rules, self.freeable(&machine));
                advised = self.advise(&checked, model, request, &rules, &machine, budget, purpose)?;
                if let Some(problem) = advised.problems.iter().find(|problem| problem.blocks) {
                    return Err(EngineError::OutOfMemory { needed_bytes: problem.needed_bytes, budget_bytes: problem.budget_bytes });
                }
            }
            others = arbiter::card_used(&machine).filter(|_| has_card);
            if calibrating && has_card {
                watch = PeakWatch::start(self.probe.clone(), true, self.shared_sampler.clone());
            }
            if model.engine == art_engine_sdcpp::ENGINE_ID {
                tracing::info!("ART_LOAD {}", serde_json::json!({
                    "set": model.set.id, "family": model.set.family, "pin": rules.pin,
                    "native": rules.native_placement(), "limit": rules.limit_bytes,
                    "manual_reserve": (!rules.automatic_reserve).then_some(rules.reserve_bytes),
                    "sent_cap": if rules.native_placement() { None } else { budget.vram_bytes }
                }));
            }
            if rules.native_placement() {
                entry.engine.load_auto(&model.set, &budget)?;
            } else {
                entry.engine.load(&model.set, &budget)?;
            }
            if let Some(watch) = &watch {
                watch.sample_now();
            }
        }
        if local {
            let mut held = self.held();
            let resident_spill = held.as_ref().filter(|prev| !loaded_now && prev.engine == model.engine).map_or(0, |prev| prev.resident_spill);
            *held = Some(Held { engine: model.engine.clone(), last_used: Instant::now(), others, resident_spill });
        }
        // a stop asked for while the model was loading: the steps do not start
        if cancel.requested().is_some() {
            return Err(EngineError::Cancelled);
        }
        if has_card && !(calibrating && loaded_now) {
            watch = PeakWatch::start(self.probe.clone(), calibrating, self.shared_sampler.clone());
        }
        let phase_watch = watch.as_ref().filter(|_| calibrating);
        let mut clock = StepClock::new(sink, self.probe.as_ref(), phase_watch);
        let mut outputs = if seeds.len() == 1 {
            entry.engine.run(request, cancel, &mut clock).map(|output| vec![output])
        } else {
            entry.engine.run_batch(request, seeds, cancel, &mut clock)
        };
        let warm_step_ms = clock.warm_step_ms().filter(|_| loaded_now);
        let (peak, phases) = watch.map(|watch| watch.finish(others.unwrap_or(0))).unzip();
        if let Ok(outputs) = outputs.as_mut() {
            for output in outputs.iter_mut() {
                if let (None, Some(peak)) = (output.peak_vram_bytes, peak.as_ref()) {
                    output.peak_vram_bytes = Some(peak.ours);
                    output.peak_source = Some(peak.source);
                }
            }
        }
        // A joint pass must not train the single-image timing and memory predictor.
        if let Some(output) = outputs.as_ref().ok().and_then(|items| items.first()).filter(|_| seeds.len() == 1) {
            let free_at_peak = peak.as_ref().and_then(|peak| machine.cards.first().map(|card| card.total.saturating_sub(peak.card)));
            let shared = peak.map_or(SharedPressure::Unknown, |peak| peak.shared);
            let phase_peaks = calibrating.then(|| phases.unwrap_or(PhasePeaks { pre_decode_peak_bytes: None, decode_peak_bytes: None }));
            let ran = Ran { free_at_peak, shared, cold: loaded_now, warm_step_ms, phase_peaks };
            let sample = self.measured(model, request, &advised, output, ran);
            if let Some(sample) = sample.filter(|_| request.operation == Operation::Create) {
                let offload = advised.plan.fit != Fit::Fits;
                if let Some(calibration) = calibration {
                    calibration.push((offload, Sample { peak_bytes: output.peak_vram_bytes, ..sample }));
                } else {
                    self.calibration.record(&Self::key(&checked, model, offload), (self.driver)().as_deref(), sample);
                }
            }
        }
        if let Some(held) = self.held().as_mut().filter(|_| local) {
            held.last_used = Instant::now();
        }
        let outputs = outputs?;
        if outputs.is_empty() || outputs.len() > seeds.len() || (seeds.len() > 1 && outputs.iter().zip(seeds).any(|(item, seed)| item.seed != *seed)) {
            return Err(EngineError::Backend { code: "generation_failed".into(), detail: "batch returned an invalid count or seed order".into() });
        }
        if loaded_now && model.engine == art_engine_sdcpp::ENGINE_ID && advised.plan.fit == Fit::WithOffload
            && has_card && machine.cards.first().is_some_and(|card| !card.shared)
        {
            let assigned = advised.plan.vram_bytes.saturating_sub(advised.peak_overrun_bytes.unwrap_or(0));
            let spill = advised.plan.ram_bytes.saturating_sub(assigned).min(files_bytes(&model.set));
            if let Some(held) = self.held().as_mut() {
                held.resident_spill = spill;
            }
        }
        let build = entry.engine.run_build(&outputs[0]);
        Ok((outputs, build))
    }

    /// Measures what a finished run took and compares it with its plan.
    fn measured(&self, model: &Model, request: &Request, advised: &Advised, output: &Output, ran: Ran) -> Option<Sample> {
        let Ran { free_at_peak, shared, cold, warm_step_ms, phase_peaks } = ran;
        // a picture that is only enlarged draws no steps: it says nothing about the model's time
        if request.operation == Operation::Upscale || request.steps == 0 {
            return None;
        }
        let plan = &advised.plan;
        let seconds = (output.timings.steps_ms + output.timings.decode_ms) as f32 / 1000.0;
        let on_card = advised.memory.card_budget_bytes.is_some();
        let peak = output.peak_vram_bytes.filter(|_| on_card);
        let peak_within = peak.map(|peak| calibration::peak_within(plan.vram_bytes, peak));
        let time_within = (advised.time_source == "measured").then(|| plan.seconds.is_some_and(|planned| calibration::time_within(planned, seconds)));
        let nvidia = on_card && advised.memory.card_live;
        let symptom = advice::slow_run_symptom(plan.seconds.filter(|_| advised.time_source == "measured"), seconds, free_at_peak, nvidia, shared);
        if peak_within == Some(false) {
            tracing::warn!(
                "{}: the peak of the card's memory, {} MiB, is more than 10 % over the plan of {} MiB",
                model.set.id,
                peak.unwrap_or(0) >> 20,
                plan.vram_bytes >> 20
            );
        }
        if time_within == Some(false) {
            tracing::warn!("{}: the picture took {seconds:.1} s, the plan said {:.1} s", model.set.id, plan.seconds.unwrap_or(0.0));
        }
        *self.last_check.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(Check {
            set: model.set.id.clone(),
            planned_vram_bytes: plan.vram_bytes,
            peak_vram_bytes: peak,
            peak_within,
            planned_seconds: plan.seconds,
            seconds,
            time_within,
            symptom,
        });
        Some(Sample {
            pixels: output.image.width as u64 * output.image.height as u64,
            steps: request.steps,
            step_ms: output.timings.steps_ms as f64 / request.steps as f64,
            decode_ms: output.timings.decode_ms,
            load_ms: output.timings.load_ms,
            peak_bytes: peak,
            phase_peaks,
            planned_bytes: Some(plan.vram_bytes - advised.peak_overrun_bytes.unwrap_or(0)),
            cold,
            warm_step_ms,
            at: unix_now(),
        })
    }

    /// Runs the model at three sizes and keeps what each took: the plans of this model are then made from
    /// these measures. The pictures are dropped; `report` hears where each run is, so a queue that stops a
    /// silent job sees it working. `Err(Busy)` inside the result when a run is going.
    pub(crate) fn calibrate(&self, model: &Model, family: &str, cancel: &CancelFlag, report: &(dyn Fn(Measuring) + Sync)) -> Result<Result<Calibrated, EngineError>, Busy> {
        let _run = match self.run.try_lock() {
            Ok(run) => run,
            Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return Err(Busy),
        };
        Ok(self.calibrate_now(model, family, cancel, report))
    }

    fn calibrate_now(&self, model: &Model, family: &str, cancel: &CancelFlag, report: &(dyn Fn(Measuring) + Sync)) -> Result<Calibrated, EngineError> {
        let entry = self.entry(&model.engine).ok_or_else(|| EngineError::Unavailable { code: "engine_not_registered".into(), detail: model.engine.clone() })?;
        let described = entry.engine.describe().family(family).ok_or_else(|| EngineError::UnknownFamily { family: family.to_string() })?.clone();
        let steps = described.defaults.steps.clamp(1, 8);
        let mut sizes: Vec<(u32, u32)> = Vec::new();
        for side in [512, 768, 1024] {
            let size = described.size.nearest(side, side);
            if !sizes.contains(&size) {
                sizes.push(size);
            }
        }
        let request_of = |(width, height): (u32, u32)| Request::new(family, Operation::Create, "a lighthouse on a cliff at dusk", width, height, steps, 1);
        let checked = self.checked(model, &request_of(sizes[0]))?;
        let keys = [Self::key(&checked, model, false), Self::key(&checked, model, true)];
        let mut runs = Vec::new();
        let count = sizes.len();
        for (run, size) in sizes.into_iter().enumerate() {
            let request = request_of(size);
            let at = Measuring { run, runs: count, width: size.0, height: size.1, doing: Doing::Waiting };
            report(at);
            let mut sink = Reporting { report, at };
            self.run_now(model, &request, &[request.seed], cancel, &mut sink, &|| report(Measuring { doing: Doing::Starting, ..at }), Some(&mut runs))?;
        }
        if cancel.requested().is_some() {
            return Err(EngineError::Cancelled);
        }
        let driver = (self.driver)();
        let applied = self.calibration.replace_calibrated(&keys, driver.as_deref(), &runs);
        let runs = runs.into_iter().map(|(_, sample)| sample).collect();
        Ok(Calibrated { set: model.set.id.clone(), runs, driver, applied })
    }

    /// What a failure of a run means for the memory: the problem with its ways out when the memory ran out,
    /// and the symptoms the guide knows. `stage` is the last one the run reported.
    pub(crate) fn explain(&self, model: &Model, request: &Request, error: &EngineError, stage: Option<Stage>) -> Value {
        let model = &*crate::models::with_reference_parts(model, self.root(), !request.references.is_empty());
        let mut details = json!({});
        if let EngineError::Unavailable { code, detail } = error {
            if matches!(code.as_str(), LOCAL_ENCODER_CHANGED | LOCAL_ENCODER_UNTRUSTED) {
                details["reason"] = json!({ "code": code, "detail": detail });
            }
        }
        let code = error.code();
        let detail = match error {
            EngineError::Backend { code, detail } | EngineError::Unavailable { code, detail } => format!("{code} {detail}"),
            _ => String::new(),
        };
        let plan_error = |details: &mut Value, error: EngineError| {
            tracing::error!("[ERROR] {}: the memory of a failed run cannot be planned again ({}): its ways out are not known", model.set.id, error.code());
            details["plan_error"] = json!({ "code": error.code(), "detail": error.to_string() });
        };
        let checked = self.checked(model, request);
        let tiles = checked.as_ref().is_ok_and(|checked| advice::tiles_offered(&checked.family));
        let symptoms = advice::symptoms_of_failure(code, &detail, stage, tiles);
        if !symptoms.is_empty() {
            details["symptoms"] = json!(symptoms);
        }
        let EngineError::OutOfMemory { needed_bytes, budget_bytes } = error else { return details };
        let checked = match checked {
            Ok(checked) => checked,
            Err(error) => {
                plan_error(&mut details, error);
                return details;
            }
        };
        let (rules, machine) = (self.rules(), self.machine(&checked));
        let budget = self.budget(&machine, &rules, self.freeable(&machine));
        // a launch the rules stopped carries the plan's own problems; a run the engine ended carries what is tried next
        let before = match self.advise(&checked, model, request, &rules, &machine, budget, AdviceFor::Plan) {
            Ok(advised) => advised.problems,
            Err(error) => {
                plan_error(&mut details, error);
                return details;
            }
        };
        let problems = if stage.is_none() && !before.is_empty() {
            before
        } else {
            let planned = |width: u32, height: u32, budget: &MemoryBudget| {
                let mut other = request.clone();
                (other.width, other.height) = (width, height);
                checked.entry.engine.plan(&model.set, &other, budget).ok()
            };
            let offload_seconds = self.calibration.entry(&Self::key(&checked, model, true)).and_then(|entry| entry.seconds(request.width as u64 * request.height as u64, request.steps, false)).map(|timed| timed.seconds);
            let asked = Asked { family: &checked.family, request, budget, rules: &rules, planned: &planned, offload_seconds };
            vec![advice::after_failure(stage, *needed_bytes, *budget_bytes, budget.vram_bytes.is_some(), &asked)]
        };
        details["problems"] = json!(problems);
        details
    }

    pub(crate) fn status(&self) -> Status {
        let busy = matches!(self.run.try_lock(), Err(std::sync::TryLockError::WouldBlock));
        let rules = self.rules();
        let held = self.held();
        let loaded = held.as_ref().and_then(|held| {
            let loaded = self.entry(&held.engine)?.engine.loaded()?;
            let idle = held.last_used.elapsed();
            Some(LoadedModel {
                engine: held.engine.clone(),
                set: loaded.set,
                family: loaded.family,
                vram_bytes: loaded.vram_bytes,
                idle_seconds: idle.as_secs(),
                pinned: rules.pin,
                unloads_in_seconds: rules.idle.filter(|_| !rules.pin && !busy).map(|after| after.saturating_sub(idle).as_secs()),
            })
        });
        Status { busy, loaded }
    }

    /// What the guide says of a run the watchdog is stopping now: a run on a card the NVIDIA driver measures
    /// (the load kept what others held on it) points at the driver's Sysmem Fallback.
    pub(crate) fn stall_symptoms(&self) -> Vec<Symptom> {
        let running = matches!(self.run.try_lock(), Err(std::sync::TryLockError::WouldBlock));
        let on_nvidia_card = running && self.held().as_ref().is_some_and(|held| held.others.is_some());
        advice::stall_symptoms(on_nvidia_card)
    }

    /// The memory of this computer as the arbiter sees it now: the rules, the cards, what a model may take,
    /// the helpers on the card, the measures of earlier runs and how the last run compared with its plan.
    pub(crate) fn memory(&self) -> Value {
        let rules = self.rules();
        let on_card = self.entries.iter().any(|entry| arbiter::computes_on_a_card(&entry.engine.describe()));
        let machine = self.probe.now(on_card);
        let budget = self.budget(&machine, &rules, self.freeable(&machine));
        let driver = (self.driver)();
        let helpers: Vec<Value> = self.helpers().iter().map(|helper| json!({ "name": helper.name, "vram_bytes": (helper.vram)() })).collect();
        let measures: Vec<Value> = self
            .calibration
            .entries()
            .into_iter()
            .map(|entry| {
                json!({
                    "engine": entry.key.engine, "set": entry.key.set, "files_bytes": entry.key.files_bytes, "backend": entry.key.backend, "offload": entry.key.offload,
                    "calibrated": entry.calibrated, "driver": entry.driver, "stale": entry.stale(driver.as_deref()),
                    "runs": entry.samples.len(), "sizes": entry.samples.iter().map(|sample| sample.pixels).collect::<std::collections::BTreeSet<_>>(),
                    "last_at": entry.samples.iter().map(|sample| sample.at).max(),
                })
            })
            .collect();
        let selection = super::selection::load_selection(&crate::app::models_root(&self.root));
        let (doc, disk) = (crate::families::doc(), crate::families::Folder::new(&self.root));
        let quants: Vec<Value> = doc
            .families
            .iter()
            .filter_map(|family| {
                let quant = crate::models::chosen_quant(&selection, &family.id)?;
                let runs = crate::families::in_use(doc, family, self.card_for_choice(), &disk, Some(&quant)).is_some_and(|picked| picked.reason == "chosen");
                Some(json!({ "family": family.id, "name": family.name, "quant": quant, "in_use": runs }))
            })
            .collect();
        json!({
            "rules": rules,
            "effective_reserve_bytes": arbiter::effective_reserve(machine.cards.first(), self.freeable(&machine), &rules),
            "quants": quants,
            "limits": {
                "vram_reserve_mb": [rules::RESERVE_MB.start(), rules::RESERVE_MB.end()],
                "vram_limit_mb": [rules::LIMIT_MB.start(), rules::LIMIT_MB.end()],
                "idle_unload_seconds": [rules::IDLE_SECONDS.start(), rules::IDLE_SECONDS.end()],
                "modes": ["auto", "ram", "disk"], "weights": ["quant", "full"],
            },
            "cards": machine.cards.iter().map(|card| {
                let seen = arbiter::limited(card, &rules);
                json!({ "index": card.index, "name": card.name, "total_bytes": card.total, "free_bytes": card.free, "shared": card.shared, "live": card.live, "counted_total_bytes": seen.total, "counted_free_bytes": seen.free })
            }).collect::<Vec<_>>(),
            "ram": { "total_bytes": machine.total_ram, "free_bytes": machine.free_ram },
            "budget": { "card_bytes": budget.vram_bytes, "ram_bytes": budget.ram_bytes },
            "status": self.status(),
            "helpers": helpers,
            "driver": driver,
            "measures": measures,
            "last_run": self.last_check.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone(),
        })
    }

    fn unload_if(&self, should_unload: impl FnOnce(&Held) -> bool) -> Result<bool, Busy> {
        let _run = match self.run.try_lock() {
            Ok(run) => run,
            Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return Err(Busy),
        };
        let mut held = self.held();
        let Some(was) = held.as_ref().filter(|was| should_unload(was)) else {
            return Ok(false);
        };
        let entry = self.entry(&was.engine);
        *held = None;
        drop(held);
        if let Some(entry) = entry {
            entry.engine.unload();
        }
        Ok(true)
    }

    /// Frees the card of the loaded model. `Err` while a run is going; `Ok(false)` when nothing was loaded.
    pub(crate) fn unload(&self) -> Result<bool, Busy> {
        self.unload_if(|_| true)
    }

    #[cfg(test)]
    fn unload_idle(&self) {
        self.unload_idle_at(Instant::now());
    }

    /// The queue was empty at checked_at. A newer run or a pinned model always wins.
    pub(crate) fn unload_idle_at(&self, checked_at: Instant) {
        if self.held().is_none() {
            return;
        }
        let rules = self.rules();
        let Some(after) = rules.idle.filter(|_| !rules.pin) else { return };
        if self.unload_if(|held| checked_at.checked_duration_since(held.last_used).is_some_and(|elapsed| elapsed >= after)) == Ok(true) {
            tracing::info!("the model left the memory after {} s without work", after.as_secs());
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use art_engine_api::{Engine, Loaded, ModelFile, Operation, Pixels};

    pub(crate) struct Quiet;

    impl Sink for Quiet {
        fn progress(&mut self, _progress: Progress) {}
        fn preview(&mut self, _image: &Pixels) {}
    }

    fn test_model(engines: &Engines) -> Model {
        let entry = engines.entry(art_engine_mock::ENGINE_ID).expect("the test engine is registered in tests");
        Model::new(entry.id.clone(), entry.own_sets[0].clone())
    }

    fn request(model: &Model) -> Request {
        Request::new(model.set.family.clone(), Operation::Create, "a red kite", 64, 64, 2, 7)
    }

    #[test]
    fn option_memory_compares_only_one_option_and_keeps_the_edit_source() {
        let engines = Engines::bare();
        let model = test_model(&engines);
        let mut request = request(&model);
        let mut family = engines.checked(&model, &request).unwrap().family;
        family.caps.edit_by_words = true;
        family.caps.references = 2;
        family.caps.lora = true;
        request.operation = Operation::Edit;
        let source = art_engine_api::Source { image: Pixels::filled(8, 12, 3, 0), strength: 0.5 };
        request.source = Some(source.clone());
        request.references = [(4, 8), (7, 9)].map(|(width, height)| art_engine_api::Reference {
            image: Pixels::filled(width, height, 3, 0), weight: 1.0,
        }).to_vec();
        request.loras.push(art_engine_api::Lora { path: "weights.safetensors".into(), weight: 0.75 });
        request.raw.insert("detail".into(), json!(4));

        let estimate = |variant: &Request| -> Result<Plan, EngineError> {
            let kept_source = variant.source.as_ref().unwrap();
            assert_eq!(kept_source.image, source.image);
            assert_eq!(kept_source.strength, source.strength);
            assert_eq!(variant.raw["detail"], 4);
            let pixels = variant.references.iter()
                .map(|reference| u64::from(reference.image.width) * u64::from(reference.image.height))
                .sum::<u64>();
            let work = 1000 + pixels;
            Ok(Plan { fit: Fit::Fits, ram_bytes: work, vram_bytes: 2 * work, seconds: None, strategy: String::new() })
        };
        validate(&family, &request).unwrap();
        let full = estimate(&request).unwrap();
        let options = option_memory(&family, &request, &full, full.fit, Ok(None), estimate);
        assert_eq!(serde_json::to_value(options).unwrap(), json!([
            { "kind": "reference", "index": 0, "delta": { "ram_bytes": 32, "vram_bytes": 64 } },
            { "kind": "reference", "index": 1, "delta": { "ram_bytes": 63, "vram_bytes": 126 } },
            { "kind": "lora", "index": 0, "delta": null, "unavailable": "memory_estimate_unavailable" },
        ]));

        family.caps.required_reference = Some("Composition".into());
        request.references.truncate(1);
        request.loras.clear();
        validate(&family, &request).unwrap();
        let full = estimate(&request).unwrap();
        let options = option_memory(&family, &request, &full, full.fit, Ok(None), |_| {
            panic!("a request missing its required reference must not be planned")
        });
        assert_eq!(serde_json::to_value(options).unwrap(), json!([
            { "kind": "reference", "index": 0, "delta": null, "unavailable": "bad_request" },
        ]));
        assert_eq!((full.ram_bytes, full.vram_bytes), (1032, 2064));
    }

    #[test]
    fn option_memory_never_subtracts_the_offload_vram_limit() {
        let engines = Engines::bare();
        let model = test_model(&engines);
        let mut request = request(&model);
        let mut family = engines.checked(&model, &request).unwrap().family;
        family.caps.references = 1;
        request.references.push(art_engine_api::Reference { image: Pixels::filled(8, 8, 3, 0), weight: 1.0 });
        validate(&family, &request).unwrap();

        for (card_budget, baseline_fit, expected) in [
            (900, Fit::WithOffload, json!({ "kind": "reference", "index": 0, "delta": { "ram_bytes": 64, "vram_bytes": null } })),
            (1000, Fit::Fits, json!({ "kind": "reference", "index": 0, "delta": null, "unavailable": "memory_estimate_unavailable" })),
        ] {
            let estimate = |variant: &Request| -> Result<Plan, EngineError> {
                let needed = if variant.references.is_empty() { 1000 } else { 1064 };
                let fit = if needed <= card_budget { Fit::Fits } else { Fit::WithOffload };
                Ok(Plan { fit, ram_bytes: needed, vram_bytes: needed.min(card_budget), seconds: None, strategy: String::new() })
            };
            let full = estimate(&request).unwrap();
            assert_eq!((full.fit, full.vram_bytes), (Fit::WithOffload, card_budget));
            let options = option_memory(&family, &request, &full, full.fit, Ok(None), |without| {
                let baseline = estimate(without)?;
                assert_eq!(baseline.fit, baseline_fit);
                assert_eq!(baseline.vram_bytes, card_budget);
                Ok(baseline)
            });
            assert_eq!(serde_json::to_value(options).unwrap(), json!([expected]));
        }
    }

    #[test]
    fn discrete_sdcpp_counts_only_spill_and_resident_weights_once() {
        let footprint = 367 * GIB / 10;
        let card = 22 * GIB;
        let budget = MemoryBudget { vram_bytes: Some(card), ram_bytes: 216 * GIB / 10 };
        let estimate = |probe: &MemoryBudget| {
            let fit = if probe.ram_bytes >= 34 * GIB { Fit::WithOffload } else { Fit::DoesNotFit };
            Ok(Plan { fit, vram_bytes: card, ram_bytes: footprint, seconds: None, strategy: "split".into() })
        };
        let (plan, short) = placement_plan(budget, true, 0, estimate).unwrap();
        assert_eq!((plan.fit, plan.ram_bytes, plan.vram_bytes, short), (Fit::WithOffload, footprint, card, None));
        let low = MemoryBudget { ram_bytes: 3 * GIB, ..budget };
        let spill = footprint - card;
        let (plan, short) = placement_plan(low, true, 0, estimate).unwrap();
        assert_eq!((plan.fit, plan.ram_bytes, short), (Fit::DoesNotFit, footprint, Some(spill)));
        assert_eq!(placement_plan(low, true, spill, estimate).unwrap().0.fit, Fit::WithOffload);
        assert_eq!(placement_plan(low, true, spill - 4 * GIB, estimate).unwrap().1, Some(4 * GIB));
        assert_eq!(placement_plan(budget, false, spill, estimate).unwrap().0.fit, Fit::DoesNotFit);
        let cpu = MemoryBudget { vram_bytes: None, ..budget };
        assert_eq!(placement_plan(cpu, true, spill, estimate).unwrap().0.fit, Fit::DoesNotFit);
        let too_large = |_: &MemoryBudget| Ok(Plan { fit: Fit::DoesNotFit, vram_bytes: card + 1, ..plan.clone() });
        let (plan, short) = placement_plan(budget, true, spill, too_large).unwrap();
        assert_eq!((plan.fit, short), (Fit::DoesNotFit, None));
    }

    #[test]
    fn a_run_releases_the_model_on_the_first_idle_check_by_default() {
        let engines = Engines::bare();
        let model = test_model(&engines);
        assert!(engines.status().loaded.is_none());
        let output = engines.run(&model, &request(&model), &CancelFlag::new(), &mut Quiet).unwrap();
        assert_eq!((output.image.width, output.image.height), (64, 64));
        assert_eq!(engines.status().loaded.map(|loaded| loaded.set), Some(model.set.id.clone()));
        engines.unload_idle();
        assert!(engines.status().loaded.is_none());
        assert_eq!(engines.unload(), Ok(false));
    }

    #[test]
    fn the_unload_predicate_is_evaluated_under_run_ownership() {
        let engines = Engines::bare();
        let model = test_model(&engines);
        engines.run(&model, &request(&model), &CancelFlag::new(), &mut Quiet).unwrap();

        {
            let _run = engines.run.lock().unwrap();
            assert_eq!(engines.unload_if(|_| panic!("predicate must not run while busy")), Err(Busy));
        }
        assert_eq!(
            engines.unload_if(|_| {
                assert!(matches!(engines.run.try_lock(), Err(std::sync::TryLockError::WouldBlock)));
                true
            }),
            Ok(true),
        );
        assert!(engines.entry(&model.engine).unwrap().engine.loaded().is_none());
    }

    #[test]
    fn idle_unload_respects_run_ownership_and_idle_policy() {
        let mut engines = Engines::bare();
        let rules = Arc::new(Mutex::new(Rules { idle: Some(Duration::ZERO), ..Rules::default() }));
        let read = rules.clone();
        engines.rules = Box::new(move || *read.lock().unwrap());
        let model = test_model(&engines);
        let request = request(&model);
        let cancel = CancelFlag::new();
        engines.run(&model, &request, &cancel, &mut Quiet).unwrap();

        {
            let _run = engines.run.lock().unwrap();
            engines.unload_idle();
            assert!(engines.status().loaded.is_some(), "a busy model must not be unloaded");
        }

        rules.lock().unwrap().idle = Some(Duration::MAX);
        let refreshed_at = Instant::now();
        engines.run(&model, &request, &cancel, &mut Quiet).unwrap();
        assert!(engines.held().as_ref().unwrap().last_used >= refreshed_at);
        engines.unload_idle();
        assert!(engines.status().loaded.is_some(), "a refreshed model is not idle");
        rules.lock().unwrap().idle = Some(Duration::ZERO);
        engines.unload_idle_at(refreshed_at - Duration::from_millis(1));
        assert!(engines.status().loaded.is_some(), "a stale empty-queue check cannot unload a refreshed model");

        *rules.lock().unwrap() = Rules { idle: Some(Duration::ZERO), pin: true, ..Rules::default() };
        engines.unload_idle();
        assert!(engines.status().loaded.is_some(), "a pinned model must stay loaded");

        *rules.lock().unwrap() = Rules { idle: None, ..Rules::default() };
        engines.unload_idle();
        assert!(engines.status().loaded.is_some(), "idle unloading can be disabled");

        rules.lock().unwrap().idle = Some(Duration::ZERO);
        engines.unload_idle();
        assert!(engines.status().loaded.is_none(), "an idle unpinned model must unload");
        assert!(engines.entry(&model.engine).unwrap().engine.loaded().is_none());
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
        let model = Model::new("nothing".into(), test_model(&engines).set);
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

    use crate::engines::testing::{heavy, FakeMachine, Heavy, HEAVY};

    const GIB: u64 = 1 << 30;

    struct OptionPlanner {
        mock: art_engine_mock::MockEngine,
        loras_planned: Mutex<Vec<usize>>,
    }

    impl Engine for OptionPlanner {
        fn describe(&self) -> EngineManifest {
            let mut manifest = self.mock.describe();
            manifest.backends[0].id = art_engine_api::BackendId::Cuda12;
            manifest.families[0].caps.lora = true;
            manifest
        }

        fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
            self.mock.probe(path)
        }

        fn plan(&self, set: &ModelSet, request: &Request, budget: &MemoryBudget) -> Result<Plan, EngineError> {
            let mut plain = request.clone();
            plain.loras.clear();
            let mut plan = self.mock.plan(set, &plain, budget)?;
            self.loras_planned.lock().unwrap().push(request.loras.len());
            let lora_bytes = if request.raw.get("detail") == Some(&json!(5)) {
                0
            } else {
                request.loras.len() as u64 * (64 << 20)
            };
            plan.vram_bytes = 4 * GIB + lora_bytes;
            plan.ram_bytes = plan.vram_bytes;
            assert!(plan.vram_bytes < budget.vram_bytes.unwrap());
            Ok(plan)
        }

        fn load(&self, _: &ModelSet, _: &MemoryBudget) -> Result<(), EngineError> {
            panic!("planning must not load the engine");
        }

        fn unload(&self) {
            panic!("planning must not unload the engine");
        }

        fn loaded(&self) -> Option<Loaded> {
            None
        }

        fn run(&self, _: &Request, _: &CancelFlag, _: &mut dyn Sink) -> Result<Output, EngineError> {
            panic!("planning must not run the engine");
        }
    }

    fn option_planner() -> (Engines, Model, Arc<OptionPlanner>) {
        let engine = Arc::new(OptionPlanner {
            mock: art_engine_mock::MockEngine::new(Duration::ZERO),
            loras_planned: Mutex::new(Vec::new()),
        });
        let set = art_engine_mock::MockEngine::set();
        let model = Model::new(art_engine_mock::ENGINE_ID.into(), set.clone());
        let mut engines = Engines::bare().with_replaced(Entry {
            id: model.engine.clone(),
            engine: engine.clone(),
            own_sets: vec![set],
        });
        engines.probe = FakeMachine::new(vec![FakeMachine::card(8 * GIB, 8 * GIB)], 64 * GIB);
        engines.rules = Box::new(|| Rules { mode: Mode::Auto, ..Rules::default() });
        (engines, model, engine)
    }

    #[test]
    fn measured_peak_preserves_placement_and_option_memory_admission_guards() {
        let (mut engines, model, engine) = option_planner();
        let mut request = request(&model);
        request.loras.push(art_engine_api::Lora { path: "option.safetensors".into(), weight: 1.0 });
        let before = engines.plan_with_options(&model, &request).unwrap();
        assert_eq!((before.plan.fit, before.memory.card_budget_bytes), (Fit::Fits, Some(6 * GIB)));
        assert_eq!(before.option_memory[0].delta.as_ref().unwrap().vram_bytes, Some(64 << 20));
        assert_eq!(*engine.loras_planned.lock().unwrap(), [1, 0]);

        let checked = engines.checked(&model, &request).unwrap();
        let keys = [Engines::key(&checked, &model, false), Engines::key(&checked, &model, true)];
        let peak = 7 * GIB;
        let sample = Sample {
            pixels: u64::from(request.width) * u64::from(request.height),
            steps: request.steps,
            step_ms: 10.0,
            decode_ms: 20,
            load_ms: 30,
            peak_bytes: Some(peak),
            phase_peaks: Some(PhasePeaks { pre_decode_peak_bytes: None, decode_peak_bytes: Some(peak) }),
            planned_bytes: Some(before.plan.vram_bytes),
            cold: true,
            warm_step_ms: None,
            at: 0,
        };
        assert!(engines.calibration.replace_calibrated(&keys, None, &[(false, sample)]));

        let advised = engines.plan_with_options(&model, &request).unwrap();
        let plain = engines.plan(&model, &request).unwrap();
        assert_eq!(advised.plan, plain.plan);
        assert_eq!((advised.plan.fit, advised.plan.vram_bytes, advised.plan.ram_bytes),
            (Fit::Fits, before.plan.vram_bytes, before.plan.ram_bytes));
        assert_eq!(advised.plan.strategy, before.plan.strategy);
        let expected = (peak as f64 * 1.05) as u64;
        assert_eq!(advised.peak_estimate_bytes, Some(expected));
        assert_eq!(plain.peak_estimate_bytes, Some(expected));
        assert_eq!(advised.peak_overrun_bytes, None);
        assert!(advised.weights_layout.is_none());
        assert!(serde_json::to_value(&before).unwrap().get("peak_estimate_bytes").is_none());
        assert_eq!(serde_json::to_value(&advised.problems).unwrap(), serde_json::to_value(&plain.problems).unwrap());
        let problem = &advised.problems[0];
        assert_eq!((problem.code, problem.blocks, problem.exits[0].kind), ("model_larger_than_card", true, "weights_to_ram"));
        assert_eq!((problem.needed_bytes, problem.budget_bytes), (expected, 6 * GIB));
        assert_eq!(serde_json::to_value(&advised.option_memory).unwrap(), json!([
            { "kind": "lora", "index": 0, "delta": null, "unavailable": "memory_estimate_unavailable" },
        ]));

        engines.rules = Box::new(|| Rules { mode: Mode::Ram, ..Rules::default() });
        let allowed = engines.plan(&model, &request).unwrap();
        assert!(allowed.problems.is_empty());
        assert_eq!(allowed.peak_estimate_bytes, Some(expected));
        assert_eq!(allowed.plan, advised.plan);
        let layout = allowed.weights_layout.unwrap();
        assert_eq!((layout.card_bytes, layout.ram_bytes), (before.plan.vram_bytes, 0));

        // The measured run itself fits. Only calibration's 5% headroom crosses
        // the budget, so still warn without inventing a different load mode.
        let near = 6 * GIB - (64 << 20);
        let near_sample = Sample {
            peak_bytes: Some(near),
            phase_peaks: Some(PhasePeaks { pre_decode_peak_bytes: None, decode_peak_bytes: Some(near) }),
            ..sample
        };
        assert!(engines.calibration.replace_calibrated(&keys, None, &[(false, near_sample)]));
        let marginal = engines.plan(&model, &request).unwrap();
        assert_eq!(marginal.plan.fit, Fit::Fits);
        assert_eq!(marginal.peak_estimate_bytes, Some((near as f64 * 1.05) as u64));
        assert_eq!(marginal.weights_layout.unwrap().ram_bytes, 0);
    }

    #[test]
    fn grid_cell_admission_does_not_replan_without_each_lora() {
        let (engines, _, engine) = option_planner();
        let root = tempfile::tempdir().unwrap();
        let library = crate::library::Library::new(root.path().join("data"));
        let assets = crate::assets::Assets::new(root.path());
        let prompts = crate::prompts::Prompts::new(root.path().join("data"));
        let folder = root.path().join("models/lora/other");
        std::fs::create_dir_all(&folder).unwrap();
        for name in ["first", "second"] {
            std::fs::write(folder.join(format!("{name}.safetensors")),
                crate::assets::tests::tiny_safetensors(json!({ "name": name }))).unwrap();
        }
        assets.scan().unwrap();
        let loras: Vec<_> = assets.scan().unwrap().assets.into_iter().map(|asset| json!({ "asset": asset.id })).collect();
        assert_eq!(loras.len(), 2);
        let recipe = |seed| serde_json::from_value(json!({
            "model": "mock", "prompt": "a kite", "width": 64, "height": 64, "seed": seed,
            "loras": loras, "raw": { "detail": 5 },
        })).unwrap();
        for seed in [1, 2] {
            let planned = crate::create::plan_cell(recipe(seed), &library, &engines, &assets, &prompts).unwrap();
            assert_eq!(planned.advised.plan.fit, Fit::Fits);
            assert!(planned.advised.option_memory.is_empty());
        }
        assert_eq!(*engine.loras_planned.lock().unwrap(), [2, 2]);
        let ordinary = crate::create::plan(recipe(1), &library, &engines, &assets, &prompts).unwrap();
        assert_eq!(ordinary.advised.option_memory.len(), 2);
        for option in &ordinary.advised.option_memory {
            assert!(option.delta.is_none());
            assert_eq!(option.unavailable, Some("memory_estimate_unavailable"));
        }
        assert_eq!(*engine.loras_planned.lock().unwrap(), [2, 2, 2, 1, 1]);
    }

    struct Bench {
        engines: Engines,
        engine: Arc<Heavy>,
        machine: Arc<FakeMachine>,
        rules: Arc<Mutex<Rules>>,
        model: Model,
    }

    /// A 24 GB card with nothing on it, 64 GB of memory and a model of `weights` bytes.
    fn bench_with(weights: u64, rules: Rules, cards: Vec<arbiter::CardNow>, tune: impl FnOnce(&mut Heavy)) -> Bench {
        let machine = FakeMachine::new(cards, 64 * GIB);
        let mut engine = Heavy::new(machine.clone(), weights);
        tune(&mut engine);
        let engine = Arc::new(engine);
        let rules = Arc::new(Mutex::new(rules));
        let entry = heavy(engine.clone());
        let model = Model::new(HEAVY.into(), entry.own_sets[0].clone());
        let read = rules.clone();
        let engines = Engines::on_machine(entry, machine.clone(), move || *read.lock().unwrap());
        Bench { engines, engine, machine, rules, model }
    }

    fn bench(weights: u64, rules: Rules) -> Bench {
        bench_with(weights, rules, vec![FakeMachine::card(24 * GIB, 24 * GIB)], |_| {})
    }

    fn megapixel(model: &Model) -> Request {
        Request::new(model.set.family.clone(), Operation::Create, "a red kite", 1024, 1024, 4, 7)
    }

    #[test]
    fn native_card_fit_does_not_require_a_memory_sample_or_override_explicit_limits() {
        let b = bench_with(12 * GIB, Rules::default(), vec![], |_| {});
        let mut manifest = b.engine.describe();
        let id = art_engine_sdcpp::ENGINE_ID;
        assert!(native_card_placement(id, &manifest, &Rules::default()));
        assert!(!native_card_placement(HEAVY, &manifest, &Rules::default()));
        assert!(!native_card_placement(id, &manifest, &Rules { limit_bytes: Some(8 * GIB), ..Rules::default() }));
        assert!(!native_card_placement(id, &manifest, &Rules { automatic_reserve: false, ..Rules::default() }));
        manifest.backends[0].id = art_engine_api::BackendId::Cpu;
        assert!(!native_card_placement(id, &manifest, &Rules::default()));
    }

    #[test]
    fn selection_rotates_only_a_different_idle_unpinned_model_under_pressure() {
        let b = bench(12 * GIB, Rules::default());
        let req = megapixel(&b.model);
        b.engines.run(&b.model, &req, &CancelFlag::new(), &mut Quiet).unwrap();
        let mut next = b.model.clone();
        next.set.id.push_str("-next");
        b.engines.plan_selection(&b.model, &req).unwrap();
        b.engines.plan_with_options(&next, &req).unwrap();
        assert!(b.engine.loaded().is_some());
        b.rules.lock().unwrap().pin = true;
        b.engines.plan_selection(&next, &req).unwrap();
        assert!(b.engine.loaded().is_some());
        b.rules.lock().unwrap().pin = false;
        {
            let _busy = b.engines.run.lock().unwrap();
            b.engines.plan_selection(&next, &req).unwrap();
            assert!(b.engine.loaded().is_some());
        }
        let estimate = b.engines.plan_selection(&next, &req).unwrap();
        assert!(b.engine.loaded().is_none());
        assert_eq!(estimate.plan.fit, Fit::Fits);
        assert_eq!(estimate.memory.card_free_bytes, Some(24 * GIB));
    }

    #[test]
    fn selection_keeps_the_warm_model_when_both_fit() {
        let b = bench(3 * GIB, Rules::default());
        let req = megapixel(&b.model);
        b.engines.run(&b.model, &req, &CancelFlag::new(), &mut Quiet).unwrap();
        let mut next = b.model.clone();
        next.set.id.push_str("-next");
        b.engines.plan_selection(&next, &req).unwrap();
        assert!(b.engine.loaded().is_some());
    }

    fn eight_gigabytes() -> Rules {
        Rules { mode: Mode::Auto, limit_bytes: Some(8 * GIB), ..Rules::default() }
    }

    #[test]
    fn a_twelve_gigabyte_model_on_an_eight_gigabyte_card_stops_with_its_exits() {
        let bench = bench(12 * GIB, eight_gigabytes());
        let request = megapixel(&bench.model);
        let advised = bench.engines.plan(&bench.model, &request).unwrap();
        assert_eq!(advised.plan.fit, Fit::WithOffload);
        assert_eq!(advised.memory.card_budget_bytes, Some(6 * GIB), "8 GB by the setting, less the reserve");
        assert_eq!(advised.memory.card_total_bytes, Some(8 * GIB));
        assert_eq!(advised.problems.len(), 1, "one problem on the button");
        let problem = &advised.problems[0];
        assert_eq!((problem.code, problem.blocks, problem.memory, problem.when), ("model_larger_than_card", true, "card", "loading"));
        assert_eq!(problem.exits.iter().map(|exit| exit.kind).collect::<Vec<_>>(), ["weights_to_ram"]);
        assert_eq!(advised.time_source, "unknown", "nothing has measured this model yet");

        let refused = bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap_err();
        assert_eq!(refused, EngineError::OutOfMemory { needed_bytes: 13 * GIB, budget_bytes: 6 * GIB }, "nothing is slowed down silently");
        assert!(bench.engine.loads.lock().unwrap().is_empty(), "and nothing was loaded");
        let explained = bench.engines.explain(&bench.model, &request, &refused, None);
        assert_eq!(explained["problems"][0]["code"], "model_larger_than_card");
        assert_eq!(explained["problems"][0]["exits"][0]["setting"], json!({ "key": "memory_mode", "value": "ram" }));
    }

    #[test]
    fn saved_disk_refuses_cold_and_warm_admission_and_calibration() {
        let bench = bench(4 * GIB, Rules::default());
        let request = megapixel(&bench.model);
        let cancel = CancelFlag::new();
        let refused = EngineError::Unsupported { family: bench.model.set.family.clone(), feature: "disk_weight_reads".into() };

        for expected_loads in [0, 1] {
            *bench.rules.lock().unwrap() = Rules { mode: Mode::Disk, ..Rules::default() };
            let before = bench.machine.clock_ms();
            assert_eq!(bench.engines.plan(&bench.model, &request).unwrap_err(), refused);
            assert_eq!(bench.engines.run(&bench.model, &request, &cancel, &mut Quiet).unwrap_err(), refused);
            assert_eq!(bench.engines.calibrate(&bench.model, &request.family, &cancel, &|_| {}).unwrap().unwrap_err(), refused);
            assert_eq!(bench.engine.loads.lock().unwrap().len(), expected_loads);
            assert_eq!(bench.machine.clock_ms(), before);

            if expected_loads == 0 {
                bench.rules.lock().unwrap().mode = Mode::Auto;
                let advised = bench.engines.plan(&bench.model, &request).unwrap();
                assert_eq!(advised.plan.fit, Fit::Fits);
                assert!(advised.problems.is_empty());
                bench.engines.run(&bench.model, &request, &cancel, &mut Quiet).unwrap();
                assert_eq!(bench.engines.status().loaded.unwrap().set, bench.model.set.id);
                assert!(bench.machine.clock_ms() > before);
            }
        }
        assert_eq!(bench.engines.status().loaded.unwrap().set, bench.model.set.id);
    }

    #[test]
    fn with_swapping_the_picture_is_made_within_the_plan_s_memory_and_time() {
        let mut bench = bench(12 * GIB, Rules { limit_bytes: Some(8 * GIB), ..Rules::default() });
        bench.model.set.id = "mock-heavy-q4".into();
        let request = megapixel(&bench.model);
        let first = bench.engines.plan(&bench.model, &request).unwrap();
        assert!(first.problems.is_empty(), "automatic fallback: {:?}", first.problems);
        assert_eq!((first.plan.fit, first.plan.vram_bytes), (Fit::WithOffload, 6 * GIB + RECORDED_OVERRUN_BYTES));
        assert_eq!(first.peak_overrun_source, Some("recorded"));
        assert_eq!(first.peak_estimate_bytes, None, "real offload has its own overrun estimate");
        let layout = first.weights_layout.unwrap();
        assert_eq!((layout.card_bytes, layout.ram_bytes, layout.disk_bytes), (6 * GIB, 7 * GIB, 0));

        let output = bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        assert_eq!(bench.engine.loads.lock().unwrap()[0].vram_bytes, Some(6 * GIB), "the engine is given the budget, not the card");
        assert_eq!(bench.engine.loads.lock().unwrap()[0].ram_bytes, 64 * GIB);
        assert_eq!(bench.engines.status().loaded.unwrap().set, "mock-heavy-q4");
        let peak = output.peak_vram_bytes.unwrap();
        assert!(calibration::peak_within(first.plan.vram_bytes, peak), "peak {peak} against plan {}", first.plan.vram_bytes);

        // the first run loaded the model: the plan of the loaded model takes the steps after its first one
        let second = bench.engines.plan(&bench.model, &request).unwrap();
        assert_eq!(second.time_source, "measured");
        let sampled = bench.engines.calibration.entries()[0].samples[0];
        assert!(sampled.cold && sampled.warm_step_ms.is_some(), "{sampled:?}");
        bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        assert_eq!(bench.engines.memory()["last_run"]["time_within"], true, "a time from runs that start as this one is checked");

        // a warm run measured: the next plan names its time, and the next run keeps it
        let third = bench.engines.plan(&bench.model, &request).unwrap();
        assert_eq!(third.time_source, "measured");
        let planned = third.plan.seconds.unwrap();
        let again = bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        let took = (again.timings.steps_ms + again.timings.decode_ms) as f32 / 1000.0;
        assert!(calibration::time_within(planned, took), "{took} s against {planned} s");
        let memory = bench.engines.memory();
        assert_eq!(memory["last_run"]["peak_within"], true);
        assert_eq!(memory["last_run"]["time_within"], true);
        assert_eq!(memory["measures"][0]["offload"], true);

        // the exit of a person who has not chosen yet names the time the swapping takes
        bench.rules.lock().unwrap().mode = Mode::Auto;
        let stopped = bench.engines.plan(&bench.model, &request).unwrap();
        assert_eq!(stopped.problems[0].exits[0].seconds, Some(planned));
    }

    #[test]
    fn a_run_with_swapping_that_peaked_over_its_plan_corrects_the_next_plan() {
        // the engine fits its weights to the budget and its context comes on top, as sd.cpp's does on the card
        let bench = bench_with(12 * GIB, Rules { mode: Mode::Ram, ..eight_gigabytes() }, vec![FakeMachine::card(24 * GIB, 24 * GIB)], |engine| engine.beside_budget = GIB / 2);
        let request = megapixel(&bench.model);
        let first = bench.engines.plan(&bench.model, &request).unwrap();
        // a model never run with its weights off the card is planned with the recorded overrun
        assert_eq!((first.plan.vram_bytes, first.peak_overrun_bytes, first.peak_overrun_source), (6 * GIB + RECORDED_OVERRUN_BYTES, Some(RECORDED_OVERRUN_BYTES), Some("recorded")));
        bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        assert_eq!(bench.engines.memory()["last_run"]["peak_within"], true, "half a gigabyte over six is within 10 %");

        // the measured overrun replaces the recorded one, it is not added to it
        let second = bench.engines.plan(&bench.model, &request).unwrap();
        let over = second.peak_overrun_bytes.expect("the measured overrun");
        assert_eq!(second.peak_overrun_source, Some("measured"));
        assert!(over >= GIB / 2 && second.plan.vram_bytes == 6 * GIB + over, "{over} {}", second.plan.vram_bytes);
        let peak = bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap().peak_vram_bytes.unwrap();
        assert!(peak <= second.plan.vram_bytes, "the plan names the peak: {peak} against {}", second.plan.vram_bytes);
        let third = bench.engines.plan(&bench.model, &request).unwrap();
        assert_eq!(third.plan.vram_bytes, second.plan.vram_bytes, "the overrun is kept against the engine's plan, not added twice");

        let calibrated = bench.engines.calibrate(&bench.model, &bench.model.set.family, &CancelFlag::new(), &|_| {}).unwrap().unwrap();
        assert!(!calibrated.applied, "the mock only reports decode completion");
        let after_calibration = bench.engines.plan(&bench.model, &request).unwrap();
        assert_eq!((after_calibration.peak_overrun_bytes, after_calibration.peak_overrun_source), (Some(over), Some("measured")));
    }

    #[test]
    fn a_model_held_on_the_processor_frees_nothing_of_the_card() {
        let bench = bench_with(4 * GIB, Rules::default(), vec![FakeMachine::card(24 * GIB, 20 * GIB)], |_| {});
        let processor = test_model(&bench.engines);
        bench.engines.run(&processor, &request(&processor), &CancelFlag::new(), &mut Quiet).unwrap();
        let advised = bench.engines.plan(&bench.model, &megapixel(&bench.model)).unwrap();
        assert_eq!(advised.memory.card_budget_bytes, Some(20 * GIB - (512 << 20)), "what other programs hold is not the program's to free");
    }

    #[test]
    fn a_card_no_driver_measures_is_budgeted_by_its_own_memory_and_claims_no_peak() {
        let unmeasured = arbiter::CardNow { live: false, ..FakeMachine::card(24 * GIB, 24 * GIB) };
        let bench = bench_with(12 * GIB, Rules::default(), vec![unmeasured], |engine| engine.own_peak = false);
        let request = megapixel(&bench.model);
        let advised = bench.engines.plan(&bench.model, &request).unwrap();
        assert_eq!((advised.plan.fit, advised.memory.card_budget_bytes), (Fit::Fits, Some(22 * GIB)), "the card's own memory less the reserve");
        assert!(!advised.memory.card_shared && !advised.memory.card_live);
        let output = bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        assert_eq!(output.peak_vram_bytes, None, "nothing measured a peak");
        let memory = bench.engines.memory();
        assert_eq!(memory["last_run"]["peak_within"], Value::Null);
        assert_eq!(memory["last_run"]["symptom"], Value::Null, "no NVIDIA driver to blame");
        assert_eq!(memory["cards"][0]["live"], false);

        let measured = bench_with(12 * GIB, Rules::default(), vec![FakeMachine::card(24 * GIB, 24 * GIB)], |engine| engine.own_peak = false);
        let output = measured.engines.run(&measured.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        assert!(output.peak_vram_bytes.is_some_and(|peak| peak >= 12 * GIB), "the driver's card is sampled: {:?}", output.peak_vram_bytes);
    }

    #[test]
    fn without_the_limit_the_same_model_fits_and_nothing_is_asked() {
        let bench = bench(12 * GIB, Rules::default());
        let request = megapixel(&bench.model);
        let advised = bench.engines.plan(&bench.model, &request).unwrap();
        assert_eq!((advised.plan.fit, advised.problems.len()), (Fit::Fits, 0));
        let output = bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        assert_eq!(output.peak_vram_bytes, Some(13 * GIB));
        assert_eq!(bench.engines.status().loaded.unwrap().vram_bytes, Some(12 * GIB));
    }

    #[test]
    fn the_limit_never_changes_the_card_the_installed_quantization_is_chosen_by() {
        let bench = bench(12 * GIB, eight_gigabytes());
        assert_eq!(bench.engines.card_for_fit(), 8 * GIB, "what may be downloaded is judged under the limit");
        assert_eq!(bench.engines.card_for_choice(), 24 * GIB, "the quantization on disk is not lowered by the limit");
        *bench.rules.lock().unwrap() = Rules::default();
        assert_eq!(bench.engines.card_for_choice(), bench.engines.card_for_fit());
    }

    #[test]
    fn a_helper_leaves_the_card_only_when_the_model_needs_its_room_and_the_load_waits_for_the_memory() {
        let cards = vec![FakeMachine::card(12 * GIB, 9 * GIB)];
        let small = bench_with(6 * GIB, Rules::default(), cards.clone(), |_| {});
        let left = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let helper = |bench: &Bench, left: Arc<std::sync::atomic::AtomicBool>| {
            let (held, machine) = (left.clone(), bench.machine.clone());
            bench.engines.register_helper(Helper {
                name: "prompt helper".into(),
                vram: Box::new(move || if held.load(std::sync::atomic::Ordering::SeqCst) { 0 } else { 3 * GIB }),
                unload: Box::new(move || {
                    left.store(true, std::sync::atomic::Ordering::SeqCst);
                    machine.give(3 * GIB);
                }),
            });
        };
        helper(&small, left.clone());
        small.engines.run(&small.model, &megapixel(&small.model), &CancelFlag::new(), &mut Quiet).unwrap();
        assert!(!left.load(std::sync::atomic::Ordering::SeqCst), "7 GB fit beside the helper: it stays");

        let large = bench_with(8 * GIB, Rules::default(), cards, |_| {});
        let left = Arc::new(std::sync::atomic::AtomicBool::new(false));
        helper(&large, left.clone());
        // the driver answers the old numbers three more times after the unload
        large.machine.lag.store(3, std::sync::atomic::Ordering::SeqCst);
        let request = megapixel(&large.model);
        assert_eq!(large.engines.plan(&large.model, &request).unwrap().plan.fit, Fit::Fits, "the helper's memory counts as the program's own");
        large.engines.run(&large.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        assert!(left.load(std::sync::atomic::Ordering::SeqCst), "9 GB do not fit beside it");
        assert_eq!(large.machine.lag.load(std::sync::atomic::Ordering::SeqCst), 0, "the load waited until the memory was back");
        assert_eq!(large.engine.loads.lock().unwrap()[0].vram_bytes, Some(10 * GIB), "the budget of the whole card, counted after the memory came back");
    }

    #[test]
    fn an_idle_model_leaves_by_the_setting_and_a_pinned_one_stays() {
        let bench = bench(4 * GIB, Rules { idle: Some(Duration::ZERO), pin: true, ..Rules::default() });
        bench.engines.run(&bench.model, &megapixel(&bench.model), &CancelFlag::new(), &mut Quiet).unwrap();
        bench.engines.unload_idle();
        let loaded = bench.engines.status().loaded.expect("a pinned model is not unloaded for being idle");
        assert_eq!((loaded.pinned, loaded.unloads_in_seconds), (true, None));
        *bench.rules.lock().unwrap() = Rules { idle: None, ..Rules::default() };
        bench.engines.unload_idle();
        assert!(bench.engines.status().loaded.is_some(), "the idle unload is switched off");
        *bench.rules.lock().unwrap() = Rules { idle: Some(Duration::from_secs(3600)), ..Rules::default() };
        bench.engines.unload_idle();
        let waiting = bench.engines.status().loaded.unwrap();
        assert!(waiting.unloads_in_seconds.is_some_and(|seconds| seconds > 3590), "{:?}", waiting.unloads_in_seconds);
        *bench.rules.lock().unwrap() = Rules { idle: Some(Duration::ZERO), ..Rules::default() };
        bench.engines.unload_idle();
        assert!(bench.engines.status().loaded.is_none());
        assert_eq!(bench.machine.machine.lock().unwrap().cards[0].free, 24 * GIB, "the card is free for other programs");
    }

    #[test]
    fn a_run_that_runs_out_while_decoding_offers_tiles_and_a_smaller_size() {
        let bench = bench_with(4 * GIB, Rules::default(), vec![FakeMachine::card(24 * GIB, 24 * GIB)], |engine| engine.tiles = true);
        let request = megapixel(&bench.model);
        bench.engine.fail_decode.store(true, std::sync::atomic::Ordering::SeqCst);
        let error = bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap_err();
        assert_eq!(error.code(), "out_of_memory");
        let explained = bench.engines.explain(&bench.model, &request, &error, Some(Stage::Decoding));
        let problem = &explained["problems"][0];
        assert_eq!((problem["code"].as_str(), problem["when"].as_str(), problem["memory"].as_str()), (Some("out_of_memory"), Some("decoding"), Some("card")));
        let exits: Vec<&str> = problem["exits"].as_array().unwrap().iter().filter_map(|exit| exit["kind"].as_str()).collect();
        assert_eq!(exits, ["tiled_decode", "smaller_size"]);
        assert_eq!(explained["symptoms"][0]["code"], "decode_in_tiles");
        let mut tiled = request.clone();
        tiled.raw.insert("tiled_decode".into(), json!(true));
        bench.engines.run(&bench.model, &tiled, &CancelFlag::new(), &mut Quiet).expect("the exit's setting is one the family takes");
    }

    #[test]
    fn a_picture_too_large_for_the_card_names_the_size_that_fits() {
        // the work of 2048x2048 is 2.5 GiB at 512 bytes a pixel; a 4 GB card leaves 2 for the model
        let bench = bench(GIB, Rules { limit_bytes: Some(4 * GIB), mode: Mode::Ram, ..Rules::default() });
        let mut request = megapixel(&bench.model);
        (request.width, request.height) = (2048, 2048);
        let advised = bench.engines.plan(&bench.model, &request).unwrap();
        assert_eq!(advised.plan.fit, Fit::DoesNotFit);
        let problem = &advised.problems[0];
        assert_eq!((problem.code, problem.when), ("work_memory", "drawing"));
        let size = problem.exits.iter().find_map(|exit| exit.size).expect("a smaller size that fits");
        assert_eq!((size.width, size.height), (1536, 1536));
        (request.width, request.height) = (size.width, size.height);
        assert!(bench.engines.plan(&bench.model, &request).unwrap().problems.is_empty(), "the offered size really fits");
    }

    #[test]
    fn with_two_cards_the_plan_and_the_load_take_the_card_the_engine_computes_on() {
        // the driver lists card 0 with 12 GB free and card 1 with 24 GB; the settings gave the engine card 1
        let small = arbiter::CardNow { index: 0, name: "first".into(), total: 12 * GIB, free: 12 * GIB, shared: false, live: true };
        let large = arbiter::CardNow { index: 1, ..FakeMachine::card(24 * GIB, 24 * GIB) };
        let mut bench = bench_with(4 * GIB, Rules::default(), vec![small, large], |_| {});
        let request = megapixel(&bench.model);
        assert_eq!(bench.engines.plan(&bench.model, &request).unwrap().memory.card_budget_bytes, Some(10 * GIB), "without a choice the engine computes on the driver's first card");
        bench.engines.probe = Arc::new(arbiter::DrawingFirst { inner: bench.machine.clone(), card: arbiter::drawing_card_of(Some("1")) });
        let advised = bench.engines.plan(&bench.model, &request).unwrap();
        assert_eq!((advised.memory.card_budget_bytes, advised.memory.card_total_bytes), (Some(22 * GIB), Some(24 * GIB)));
        assert_eq!(bench.engines.memory()["cards"][0]["index"], 1, "the card the engine computes on comes first");
        bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        assert_eq!(bench.engine.loads.lock().unwrap()[0].vram_bytes, Some(22 * GIB), "the load is given the budget of that card");
        assert_eq!(arbiter::drawing_card_of(Some("0,1")), None, "several visible cards: the first of them");
    }

    #[test]
    fn measures_of_another_driver_are_marked_as_possibly_out_of_date() {
        let mut bench = bench(4 * GIB, Rules::default());
        let request = megapixel(&bench.model);
        // a cold run and a warm one: the plan of the loaded model has a run that started as it will
        bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        assert!(!bench.engines.plan(&bench.model, &request).unwrap().time_stale);
        bench.engines.driver = Box::new(|| Some("a newer driver".to_string()));
        let advised = bench.engines.plan(&bench.model, &request).unwrap();
        assert_eq!((advised.time_source, advised.time_stale), ("measured", true));
        assert_eq!(bench.engines.memory()["measures"][0]["stale"], true);
    }

    #[test]
    fn a_calibration_runs_three_sizes_and_marks_the_measures() {
        let bench = bench(4 * GIB, Rules::default());
        let heard = Mutex::new(Vec::new());
        let calibrated = bench.engines.calibrate(&bench.model, &bench.model.set.family, &CancelFlag::new(), &|at| heard.lock().unwrap().push(at)).unwrap().unwrap();
        assert_eq!(calibrated.runs.iter().map(|run| run.pixels).collect::<Vec<_>>(), [512 * 512, 768 * 768, 1024 * 1024]);
        let heard = heard.into_inner().unwrap();
        for run in 0..3 {
            let of_run: Vec<&Measuring> = heard.iter().filter(|at| at.run == run).collect();
            assert!(of_run.iter().all(|at| at.runs == 3 && at.width == [512, 768, 1024][run]), "{of_run:?}");
            assert!(matches!(of_run[0].doing, Doing::Waiting), "each run first says it waits for the card: {of_run:?}");
            let sampled = of_run.iter().filter(|at| matches!(at.doing, Doing::Engine(progress) if progress.stage == Stage::Sampling && progress.step >= 1)).count();
            assert!(sampled >= 1, "each step the engine reports is passed on: {of_run:?}");
        }
        assert!(heard.iter().any(|at| matches!(at.doing, Doing::Starting)), "the load of the model is told");
        assert!(calibrated.runs.iter().all(|run| run.peak_bytes.is_some()));
        let memory = bench.engines.memory();
        assert_eq!((memory["measures"][0]["calibrated"].as_bool(), memory["measures"][0]["runs"].as_u64()), (Some(true), Some(3)));
        let mut between = megapixel(&bench.model);
        (between.width, between.height) = (896, 896);
        let advised = bench.engines.plan(&bench.model, &between).unwrap();
        assert_eq!(advised.time_source, "measured", "a size between the calibrated ones is planned from them");
        let peak = bench.engines.run(&bench.model, &between, &CancelFlag::new(), &mut Quiet).unwrap().peak_vram_bytes.unwrap();
        assert!(calibration::peak_within(advised.plan.vram_bytes, peak), "peak {peak} against plan {}", advised.plan.vram_bytes);
    }

    #[test]
    fn a_model_calibrated_before_it_was_loaded_plans_its_next_first_picture_with_a_time() {
        let bench = bench(4 * GIB, Rules::default());
        bench.engines.calibrate(&bench.model, &bench.model.set.family, &CancelFlag::new(), &|_| {}).unwrap().unwrap();
        let samples = bench.engines.calibration.entries()[0].samples.clone();
        assert_eq!(samples.iter().map(|sample| sample.cold).collect::<Vec<_>>(), [true, false, false], "the first size loaded the model");
        assert!(bench.engines.unload().unwrap(), "the idle model leaves");
        let advised = bench.engines.plan(&bench.model, &megapixel(&bench.model)).unwrap();
        assert!(advised.plan.seconds.is_some(), "the cold 512² run alone cannot answer 1024²: every run does");
        assert_eq!(advised.time_source, "measured_other_start");
    }

    struct PhaseEngine {
        heavy: Heavy,
        machine: Arc<FakeMachine>,
        loading: std::sync::atomic::AtomicBool,
        report_decode: std::sync::atomic::AtomicBool,
        decode_ms: std::sync::atomic::AtomicU64,
    }

    impl Engine for PhaseEngine {
        fn describe(&self) -> EngineManifest {
            self.heavy.describe()
        }

        fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
            self.heavy.probe(path)
        }

        fn plan(&self, set: &ModelSet, request: &Request, budget: &MemoryBudget) -> Result<Plan, EngineError> {
            self.heavy.plan(set, request, budget)
        }

        fn load(&self, set: &ModelSet, budget: &MemoryBudget) -> Result<(), EngineError> {
            self.heavy.load(set, budget)?;
            self.machine.take(10 * GIB);
            self.loading.store(true, std::sync::atomic::Ordering::Relaxed);
            Ok(())
        }

        fn unload(&self) {
            if self.loading.swap(false, std::sync::atomic::Ordering::Relaxed) {
                self.machine.give(10 * GIB);
            }
            self.heavy.unload();
        }

        fn loaded(&self) -> Option<Loaded> {
            self.heavy.loaded()
        }

        fn run(&self, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
            if self.loading.swap(false, std::sync::atomic::Ordering::Relaxed) {
                self.machine.give(10 * GIB);
            }
            let mut sink = PhaseSink {
                sink,
                machine: &self.machine,
                decode_bytes: self.report_decode.load(std::sync::atomic::Ordering::Relaxed).then(|| request.width as u64 * (GIB / 256)),
            };
            let mut output = self.heavy.run(request, cancel, &mut sink)?;
            output.timings.decode_ms = self.decode_ms.load(std::sync::atomic::Ordering::Relaxed);
            Ok(output)
        }
    }

    #[test]
    fn slow_run_emits_measured_shared_pressure_only_for_a_fresh_matched_rise() {
        use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

        struct FillCard<'a> {
            machine: &'a FakeMachine,
            running: Arc<AtomicBool>,
        }

        impl Sink for FillCard<'_> {
            fn progress(&mut self, progress: Progress) {
                if progress.stage == Stage::Sampling && !self.running.swap(true, Ordering::SeqCst) {
                    self.machine.take(20 * GIB - (128 << 20));
                }
            }

            fn preview(&mut self, _: &art_engine_api::Pixels) {}
        }

        let possible = Some("sysmem_fallback");
        let confirmed = Some("sysmem_fallback_confirmed");
        let pid = std::process::id();
        let cases = [
            ("no provider", 25, 0, pid, 0, Duration::ZERO, possible),
            ("no baseline", 25, 0, pid, 320, Duration::ZERO, possible),
            ("no run sample", 25, 0, pid, 0, Duration::ZERO, possible),
            ("rise", 25, 0, pid, 320, Duration::ZERO, confirmed),
            ("other adapter", 25, 1, pid, 320, Duration::ZERO, possible),
            ("other process", 25, 0, 0, 320, Duration::ZERO, possible),
            ("flat", 25, 0, pid, 0, Duration::ZERO, possible),
            ("stale", 25, 0, pid, 320, Duration::from_secs(5), possible),
            ("denied", 25, 0, pid, 320, Duration::ZERO, possible),
            ("no slowdown", 10, 0, pid, 320, Duration::ZERO, None),
        ];
        for (case, seconds, adapter, reading_pid, shared_mib, age, expected) in cases {
            let machine = FakeMachine::new(vec![FakeMachine::card(24 * GIB, 24 * GIB)], 64 * GIB);
            let engine = Arc::new(PhaseEngine {
                heavy: Heavy::new(machine.clone(), 4 * GIB),
                machine: machine.clone(),
                loading: AtomicBool::new(false),
                report_decode: AtomicBool::new(false),
                decode_ms: AtomicU64::new(6000),
            });
            let mut set = art_engine_mock::MockEngine::set();
            set.id = HEAVY.into();
            let entry = Entry { id: HEAVY.into(), engine: engine.clone(), own_sets: vec![set.clone()] };
            let mut engines = Engines::on_machine(entry, machine.clone(), Rules::default);
            let model = Model::new(HEAVY.into(), set);
            let request = megapixel(&model);
            let cancel = CancelFlag::new();
            engines.run_phased_with_build(&model, &request, &cancel, &mut Quiet, &|| {}).unwrap();
            engine.decode_ms.store((seconds - 4) * 1000, Ordering::Relaxed);

            let running = Arc::new(AtomicBool::new(false));
            if case != "no provider" {
                let running = running.clone();
                engines.shared_sampler = Some(Arc::new(move || {
                    if !running.load(Ordering::SeqCst) {
                        return Ok((case != "no baseline").then(|| SharedSample { adapter: 0, pid, captured_at: Instant::now(), bytes: 0 }));
                    }
                    if case == "denied" {
                        return Err(std::io::ErrorKind::PermissionDenied.into());
                    }
                    if case == "no run sample" {
                        return Ok(None);
                    }
                    Ok(Some(SharedSample { adapter, pid: reading_pid, captured_at: Instant::now() - age, bytes: shared_mib << 20 }))
                }));
            }
            let mut sink = FillCard { machine: &machine, running };
            engines.run_phased_with_build(&model, &request, &cancel, &mut sink, &|| {}).unwrap();
            let memory = engines.memory();
            let run = &memory["last_run"];
            assert_eq!(run["planned_seconds"], 10.0, "{case}: {run}");
            assert_eq!(run["seconds"], seconds as f64, "{case}: {run}");
            assert_eq!(run["symptom"]["code"].as_str(), expected, "{case}: {run}");
        }
    }

    struct PhaseSink<'a> {
        sink: &'a mut dyn Sink,
        machine: &'a FakeMachine,
        decode_bytes: Option<u64>,
    }

    impl Sink for PhaseSink<'_> {
        fn progress(&mut self, progress: Progress) {
            if let Some(bytes) = self.decode_bytes.filter(|_| progress.stage == Stage::Decoding) {
                self.sink.progress(Progress { fraction: 0.94, ..progress });
                self.machine.take(bytes);
                self.sink.progress(Progress { fraction: 0.97, ..progress });
                self.machine.give(bytes);
            }
            self.sink.progress(progress);
        }

        fn preview(&mut self, image: &Pixels) {
            self.sink.preview(image);
        }
        fn preview_owned(&mut self, image: art_engine_api::Pixels) {
            self.sink.preview_owned(image);
        }
    }

    #[test]
    fn a_poll_during_the_decode_entry_callback_does_not_measure_decode() {
        struct PollOnEntry<'a>(&'a PeakWatch);

        impl Sink for PollOnEntry<'_> {
            fn progress(&mut self, progress: Progress) {
                if progress.stage == Stage::Decoding && progress.fraction < 1.0 {
                    assert!(matches!(self.0.readings.lock().unwrap().phase, Some(PeakPhase::BeforeDecode)));
                    self.0.sample_now();
                }
            }

            fn preview(&mut self, _image: &Pixels) {}
        }

        let machine = FakeMachine::new(vec![FakeMachine::card(24 * GIB, 20 * GIB)], 64 * GIB);
        let watch = PeakWatch {
            stop: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            readings: Arc::new(Mutex::new(PeakReadings { phase: Some(PeakPhase::BeforeDecode), ..PeakReadings::default() })),
            probe: machine.clone(),
            thread: None,
        };
        let entered = Progress { stage: Stage::Decoding, step: 4, steps: 4, fraction: 0.94 };
        let mut sink = PollOnEntry(&watch);
        let mut clock = StepClock::new(&mut sink, machine.as_ref(), Some(&watch));
        clock.progress(entered);
        clock.progress(Progress { fraction: 1.0, ..entered });
        let (_, phases) = watch.finish(0);
        assert_eq!(phases.pre_decode_peak_bytes, Some(4 * GIB));
        assert_eq!(phases.decode_peak_bytes, None);
    }

    #[test]
    fn ordinary_creations_still_raise_resident_plans_after_timing_only_calibration() {
        let bench = bench_with(4 * GIB, Rules::default(), vec![FakeMachine::card(24 * GIB, 24 * GIB)], |engine| engine.beside_budget = 2 * GIB);
        let request = megapixel(&bench.model);
        let calibration = bench.engines.calibrate(&bench.model, &bench.model.set.family, &CancelFlag::new(), &|_| {}).unwrap().unwrap();
        assert!(!calibration.applied);
        assert_eq!(bench.engines.plan(&bench.model, &request).unwrap().plan.vram_bytes, 5 * GIB);
        let output = bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        let peak = output.peak_vram_bytes.unwrap();
        assert_eq!(peak, 7 * GIB);
        assert_eq!(bench.engines.plan(&bench.model, &request).unwrap().plan.vram_bytes, (peak as f64 * 1.05) as u64);
    }

    #[test]
    fn calibration_persists_decode_peaks_without_using_the_loading_peak_for_the_reserve() {
        use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("calibration.json");
        let machine = FakeMachine::new(vec![FakeMachine::card(24 * GIB, 24 * GIB)], 64 * GIB);
        let mut heavy = Heavy::new(machine.clone(), 4 * GIB);
        heavy.own_peak = false;
        let engine = Arc::new(PhaseEngine {
            heavy, machine: machine.clone(), loading: AtomicBool::new(false), report_decode: AtomicBool::new(true), decode_ms: AtomicU64::new(0),
        });
        let mut set = art_engine_mock::MockEngine::set();
        set.id = HEAVY.into();
        let entry = Entry { id: HEAVY.into(), engine: engine.clone(), own_sets: vec![set.clone()] };
        let mut engines = Engines::on_machine(entry, machine, Rules::default);
        engines.calibration = Calibration::open(&file);
        let model = Model::new(HEAVY.into(), set);
        let family = &model.set.family;
        let full = engines.calibrate(&model, family, &CancelFlag::new(), &|_| {}).unwrap().unwrap();
        assert!(full.applied);
        assert_eq!(full.runs[0].peak_bytes, Some(14 * GIB));
        assert_eq!(full.runs[0].phase_peaks.unwrap().pre_decode_peak_bytes, Some(14 * GIB));
        let saved = Calibration::open(&file).entries();
        assert_eq!(saved[0].samples, full.runs);
        for (sample, (side, decode)) in saved[0].samples.iter().zip([(512, 6 * GIB), (768, 7 * GIB), (1024, 8 * GIB)]) {
            assert_eq!(sample.pixels, side as u64 * side as u64);
            assert_eq!(sample.phase_peaks.unwrap().decode_peak_bytes, Some(decode));
            let request = Request::new(family, Operation::Create, "a red kite", side, side, 4, 7);
            let advised = engines.plan(&model, &request).unwrap();
            assert_eq!(advised.plan.vram_bytes, (decode as f64 * 1.05) as u64);
            assert_eq!(advised.plan.seconds, Some(4.0));
        }

        let cancel = CancelFlag::new();
        let cancelled = engines.calibrate(&model, family, &cancel, &|at| {
            if at.run == 2 && matches!(at.doing, Doing::Engine(progress) if progress.stage == Stage::Decoding) {
                cancel.request(art_engine_api::CancelKind::Abandon);
            }
        });
        assert_eq!(cancelled.unwrap().unwrap_err(), EngineError::Cancelled);
        assert_eq!(Calibration::open(&file).entries(), saved);

        engine.report_decode.store(false, Ordering::Relaxed);
        engine.machine.machine.lock().unwrap().cards[0].live = false;
        engines.driver = Box::new(|| Some("a newer driver".into()));
        engine.decode_ms.store(2000, Ordering::Relaxed);
        let incomplete = engines.calibrate(&model, family, &CancelFlag::new(), &|_| {}).unwrap().unwrap();
        assert!(!incomplete.applied);
        assert!(incomplete.runs.iter().all(|sample| sample.phase_peaks.unwrap().decode_peak_bytes.is_none()));
        let refreshed = Calibration::open(&file).entries();
        assert_eq!(refreshed[0].samples, incomplete.runs);
        assert!(refreshed[0].stale(Some("a newer driver")), "the retained decode peaks are from the old driver");
        assert_eq!(engines.memory()["measures"][0]["stale"], true);
        let advised = engines.plan(&model, &megapixel(&model)).unwrap();
        assert!(!advised.time_stale, "the new driver measured the timing");
        assert_eq!(advised.plan.seconds, Some(6.0));
        assert_eq!(advised.plan.vram_bytes, (8.0 * GIB as f64 * 1.05) as u64);
    }

    /// Regression check 3 on the card: the real engine (`ART_SDCPP_RUNTIME`: the CUDA 12 build's folder, then
    /// `;`-separated folders of its runtime) with Krea 2 Turbo from `ART_SDCPP_MODELS`, the card counted as one of
    /// 8 GB by the setting. Under `auto` the launch stops with its ways out; with swapping chosen the picture is
    /// made, its peak within the plan and 10 %, and the next picture within 25 % of the time the first measured.
    /// Heavy: run by hand under the lock of the card.
    #[test]
    #[ignore]
    fn on_the_real_card_an_eight_gigabyte_limit_stops_krea_and_swapping_makes_the_picture() {
        let mut folders = std::env::var("ART_SDCPP_RUNTIME").expect("ART_SDCPP_RUNTIME").split(';').map(PathBuf::from).collect::<Vec<_>>();
        let dir = folders.remove(0);
        let models = PathBuf::from(std::env::var("ART_SDCPP_MODELS").expect("ART_SDCPP_MODELS"));
        let engine = art_engine_sdcpp::SdcppEngine::new(vec![art_engine_sdcpp::Runtime { backend: art_engine_api::BackendId::Cuda12, dir, beside: folders }]);
        let part = |role, name: &str| art_engine_api::ModelPart { role, slot: String::new(), path: models.join(name) };
        let set = ModelSet {
            id: "krea2-turbo".into(),
            family: "krea2-turbo".into(),
            parts: vec![
                part(art_engine_api::Role::Diffusion, "krea2-turbo-Q4_K_M.gguf"),
                part(art_engine_api::Role::TextEncoder, "qwen3-vl-4b-abliterated-Q4_K_M.gguf"),
                part(art_engine_api::Role::Vae, "wan_2.1_vae.safetensors"),
            ],
        };
        let mut engines = Engines::bare();
        engines.entries = vec![Entry { id: art_engine_sdcpp::ENGINE_ID.into(), engine: Arc::new(engine), own_sets: Vec::new() }];
        let rules = Arc::new(Mutex::new(eight_gigabytes()));
        let read = rules.clone();
        engines.rules = Box::new(move || *read.lock().unwrap());
        let model = Model::new(art_engine_sdcpp::ENGINE_ID.into(), set);
        let request = Request::new("krea2-turbo", Operation::Create, "a red fox in the snow, morning light", 768, 768, 8, 7);

        let stopped = engines.plan(&model, &request).unwrap();
        println!("auto: fit {:?}, plan {} MiB, budget {:?} MiB, problems {}", stopped.plan.fit, stopped.plan.vram_bytes >> 20, stopped.memory.card_budget_bytes.map(|bytes| bytes >> 20), json!(stopped.problems));
        assert_eq!(stopped.memory.card_total_bytes, Some(8 * GIB));
        assert_eq!(stopped.problems.len(), 1, "Create · 1 problem");
        let kinds: Vec<&str> = stopped.problems[0].exits.iter().map(|exit| exit.kind).collect();
        assert!(kinds.starts_with(&["weights_to_ram"]), "{kinds:?}");
        assert!(!kinds.contains(&"weights_from_disk"), "{kinds:?}");
        let refused = engines.run(&model, &request, &CancelFlag::new(), &mut Quiet).unwrap_err();
        assert_eq!(refused.code(), "out_of_memory");

        rules.lock().unwrap().mode = Mode::Ram;
        let planned = engines.plan(&model, &request).unwrap();
        assert!(planned.problems.is_empty(), "{:?}", planned.problems);
        let mut failed = Vec::new();
        let first = engines.run(&model, &request, &CancelFlag::new(), &mut Quiet).expect("with swapping the picture is made");
        let others = engines.held().as_ref().and_then(|held| held.others).expect("the model was loaded on the card");
        let peak = first.peak_vram_bytes.expect("the peak of the card is measured");
        println!(
            "first: others {} MiB, plan {} MiB (overrun {:?} MiB, {:?}), peak {} MiB, timings {:?}, strategy {}",
            others >> 20,
            planned.plan.vram_bytes >> 20,
            planned.peak_overrun_bytes.map(|bytes| bytes >> 20),
            planned.peak_overrun_source,
            peak >> 20,
            first.timings,
            planned.plan.strategy
        );
        assert_eq!((first.image.width, first.image.height), (768, 768));
        if !calibration::peak_within(planned.plan.vram_bytes, peak) {
            failed.push(format!("first peak {} MiB against the plan's {} MiB", peak >> 20, planned.plan.vram_bytes >> 20));
        }

        let timed = engines.plan(&model, &request).unwrap();
        assert_eq!(timed.time_source, "measured", "the steps after the first of the cold run give the warm time");
        let second = engines.run(&model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        let took = (second.timings.steps_ms + second.timings.decode_ms) as f32 / 1000.0;
        let second_peak = second.peak_vram_bytes.unwrap_or(0);
        println!(
            "second: plan {} MiB (overrun {:?} MiB), peak {} MiB, planned {:?} s, took {took:.1} s, last run {}",
            timed.plan.vram_bytes >> 20,
            timed.peak_overrun_bytes.map(|bytes| bytes >> 20),
            second_peak >> 20,
            timed.plan.seconds,
            engines.memory()["last_run"]
        );
        if !calibration::peak_within(timed.plan.vram_bytes, second_peak) {
            failed.push(format!("second peak {} MiB against the plan's {} MiB", second_peak >> 20, timed.plan.vram_bytes >> 20));
        }
        if !timed.plan.seconds.is_some_and(|planned| calibration::time_within(planned, took)) {
            failed.push(format!("second: {took} s against {:?} s", timed.plan.seconds));
        }
        let warm = engines.plan(&model, &request).unwrap();
        assert_eq!(warm.time_source, "measured");
        let third = engines.run(&model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        let took_warm = (third.timings.steps_ms + third.timings.decode_ms) as f32 / 1000.0;
        println!("third: plan {} MiB, peak {:?} MiB, planned {:?} s, took {took_warm:.1} s (second took {took:.1} s)", warm.plan.vram_bytes >> 20, third.peak_vram_bytes.map(|bytes| bytes >> 20), warm.plan.seconds);
        if !warm.plan.seconds.is_some_and(|planned| calibration::time_within(planned, took_warm)) {
            failed.push(format!("{took_warm} s against {:?} s", warm.plan.seconds));
        }
        if !third.peak_vram_bytes.is_some_and(|peak| calibration::peak_within(warm.plan.vram_bytes, peak)) {
            failed.push(format!("third peak {:?} against the plan's {}", third.peak_vram_bytes, warm.plan.vram_bytes));
        }
        engines.unload().unwrap();
        assert!(failed.is_empty(), "{failed:?}");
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
        let entry = &engines.entry(&model.engine).unwrap();
        let plain = request(&model);
        assert!(!Engines::tuned(entry, &plain));
        let mut odd = plain.clone();
        odd.raw.insert("no_such_setting".into(), serde_json::json!(1));
        assert!(Engines::tuned(entry, &odd), "a key the family does not list is not its default");
        let mut with_lora = plain.clone();
        with_lora.loras.push(art_engine_api::Lora { path: "style.safetensors".into(), weight: 1.0 });
        assert!(Engines::tuned(entry, &with_lora), "a LoRA slows every step");
        let manifest = entry.engine.describe();
        let timed = crate::runs::Run {
            engine: manifest.id.clone(), build_id: Some(manifest.version.clone()), family: plain.family.clone(),
            backend: engines.backend_named(&model.engine), width: 64, height: 64, steps_ms: Some(400),
            decode_ms: Some(100), steps: 2, ..Default::default()
        };
        engines.runs().record(timed).unwrap();
        assert!(engines.journal_seconds(entry, &manifest, &plain).is_some(), "a plain request is timed from the runs");
        assert_eq!(engines.journal_seconds(entry, &manifest, &odd), None, "a tuned one is not");
        assert_eq!(engines.journal_seconds(entry, &manifest, &with_lora), None, "a LoRA request is not");
    }

    #[test]
    fn a_plan_the_engine_and_the_measures_do_not_time_takes_the_journal_s_time_unchecked() {
        let bench = bench(4 * GIB, Rules::default());
        let request = megapixel(&bench.model);
        assert_eq!(bench.engines.plan(&bench.model, &request).unwrap().time_source, "unknown");
        let backend = bench.engines.backend_named(HEAVY);
        let manifest = bench.engines.entry(HEAVY).unwrap().engine.describe();
        let made = crate::runs::Run {
            engine: manifest.id, build_id: Some(manifest.version), family: request.family.clone(),
            backend, width: 1024, height: 1024, steps: 4, steps_ms: Some(4000), decode_ms: Some(500),
            ..Default::default()
        };
        bench.engines.runs().record(made).unwrap();
        let advised = bench.engines.plan(&bench.model, &request).unwrap();
        assert_eq!(advised.time_source, "journal");
        assert!(advised.plan.seconds.is_some_and(|seconds| seconds > 0.0), "{:?}", advised.plan.seconds);
        bench.engines.run(&bench.model, &request, &CancelFlag::new(), &mut Quiet).unwrap();
        assert_eq!(bench.engines.memory()["last_run"]["time_within"], Value::Null, "a journal's time is not held against the run");
        assert_eq!(bench.engines.plan(&bench.model, &request).unwrap().time_source, "measured", "the run's own measure answers before the journal");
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
        let before = engines.plan(&model, &request).expect("plan").plan;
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
                    steps_ms: Some(output.timings.steps_ms),
                    decode_ms: Some(output.timings.decode_ms),
                    load_ms: Some(output.timings.load_ms),
                    peak_vram_bytes: output.peak_vram_bytes,
                    ..Default::default()
                })
                .expect("the journal is written");
            measured.push((output.timings.steps_ms + output.timings.decode_ms) as f32 / 1000.0);
        }
        let after = engines.plan(&model, &request).expect("plan").plan.seconds.expect("seconds after runs");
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
        let mut counts = vec![0usize, 1, 2, 4, 5, 7, 10, offered];
        counts.retain(|count| *count <= offered);
        counts.sort_unstable();
        counts.dedup();
        for count in counts {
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
            let plan = engines.plan(&model, request).expect("plan").plan;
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
