//! Only the native SDCPP runtime lives in the child. The shell, server, queue and
//! library stay in the parent. A child never binds a port or opens a window.
use art_engine_api::*;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    io::{self, BufReader, BufWriter, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
};

static ENABLED: AtomicBool = AtomicBool::new(false);
pub(super) static PID: AtomicU32 = AtomicU32::new(0);
const FLAG: &str = "--art-sdcpp-worker";
const PROBE: &str = "--probe-joint-batch";

pub(super) fn ours(pid: u32) -> bool {
    pid == std::process::id() || (pid != 0 && pid == PID.load(Ordering::Acquire))
}

#[derive(Serialize, Deserialize)]
enum Order {
    Load(ModelSet, MemoryBudget, bool),
    Render(Request),
    Batch(Request, Vec<u64>),
    Abort,
    Ping,
    Shutdown,
}
#[derive(Serialize, Deserialize)]
enum Reply {
    Loaded(Loaded, String),
    Progress(Progress),
    Frame(u32, Pixels),
    Done(Vec<Picture>),
    Failed(EngineError),
    Ready(u32),
}

#[derive(Serialize)]
enum Borrowed<'a> {
    Render(&'a Request),
    Batch(&'a Request, &'a [u64]),
}

#[derive(Serialize, Deserialize)]
struct Picture {
    image: Pixels,
    seed: u64,
    timings: Timings,
    peak_vram_bytes: Option<u64>,
    #[serde(default)]
    peak_source: Option<String>,
    settings: Map<String, Value>,
}
impl From<Output> for Picture {
    fn from(o: Output) -> Self {
        Self { image: o.image, seed: o.seed, timings: o.timings, peak_vram_bytes: o.peak_vram_bytes, peak_source: o.peak_source.map(str::to_owned), settings: o.settings }
    }
}

fn complete(pictures: Vec<Picture>, seeds: &[u64]) -> io::Result<Vec<Output>> {
    if pictures.is_empty() || pictures.len() > seeds.len() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid batch length"));
    }
    pictures.into_iter().zip(seeds).map(|(p, &seed)| {
        if !p.image.valid_layout() || p.seed != seed {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid pixels or seed order"));
        }
        let peak_source = match p.peak_source.as_deref() {
            Some("engine") => Some("engine"),
            Some("process") => Some("process"),
            Some("card") => Some("card"),
            _ => None,
        };
        Ok(Output { image: p.image, seed, timings: p.timings, peak_vram_bytes: p.peak_vram_bytes, peak_source, settings: p.settings })
    }).collect()
}

fn send(w: &mut impl Write, data: &impl Serialize) -> io::Result<()> {
    rmp_serde::encode::write_named(w, data).map_err(io::Error::other)?;
    w.flush()
}
fn read<T: serde::de::DeserializeOwned>(r: &mut impl Read) -> io::Result<T> {
    rmp_serde::from_read(r).map_err(io::Error::other)
}

struct Relay;
impl Relay {
    fn tell(reply: Reply) {
        if send(&mut io::stdout().lock(), &reply).is_err() {
            std::process::exit(1)
        }
    }
}
impl Sink for Relay {
    fn progress(&mut self, p: Progress) {
        Self::tell(Reply::Progress(p))
    }
    fn preview(&mut self, p: &Pixels) {
        Self::tell(Reply::Frame(0, p.clone()))
    }
    fn preview_owned(&mut self, p: Pixels) {
        Self::tell(Reply::Frame(0, p))
    }
    fn preview_batch(&mut self, index: u32, p: Pixels) {
        Self::tell(Reply::Frame(index, p))
    }
}

