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

pub(super) fn ours(pid: u32) -> bool {
    pid == std::process::id() || (pid != 0 && pid == PID.load(Ordering::Acquire))
}

#[derive(Serialize, Deserialize)]
enum Order {
    Load(ModelSet, MemoryBudget, bool),
    Render(Request),
    Abort,
    Ping,
}
#[derive(Serialize, Deserialize)]
enum Reply {
    Loaded(Loaded, String),
    Progress(Progress),
    Frame(Pixels),
    Done(Pixels, u64, Timings, Option<u64>, Map<String, Value>),
    Failed(EngineError),
    Ready(u32),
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
        Self::tell(Reply::Frame(p.clone()))
    }
    fn preview_owned(&mut self, p: Pixels) {
        Self::tell(Reply::Frame(p))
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
                .map(|o| Reply::Done(o.image, o.seed, o.timings, o.peak_vram_bytes, o.settings)),
            Order::Ping => Ok(Reply::Ready(std::process::id())),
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
    let entries = super::registry::listed(&root);
    let engine = entries
        .into_iter()
        .find(|e| e.id == art_engine_sdcpp::ENGINE_ID)
        .unwrap()
        .engine;
    serve(engine);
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
        let _ = child.kill();
        let _ = child.wait();
        let _ = PID.compare_exchange(child.id(), 0, Ordering::AcqRel, Ordering::Relaxed);
    }
}
impl Worker {
    fn start(root: &Path) -> io::Result<Self> {
        let mut cmd = Command::new(std::env::current_exe()?);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW, inherit the desktop job
        }
        let mut child = cmd
            .arg(FLAG)
            .arg(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        PID.store(child.id(), Ordering::Release);
        tracing::info!("SDCPP runtime started pid={}", child.id());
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
        mut sink: Option<&mut dyn Sink>,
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
                    let pipe = input.clone();
                    *pending.lock().unwrap() = std::thread::Builder::new()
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
        loop {
            match read(&mut self.output)? {
                Reply::Progress(p) => {
                    if let Some(s) = sink.as_mut() {
                        s.progress(p)
                    }
                }
                Reply::Frame(p) => {
                    if let Some(s) = sink.as_mut() {
                        s.preview_owned(p)
                    }
                }
                end => return Ok(end),
            }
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
        let result = worker.exchange(&Order::Load(set.clone(), *budget, auto), None, None);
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
        if self.state.lock().unwrap().take().is_some() {
            self.worker.lock().unwrap().take();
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
    fn run(&self, r: &Request, c: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        if c.abandoned() {
            return Err(EngineError::Cancelled);
        }
        // Match Order's wire representation without cloning source images.
        #[derive(Serialize)]
        enum Borrowed<'a> {
            Render(&'a Request),
        }
        let mut slot = self.worker.lock().unwrap();
        let worker = slot.as_mut().ok_or(EngineError::NotLoaded)?;
        let reply = worker.exchange(&Borrowed::Render(r), Some(c), Some(sink));
        if worker.reset.load(Ordering::Acquire) {
            slot.take();
            drop(slot);
            self.state.lock().unwrap().take();
            self.restart();
            return Err(EngineError::Cancelled);
        }
        match reply {
            Ok(Reply::Done(image, seed, timings, peak_vram_bytes, settings))
                if image.valid_layout() =>
            {
                Ok(Output {
                    image,
                    seed,
                    timings,
                    peak_vram_bytes,
                    peak_source: None,
                    settings,
                })
            }
            Ok(Reply::Failed(e)) => Err(e),
            other => {
                slot.take();
                self.state.lock().unwrap().take();
                if c.abandoned() {
                    return Err(EngineError::Cancelled);
                }
                Err(failed(other.err().unwrap_or_else(|| {
                    io::Error::other("invalid engine response")
                })))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn binary_request_and_raw_rgba_are_lossless() {
        #[derive(Serialize)]
        enum Borrowed<'a> {
            Render(&'a Request),
        }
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
    #[test]
    fn frame_and_status_share_an_ordered_stream() {
        let mut data = Vec::new();
        let image = Pixels::filled(64, 64, 4, 235);
        send(&mut data, &Reply::Frame(image.clone())).unwrap();
        assert!(data.len() < image.data.len() + 128);
        send(&mut data, &Reply::Failed(EngineError::Cancelled)).unwrap();
        let mut stream = data.as_slice();
        assert!(matches!(read(&mut stream).unwrap(),Reply::Frame(p) if p==image));
        assert!(matches!(
            read(&mut stream).unwrap(),
            Reply::Failed(EngineError::Cancelled)
        ));
    }
}