// The reader stays independent even when a driver call never returns. Closing
// the parent's private pipe also terminates the child on platforms without jobs.
fn serve(engine: Arc<dyn Engine>) {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut input = BufReader::new(io::stdin().lock());
        let mut cancel = CancelFlag::new();
        while let Ok(command) = read::<Order>(&mut input) {
            if matches!(command, Order::Abort) {
                cancel.request(CancelKind::Abandon);
                continue;
            }
            cancel = CancelFlag::new();
            if tx.send((command, cancel.clone())).is_err() {
                break;
            }
        }
        std::process::exit(0)
    });
    for (command, cancel) in rx {
        let reply = match command {
            Order::Load(set, budget, auto) => {
                let result = if auto {
                    engine.load_auto(&set, &budget)
                } else {
                    engine.load(&set, &budget)
                };
                result
                    .and_then(|_| engine.loaded().ok_or(EngineError::NotLoaded))
                    .map(|loaded| Reply::Loaded(loaded, engine.describe().version))
            }
            Order::Render(request) => engine
                .run(&request, &cancel, &mut Relay)
                .map(|o| Reply::Done(vec![o.into()])),
            Order::Batch(request, seeds) => engine
                .run_batch(&request, &seeds, &cancel, &mut Relay)
                .map(|items| Reply::Done(items.into_iter().map(Picture::from).collect())),
            Order::Ping => Ok(Reply::Ready(std::process::id())),
            Order::Shutdown => {
                engine.unload();
                return;
            }
            Order::Abort => unreachable!(),
        };
        Relay::tell(reply.unwrap_or_else(Reply::Failed))
    }
}

/// Call before application setup. Only real executable entry points opt in;
/// embedded test hosts and catalogue probes do not recursively spawn themselves.
pub fn init_runtime_process() {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new(FLAG)) {
        ENABLED.store(true, Ordering::Release);
        return;
    }
    let Some(root) = args.next().map(PathBuf::from) else {
        std::process::exit(2)
    };
    crate::diagnostics::init_logging();
    crate::diagnostics::log_to_file(&root);
    crate::families::open(&root);
    let engine = super::registry::sdcpp(&root);
    if args.next().as_deref() == Some(std::ffi::OsStr::new(PROBE)) {
        let supported = engine.probe_joint_batch(args.next().as_deref() == Some(std::ffi::OsStr::new("--extended"))).unwrap_or_else(|e| {
            tracing::warn!("Joint image options probe failed: {e}");
            1
        });
        std::process::exit(match supported { 64 => 0, 8 => 8, _ => 1 });
    }
    serve(Arc::new(engine));
    std::process::exit(0)
}

type Input = Arc<Mutex<BufWriter<ChildStdin>>>;
#[derive(Default)]
struct AbortSender(Arc<Mutex<Option<std::thread::JoinHandle<()>>>>);
impl Drop for AbortSender {
    fn drop(&mut self) {
        if let Some(handle) = self.0.lock().unwrap().take() {
            let _ = handle.join();
        }
    }
}
struct Worker {
    child: Arc<Mutex<Child>>,
    reset: Arc<AtomicBool>,
    input: Input,
    output: BufReader<ChildStdout>,
}
impl Drop for Worker {
    fn drop(&mut self) {
        let mut child = self.child.lock().unwrap_or_else(|e| e.into_inner());
        if !matches!(child.try_wait(), Ok(Some(_))) {
            let _ = child.kill();
        }
        match child.wait() {
            Ok(status) => tracing::info!(pid = child.id(), parent = std::process::id(), ?status, "ART_WORKER_REAPED"),
            Err(error) => tracing::warn!(pid = child.id(), parent = std::process::id(), %error, "ART_WORKER_WAIT_FAILED"),
        }
        let _ = PID.compare_exchange(child.id(), 0, Ordering::AcqRel, Ordering::Relaxed);
    }
}
fn worker_command(root: &Path) -> io::Result<Command> {
    let mut cmd = Command::new(std::env::current_exe()?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW, inherit the desktop job
    }
    cmd.arg(FLAG).arg(root);
    Ok(cmd)
}

// A local library has no signed installation record. Do not load it in the shell,
// share the rendering worker's pipe, or register the probe as the active GPU owner.
pub(super) fn probe_joint_batch(root: &Path, extended: bool) -> u32 {
    if !ENABLED.load(Ordering::Acquire) { return 1; }
    let probe = || -> io::Result<u32> {
        let mut child = worker_command(root)?.arg(PROBE).args(extended.then_some("--extended"))
            .stdin(Stdio::null()).stdout(Stdio::null()).spawn()?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return Ok(match status.code() { Some(0) => 64, Some(8) => 8, _ => 1 }),
                Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(20)),
                status => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(status.err().unwrap_or_else(|| io::ErrorKind::TimedOut.into()));
                }
            }
        }
    };
    probe().unwrap_or_else(|e| {
        tracing::warn!("Local image batch probe failed: {e}");
        1
    })
}

impl Worker {
    /// Only for an idle worker. Hard cancellation, protocol failures and device
    /// loss go directly to Drop; they must not call back into a broken driver.
    fn shutdown(&mut self) {
        use std::time::{Duration, Instant};
        if self.reset.load(Ordering::Acquire)
            || send(&mut *self.input.lock().unwrap(), &Order::Shutdown).is_err()
        {
            return;
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut child = self.child.lock().unwrap_or_else(|e| e.into_inner());
        while matches!(child.try_wait(), Ok(None)) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        // Drop reaps the child, killing it first if native teardown got stuck.
    }

    fn start(root: &Path) -> io::Result<Self> {
        let mut child = worker_command(root)?
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        PID.store(child.id(), Ordering::Release);
        tracing::info!("SDCPP runtime started pid={} parent={}", child.id(), std::process::id());
        let input = Arc::new(Mutex::new(BufWriter::new(child.stdin.take().unwrap())));
        let output = BufReader::new(child.stdout.take().unwrap());
        Ok(Self {
            child: Arc::new(Mutex::new(child)),
            reset: Arc::default(),
            input,
            output,
        })
    }
    fn exchange(
        &mut self,
        order: &impl Serialize,
        cancel: Option<&CancelFlag>,
        sink: Option<&mut dyn Sink>,
        slots: usize,
    ) -> io::Result<Reply> {
        let child = self.child.clone();
        let reset = self.reset.clone();
        let _bound = crate::jobs::bind_runtime_reset(move || {
            let mut process = child.lock().unwrap_or_else(|e| e.into_inner());
            tracing::warn!("Reset requested for SDCPP runtime pid={}", process.id());
            match process.kill() {
                Ok(()) => {
                    reset.store(true, Ordering::Release);
                    true
                }
                Err(e) => {
                    tracing::error!("SDCPP reset failed: {e}");
                    false
                }
            }
        });
        send(&mut *self.input.lock().unwrap(), order)?;
        // CancelFlag invokes callbacks under the queue lock. Never wait for
        // the child there. Join the sender before the pipe can serve another job.
        let input = self.input.clone();
        let sender = AbortSender::default();
        let pending = sender.0.clone();
        let _watch = cancel.map(|flag| {
            flag.watch(move |kind| {
                if kind == CancelKind::Abandon {
                    let mut pending = pending.lock().unwrap();
                    if pending.is_some() { return; }
                    let pipe = input.clone();
                    *pending = std::thread::Builder::new()
                        .name("sd-abort".into())
                        .spawn(move || {
                            if let Err(e) = send(&mut *pipe.lock().unwrap(), &Order::Abort) {
                                tracing::warn!("SDCPP abort delivery failed: {e}");
                            }
                        })
                        .inspect_err(|e| tracing::warn!("SDCPP abort sender failed: {e}"))
                        .ok();
                }
            })
        });
        receive(&mut self.output, sink, slots, cancel)
    }
}

fn receive(
    output: &mut impl Read,
    mut sink: Option<&mut dyn Sink>,
    slots: usize,
    cancel: Option<&CancelFlag>,
) -> io::Result<Reply> {
    loop {
        // Even after Abandon, consume through the terminal response so that the
        // next request cannot see a stale frame or a prior completion.
        let reply = read(output)?;
        let active = !cancel.is_some_and(CancelFlag::abandoned);
        match reply {
            Reply::Progress(p) => {
                if let Some(s) = sink.as_mut().filter(|_| active) { s.progress(p) }
            }
            Reply::Frame(index, p) => {
                if index as usize >= slots || !p.valid_layout() {
                    return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid worker preview"));
                }
                if let Some(s) = sink.as_mut().filter(|_| active) {
                    if slots == 1 { s.preview_owned(p) } else { s.preview_batch(index, p) }
                }
            }
            end => return Ok(end),
        }
    }
}

struct Isolated {
    local: Arc<dyn Engine>,
    root: PathBuf,
    worker: Mutex<Option<Worker>>,
    // Never lock the blocking I/O channel when the UI queries the active model.
    state: Mutex<Option<(Loaded, String)>>,
}
pub(super) fn wrap(root: &Path, engine: Arc<dyn Engine>) -> Arc<dyn Engine> {
    if !ENABLED.load(Ordering::Acquire) {
        return engine;
    }
    Arc::new(Isolated {
        local: engine,
        root: root.into(),
        worker: Mutex::new(None),
        state: Mutex::new(None),
    })
}
fn failed(e: io::Error) -> EngineError {
    EngineError::Backend {
        code: "engine_process_exited".into(),
        detail: e.to_string(),
    }
}
fn retire_lost_device<W, S>(error: &EngineError, slot: &mut Option<W>, state: &Mutex<Option<S>>) {
    if matches!(error, EngineError::Backend { code, .. } if code == "device_lost") {
        state.lock().unwrap().take();
        slot.take();
    }
}

impl Isolated {
    fn restart(&self) {
        // Only after kill + wait. No model is reloaded until a new request.
        match Worker::start(&self.root) {
            Ok(worker) => *self.worker.lock().unwrap() = Some(worker),
            Err(e) => tracing::error!("Could not restart SDCPP: {e}"),
        }
    }
    fn start(&self, set: &ModelSet, budget: &MemoryBudget, auto: bool) -> Result<(), EngineError> {
        if self.loaded().is_some() {
            self.unload()
        }
        let spare = self.worker.lock().unwrap().take();
        let mut worker = match spare {
            Some(child) => child,
            None => Worker::start(&self.root).map_err(failed)?,
        };
        let result = worker.exchange(&Order::Load(set.clone(), *budget, auto), None, None, 0);
        if worker.reset.load(Ordering::Acquire) {
            drop(worker);
            self.restart();
            return Err(EngineError::Cancelled);
        }
        match result.map_err(failed)? {
            Reply::Loaded(l, v) => {
                *self.worker.lock().unwrap() = Some(worker);
                *self.state.lock().unwrap() = Some((l, v));
                Ok(())
            }
            Reply::Failed(e) => Err(e),
            _ => Err(failed(io::Error::other("unexpected engine load response"))),
        }
    }
}
impl Engine for Isolated {
    fn describe(&self) -> EngineManifest {
        let mut m = self.local.describe();
        if let Some((_, version)) = &*self.state.lock().unwrap() {
            m.version = version.clone()
        }
        m
    }
    fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
        self.local.probe(path)
    }
    fn plan(&self, set: &ModelSet, r: &Request, b: &MemoryBudget) -> Result<Plan, EngineError> {
        self.local.plan(set, r, b)
    }
    fn without_second_pass(&self, f: &Family, r: &Request) -> Result<Option<Request>, EngineError> {
        self.local.without_second_pass(f, r)
    }
    fn load(&self, set: &ModelSet, b: &MemoryBudget) -> Result<(), EngineError> {
        self.start(set, b, false)
    }
    fn load_auto(&self, set: &ModelSet, b: &MemoryBudget) -> Result<(), EngineError> {
        self.start(set, b, true)
    }
    fn unload(&self) {
        if self.state.lock().unwrap().take().is_none() {
            return;
        }
        let mut slot = self.worker.lock().unwrap();
        if let Some(mut worker) = slot.take() {
            worker.shutdown();
        }
    }
    fn library_in_use(&self) -> bool {
        self.state.lock().unwrap().is_some()
    }
    fn loaded(&self) -> Option<Loaded> {
        self.state.lock().unwrap().as_ref().map(|(l, _)| l.clone())
    }
    fn run_build(&self, o: &Output) -> Option<String> {
        self.local.run_build(o)
    }
    fn recorded_build<'a>(
        &self,
        v: Option<&'a str>,
        s: Option<&'a Map<String, Value>>,
    ) -> Option<&'a str> {
        self.local.recorded_build(v, s)
    }
    fn batch_limit(&self, request: &Request) -> u32 { self.local.batch_limit(request) }

    fn supports_batch(&self, request: &Request) -> bool {
        self.local.supports_batch(request)
    }
    fn run(&self, r: &Request, c: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        self.run_batch(r, &[r.seed], c, sink)?.pop().ok_or_else(|| failed(io::Error::other("empty worker response")))
    }
    fn run_batch(&self, r: &Request, seeds: &[u64], c: &CancelFlag, sink: &mut dyn Sink) -> Result<Vec<Output>, EngineError> {
        validate_batch(r, seeds)?;
        if c.abandoned() {
            return Err(EngineError::Cancelled);
        }
        // Match Order's wire representation without cloning source images.
        let mut slot = self.worker.lock().unwrap();
        // A standalone upscale needs no loaded model, yet it still runs in the engine process.
        if r.operation != Operation::Upscale && self.state.lock().unwrap().is_none() {
            return Err(EngineError::NotLoaded);
        }
        let temporary = slot.is_none();
        if temporary {
            *slot = Some(Worker::start(&self.root).map_err(failed)?);
        }
        let worker = slot.as_mut().expect("a worker is started above");
        let command = if seeds.len() == 1 { Borrowed::Render(r) } else { Borrowed::Batch(r, seeds) };
        let reply = worker.exchange(&command, Some(c), Some(sink), seeds.len());
        if worker.reset.load(Ordering::Acquire) {
            slot.take();
            drop(slot);
            self.state.lock().unwrap().take();
            self.restart();
            return Err(EngineError::Cancelled);
        }
        let outcome = match reply {
            Ok(Reply::Done(pictures)) => {
                let result = complete(pictures, seeds);
                if result.is_err() {
                    slot.take();
                    self.state.lock().unwrap().take();
                }
                if c.abandoned() { Err(EngineError::Cancelled) } else { result.map_err(failed) }
            }
            Ok(Reply::Failed(e)) => {
                // A lost device cannot service another job, even on the same model.
                retire_lost_device(&e, &mut slot, &self.state);
                if c.abandoned() { Err(EngineError::Cancelled) } else { Err(e) }
            }
            other => {
                slot.take();
                self.state.lock().unwrap().take();
                if c.abandoned() {
                    Err(EngineError::Cancelled)
                } else {
                    Err(failed(other.err().unwrap_or_else(|| {
                        io::Error::other("invalid engine response")
                    })))
                }
            }
        };
        if temporary && self.state.lock().unwrap().is_none() {
            slot.take();
        }
        outcome
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn device_lost_is_not_eaten_by_abort_during_ipc_drain() {
        let mut pipe = Vec::new();
        send(&mut pipe, &Reply::Frame(0, Pixels::filled(1, 1, 3, 123))).unwrap();
        send(&mut pipe, &Reply::Failed(EngineError::Backend {
            code: "device_lost".into(), detail: "vk::Device::waitForFences: ErrorDeviceLost".into(),
        })).unwrap();
        let cancel = CancelFlag::new();
        cancel.request(CancelKind::Abandon);
        let mut sink = Captured::default();
        let mut bytes = pipe.as_slice();
        let Reply::Failed(error) = receive(&mut bytes, Some(&mut sink), 1, Some(&cancel)).unwrap() else {
            panic!("missing terminal error")
        };
        assert!(bytes.is_empty() && sink.0.is_empty());
        assert_eq!(error.code(), "device_lost");
        let mut slot = Some(1);
        let state = Mutex::new(Some("loaded"));
        retire_lost_device(&error, &mut slot, &state);
        assert!(slot.is_none() && state.lock().unwrap().is_none());
    }

    #[test]
    fn device_loss_discards_both_worker_and_loaded_model() {
        let mut worker = Some(42);
        let state = Mutex::new(Some("model"));
        let error = |code: &str| EngineError::Backend { code: code.into(), detail: String::new() };
        retire_lost_device(&error("generation_failed"), &mut worker, &state);
        assert!(worker.is_some() && state.lock().unwrap().is_some());
        retire_lost_device(&error("device_lost"), &mut worker, &state);
        assert!(worker.is_none() && state.lock().unwrap().is_none());
    }

    #[test]
    fn idle_unload_allows_worker_to_finish_before_reaping_it() {
        const CHILD: &str = "ART_TEST_IDLE_WORKER";
        if std::env::var_os(CHILD).is_some() {
            // Isolated test executable: do not boot a server or initialise a GPU.
            let shutdown = matches!(read::<Order>(&mut io::stdin().lock()), Ok(Order::Shutdown));
            std::process::exit(if shutdown { 42 } else { 2 });
        }
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", concat!(module_path!(), "::idle_unload_allows_worker_to_finish_before_reaping_it")
                .split_once("::").unwrap().1])
            .env(CHILD, "1")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let input = Arc::new(Mutex::new(BufWriter::new(child.stdin.take().unwrap())));
        let output = BufReader::new(child.stdout.take().unwrap());
        let child = Arc::new(Mutex::new(child));
        let engine = Isolated {
            local: Arc::new(art_engine_mock::MockEngine::new(std::time::Duration::ZERO)),
            root: PathBuf::new(),
            worker: Mutex::new(Some(Worker { child: child.clone(), input, output, reset: Arc::default() })),
            state: Mutex::new(Some((Loaded { set: String::new(), family: String::new(), vram_bytes: None }, String::new()))),
        };
        engine.unload();
        assert!(engine.loaded().is_none() && engine.worker.lock().unwrap().is_none());
        assert_eq!(child.lock().unwrap().try_wait().unwrap().unwrap().code(), Some(42));
    }

    #[test]
    fn an_unloaded_render_cannot_spawn_a_temporary_worker() {
        struct Quiet;
        impl Sink for Quiet {
            fn progress(&mut self, _: Progress) {}
            fn preview(&mut self, _: &Pixels) {}
        }
        let engine = Isolated {
            local: Arc::new(art_engine_mock::MockEngine::new(std::time::Duration::ZERO)),
            root: PathBuf::new(),
            worker: Mutex::new(None),
            state: Mutex::new(None),
        };
        let request = Request::new("qwen", Operation::Refine, "preview", 512, 512, 8, 1);
        assert!(matches!(engine.run(&request, &CancelFlag::new(), &mut Quiet), Err(EngineError::NotLoaded)));
        assert!(engine.worker.lock().unwrap().is_none());
    }

    #[test]
    fn binary_request_and_raw_rgba_are_lossless() {
        let mut request = Request::new(
            "qwen",
            Operation::Refine,
            "нейрострим",
            1024,
            1024,
            31,
            u64::MAX,
        );
        let image = Pixels::new(1, 1, 4, vec![255, 128, 12, 0]).unwrap();
        request.source = Some(Source {
            image: image.clone(),
            strength: 0.5,
        });
        request
            .raw
            .insert("custom".into(), serde_json::json!([1, false, "test"]));
        let mut data = Vec::new();
        send(&mut data, &Borrowed::Render(&request)).unwrap();
        send(&mut data, &Order::Abort).unwrap();
        let mut stream = data.as_slice();
        let Order::Render(decoded) = read(&mut stream).unwrap() else {
            panic!()
        };
        assert_eq!(decoded.seed, u64::MAX);
        assert_eq!(decoded.source.unwrap().image, image);
        assert_eq!(decoded.raw, request.raw);
        assert!(matches!(read(&mut stream).unwrap(), Order::Abort));
    }
    #[derive(Default)]
    struct Captured(Vec<(u32, u8)>);
    impl Sink for Captured {
        fn progress(&mut self, _: Progress) {}
        fn preview(&mut self, _: &Pixels) { panic!("lost slot index") }
        fn preview_batch(&mut self, i: u32, frame: Pixels) { self.0.push((i, frame.data[0])); }
    }
    fn picture(seed: u64) -> Picture {
        Picture {
            image: Pixels::filled(2, 2, 4, seed as u8),
            seed,
            timings: Timings::default(),
            peak_vram_bytes: Some(12345),
            peak_source: Some("engine".into()),
            settings: Map::from_iter([("seed".into(), Value::from(seed))]),
        }
    }
    #[test]
    fn batch_round_trip_preserves_independent_seeds_and_slot_indices() {
        let seeds = [17, (1_u64 << 53) - 1, 17, 0];
        let request = Request::new("sd", Operation::Create, "test", 2, 2, 12, seeds[0]);
        let mut data = Vec::new();
        send(&mut data, &Borrowed::Batch(&request, &seeds)).unwrap();
        let Order::Batch(r, sent) = read(&mut data.as_slice()).unwrap() else { panic!() };
        assert_eq!(r.seed, sent[0]);
        assert_eq!(sent, seeds);
        data.clear();
        for index in [3, 0, 2] {
            send(&mut data, &Reply::Frame(index, Pixels::filled(2, 2, 4, index as u8))).unwrap();
        }
        send(&mut data, &Reply::Done(seeds.into_iter().map(picture).collect())).unwrap();
        let mut sink = Captured::default();
        let Reply::Done(batch) = receive(&mut data.as_slice(), Some(&mut sink), seeds.len(), None).unwrap() else { panic!() };
        assert_eq!(sink.0, [(3, 3), (0, 0), (2, 2)]);
        let decoded = complete(batch, &seeds).unwrap();
        for (i, output) in decoded.into_iter().enumerate() {
            assert_eq!(output.seed, seeds[i]);
            assert_eq!(output.settings["seed"], seeds[i]);
            assert_eq!(output.image.data, vec![seeds[i] as u8; 16]);
            assert_eq!(output.peak_vram_bytes, Some(12345));
            assert_eq!(output.peak_source, Some("engine"));
        }
    }

    #[test]
    fn abort_drains_the_old_command_before_the_next_one() {
        let mut data = Vec::new();
        send(&mut data, &Reply::Frame(1, Pixels::filled(1, 1, 3, 99))).unwrap();
        send(&mut data, &Reply::Failed(EngineError::Cancelled)).unwrap();
        send(&mut data, &Reply::Frame(0, Pixels::filled(1, 1, 3, 20))).unwrap();
        send(&mut data, &Reply::Done(vec![picture(20)])).unwrap();
        let mut stream = data.as_slice();
        let mut sink = Captured::default();
        let cancel = CancelFlag::new();
        cancel.request(CancelKind::Abandon);
        assert!(matches!(receive(&mut stream, Some(&mut sink), 2, Some(&cancel)), Ok(Reply::Failed(EngineError::Cancelled))));
        assert!(sink.0.is_empty());
        let next = CancelFlag::new();
        next.request(CancelKind::AfterCurrent);
        let Reply::Done(prefix) = receive(&mut stream, Some(&mut sink), 2, Some(&next)).unwrap() else { panic!() };
        assert_eq!(sink.0, [(0, 20)]);
        assert_eq!(complete(prefix, &[20, 10]).unwrap().len(), 1);
        assert!(stream.is_empty());
    }

    #[test]
    fn late_success_after_abort_cannot_be_the_next_same_seed_pass() {
        let mut wire = Vec::new();
        for marker in [11, 77] {
            let mut p = picture(42);
            p.image = Pixels::filled(2, 2, 4, marker);
            p.settings.insert("marker".into(), Value::from(marker));
            send(&mut wire, &Reply::Frame(1, p.image.clone())).unwrap();
            send(&mut wire, &Reply::Done(vec![p])).unwrap();
        }
        let mut stream = wire.as_slice();
        let mut sink = Captured::default();
        let cancelled = CancelFlag::new();
        cancelled.request(CancelKind::Abandon);
        let old = receive(&mut stream, Some(&mut sink), 2, Some(&cancelled)).unwrap();
        assert!(matches!(old, Reply::Done(_)));
        assert!(sink.0.is_empty());
        let next = CancelFlag::new();
        let Reply::Done(prefix) = receive(&mut stream, Some(&mut sink), 2, Some(&next)).unwrap() else { panic!() };
        let outputs = complete(prefix, &[42, 42]).unwrap();
        assert_eq!(sink.0, [(1, 77)]);
        assert_eq!(outputs[0].settings["marker"], 77);
        assert_eq!(outputs[0].image.data, vec![77; 16]);
        assert!(stream.is_empty());
    }

    #[test]
    fn rejects_malformed_or_reordered_worker_output() {
        let mut data = Vec::new();
        send(&mut data, &Reply::Frame(2, Pixels::filled(1, 1, 1, 0))).unwrap();
        assert!(receive(&mut data.as_slice(), None, 2, None).is_err());
        assert!(complete(vec![], &[2, 3]).is_err());
        assert!(complete(vec![picture(3), picture(2)], &[2, 3]).is_err());
        assert!(complete(vec![picture(2), picture(3)], &[2]).is_err());
        let mut broken = picture(2);
        broken.image.data.clear();
        assert!(complete(vec![broken], &[2]).is_err());
    }

    #[test]
    fn frame_and_status_share_an_ordered_stream() {
        let mut data = Vec::new();
        let image = Pixels::filled(64, 64, 4, 235);
        send(&mut data, &Reply::Frame(0, image.clone())).unwrap();
        assert!(data.len() < image.data.len() + 128);
        send(&mut data, &Reply::Failed(EngineError::Cancelled)).unwrap();
        let mut stream = data.as_slice();
        assert!(matches!(read(&mut stream).unwrap(),Reply::Frame(0, p) if p==image));
        assert!(matches!(
            read(&mut stream).unwrap(),
            Reply::Failed(EngineError::Cancelled)
        ));
    }
}
