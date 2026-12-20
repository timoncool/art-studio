//! The job queue: ONE worker runs jobs strictly in queue order, so the graphics card is never used concurrently.
//! Progress and the final outcome are server-sent events: `queued` (with its position), `running`, `progress`, `done`,
//! `error` and `cancelled`. The latest event is kept on the job for a late subscriber, and finished jobs stay in the
//! history for a while. Cancelling is cooperative (a body checks `check_cancelled` between stages); a job's child
//! processes are killed at once.

pub(crate) mod store;

use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, oneshot, Mutex};

use crate::jobs::store as job_store;

#[cfg(unix)]
pub(crate) type ProjectIdentity = (u64, u64);
#[cfg(windows)]
pub(crate) type ProjectIdentity = PathBuf;

type ProjectLookup = Arc<dyn Fn(&str) -> Result<ProjectIdentity, ProjectAdmissionError> + Send + Sync>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProjectAdmissionError {
    NotFound(String),
    Io(String),
}

/// A job body: takes the progress callback (msg plus any fields) and returns a JSON result.
pub type JobFn = Box<dyn FnOnce(ProgressFn) -> Result<Value, String> + Send + 'static>;

/// The progress callback given to a job body; it puts {"type":"progress", ...} on the SSE channel.
pub type ProgressFn = Arc<dyn Fn(Value) + Send + Sync + 'static>;

/// Сколько завершённая джоба живёт в истории.
const HISTORY_TTL: Duration = Duration::from_secs(600);
/// Сколько завершённых джоб держим максимум (старшие вытесняются раньше TTL).
const HISTORY_TAIL: usize = 50;
/// Не чаще раза в интервал переписывать стадию в job.json.
const STAGE_WRITE_EVERY: Duration = Duration::from_secs(1);
/// Верхняя граница ожидания `wait` одним запросом: HTTP-клиенты агентов сдаются около минуты.
pub const WAIT_LONGEST_SECS: u64 = 55;

/// Текст ошибки, которым тело джобы выходит по отмене.
pub const CANCELLED: &str = "job cancelled";

/// The stable code of a job the watchdog stopped.
pub const STALLED: &str = "engine_stalled";

/// A supervisor observed an unexpected exit, not the exit of a process it was asked to stop.
pub(crate) const ENGINE_PROCESS_EXITED: &str = "engine_process_exited";

/// How long a running job may say nothing before it is stopped as stalled. A model load reports once and is then
/// silent until its first step, so the default outlasts the slowest read of a large model from a hard disk.
pub const DEFAULT_STALL: Duration = Duration::from_secs(600);

/// Grace for stalled jobs that do not own an isolated runtime. A live worker must remain
/// reachable by the task's reset action until the exchange and any forced restart finish.
const STALL_GRACE: Duration = Duration::from_secs(15);

/// What the limit of silence is now; read when a job starts, so a change of the setting needs no restart.
pub type StallFn = Arc<dyn Fn() -> Duration + Send + Sync>;

/// What a stalled job points at, asked by the watchdog while the body still runs.
type SymptomsFn = Box<dyn Fn() -> Vec<Value> + Send + Sync>;

/// Told how a job of a task ended, however it ended: the task keeps the state of its units.
pub type UnitObserver = Arc<dyn Fn(&UnitEnd) + Send + Sync>;

#[derive(Clone, Debug)]
pub struct UnitEnd {
    pub task: String,
    /// Which picture of the task: a task is told by index because a job can end before its id reached the task.
    pub index: Option<u32>,
    pub job_id: String,
    pub status: &'static str,
    pub result: Option<Value>,
    pub error_code: Option<String>,
}

/// Measures the seconds a run has left from the time its own steps took: the average of the last steps weighs
/// the newest most. It says nothing before two steps have been seen.
#[derive(Debug, Default)]
pub struct EtaClock {
    last: Option<(u32, Instant)>,
    average_ms: Option<f64>,
}

impl EtaClock {
    const WEIGHT: f64 = 0.3;

    pub fn observe(&mut self, step: u32, steps: u32, now: Instant) -> Option<f64> {
        if step == 0 || steps == 0 || step > steps {
            return None;
        }
        match self.last {
            Some((before, _)) if step < before => {
                self.last = Some((step, now));
                self.average_ms = None;
                return None;
            }
            Some((before, at)) if step > before => {
                let each = now.saturating_duration_since(at).as_secs_f64() * 1000.0 / f64::from(step - before);
                self.average_ms = Some(match self.average_ms {
                    Some(average) => average * (1.0 - Self::WEIGHT) + each * Self::WEIGHT,
                    None => each,
                });
                self.last = Some((step, now));
            }
            Some(_) => {}
            None => self.last = Some((step, now)),
        }
        self.average_ms.map(|each| each * f64::from(steps - step) / 1000.0)
    }
}

/// Which jobs an order of the queue is about.
#[derive(Clone, Debug)]
pub enum Target {
    Jobs(Vec<String>),
    Task(String),
    All,
}

/// Where a waiting job goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MoveTo {
    Top,
    Up,
    Down,
    /// Zero-based among the jobs that wait: 0 runs next.
    Position(usize),
}

#[derive(Debug, PartialEq, Eq)]
pub enum QueueError {
    NotFound(String),
    NotWaiting(String),
    NotRemoved(String),
    Project(ProjectAdmissionError),
    /// The order found nothing it could act on.
    Nothing,
}

/// What `stop` did.
#[derive(Debug, PartialEq, Eq)]
pub struct Stopped {
    pub waiting_cancelled: Vec<String>,
    pub running_stopping: Vec<String>,
    pub running_finishing: Vec<String>,
}

/// Короткий (12 симв.) идентификатор джобы из UUIDv4.
fn new_job_id() -> String {
    let mut id = uuid::Uuid::new_v4().simple().to_string();
    id.truncate(12);
    id
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JobKind {
    /// One picture of a generation task.
    Image,
    /// A change to a picture: a region redrawn, the frame extended, an object removed.
    Edit,
    Upscale,
    /// Captions and tags of a dataset.
    Caption,
    /// A LoRA being trained.
    Train,
    /// A pipeline or a batch run.
    Pipeline,
    Download,
    /// Three short runs of a model that measure its plans.
    Calibrate,
    /// The check of this machine: short runs of the models, nothing kept in the library.
    Benchmark,
}

impl JobKind {
    const ALL: [JobKind; 9] = [
        JobKind::Image,
        JobKind::Edit,
        JobKind::Upscale,
        JobKind::Caption,
        JobKind::Train,
        JobKind::Pipeline,
        JobKind::Download,
        JobKind::Calibrate,
        JobKind::Benchmark,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            JobKind::Image => "image",
            JobKind::Edit => "edit",
            JobKind::Upscale => "upscale",
            JobKind::Caption => "caption",
            JobKind::Train => "train",
            JobKind::Pipeline => "pipeline",
            JobKind::Download => "download",
            JobKind::Calibrate => "calibrate",
            JobKind::Benchmark => "benchmark",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|k| k.as_str() == s)
    }

    /// The class that guards against doubles: two unfinished jobs of one class over one project are not queued.
    /// Pictures, edits and downloads have none: any number of them stand in the queue.
    fn class(self) -> Option<&'static str> {
        match self {
            JobKind::Train | JobKind::Caption => Some("dataset"),
            JobKind::Image | JobKind::Edit | JobKind::Upscale | JobKind::Pipeline | JobKind::Download | JobKind::Calibrate | JobKind::Benchmark => None,
        }
    }
}

/// Что ставим: вид, проект и (для персистентных) каталог проекта + аргументы для повтора.
pub struct JobMeta {
    pub kind: JobKind,
    pub pid: Option<String>,
    pub store: Option<(PathBuf, Value)>,
    /// What the job is, for the lists that show it: shown as `info` of its snapshot.
    pub info: Option<Value>,
    /// Runs before the jobs that wait in turn: a change to the picture in hand does not stand behind a batch.
    pub ahead: bool,
    /// The task the job is a unit of: orders over a task reach its jobs by this.
    pub task: Option<String>,
    /// Which picture of the task the job makes.
    pub unit: Option<u32>,
}

impl JobMeta {
    pub fn new(kind: JobKind, pid: Option<&str>) -> Self {
        JobMeta { kind, pid: pid.map(str::to_string), store: None, info: None, ahead: false, task: None, unit: None }
    }

    /// Джоба проекта с записью workspace/<pid>/job.json (переживает рестарт, её можно продолжить).
    pub fn persistent(kind: JobKind, pid: &str, dir: PathBuf, args: Value) -> Self {
        JobMeta { kind, pid: Some(pid.to_string()), store: Some((dir, args)), info: None, ahead: false, task: None, unit: None }
    }

    pub fn with_unit(mut self, index: u32) -> Self {
        self.unit = Some(index);
        self
    }

    /// The job keeps its record `job.json` in `dir`: it survives a restart and can be continued.
    pub fn stored(mut self, dir: PathBuf, args: Value) -> Self {
        self.store = Some((dir, args));
        self
    }

    pub fn with_task(mut self, task: &str) -> Self {
        self.task = Some(task.to_string());
        self
    }

    pub fn ahead(mut self) -> Self {
        self.ahead = true;
        self
    }

    pub fn with_info(mut self, info: Value) -> Self {
        self.info = Some(info);
        self
    }
}

#[derive(Debug)]
pub enum EnqueueError {
    /// Такая же джоба по этому проекту уже стоит или идёт.
    Conflict { job_id: String, kind: JobKind },
    /// job.json не записался — джобу, которую нельзя сохранить, не запускаем.
    Store(String),
}

#[derive(Debug)]
pub(crate) enum AdmissionError {
    Queue(EnqueueError),
    Project(ProjectAdmissionError),
}

impl From<AdmissionError> for EnqueueError {
    fn from(error: AdmissionError) -> Self {
        use crate::app::Localize;

        match error {
            AdmissionError::Queue(error) => error,
            AdmissionError::Project(error) => Self::Store(crate::projects::ProjectError::from(error).localize()),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum CancelError {
    NotFound,
    Finished,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum JobStatus {
    Queued,
    Running,
    Done,
    Error,
    Cancelled,
}

impl JobStatus {
    fn as_str(self) -> &'static str {
        match self {
            JobStatus::Queued => "queued",
            JobStatus::Running => "running",
            JobStatus::Done => "done",
            JobStatus::Error => "error",
            JobStatus::Cancelled => "cancelled",
        }
    }

    fn terminal(self) -> bool {
        matches!(self, JobStatus::Done | JobStatus::Error | JobStatus::Cancelled)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct JobCompletion {
    pub job_id: String,
    pub kind: JobKind,
    pub status: JobStatus,
    pub error: Option<String>,
    pub pid: Option<String>,
}

type CompletionObserver = Arc<dyn Fn(&JobCompletion) + Send + Sync>;

fn notify_completion(observer: Option<&CompletionObserver>, completion: &JobCompletion) {
    let Some(observer) = observer else { return };
    // The job is already committed; an observer must not abort result delivery.
    if let Err(panic) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| observer(completion))) {
        let cause = panic.downcast_ref::<String>().map(String::as_str)
            .or_else(|| panic.downcast_ref::<&str>().copied())
            .unwrap_or("non-string panic");
        tracing::error!(job_id = %completion.job_id, "job completion observer panicked: {cause}");
    }
}

/// Управление джобой, общее для воркера, HTTP-ручек и тела джобы: флаг отмены, дочерние процессы,
/// последнее событие, SSE-канал и запись стадии в job.json.
pub struct JobCtl {
    cancel: AtomicBool,
    runtime_reset: std::sync::Mutex<RuntimeReset>,
    /// What a failing body tells beside its message: a stable code and what the window can offer instead.
    failure: std::sync::Mutex<Option<Value>>,
    /// Called once when the job is cancelled: how a body that waits inside an engine learns of it at once.
    on_cancel: std::sync::Mutex<Vec<Box<dyn Fn() + Send + Sync>>>,
    /// Asked when the watchdog stops the job, while its body still runs: the symptoms the stall points at.
    on_stall: std::sync::Mutex<Option<SymptomsFn>>,
    children: std::sync::Mutex<HashSet<u32>>,
    last: std::sync::Mutex<Option<Value>>,
    tx: broadcast::Sender<Value>,
    /// Каталог проекта и id джобы для job.json (обновляется, только пока запись принадлежит этой джобе).
    store: Option<(PathBuf, String)>,
    stage_write: std::sync::Mutex<StageWrite>,
    /// When the job last said anything: the watchdog measures silence from here.
    last_word: std::sync::Mutex<Instant>,
    stalled: AtomicBool,
    eta: std::sync::Mutex<EtaClock>,
}

#[derive(Default)]
struct StageWrite {
    stage: String,
    written: String,
    at: Option<Instant>,
}

impl JobCtl {
    fn new(store: Option<(PathBuf, String)>) -> Self {
        let (tx, _rx) = broadcast::channel(256);
        JobCtl {
            cancel: AtomicBool::new(false),
            runtime_reset: Default::default(),
            failure: std::sync::Mutex::new(None),
            on_cancel: std::sync::Mutex::new(Vec::new()),
            on_stall: std::sync::Mutex::new(None),
            children: std::sync::Mutex::new(HashSet::new()),
            last: std::sync::Mutex::new(None),
            tx,
            store,
            stage_write: std::sync::Mutex::new(StageWrite::default()),
            last_word: std::sync::Mutex::new(Instant::now()),
            stalled: AtomicBool::new(false),
            eta: std::sync::Mutex::new(EtaClock::default()),
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    fn stalled(&self) -> bool {
        self.stalled.load(Ordering::SeqCst)
    }

    fn touch(&self) {
        *self.last_word.lock().unwrap_or_else(|p| p.into_inner()) = Instant::now();
    }

    fn silent_for(&self) -> Duration {
        self.last_word.lock().unwrap_or_else(|p| p.into_inner()).elapsed()
    }

    fn owns_runtime(&self) -> bool {
        let slot = self.runtime_reset.lock().unwrap_or_else(|p| p.into_inner());
        slot.action.is_some() || slot.fired
    }

    fn stall_symptoms(&self) -> Vec<Value> {
        self.on_stall.lock().unwrap_or_else(|p| p.into_inner()).as_ref().map(|told| told()).unwrap_or_default()
    }

    /// The watchdog's stop: the job is told to give up and ends as stalled, not as cancelled.
    fn stall(&self) {
        self.stalled.store(true, Ordering::SeqCst);
        self.signal_cancel();
    }

    /// Взвести отмену и убить дочерние процессы джобы.
    fn request_cancel(&self) {
        self.runtime_reset.lock().unwrap_or_else(|p| p.into_inner()).requested = true;
        self.signal_cancel();
    }

    fn signal_cancel(&self) {
        if !self.cancel.swap(true, Ordering::SeqCst) {
            for told in self.on_cancel.lock().unwrap_or_else(|p| p.into_inner()).iter() {
                told();
            }
        }
        let pids: Vec<u32> = self.children.lock().unwrap_or_else(|p| p.into_inner()).iter().copied().collect();
        for pid in pids {
            kill_pid(pid);
        }
    }

    /// Событие, которое становится «последним» (его первым получит поздний подписчик).
    fn publish_last(&self, ev: Value) {
        let mut last = self.last.lock().unwrap_or_else(|p| p.into_inner());
        *last = Some(ev.clone());
        let _ = self.tx.send(ev);
    }

    fn progress(&self, ev: Value) {
        let mut obj = match ev {
            Value::Object(m) => m,
            other => {
                let mut m = serde_json::Map::new();
                m.insert("msg".into(), other);
                m
            }
        };
        obj.insert("type".into(), json!("progress"));
        let now = Instant::now();
        *self.last_word.lock().unwrap_or_else(|p| p.into_inner()) = now;
        let stage = obj.get("stage").and_then(Value::as_str).map(str::to_string);
        let loading = stage.as_deref() == Some("loading");
        if !loading || obj.get("asset_read_bytes").and_then(Value::as_u64).is_none() {
            obj.remove("asset_read_bytes");
        }
        if !loading || !obj.get("asset_read_bps").and_then(Value::as_f64).is_some_and(|rate| rate.is_finite() && rate >= 0.0) {
            obj.remove("asset_read_bps");
        }
        if !obj.get("eta_s").and_then(Value::as_u64).is_some_and(|eta| eta > 0) {
            obj.remove("eta_s");
        }
        if stage.as_deref() == Some("sampling") {
            let count = |key: &str| obj.get(key).and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok());
            if let (Some(step), Some(steps)) = (count("step"), count("steps")) {
                let eta = self.eta.lock().unwrap_or_else(|p| p.into_inner()).observe(step, steps, now);
                if let Some(eta) = eta.filter(|eta| *eta > 0.0) {
                    obj.insert("eta_s".into(), json!(eta.ceil() as u64));
                }
            }
        }
        // each new step goes to the log: after a crash its last line says where the work was
        if let Some(msg) = obj.get("msg").and_then(Value::as_str).filter(|m| !m.is_empty()) {
            let before = self.last.lock().unwrap_or_else(|p| p.into_inner()).as_ref().and_then(|l| l.get("msg").and_then(Value::as_str).map(str::to_string));
            if before.as_deref() != Some(msg) {
                tracing::info!("[{}] {msg}", stage.as_deref().unwrap_or("job"));
            }
        }
        self.publish_last(Value::Object(obj));
        if let Some(stage) = stage {
            self.note_stage(&stage);
        }
    }

    fn note_stage(&self, stage: &str) {
        let Some((dir, id)) = &self.store else { return };
        let mut sw = self.stage_write.lock().unwrap_or_else(|p| p.into_inner());
        sw.stage = stage.to_string();
        if sw.written == sw.stage {
            return;
        }
        if sw.at.is_some_and(|t| t.elapsed() < STAGE_WRITE_EVERY) {
            return;
        }
        match job_store::update_owned(dir, id, |r| r.stage = stage.to_string()) {
            Ok(()) => {
                sw.written = sw.stage.clone();
                sw.at = Some(Instant::now());
            }
            Err(e) => eprintln!("[jobs] job.json stage: {e}"),
        }
    }

    fn mark_running(&self) {
        self.touch();
        *self.last.lock().unwrap_or_else(|p| p.into_inner()) = None;
        let _ = self.tx.send(json!({ "type": "running" }));
        if let Some((dir, id)) = &self.store {
            if let Err(e) = job_store::update_owned(dir, id, |r| r.state = job_store::STATE_RUNNING.into()) {
                eprintln!("[jobs] job.json running: {e}");
            }
        }
    }

    /// Терминал: job.json (состояние + последняя стадия + ошибка) и событие подписчикам.
    fn finish(&self, status: JobStatus, error: Option<&str>, code: Option<&str>, result: Option<&Value>, ev: Value) {
        if let Some((dir, id)) = &self.store {
            let stage = self.stage_write.lock().map(|s| s.stage.clone()).unwrap_or_default();
            let state = match status {
                JobStatus::Done => job_store::STATE_DONE,
                JobStatus::Cancelled => job_store::STATE_CANCELLED,
                _ => job_store::STATE_FAILED,
            };
            let err = error.map(|message| {
                let mut error = job_store::JobError::from_message(message);
                if let Some(code) = code {
                    error.code = code.to_string();
                }
                error
            });
            if let Err(e) = job_store::update_owned(dir, id, |r| {
                r.state = state.into();
                if !stage.is_empty() {
                    r.stage = stage.clone();
                }
                r.error = err.clone();
                r.result = result.cloned();
            }) {
                eprintln!("[jobs] job.json terminal: {e}");
            }
        }
        let _ = self.tx.send(ev);
    }
}

/// Убить процесс по pid (TerminateProcess на Windows). Pid берётся из учёта, пока хэндл процесса у
/// владельца открыт, поэтому переиспользован другим процессом быть не может. Не через sysinfo: на Windows он
/// зовёт taskkill.exe, а тот висит там, где завис WMI, и отмена ждёт конца процесса.
#[cfg(windows)]
pub(crate) fn kill_pid(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    // SAFETY: the handle is checked before use and closed after it.
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if handle.is_null() {
            return false;
        }
        let killed = TerminateProcess(handle, 1) != 0;
        CloseHandle(handle);
        killed
    }
}

#[cfg(not(windows))]
pub(crate) fn kill_pid(pid: u32) -> bool {
    let p = sysinfo::Pid::from_u32(pid);
    let mut sys = sysinfo::System::new().expect("sysinfo has Linux and macOS");
    sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[p]), true);
    sys.process(p).map(|pr| pr.kill()).unwrap_or(false)
}

thread_local! {
    static CURRENT: RefCell<Option<Arc<JobCtl>>> = const { RefCell::new(None) };
}

/// Привязка потока к джобе; при drop восстанавливает прежнюю.
pub struct Entered(Option<Arc<JobCtl>>);

impl Drop for Entered {
    fn drop(&mut self) {
        let prev = self.0.take();
        CURRENT.with(|c| *c.borrow_mut() = prev);
    }
}

/// Привязать текущий поток к джобе: её отмену видит `check_cancelled`, а запущенные из потока
/// процессы попадают в учёт джобы. Для потоков, порождённых телом джобы, звать явно.
pub fn enter(ctl: Arc<JobCtl>) -> Entered {
    let prev = CURRENT.with(|c| c.borrow_mut().replace(ctl));
    Entered(prev)
}

/// Джоба, к которой привязан текущий поток.
pub fn current() -> Option<Arc<JobCtl>> {
    CURRENT.with(|c| c.borrow().clone())
}

#[cfg_attr(not(test), expect(dead_code, reason = "cancellation check inside job bodies (queue stage)"))]
pub fn cancelled() -> bool {
    current().is_some_and(|c| c.is_cancelled())
}

/// The details of the failure the body of this thread's job is about to return: `{"code": ..}` and whatever
/// the window needs to offer a way out. They reach the job's `error` event and snapshot as `details`.
pub fn fail_details(details: Value) {
    if let Some(ctl) = current() {
        *ctl.failure.lock().unwrap_or_else(|p| p.into_inner()) = Some(details);
    }
}

type ResetAction = Arc<dyn Fn() -> bool + Send + Sync>;

#[derive(Default)]
struct RuntimeReset {
    action: Option<ResetAction>,
    requested: bool,
    fired: bool,
}

struct ResetGuard {
    ctl: Option<Arc<JobCtl>>,
    action: ResetAction,
}

impl Drop for ResetGuard {
    fn drop(&mut self) {
        let Some(ctl) = &self.ctl else { return };
        let mut slot = ctl.runtime_reset.lock().unwrap_or_else(|p| p.into_inner());
        if slot.action.as_ref().is_some_and(|action| Arc::ptr_eq(action, &self.action)) {
            slot.action = None;
        }
    }
}

/// Only the current engine call owns the child. Never wait for it to exit in the callback.
pub(crate) fn bind_runtime_reset(reset: impl Fn() -> bool + Send + Sync + 'static) -> impl Drop {
    let ctl = current();
    let action: ResetAction = Arc::new(reset);
    if let Some(job) = &ctl {
        job.runtime_reset.lock().unwrap_or_else(|p| p.into_inner()).action = Some(action.clone());
    }
    ResetGuard { ctl, action }
}

/// Calls `told` when the job of this thread is cancelled, at once if it already is. Outside a job it is never
/// called.
pub fn on_cancel(told: impl Fn() + Send + Sync + 'static) {
    let Some(ctl) = current() else { return };
    let mut waiting = ctl.on_cancel.lock().unwrap_or_else(|p| p.into_inner());
    if ctl.is_cancelled() {
        told();
    } else {
        waiting.push(Box::new(told));
    }
}

/// What this thread's job points at if the watchdog stops it: asked at that moment, while the body still runs.
pub fn on_stall(symptoms: impl Fn() -> Vec<Value> + Send + Sync + 'static) {
    let Some(ctl) = current() else { return };
    *ctl.on_stall.lock().unwrap_or_else(|p| p.into_inner()) = Some(Box::new(symptoms));
}

/// Cooperative cancellation point: Err(CANCELLED) when this thread's job was cancelled.
#[cfg_attr(not(test), expect(dead_code, reason = "cancellation check inside job bodies (queue stage)"))]
pub fn check_cancelled() -> Result<(), String> {
    if cancelled() {
        Err(CANCELLED.to_string())
    } else {
        Ok(())
    }
}

fn child_hook(pid: u32, alive: bool) {
    let Some(ctl) = current() else { return };
    let mut set = ctl.children.lock().unwrap_or_else(|p| p.into_inner());
    if alive {
        set.insert(pid);
        if ctl.is_cancelled() {
            kill_pid(pid);
        }
    } else {
        set.remove(&pid);
    }
}

fn carry_current() -> Box<dyn FnOnce() -> Box<dyn std::any::Any> + Send> {
    let ctl = current();
    Box::new(move || Box::new(ctl.map(enter)))
}

struct Job {
    kind: JobKind,
    pid: Option<String>,
    info: Option<Value>,
    project_folders: Vec<ProjectIdentity>,
    ahead: bool,
    task: Option<String>,
    unit: Option<u32>,
    /// Taken out of the queue by a person and kept: it waits where it stood until it is restored.
    removed: bool,
    parked_at: usize,
    created_at: u64,
    started_at: Option<u64>,
    finished_at: Option<u64>,
    finished: Option<Instant>,
    status: JobStatus,
    result: Option<Value>,
    error: Option<String>,
    error_details: Option<Value>,
    ctl: Arc<JobCtl>,
    result_sender: Option<oneshot::Sender<Result<Value, String>>>, // разбудить ожидающего preview/original
}

#[derive(Default)]
struct Inner {
    /// The bodies of the jobs that wait, taken by the worker when their turn comes.
    bodies: HashMap<String, JobFn>,
    jobs: HashMap<String, Job>,
    queue: VecDeque<String>,
    running: Option<String>,
    /// The running picture is finished and no new one is taken.
    paused: bool,
}

impl Inner {
    /// Позиция в очереди = сколько джоб впереди (включая выполняемую).
    fn position(&self, id: &str) -> Option<usize> {
        let ahead = self.queue.iter().position(|x| x == id)?;
        Some(ahead + usize::from(self.running.is_some()))
    }

    fn announce_positions(&self) {
        for id in &self.queue {
            if let (Some(j), Some(pos)) = (self.jobs.get(id), self.position(id)) {
                j.ctl.publish_last(json!({ "type": "queued", "position": pos, "paused": self.paused }));
            }
        }
    }

    fn conflict(&self, pid: &str, class: &str) -> Option<(String, JobKind)> {
        self.jobs
            .iter()
            .find(|(_, j)| {
                !j.status.terminal() && j.pid.as_deref() == Some(pid) && j.kind.class() == Some(class)
            })
            .map(|(id, j)| (id.clone(), j.kind))
    }

    fn prune(&mut self) {
        self.jobs
            .retain(|_, j| !j.status.terminal() || j.finished.is_none_or(|t| t.elapsed() < HISTORY_TTL));
        let mut done: Vec<(u64, String)> = self
            .jobs
            .iter()
            .filter(|(_, j)| j.status.terminal())
            .map(|(id, j)| (j.finished_at.unwrap_or(0), id.clone()))
            .collect();
        if done.len() > HISTORY_TAIL {
            done.sort();
            for (_, id) in done.iter().take(done.len() - HISTORY_TAIL) {
                self.jobs.remove(id);
            }
        }
    }

    fn snapshot(&self, id: &str) -> Option<Value> {
        let j = self.jobs.get(id)?;
        let last = j.ctl.last.lock().map(|l| l.clone()).unwrap_or(None);
        let field = |k: &str| {
            last.as_ref()
                .filter(|v| v.get("type").and_then(Value::as_str) == Some("progress"))
                .and_then(|v| v.get(k).cloned())
                .unwrap_or(Value::Null)
        };
        let status = if j.removed { "removed" } else { j.status.as_str() };
        let mut v = json!({
            "id": id,
            "kind": j.kind.as_str(),
            "pid": j.pid,
            "task": j.task,
            "status": status,
            "cancelling": j.status == JobStatus::Running && j.ctl.is_cancelled(),
            "stage": field("stage"),
            "msg": field("msg"),
            "pct": field("pct"),
            "eta_s": match j.status {
                JobStatus::Done => json!(0),
                JobStatus::Running => field("eta_s"),
                _ => Value::Null,
            },
            "created_at": j.created_at,
            "started_at": j.started_at,
            "finished_at": j.finished_at,
        });
        if j.status == JobStatus::Running {
            for key in ["asset_read_bytes", "asset_read_bps", "step", "steps", "preview"] {
                let measured = field(key);
                if !measured.is_null() {
                    v[key] = measured;
                }
            }
        }
        if j.status == JobStatus::Queued && !j.removed {
            v["position"] = json!(self.position(id));
        }
        if let Some(info) = &j.info {
            v["info"] = info.clone();
        }
        if let Some(r) = &j.result {
            v["result"] = r.clone();
        }
        if let Some(e) = &j.error {
            v["error"] = json!(e);
        }
        if let Some(details) = &j.error_details {
            v["error_details"] = details.clone();
        }
        Some(v)
    }

    fn terminal_event(&self, id: &str) -> Option<Value> {
        let j = self.jobs.get(id)?;
        match j.status {
            JobStatus::Done => Some(json!({ "type": "done", "result": j.result, "eta_s": 0 })),
            JobStatus::Error => {
                let mut ev = json!({ "type": "error", "error": j.error.clone().unwrap_or_default() });
                if let Some(details) = &j.error_details {
                    ev["details"] = details.clone();
                }
                Some(ev)
            }
            JobStatus::Cancelled => Some(json!({ "type": "cancelled" })),
            _ => None,
        }
    }

    /// The jobs an order is about; a name the queue does not know is refused.
    fn targets(&self, target: &Target) -> Result<Vec<String>, QueueError> {
        match target {
            Target::Jobs(ids) => match ids.iter().find(|id| !self.jobs.contains_key(*id)) {
                Some(unknown) => Err(QueueError::NotFound(unknown.clone())),
                None => Ok(ids.clone()),
            },
            Target::Task(task) => {
                let ids: Vec<String> = self.jobs.iter().filter(|(_, j)| j.task.as_deref() == Some(task.as_str())).map(|(id, _)| id.clone()).collect();
                if ids.is_empty() {
                    Err(QueueError::NotFound(task.clone()))
                } else {
                    Ok(ids)
                }
            }
            Target::All => Ok(self.jobs.keys().cloned().collect()),
        }
    }

    /// A job that has not started ends as cancelled: it never runs.
    fn cancel_waiting(&mut self, id: &str) -> Option<UnitEnd> {
        let j = self.jobs.get_mut(id)?;
        j.status = JobStatus::Cancelled;
        j.removed = false;
        j.finished_at = Some(now_ms());
        j.finished = Some(Instant::now());
        j.ctl.finish(JobStatus::Cancelled, None, None, None, json!({ "type": "cancelled" }));
        if let Some(sender) = j.result_sender.take() {
            let _ = sender.send(Err(CANCELLED.to_string()));
        }
        let end = j.task.as_ref().map(|task| UnitEnd { task: task.clone(), index: j.unit, job_id: id.to_string(), status: "cancelled", result: None, error_code: None });
        self.queue.retain(|x| x != id);
        self.bodies.remove(id);
        end
    }

    fn waits(&self, id: &str) -> bool {
        self.jobs.get(id).is_some_and(|j| j.status == JobStatus::Queued && !j.removed)
    }
}

/// Подписка на события джобы: первое событие (терминал, если уже завершена, иначе последнее
/// известное) + канал дальнейших событий.
pub struct Subscription {
    pub first: Option<Value>,
    pub terminal: bool,
    pub rx: broadcast::Receiver<Value>,
}

#[derive(Clone)]
pub struct JobQueue {
    inner: Arc<Mutex<Inner>>,
    project_lookup: Option<ProjectLookup>,
    #[cfg(test)]
    pub(crate) test_inserting: Arc<tokio::sync::Notify>,
    wake: Arc<tokio::sync::Notify>,
    admission: Arc<std::sync::Mutex<Option<IdleAdmission>>>,
    stall: Arc<std::sync::Mutex<StallFn>>,
    units: Arc<std::sync::Mutex<Option<UnitObserver>>>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum IdleHoldError {
    Running,
    AlreadyHeld,
}

#[derive(Clone, serde::Serialize)]
pub(crate) struct IdleAdmissionOwner {
    pub(crate) plugin_id: String,
    pub(crate) sha256: String,
}

enum IdleAdmission {
    Reserved,
    Granted(IdleAdmissionOwner),
}

pub(crate) struct IdleAdmissionReservation {
    hold: IdleAdmissionHold,
    owner: IdleAdmissionOwner,
}

impl IdleAdmissionReservation {
    pub(crate) fn grant(self) -> IdleAdmissionHold {
        *self.hold.admission.lock().expect("queue admission lock") =
            Some(IdleAdmission::Granted(self.owner));
        changed("gpu_lease_held", &[]);
        self.hold
    }
}

pub(crate) struct IdleAdmissionHold {
    admission: Arc<std::sync::Mutex<Option<IdleAdmission>>>,
    wake: Arc<tokio::sync::Notify>,
}

impl Drop for IdleAdmissionHold {
    fn drop(&mut self) {
        let previous = self.admission.lock().expect("queue admission lock").take();
        self.wake.notify_one();
        if matches!(previous, Some(IdleAdmission::Granted(_))) {
            changed("gpu_lease_released", &[]);
        }
    }
}

fn tell_units(units: &std::sync::Mutex<Option<UnitObserver>>, ends: &[UnitEnd]) {
    let Some(observer) = units.lock().unwrap_or_else(|p| p.into_inner()).clone() else { return };
    for end in ends {
        if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| observer(end))).is_err() {
            tracing::error!(job_id = %end.job_id, "task observer panicked");
        }
    }
}

/// One announcement per change of the queue, with the jobs it touched; a progress tick is not one.
fn changed(why: &str, jobs: &[String]) {
    crate::app::publish(json!({ "changed": "queue", "why": why, "jobs": jobs }));
}

impl JobQueue {
    /// Создать очередь и запустить единственный воркер.
    pub fn new() -> Self {
        Self::start(None)
    }

    /// Observes work that ran, after its terminal event and before result delivery.
    /// Queued cancellations never reach the worker and do not notify this observer.
    /// Runs synchronously outside the queue lock; the worker continues when it returns.
    pub(crate) fn with_completion_observer(observer: impl Fn(&JobCompletion) + Send + Sync + 'static) -> Self {
        Self::start(Some(Arc::new(observer)))
    }

    fn start(observer: Option<CompletionObserver>) -> Self {
        dub_core::proc::set_hook(child_hook);
        dub_core::proc::set_carry(carry_current);
        let inner: Arc<Mutex<Inner>> = Arc::new(Mutex::new(Inner::default()));
        let wake = Arc::new(tokio::sync::Notify::new());
        let admission = Arc::new(std::sync::Mutex::new(None::<IdleAdmission>));
        let stall: Arc<std::sync::Mutex<StallFn>> = Arc::new(std::sync::Mutex::new(Arc::new(|| DEFAULT_STALL)));
        let units: Arc<std::sync::Mutex<Option<UnitObserver>>> = Arc::new(std::sync::Mutex::new(None));

        let worker_inner = inner.clone();
        let worker_wake = wake.clone();
        let worker_admission = admission.clone();
        let worker_stall = stall.clone();
        let worker_units = units.clone();
        tokio::spawn(async move {
            loop {
                // The head of the queue is read again after every job: what was put ahead meanwhile runs next.
                let next = {
                    let mut g = worker_inner.lock().await;
                    let mut next = None;
                    while !g.paused
                        && worker_admission.lock().expect("queue admission lock").is_none()
                    {
                        let Some(job_id) = g.queue.pop_front() else { break };
                        let body = g.bodies.remove(&job_id);
                        let picked = match g.jobs.get_mut(&job_id) {
                            Some(j) if j.status == JobStatus::Queued && !j.removed => {
                                j.status = JobStatus::Running;
                                j.started_at = Some(now_ms());
                                Some((j.ctl.clone(), j.kind))
                            }
                            _ => None, // отменена в очереди или удалена
                        };
                        if let (Some((ctl, kind)), Some(body)) = (picked, body) {
                            g.running = Some(job_id.clone());
                            g.announce_positions();
                            next = Some((job_id, body, ctl, kind));
                            break;
                        }
                    }
                    next
                };
                let Some((job_id, fn_, ctl, kind)) = next else {
                    worker_wake.notified().await;
                    continue;
                };
                changed("started", std::slice::from_ref(&job_id));
                ctl.mark_running();
                let after = {
                    let read = worker_stall.lock().unwrap_or_else(|p| p.into_inner()).clone();
                    read()
                };

                let ctl_p = ctl.clone();
                let progress: ProgressFn = Arc::new(move |ev: Value| ctl_p.progress(ev));
                let ctl_b = ctl.clone();
                // Тело джобы синхронное и тяжёлое -> в блокирующий пул, поток привязан к джобе.
                let mut blocking = tokio::task::spawn_blocking(move || {
                    let _entered = enter(ctl_b);
                    fn_(progress)
                });
                let check = (after / 10).clamp(Duration::from_millis(20), Duration::from_secs(5));
                let mut told_at: Option<Instant> = None;
                let mut stall_symptoms: Vec<Value> = Vec::new();
                let res = loop {
                    tokio::select! {
                        joined = &mut blocking => break joined.unwrap_or_else(|e| Err(format!("job panicked: {e}"))),
                        () = tokio::time::sleep(check) => match told_at {
                            None if ctl.silent_for() >= after => {
                                tracing::warn!("[ERROR] job {job_id} ({kind:?}) said nothing for {}s: stopping it", after.as_secs());
                                stall_symptoms = ctl.stall_symptoms();
                                ctl.stall();
                                told_at = Some(Instant::now());
                            }
                            Some(at) if at.elapsed() >= STALL_GRACE && !ctl.owns_runtime() => break Err(CANCELLED.to_string()),
                            _ => {}
                        },
                    }
                };
                let (completion, sender, stopped) = {
                    let mut g = worker_inner.lock().await;
                    g.running = None;
                    let failure = ctl.failure.lock().unwrap_or_else(|p| p.into_inner()).take();
                    // A deliberate child termination during load can surface as a broken pipe.
                    let forced = ctl.runtime_reset.lock().unwrap_or_else(|p| p.into_inner()).fired;
                    let exited = !forced && failure.as_ref().is_some_and(|details| details["code"] == ENGINE_PROCESS_EXITED);
                    let stalled = res.is_err() && ctl.stalled() && !exited && !forced;
                    let cancelled = res.is_err() && ctl.is_cancelled() && !stalled && !exited;
                    if let Some(j) = g.jobs.get_mut(&job_id) {
                        j.finished_at = Some(now_ms());
                        j.finished = Some(Instant::now());
                        let mut code: Option<String> = None;
                        let (status, err, ev) = if stalled {
                            let text = t!("queue-engine-stalled", seconds = after.as_secs().to_string());
                            j.error = Some(text.clone());
                            let mut details = json!({ "code": STALLED, "seconds": after.as_secs() });
                            if !stall_symptoms.is_empty() {
                                details["symptoms"] = Value::Array(std::mem::take(&mut stall_symptoms));
                            }
                            j.error_details = Some(details);
                            code = Some(STALLED.to_string());
                            let ev = json!({ "type": "error", "error": text, "details": j.error_details });
                            (JobStatus::Error, Some(text), ev)
                        } else if cancelled {
                            (JobStatus::Cancelled, None, json!({ "type": "cancelled" }))
                        } else {
                            match &res {
                                Ok(v) => {
                                    j.result = Some(v.clone());
                                    (JobStatus::Done, None, json!({ "type": "done", "result": v, "eta_s": 0 }))
                                }
                                Err(e) => {
                                    tracing::warn!("[ERROR] job {job_id} ({kind:?}) failed: {e}");
                                    j.error = Some(e.clone());
                                    j.error_details = failure;
                                    code = j.error_details.as_ref().and_then(|d| d.get("code")).and_then(Value::as_str).map(str::to_string);
                                    let mut ev = json!({ "type": "error", "error": e });
                                    if let Some(details) = &j.error_details {
                                        ev["details"] = details.clone();
                                    }
                                    (JobStatus::Error, Some(e.clone()), ev)
                                }
                            }
                        };
                        j.status = status;
                        ctl.finish(status, err.as_deref(), code.as_deref(), j.result.as_ref(), ev);
                        let completion = JobCompletion {
                            job_id: job_id.clone(),
                            kind,
                            status,
                            error: err,
                            pid: j.pid.clone(),
                        };
                        let unit = j.task.as_ref().map(|task| UnitEnd {
                            task: task.clone(),
                            index: j.unit,
                            job_id: job_id.clone(),
                            status: status.as_str(),
                            result: j.result.clone(),
                            error_code: code,
                        });
                        let sender = j.result_sender.take();
                        // under the lock: nobody reads the job as ended before its task has been told
                        if let Some(unit) = &unit {
                            tell_units(&worker_units, std::slice::from_ref(unit));
                        }
                        (Some(completion), sender, cancelled || stalled)
                    } else {
                        (None, None, false)
                    }
                };
                if let Some(completion) = &completion {
                    notify_completion(observer.as_ref(), completion);
                }
                if let Some(sender) = sender {
                    let _ = if stopped { sender.send(Err(CANCELLED.to_string())) } else { sender.send(res) };
                }
                let mut g = worker_inner.lock().await;
                g.announce_positions();
                g.prune();
                drop(g);
                changed("ended", std::slice::from_ref(&job_id));
            }
        });

        JobQueue {
            inner, project_lookup: None, wake, admission, stall, units,
            #[cfg(test)]
            test_inserting: Arc::new(tokio::sync::Notify::new()),
        }
    }

    pub(crate) fn set_project_lookup(&mut self, lookup: impl Fn(&str) -> Result<ProjectIdentity, ProjectAdmissionError> + Send + Sync + 'static) {
        self.project_lookup = Some(Arc::new(lookup));
    }

    fn project_folders(&self, pid: Option<&str>, info: Option<&Value>) -> Result<Vec<ProjectIdentity>, ProjectAdmissionError> {
        let Some(lookup) = &self.project_lookup else { return Ok(Vec::new()) };
        let project = info.and_then(|info| info.get("project")).and_then(Value::as_str);
        [pid, project.filter(|project| Some(*project) != pid)].into_iter().flatten().map(|id| lookup(id)).collect()
    }

    pub(crate) async fn with_project_activity<T: Send + 'static>(
        &self,
        pid: String,
        operation: impl FnOnce(&str, bool) -> Result<T, crate::projects::ProjectError> + Send + 'static,
    ) -> Result<Result<T, crate::projects::ProjectError>, tokio::task::JoinError> {
        let lookup = self.project_lookup.as_ref().expect("project activity requires a project lookup").clone();
        // Keep admission locked through the move even if the HTTP request is dropped.
        let guard = self.inner.clone().lock_owned().await;
        tokio::task::spawn_blocking(crate::app::carry(move || {
            let folder = lookup(&pid)?;
            let busy = guard.jobs.values().any(|job| {
                !job.removed && !job.status.terminal() && job.project_folders.contains(&folder)
            });
            operation(&pid, busy)
        })).await
    }

    #[cfg(test)]
    pub(crate) async fn hold_queue_for_test(&self) -> impl Sized + '_ {
        self.inner.lock().await
    }

    async fn insert(
        &self,
        meta: JobMeta,
        result_sender: Option<oneshot::Sender<Result<Value, String>>>,
        body: JobFn,
    ) -> Result<String, AdmissionError> {
        #[cfg(test)]
        self.test_inserting.notify_one();
        let mut g = self.inner.lock().await;
        let project_folders = self.project_folders(meta.pid.as_deref(), meta.info.as_ref()).map_err(AdmissionError::Project)?;
        g.prune();
        if let (Some(pid), Some(class)) = (meta.pid.as_deref(), meta.kind.class()) {
            if let Some((job_id, kind)) = g.conflict(pid, class) {
                return Err(AdmissionError::Queue(EnqueueError::Conflict { job_id, kind }));
            }
        }
        let job_id = new_job_id();
        let store_dir = match meta.store {
            Some((dir, args)) => {
                job_store::write_queued(&dir, meta.kind.as_str(), &args, &job_id)
                    .map_err(|detail| AdmissionError::Queue(EnqueueError::Store(detail)))?;
                Some((dir, job_id.clone()))
            }
            None => None,
        };
        let ctl = Arc::new(JobCtl::new(store_dir));
        g.jobs.insert(
            job_id.clone(),
            Job {
                kind: meta.kind,
                pid: meta.pid,
                info: meta.info,
                project_folders,
                ahead: meta.ahead,
                task: meta.task,
                unit: meta.unit,
                removed: false,
                parked_at: 0,
                created_at: now_ms(),
                started_at: None,
                finished_at: None,
                finished: None,
                status: JobStatus::Queued,
                result: None,
                error: None,
                error_details: None,
                ctl: ctl.clone(),
                result_sender,
            },
        );
        g.bodies.insert(job_id.clone(), body);
        if meta.ahead {
            // after the jobs put ahead before it, so two presses run in the order they were pressed
            let at = g.queue.iter().take_while(|id| g.jobs.get(*id).is_some_and(|j| j.ahead)).count();
            g.queue.insert(at, job_id.clone());
            g.announce_positions();
        } else {
            g.queue.push_back(job_id.clone());
            if let Some(pos) = g.position(&job_id) {
                ctl.publish_last(json!({ "type": "queued", "position": pos, "paused": g.paused }));
            }
        }
        drop(g);
        self.wake.notify_one();
        changed("queued", std::slice::from_ref(&job_id));
        Ok(job_id)
    }

    /// Поставить джобу в очередь; вернуть job_id. Персистентная джоба сначала пишет job.json. Её сохранения
    /// проекта — автора запроса, который её поставил (app::context::carry_job).
    pub async fn enqueue(&self, meta: JobMeta, fn_: JobFn) -> Result<String, EnqueueError> {
        self.enqueue_with_admission(meta, fn_).await.map_err(EnqueueError::from)
    }

    pub(crate) async fn enqueue_with_admission(&self, meta: JobMeta, fn_: JobFn) -> Result<String, AdmissionError> {
        self.insert(meta, None, Box::new(crate::app::carry_job(fn_))).await
    }

    /// Поставить джобу и получить oneshot-приёмник результата (для синхронного ожидания preview/original).
    pub async fn enqueue_awaitable(
        &self,
        meta: JobMeta,
        fn_: JobFn,
    ) -> Result<(String, oneshot::Receiver<Result<Value, String>>), EnqueueError> {
        let (res_tx, res_rx) = oneshot::channel();
        let job_id = self.insert(meta, Some(res_tx), Box::new(crate::app::carry_job(fn_))).await?;
        Ok((job_id, res_rx))
    }

    /// Подписаться на события джобы. None — джобы нет (или уже вытеснена из истории).
    pub async fn subscribe(&self, job_id: &str) -> Option<Subscription> {
        let g = self.inner.lock().await;
        let j = g.jobs.get(job_id)?;
        if let Some(ev) = g.terminal_event(job_id) {
            return Some(Subscription { first: Some(ev), terminal: true, rx: j.ctl.tx.subscribe() });
        }
        let last = j.ctl.last.lock().unwrap_or_else(|p| p.into_inner());
        let rx = j.ctl.tx.subscribe();
        Some(Subscription { first: last.clone(), terminal: false, rx })
    }

    pub async fn snapshot(&self, job_id: &str) -> Option<Value> {
        let mut g = self.inner.lock().await;
        g.prune();
        g.snapshot(job_id)
    }

    /// Ждать терминала не дольше `secs` и вернуть снапшот (long-poll).
    pub async fn wait(&self, job_id: &str, secs: u64) -> Option<Value> {
        let sub = self.subscribe(job_id).await?;
        if !sub.terminal {
            let mut rx = sub.rx;
            let deadline = tokio::time::Instant::now() + Duration::from_secs(secs.min(WAIT_LONGEST_SECS));
            loop {
                match tokio::time::timeout_at(deadline, rx.recv()).await {
                    Ok(Ok(ev)) if is_terminal_event(&ev) => break,
                    Ok(Ok(_)) | Ok(Err(broadcast::error::RecvError::Lagged(_))) => continue,
                    Ok(Err(_)) | Err(_) => break,
                }
            }
        }
        self.snapshot(job_id).await
    }

    /// Активные и недавние джобы (без кадр-джоб), новые сверху. `pid` — только этого проекта.
    pub async fn list(&self, pid: Option<&str>) -> Vec<Value> {
        let mut g = self.inner.lock().await;
        g.prune();
        let mut ids: Vec<(u64, String)> = g
            .jobs
            .iter()
            .filter(|(_, j)| pid.is_none() || j.pid.as_deref() == pid)
            .map(|(id, j)| (j.created_at, id.clone()))
            .collect();
        ids.sort_by(|a, b| b.cmp(a));
        ids.iter().filter_map(|(_, id)| g.snapshot(id)).collect()
    }

    /// Незавершённая джоба проекта (кроме кадр-джоб): id и вид.
    pub async fn active_for(&self, pid: &str) -> Option<(String, JobKind)> {
        let g = self.inner.lock().await;
        g.jobs
            .iter()
            .find(|(_, j)| !j.status.terminal() && j.pid.as_deref() == Some(pid))
            .map(|(id, j)| (id.clone(), j.kind))
    }

    pub async fn cancel(&self, job_id: &str) -> Result<Value, CancelError> {
        let mut g = self.inner.lock().await;
        let j = g.jobs.get(job_id).ok_or(CancelError::NotFound)?;
        match j.status {
            JobStatus::Queued => {
                let end = g.cancel_waiting(job_id);
                g.announce_positions();
                if let Some(end) = end {
                    tell_units(&self.units, &[end]);
                }
                drop(g);
                changed("cancelled", &[job_id.to_string()]);
                Ok(json!({ "id": job_id, "status": "cancelled" }))
            }
            JobStatus::Running => {
                j.ctl.request_cancel();
                drop(g);
                changed("cancelling", &[job_id.to_string()]);
                Ok(json!({ "id": job_id, "status": "cancelling" }))
            }
            _ => Err(CancelError::Finished),
        }
    }

    pub async fn remove(&self, job_id: &str) {
        self.inner.lock().await.jobs.remove(job_id);
    }

    /// How a task learns the end of its units. Told under the queue's lock: the observer does not call the queue.
    pub fn set_unit_observer(&self, observer: impl Fn(&UnitEnd) + Send + Sync + 'static) {
        *self.units.lock().unwrap_or_else(|p| p.into_inner()) = Some(Arc::new(observer));
    }

    /// The limit of silence of a running job, read when each job starts.
    pub fn set_stall(&self, limit: impl Fn() -> Duration + Send + Sync + 'static) {
        *self.stall.lock().unwrap_or_else(|p| p.into_inner()) = Arc::new(limit);
    }

    pub(crate) async fn try_hold_idle(
        &self,
        owner: IdleAdmissionOwner,
    ) -> Result<IdleAdmissionReservation, IdleHoldError> {
        let g = self.inner.lock().await;
        if g.running.is_some() {
            return Err(IdleHoldError::Running);
        }
        // Only the live guard can clear the flag; acquiring and dispatching share the queue lock.
        let mut admission = self.admission.lock().expect("queue admission lock");
        if admission.is_some() {
            return Err(IdleHoldError::AlreadyHeld);
        }
        *admission = Some(IdleAdmission::Reserved);
        Ok(IdleAdmissionReservation {
            hold: IdleAdmissionHold {
                admission: self.admission.clone(),
                wake: self.wake.clone(),
            },
            owner,
        })
    }

    /// Pause finishes the running job and takes no new one; resume goes on.
    pub async fn set_paused(&self, paused: bool) {
        let mut g = self.inner.lock().await;
        g.paused = paused;
        g.announce_positions();
        drop(g);
        self.wake.notify_one();
        changed(if paused { "paused" } else { "resumed" }, &[]);
    }

    /// Keep a loaded model between frames and between queued jobs, including paused work.
    pub(crate) async fn queue_empty_for_unload(&self) -> bool {
        let g = self.inner.lock().await;
        g.running.is_none() && g.queue.is_empty() && self.admission.lock().expect("queue admission lock").is_none()
    }

    /// The queue as a whole.
    pub async fn state(&self) -> Value {
        let g = self.inner.lock().await;
        let admission = self.admission.lock().expect("queue admission lock");
        let owner = match admission.as_ref() {
            Some(IdleAdmission::Granted(owner)) => Some(owner),
            Some(IdleAdmission::Reserved) | None => None,
        };
        json!({
            "paused": g.paused,
            "gpu_lease_owner": owner,
            "running": g.running,
            "cancelling": g.running.as_ref().and_then(|id| g.jobs.get(id)).is_some_and(|j| j.ctl.is_cancelled()),
            "waiting": g.queue.len(),
            "removed": g.jobs.values().filter(|j| j.removed).count(),
        })
    }

    /// The jobs of an order that stand in the queue; naming a job that does not is refused.
    fn waiting_of(g: &Inner, target: &Target) -> Result<Vec<String>, QueueError> {
        let ids = g.targets(target)?;
        if let Target::Jobs(_) = target {
            if let Some(id) = ids.iter().find(|id| !g.waits(id)) {
                return Err(QueueError::NotWaiting(id.clone()));
            }
            return Ok(ids);
        }
        let waiting: Vec<String> = ids.into_iter().filter(|id| g.waits(id)).collect();
        if waiting.is_empty() {
            return Err(QueueError::Nothing);
        }
        Ok(waiting)
    }

    /// Moves the waiting jobs of an order, keeping their order among themselves.
    pub async fn move_jobs(&self, target: &Target, to: MoveTo) -> Result<Vec<String>, QueueError> {
        let mut g = self.inner.lock().await;
        let ids = Self::waiting_of(&g, target)?;
        let moving: Vec<String> = g.queue.iter().filter(|id| ids.contains(*id)).cloned().collect();
        let before = g.queue.iter().take_while(|id| !ids.contains(*id)).count();
        let mut rest: VecDeque<String> = g.queue.iter().filter(|id| !ids.contains(*id)).cloned().collect();
        let at = match to {
            MoveTo::Top => 0,
            MoveTo::Up => before.saturating_sub(1),
            MoveTo::Down => (before + 1).min(rest.len()),
            MoveTo::Position(n) => n.min(rest.len()),
        };
        for (i, id) in moving.iter().enumerate() {
            rest.insert(at + i, id.clone());
        }
        g.queue = rest;
        if to == MoveTo::Top {
            for id in &moving {
                if let Some(j) = g.jobs.get_mut(id) {
                    j.ahead = true;
                }
            }
        }
        g.announce_positions();
        drop(g);
        changed("moved", &moving);
        Ok(moving)
    }

    /// Takes waiting jobs out of the queue and keeps them where they stood, until they are restored.
    pub async fn remove_waiting(&self, target: &Target) -> Result<Vec<String>, QueueError> {
        let mut g = self.inner.lock().await;
        let ids = Self::waiting_of(&g, target)?;
        let taken: Vec<(usize, String)> = g.queue.iter().enumerate().filter(|(_, id)| ids.contains(*id)).map(|(at, id)| (at, id.clone())).collect();
        for (at, id) in &taken {
            if let Some(j) = g.jobs.get_mut(id) {
                j.removed = true;
                j.parked_at = *at;
            }
        }
        g.queue.retain(|id| !ids.contains(id));
        g.announce_positions();
        drop(g);
        let taken: Vec<String> = taken.into_iter().map(|(_, id)| id).collect();
        changed("removed", &taken);
        Ok(taken)
    }

    /// Puts removed jobs back where they stood.
    pub async fn restore(&self, target: &Target) -> Result<Vec<String>, QueueError> {
        let mut g = self.inner.lock().await;
        let ids = g.targets(target)?;
        let is_removed = |g: &Inner, id: &String| g.jobs.get(id).is_some_and(|j| j.removed && j.status == JobStatus::Queued);
        if let Target::Jobs(_) = target {
            if let Some(id) = ids.iter().find(|id| !is_removed(&g, id)) {
                return Err(QueueError::NotRemoved(id.clone()));
            }
        }
        let mut back: Vec<(usize, String)> = ids.iter().filter(|id| is_removed(&g, id)).map(|id| (g.jobs[id].parked_at, id.clone())).collect();
        if back.is_empty() {
            return Err(QueueError::Nothing);
        }
        back.sort();
        let folders = back.iter().map(|(_, id)| {
            let job = &g.jobs[id];
            self.project_folders(job.pid.as_deref(), job.info.as_ref())
        }).collect::<Result<Vec<_>, _>>().map_err(QueueError::Project)?;
        for ((at, id), folders) in back.iter().zip(folders) {
            let place = (*at).min(g.queue.len());
            g.queue.insert(place, id.clone());
            let job = g.jobs.get_mut(id).expect("restoring a known job");
            job.project_folders = folders;
            job.removed = false;
        }
        g.announce_positions();
        drop(g);
        self.wake.notify_one();
        let back: Vec<String> = back.into_iter().map(|(_, id)| id).collect();
        changed("restored", &back);
        Ok(back)
    }

    pub(crate) async fn restart_runtime(&self, task: &str, job_id: &str) -> bool {
        let g = self.inner.lock().await;
        let Some(job) = g.jobs.get(job_id) else { return false };
        if g.running.as_deref() != Some(job_id) || job.status != JobStatus::Running || job.task.as_deref() != Some(task) || !job.ctl.is_cancelled() {
            return false;
        }
        // Keep the binding locked through dispatch: the engine must not return the child to the pool meanwhile.
        let mut slot = job.ctl.runtime_reset.lock().unwrap_or_else(|p| p.into_inner());
        if !slot.requested || slot.fired {
            return false;
        }
        let Some(reset) = slot.action.take() else { return false };
        if !reset() {
            slot.action = Some(reset);
            return false;
        }
        slot.fired = true;
        tracing::info!("ART_RESET {}", json!({ "task": task, "job": job_id }));
        true
    }

    /// Stops what an order names: what waits is cancelled at once; the picture in hand either goes on to its end
    /// (`now` false) or is told to stop at its next step.
    pub async fn stop(&self, target: &Target, now: bool) -> Result<Stopped, QueueError> {
        let mut g = self.inner.lock().await;
        let ids = g.targets(target)?;
        let mut stopped = Stopped { waiting_cancelled: Vec::new(), running_stopping: Vec::new(), running_finishing: Vec::new() };
        let mut ends = Vec::new();
        for id in &ids {
            let Some(j) = g.jobs.get(id) else { continue };
            match j.status {
                JobStatus::Queued => {
                    ends.extend(g.cancel_waiting(id));
                    stopped.waiting_cancelled.push(id.clone());
                }
                JobStatus::Running if now => {
                    j.ctl.request_cancel();
                    stopped.running_stopping.push(id.clone());
                }
                JobStatus::Running => stopped.running_finishing.push(id.clone()),
                _ => {}
            }
        }
        if stopped.waiting_cancelled.is_empty() && stopped.running_stopping.is_empty() && stopped.running_finishing.is_empty() {
            return Err(QueueError::Nothing);
        }
        g.announce_positions();
        tell_units(&self.units, &ends);
        drop(g);
        let touched: Vec<String> = stopped.waiting_cancelled.iter().chain(&stopped.running_stopping).cloned().collect();
        changed("stopped", &touched);
        Ok(stopped)
    }

    /// Drops the finished jobs from the history; what they made stays in the library.
    pub async fn clear_finished(&self) -> Vec<String> {
        self.clear_matching(|job| job.status.terminal()).await
    }

    pub(crate) async fn clear_done(&self, tasks: &HashSet<String>) -> Vec<String> {
        self.clear_matching(|job| {
            matches!(job.status, JobStatus::Done) && job.task.as_ref().is_none_or(|id| tasks.contains(id))
        }).await
    }

    /// Drops failed and cancelled jobs from the history; done jobs stay.
    pub async fn clear_errors(&self) -> Vec<String> {
        self.clear_matching(|job| matches!(job.status, JobStatus::Error | JobStatus::Cancelled)).await
    }

    async fn clear_matching(&self, eligible: impl Fn(&Job) -> bool) -> Vec<String> {
        let mut g = self.inner.lock().await;
        let gone: Vec<String> = g.jobs.iter()
            .filter(|(_, job)| eligible(job))
            .map(|(id, _)| id.clone()).collect();
        for id in &gone {
            g.jobs.remove(id);
        }
        drop(g);
        changed("cleared", &gone);
        gone
    }
}

impl Default for JobQueue {
    fn default() -> Self {
        Self::new()
    }
}

/// Терминальное ли событие SSE (после него поток закрывается).
pub fn is_terminal_event(ev: &Value) -> bool {
    matches!(ev.get("type").and_then(Value::as_str), Some("done" | "error" | "cancelled"))
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    /// Джоба, которая ждёт сигнала (или отмены) — держит воркер занятым.
    fn gated(rx: mpsc::Receiver<()>) -> JobFn {
        Box::new(move |p: ProgressFn| {
            p(json!({ "stage": "render", "msg": "step 1" }));
            loop {
                if rx.recv_timeout(Duration::from_millis(20)).is_ok() {
                    return Ok(json!({ "ok": true }));
                }
                check_cancelled()?;
            }
        })
    }

    async fn until_status(q: &JobQueue, id: &str, status: &str) -> Value {
        for _ in 0..500 {
            let s = q.snapshot(id).await.expect("snapshot");
            if s["status"] == status {
                return s;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("job {id} не дошла до {status}");
    }

    #[tokio::test]
    async fn duplicate_class_on_same_pid_conflicts() {
        let q = JobQueue::new();
        let (tx, rx) = mpsc::channel();
        let a = q.enqueue(JobMeta::new(JobKind::Train, Some("p1")), gated(rx)).await.unwrap();
        let dup = q.enqueue(JobMeta::new(JobKind::Train, Some("p1")), Box::new(|_| Ok(json!(1)))).await;
        match dup {
            Err(EnqueueError::Conflict { job_id, kind }) => {
                assert_eq!(job_id, a);
                assert_eq!(kind, JobKind::Train);
            }
            other => panic!("ожидался конфликт, получено {other:?}"),
        }
        // Другой класс и другой проект — ставятся.
        assert!(q.enqueue(JobMeta::new(JobKind::Image, Some("p1")), Box::new(|_| Ok(json!(1)))).await.is_ok());
        assert!(q.enqueue(JobMeta::new(JobKind::Train, Some("p2")), Box::new(|_| Ok(json!(1)))).await.is_ok());
        tx.send(()).unwrap();
        until_status(&q, &a, "done").await;
    }

    #[tokio::test]
    async fn cancel_queued_job_never_runs() {
        let q = JobQueue::new();
        let (tx, rx) = mpsc::channel();
        let first = q.enqueue(JobMeta::new(JobKind::Train, Some("p1")), gated(rx)).await.unwrap();
        until_status(&q, &first, "running").await;
        let ran = Arc::new(AtomicBool::new(false));
        let ran2 = ran.clone();
        let second = q
            .enqueue(
                JobMeta::new(JobKind::Train, Some("p2")),
                Box::new(move |_| {
                    ran2.store(true, Ordering::SeqCst);
                    Ok(json!(1))
                }),
            )
            .await
            .unwrap();
        let snap = q.snapshot(&second).await.unwrap();
        assert_eq!(snap["status"], "queued");
        assert_eq!(snap["position"], 1);
        assert_eq!(q.cancel(&second).await.unwrap()["status"], "cancelled");
        tx.send(()).unwrap();
        until_status(&q, &first, "done").await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!ran.load(Ordering::SeqCst));
        assert_eq!(q.snapshot(&second).await.unwrap()["status"], "cancelled");
        assert_eq!(q.cancel(&second).await, Err(CancelError::Finished));
    }

    #[tokio::test]
    async fn a_job_put_ahead_runs_before_the_jobs_that_wait_in_turn_and_after_those_put_ahead_before_it() {
        let q = JobQueue::new();
        let (tx, rx) = mpsc::channel();
        let first = q.enqueue(JobMeta::new(JobKind::Image, None), gated(rx)).await.unwrap();
        until_status(&q, &first, "running").await;
        let order = Arc::new(std::sync::Mutex::new(Vec::new()));
        let noting = |name: &'static str| -> JobFn {
            let order = order.clone();
            Box::new(move |_| {
                order.lock().unwrap().push(name);
                Ok(json!(name))
            })
        };
        let batch_one = q.enqueue(JobMeta::new(JobKind::Image, None), noting("batch 1")).await.unwrap();
        let batch_two = q.enqueue(JobMeta::new(JobKind::Image, None), noting("batch 2")).await.unwrap();
        let edit_one = q.enqueue(JobMeta::new(JobKind::Edit, None).ahead(), noting("edit 1")).await.unwrap();
        let edit_two = q.enqueue(JobMeta::new(JobKind::Edit, None).ahead(), noting("edit 2")).await.unwrap();
        let place = |id: String| {
            let q = q.clone();
            async move { q.snapshot(&id).await.unwrap()["position"].clone() }
        };
        assert_eq!([place(edit_one).await, place(edit_two).await, place(batch_one).await], [json!(1), json!(2), json!(3)]);
        tx.send(()).unwrap();
        until_status(&q, &batch_two, "done").await;
        assert_eq!(*order.lock().unwrap(), ["edit 1", "edit 2", "batch 1", "batch 2"]);
    }

    #[tokio::test]
    async fn a_cancelled_job_tells_its_body_at_once_and_a_failure_carries_its_details() {
        let q = JobQueue::new();
        let told = Arc::new(AtomicBool::new(false));
        let hears = told.clone();
        let waiting: JobFn = Box::new(move |_| {
            on_cancel(move || hears.store(true, Ordering::SeqCst));
            loop {
                check_cancelled()?;
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        let job = q.enqueue(JobMeta::new(JobKind::Image, None).with_info(json!({ "prompt": "kite" })), waiting).await.unwrap();
        until_status(&q, &job, "running").await;
        assert_eq!(q.snapshot(&job).await.unwrap()["info"]["prompt"], "kite");
        q.cancel(&job).await.unwrap();
        assert!(told.load(Ordering::SeqCst), "the body is told inside the cancel call");
        until_status(&q, &job, "cancelled").await;

        let failing: JobFn = Box::new(|_| {
            fail_details(json!({ "code": "geometry_refused", "alternative": { "width": 64, "height": 64 } }));
            Err("the size does not suit the model".into())
        });
        let job = q.enqueue(JobMeta::new(JobKind::Image, None), failing).await.unwrap();
        until_status(&q, &job, "error").await;
        let ended = q.snapshot(&job).await.unwrap();
        assert_eq!(ended["error_details"]["alternative"]["width"], 64);
        assert_eq!(q.subscribe(&job).await.unwrap().first.unwrap()["details"]["code"], "geometry_refused");
    }

    #[tokio::test]
    async fn cancel_running_job_is_cooperative() {
        let q = JobQueue::new();
        let (_tx, rx) = mpsc::channel();
        let id = q.enqueue(JobMeta::new(JobKind::Train, Some("p1")), gated(rx)).await.unwrap();
        until_status(&q, &id, "running").await;
        assert_eq!(q.cancel(&id).await.unwrap()["status"], "cancelling");
        until_status(&q, &id, "cancelled").await;
    }

    #[tokio::test]
    async fn cancel_kills_tracked_child_process() {
        let q = JobQueue::new();
        let id = q
            .enqueue(
                JobMeta::new(JobKind::Train, Some("p1")),
                Box::new(|p: ProgressFn| {
                    p(json!({ "stage": "separate" }));
                    let mut cmd = if cfg!(windows) {
                        let mut c = std::process::Command::new("ping");
                        c.args(["-n", "60", "127.0.0.1"]);
                        c
                    } else {
                        let mut c = std::process::Command::new("sleep");
                        c.arg("60");
                        c
                    };
                    let _ = dub_core::proc::output(&mut cmd);
                    check_cancelled()?;
                    Ok(json!("процесс не убит"))
                }),
            )
            .await
            .unwrap();
        for _ in 0..500 {
            let s = q.snapshot(&id).await.unwrap();
            if s["stage"] == "separate" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        tokio::time::sleep(Duration::from_millis(300)).await; // процесс успел стартовать и попасть в учёт
        let t0 = Instant::now();
        q.cancel(&id).await.unwrap();
        until_status(&q, &id, "cancelled").await;
        assert!(t0.elapsed() < Duration::from_secs(5), "отмена ждала завершения процесса");
    }

    #[tokio::test]
    async fn late_subscriber_gets_last_progress_then_terminal_from_history() {
        let q = JobQueue::new();
        let (tx, rx) = mpsc::channel();
        let id = q.enqueue(JobMeta::new(JobKind::Train, Some("p1")), gated(rx)).await.unwrap();
        let mut first = None;
        for _ in 0..500 {
            let sub = q.subscribe(&id).await.unwrap();
            if sub.first.as_ref().and_then(|v| v.get("type")).and_then(Value::as_str) == Some("progress") {
                first = sub.first;
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let first = first.expect("поздний подписчик не получил прогресс");
        assert_eq!(first["stage"], "render");
        tx.send(()).unwrap();
        until_status(&q, &id, "done").await;
        // Два подписчика подряд после терминала — оба видят результат (история, а не удаление).
        for _ in 0..2 {
            let sub = q.subscribe(&id).await.unwrap();
            assert!(sub.terminal);
            assert_eq!(sub.first.unwrap()["result"]["ok"], true);
        }
        let listed = q.list(Some("p1")).await;
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["kind"], "train");
    }

    #[tokio::test]
    async fn wait_returns_on_terminal_or_deadline() {
        let q = JobQueue::new();
        let (tx, rx) = mpsc::channel();
        let id = q.enqueue(JobMeta::new(JobKind::Image, Some("p1")), gated(rx)).await.unwrap();
        let snap = q.wait(&id, 0).await.unwrap();
        assert_ne!(snap["status"], "done");
        tx.send(()).unwrap();
        let snap = q.wait(&id, 5).await.unwrap();
        assert_eq!(snap["status"], "done");
    }

    fn noting(order: &Arc<std::sync::Mutex<Vec<&'static str>>>, name: &'static str) -> JobFn {
        let order = order.clone();
        Box::new(move |_| {
            order.lock().unwrap().push(name);
            Ok(json!(name))
        })
    }

    async fn waiting_behind_a_gate(q: &JobQueue) -> (mpsc::Sender<()>, String) {
        let (tx, rx) = mpsc::channel();
        let first = q.enqueue(JobMeta::new(JobKind::Image, None), gated(rx)).await.unwrap();
        until_status(q, &first, "running").await;
        (tx, first)
    }

    #[tokio::test]
    async fn unload_requires_no_running_or_waiting_jobs() {
        let q = JobQueue::new();
        assert!(q.queue_empty_for_unload().await);
        let (tx, first) = waiting_behind_a_gate(&q).await;
        assert!(!q.queue_empty_for_unload().await);
        q.set_paused(true).await;
        let next = q.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!(2)))).await.unwrap();
        tx.send(()).unwrap();
        until_status(&q, &first, "done").await;
        assert!(!q.queue_empty_for_unload().await);
        q.set_paused(false).await;
        until_status(&q, &next, "done").await;
        assert!(q.queue_empty_for_unload().await);
    }

    #[tokio::test]
    async fn idle_admission_hold() {
        let owner = || IdleAdmissionOwner { plugin_id: "fixture".into(), sha256: "a".repeat(64) };
        let q = JobQueue::new();
        let (tx, first) = waiting_behind_a_gate(&q).await;
        let before = q.state().await;
        let refused = q.try_hold_idle(owner()).await.err();
        let after = q.state().await;
        tx.send(()).unwrap();
        assert_eq!(refused, Some(IdleHoldError::Running));
        assert_eq!(before, after);
        until_status(&q, &first, "done").await;

        let reservation = q.try_hold_idle(owner()).await.unwrap();
        let before = q.state().await;
        assert_eq!(q.try_hold_idle(owner()).await.err(), Some(IdleHoldError::AlreadyHeld));
        assert_eq!(q.state().await, before);
        assert_eq!(before["gpu_lease_owner"], Value::Null);
        let hold = reservation.grant();
        assert_eq!(q.state().await["gpu_lease_owner"]["plugin_id"], "fixture");
        q.set_paused(true).await;
        let second = q.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!(2)))).await.unwrap();
        q.set_paused(false).await;
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(q.state().await["paused"], false);
        let queued = q.subscribe(&second).await.unwrap().first.unwrap();
        assert_eq!(queued["type"], "queued");
        assert_eq!(queued["paused"], false);
        drop(hold);
        until_status(&q, &second, "done").await;

        let hold = q.try_hold_idle(owner()).await.unwrap();
        q.set_paused(true).await;
        let third = q.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!(3)))).await.unwrap();
        drop(hold);
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(q.state().await["paused"], true);
        assert_eq!(q.snapshot(&third).await.unwrap()["status"], "queued");
        q.set_paused(false).await;
        until_status(&q, &third, "done").await;
    }

    #[tokio::test]
    async fn idle_admission_hold_keeps_other_tasks_queued_after_batch_stop() {
        let q = JobQueue::new();
        q.set_paused(true).await;
        let hold = q.try_hold_idle(IdleAdmissionOwner {
            plugin_id: "fixture".into(),
            sha256: "a".repeat(64),
        }).await.unwrap();
        let mut batch = Vec::new();
        for index in 0..2 {
            let meta = JobMeta::new(JobKind::Image, None).with_task("batch").with_unit(index);
            batch.push(q.enqueue(meta, Box::new(|_| Ok(json!(1)))).await.unwrap());
        }
        let meta = JobMeta::new(JobKind::Image, None).with_task("other").with_unit(0);
        let other = q.enqueue(meta, Box::new(|_| Ok(json!(2)))).await.unwrap();

        let stopped = q.stop(&Target::Task("batch".into()), true).await.unwrap();
        assert_eq!(stopped.waiting_cancelled.len(), batch.len());
        assert!(stopped.running_stopping.is_empty());
        assert!(stopped.running_finishing.is_empty());
        for id in batch {
            assert!(stopped.waiting_cancelled.contains(&id));
            assert_eq!(q.snapshot(&id).await.unwrap()["status"], "cancelled");
        }
        assert_eq!(q.state().await["paused"], true);

        q.set_paused(false).await;
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(q.state().await["paused"], false);
        assert_eq!(q.snapshot(&other).await.unwrap()["status"], "queued");

        drop(hold);
        until_status(&q, &other, "done").await;
    }

    #[tokio::test]
    async fn a_paused_queue_finishes_the_job_in_hand_and_takes_no_new_one_until_it_is_resumed() {
        let q = JobQueue::new();
        let (tx, first) = waiting_behind_a_gate(&q).await;
        let order = Arc::new(std::sync::Mutex::new(Vec::new()));
        let second = q.enqueue(JobMeta::new(JobKind::Image, None), noting(&order, "second")).await.unwrap();
        q.set_paused(true).await;
        assert_eq!(q.state().await["paused"], true);
        tx.send(()).unwrap();
        until_status(&q, &first, "done").await;
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(q.snapshot(&second).await.unwrap()["status"], "queued");
        assert!(order.lock().unwrap().is_empty());
        q.set_paused(false).await;
        until_status(&q, &second, "done").await;
        assert_eq!(*order.lock().unwrap(), ["second"]);
    }

    #[tokio::test]
    async fn a_waiting_job_moves_to_the_top_a_place_or_a_position_and_a_job_in_hand_does_not_move() {
        let q = JobQueue::new();
        let (tx, first) = waiting_behind_a_gate(&q).await;
        let order = Arc::new(std::sync::Mutex::new(Vec::new()));
        let mut ids = Vec::new();
        for name in ["a", "b", "c", "d"] {
            ids.push(q.enqueue(JobMeta::new(JobKind::Image, None), noting(&order, name)).await.unwrap());
        }
        let place = |id: &String| Target::Jobs(vec![id.clone()]);
        q.move_jobs(&place(&ids[2]), MoveTo::Top).await.unwrap();
        q.move_jobs(&place(&ids[0]), MoveTo::Down).await.unwrap();
        q.move_jobs(&place(&ids[3]), MoveTo::Up).await.unwrap();
        q.move_jobs(&place(&ids[1]), MoveTo::Position(1)).await.unwrap();
        assert_eq!(q.snapshot(&ids[2]).await.unwrap()["position"], 1);
        assert_eq!(q.move_jobs(&place(&first), MoveTo::Top).await, Err(QueueError::NotWaiting(first.clone())));
        assert_eq!(q.move_jobs(&place(&"nothing".to_string()), MoveTo::Top).await, Err(QueueError::NotFound("nothing".into())));
        tx.send(()).unwrap();
        until_status(&q, &ids[0], "done").await;
        until_status(&q, &ids[1], "done").await;
        until_status(&q, &ids[3], "done").await;
        assert_eq!(*order.lock().unwrap(), ["c", "b", "d", "a"]);
    }

    #[tokio::test]
    async fn a_removed_job_waits_outside_the_queue_and_comes_back_where_it_stood() {
        let q = JobQueue::new();
        let (tx, first) = waiting_behind_a_gate(&q).await;
        let order = Arc::new(std::sync::Mutex::new(Vec::new()));
        let mut ids = Vec::new();
        for name in ["a", "b", "c"] {
            ids.push(q.enqueue(JobMeta::new(JobKind::Image, None), noting(&order, name)).await.unwrap());
        }
        q.remove_waiting(&Target::Jobs(vec![ids[1].clone()])).await.unwrap();
        assert_eq!(q.snapshot(&ids[1]).await.unwrap()["status"], "removed");
        assert_eq!(q.state().await["removed"], 1);
        assert_eq!(q.snapshot(&ids[2]).await.unwrap()["position"], 2);
        assert_eq!(q.remove_waiting(&Target::Jobs(vec![first.clone()])).await, Err(QueueError::NotWaiting(first.clone())));
        assert_eq!(q.restore(&Target::Jobs(vec![ids[0].clone()])).await, Err(QueueError::NotRemoved(ids[0].clone())));
        tx.send(()).unwrap();
        until_status(&q, &ids[2], "done").await;
        assert_eq!(*order.lock().unwrap(), ["a", "c"]);
        assert_eq!(q.snapshot(&ids[1]).await.unwrap()["status"], "removed");
        q.restore(&Target::Jobs(vec![ids[1].clone()])).await.unwrap();
        until_status(&q, &ids[1], "done").await;
        assert_eq!(*order.lock().unwrap(), ["a", "c", "b"]);
    }

    #[tokio::test]
    async fn stopping_a_task_after_the_job_in_hand_lets_it_end_and_cancels_the_rest() {
        let q = JobQueue::new();
        let (tx, rx) = mpsc::channel();
        let mut ids = vec![q.enqueue(JobMeta::new(JobKind::Image, None).with_task("t1"), gated(rx)).await.unwrap()];
        until_status(&q, &ids[0], "running").await;
        for _ in 0..3 {
            ids.push(q.enqueue(JobMeta::new(JobKind::Image, None).with_task("t1"), Box::new(|_| Ok(json!(1)))).await.unwrap());
        }
        let other = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("t2"), Box::new(|_| Ok(json!(2)))).await.unwrap();
        let stopped = q.stop(&Target::Task("t1".into()), false).await.unwrap();
        assert_eq!((stopped.waiting_cancelled.len(), stopped.running_finishing.len(), stopped.running_stopping.len()), (3, 1, 0));
        assert_eq!(q.snapshot(&ids[0]).await.unwrap()["cancelling"], false);
        tx.send(()).unwrap();
        until_status(&q, &ids[0], "done").await;
        for id in &ids[1..] {
            assert_eq!(q.snapshot(id).await.unwrap()["status"], "cancelled");
        }
        until_status(&q, &other, "done").await;
        assert_eq!(q.stop(&Target::Task("t1".into()), false).await, Err(QueueError::Nothing));
    }

    #[tokio::test]
    async fn stalled_runtime_stays_addressable_until_forced_restart_and_the_next_job_is_independent() {
        let q = JobQueue::new();
        let (bound, ready) = tokio::sync::oneshot::channel();
        let (release, wait) = mpsc::channel();
        let attempts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let calls = attempts.clone();
        let first = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("first"), Box::new(move |_| {
            let ctl = current().unwrap();
            let guard = bind_runtime_reset(move || calls.fetch_add(1, Ordering::SeqCst) > 0);
            ctl.stall();
            assert!(ctl.owns_runtime());
            bound.send(()).unwrap();
            wait.recv_timeout(Duration::from_secs(10)).unwrap();
            drop(guard);
            assert!(ctl.owns_runtime(), "the replacement must finish before the next launch");
            Err(CANCELLED.into())
        })).await.unwrap();
        ready.await.unwrap();
        let next = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("next"),
            Box::new(|_| Ok(json!("kept")))).await.unwrap();
        assert!(!q.restart_runtime("first", &first).await, "the watchdog alone is not user authorization");
        q.stop(&Target::Task("first".into()), true).await.unwrap();
        assert!(!q.restart_runtime("first", &first).await, "a failed reset can be tried again");
        assert!(q.restart_runtime("first", &first).await);
        assert!(!q.restart_runtime("first", &first).await);
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
        assert_eq!(q.snapshot(&next).await.unwrap()["status"], "queued");
        release.send(()).unwrap();
        until_status(&q, &first, "cancelled").await;
        assert_eq!(until_status(&q, &next, "done").await["result"], "kept");
        assert!(!q.restart_runtime("first", &first).await);
    }

    #[tokio::test]
    async fn a_finished_engine_call_cannot_be_reset_while_the_job_is_still_running() {
        let q = JobQueue::new();
        let (finished, ready) = tokio::sync::oneshot::channel();
        let (release, wait) = std::sync::mpsc::channel();
        let body: JobFn = Box::new(move |_| {
            drop(bind_runtime_reset(|| panic!("stale engine call")));
            finished.send(()).unwrap();
            wait.recv_timeout(Duration::from_secs(10)).unwrap();
            Err(CANCELLED.to_string())
        });
        let id = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("t"), body).await.unwrap();
        ready.await.unwrap();
        let other = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("other"), Box::new(|_| Ok(json!(1)))).await.unwrap();
        q.stop(&Target::Task("t".into()), true).await.unwrap();
        assert!(!q.restart_runtime("t", &id).await);
        release.send(()).unwrap();
        until_status(&q, &other, "done").await;
        assert!(!q.restart_runtime("t", &id).await);
    }

    #[tokio::test]
    async fn stopping_a_task_now_shows_cancelling_until_the_body_has_stopped() {
        let q = JobQueue::new();
        let slow: JobFn = Box::new(|_| {
            while !cancelled() {
                std::thread::sleep(Duration::from_millis(5));
            }
            std::thread::sleep(Duration::from_millis(150));
            Err(CANCELLED.to_string())
        });
        let running = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("t"), slow).await.unwrap();
        let waiting = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("t"), Box::new(|_| Ok(json!(1)))).await.unwrap();
        until_status(&q, &running, "running").await;
        let stopped = q.stop(&Target::Task("t".into()), true).await.unwrap();
        assert_eq!((stopped.waiting_cancelled, stopped.running_stopping), (vec![waiting.clone()], vec![running.clone()]));
        let snap = q.snapshot(&running).await.unwrap();
        assert_eq!((snap["status"].as_str(), snap["cancelling"].as_bool()), (Some("running"), Some(true)));
        assert_eq!(q.state().await["cancelling"], true);
        until_status(&q, &running, "cancelled").await;
        assert_eq!(q.snapshot(&running).await.unwrap()["cancelling"], false);
    }

    #[tokio::test]
    async fn the_job_stream_carries_only_the_six_types_the_window_reads() {
        const KNOWN: [&str; 6] = ["queued", "running", "progress", "done", "error", "cancelled"];
        async fn drain(sub: Subscription) -> Vec<String> {
            let mut rx = sub.rx;
            let mut types: Vec<String> = sub.first.iter().filter_map(|e| e["type"].as_str().map(String::from)).collect();
            while let Ok(Ok(ev)) = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await {
                types.push(ev["type"].as_str().unwrap_or_default().to_string());
                if is_terminal_event(&ev) {
                    break;
                }
            }
            types
        }
        let q = JobQueue::new();
        let (_tx, running) = waiting_behind_a_gate(&q).await;
        let removed = q.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!(1)))).await.unwrap();
        let running_sub = q.subscribe(&running).await.unwrap();
        let removed_sub = q.subscribe(&removed).await.unwrap();
        q.remove_waiting(&Target::Jobs(vec![removed.clone()])).await.unwrap();
        q.restore(&Target::Jobs(vec![removed.clone()])).await.unwrap();
        q.cancel(&running).await.unwrap();
        let running_types = drain(running_sub).await;
        until_status(&q, &removed, "done").await;
        let removed_types = drain(removed_sub).await;
        for t in running_types.iter().chain(&removed_types) {
            assert!(KNOWN.contains(&t.as_str()), "unknown event type {t}");
        }
        assert_eq!(running_types.last().map(String::as_str), Some("cancelled"));

        let slow: JobFn = Box::new(|_| {
            while !cancelled() {
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(CANCELLED.to_string())
        });
        let now = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("n"), slow).await.unwrap();
        until_status(&q, &now, "running").await;
        let now_sub = q.subscribe(&now).await.unwrap();
        q.stop(&Target::Task("n".into()), true).await.unwrap();
        let now_types = drain(now_sub).await;
        assert!(now_types.iter().all(|t| KNOWN.contains(&t.as_str())), "{now_types:?}");
    }

    #[tokio::test]
    async fn cancelling_everything_reaches_the_running_job_and_every_waiting_one() {
        let q = JobQueue::new();
        let (_tx, first) = waiting_behind_a_gate(&q).await;
        let second = q.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!(1)))).await.unwrap();
        let stopped = q.stop(&Target::All, true).await.unwrap();
        assert_eq!((stopped.waiting_cancelled.len(), stopped.running_stopping.len()), (1, 1));
        until_status(&q, &first, "cancelled").await;
        assert_eq!(q.snapshot(&second).await.unwrap()["status"], "cancelled");
        assert_eq!(q.stop(&Target::All, true).await, Err(QueueError::Nothing));
    }

    #[tokio::test]
    async fn clearing_the_history_drops_finished_jobs_and_keeps_the_waiting_ones() {
        let q = JobQueue::new();
        let (tx, first) = waiting_behind_a_gate(&q).await;
        let waiting = q.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!(1)))).await.unwrap();
        let cancelled = q.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!(1)))).await.unwrap();
        q.cancel(&cancelled).await.unwrap();
        let gone = q.clear_finished().await;
        assert_eq!(gone, std::slice::from_ref(&cancelled));
        assert!(q.snapshot(&cancelled).await.is_none());
        assert!(q.snapshot(&waiting).await.is_some() && q.snapshot(&first).await.is_some());
        tx.send(()).unwrap();
        until_status(&q, &waiting, "done").await;
    }

    #[tokio::test]
    async fn a_job_that_says_nothing_is_stopped_as_stalled_and_the_queue_goes_on() {
        let q = JobQueue::new();
        q.set_stall(|| Duration::from_millis(150));
        let folder = tempfile::tempdir().unwrap();
        let silent: JobFn = Box::new(|p| {
            p(json!({ "stage": "loading" }));
            loop {
                check_cancelled()?;
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        let stuck = q.enqueue(JobMeta::new(JobKind::Image, None).stored(folder.path().to_path_buf(), json!({})), silent).await.unwrap();
        let next = q.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!(1)))).await.unwrap();
        let ended = until_status(&q, &stuck, "error").await;
        assert_eq!(ended["error_details"]["code"], STALLED);
        assert_eq!(ended["cancelling"], false);
        let record = job_store::read(folder.path()).unwrap().unwrap();
        assert_eq!((record.state.as_str(), record.error.map(|error| error.code)), ("failed", Some(STALLED.to_string())));
        until_status(&q, &next, "done").await;
    }

    #[tokio::test]
    async fn a_task_of_four_stopped_after_the_second_has_two_done_and_two_cancelled() {
        let q = JobQueue::new();
        let first = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("t"), Box::new(|_| Ok(json!(0)))).await.unwrap();
        until_status(&q, &first, "done").await;
        let (tx, rx) = mpsc::channel();
        let second = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("t"), gated(rx)).await.unwrap();
        until_status(&q, &second, "running").await;
        let rest = [
            q.enqueue(JobMeta::new(JobKind::Image, None).with_task("t"), Box::new(|_| Ok(json!(2)))).await.unwrap(),
            q.enqueue(JobMeta::new(JobKind::Image, None).with_task("t"), Box::new(|_| Ok(json!(3)))).await.unwrap(),
        ];
        q.stop(&Target::Task("t".into()), false).await.unwrap();
        tx.send(()).unwrap();
        until_status(&q, &second, "done").await;
        assert_eq!(q.snapshot(&first).await.unwrap()["status"], "done");
        for id in &rest {
            assert_eq!(q.snapshot(id).await.unwrap()["status"], "cancelled");
        }
    }

    #[tokio::test]
    async fn every_change_of_the_queue_is_announced_with_the_jobs_it_touched() {
        let mut events = crate::app::subscribe_events();
        let q = JobQueue::new();
        let (tx, first) = waiting_behind_a_gate(&q).await;
        let second = q.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!(1)))).await.unwrap();
        let mut told: Vec<(String, Vec<String>)> = Vec::new();
        q.move_jobs(&Target::Jobs(vec![second.clone()]), MoveTo::Top).await.unwrap();
        q.remove_waiting(&Target::Jobs(vec![second.clone()])).await.unwrap();
        q.restore(&Target::Jobs(vec![second.clone()])).await.unwrap();
        q.stop(&Target::Jobs(vec![second.clone()]), true).await.unwrap();
        tx.send(()).unwrap();
        until_status(&q, &first, "done").await;
        loop {
            match tokio::time::timeout(Duration::from_secs(5), events.recv()).await {
                Ok(Ok(text)) => {
                    let event: Value = serde_json::from_str(&text).unwrap();
                    let jobs: Vec<String> = event["jobs"].as_array().into_iter().flatten().filter_map(|id| id.as_str().map(str::to_string)).collect();
                    if event["changed"] == "queue" && (jobs.contains(&first) || jobs.contains(&second)) {
                        told.push((event["why"].as_str().unwrap().to_string(), jobs));
                    }
                    if told.iter().any(|(why, jobs)| why == "ended" && jobs.contains(&first)) {
                        break;
                    }
                }
                Ok(Err(tokio::sync::broadcast::error::RecvError::Lagged(_))) => continue,
                other => panic!("the announcements stopped: {other:?}"),
            }
        }
        let whys = |id: &String| told.iter().filter(|(_, jobs)| jobs.contains(id)).map(|(why, _)| why.as_str()).collect::<Vec<_>>();
        assert_eq!(whys(&first), ["queued", "started", "ended"]);
        assert_eq!(whys(&second), ["queued", "moved", "removed", "restored", "stopped"]);
    }

    #[tokio::test]
    async fn a_job_that_keeps_reporting_is_not_stalled() {
        let q = JobQueue::new();
        q.set_stall(|| Duration::from_millis(150));
        let busy: JobFn = Box::new(|p| {
            for step in 0..40 {
                p(json!({ "stage": "sampling", "step": step }));
                std::thread::sleep(Duration::from_millis(10));
            }
            Ok(json!(1))
        });
        let id = q.enqueue(JobMeta::new(JobKind::Image, None), busy).await.unwrap();
        until_status(&q, &id, "done").await;
    }

    #[test]
    fn the_seconds_left_come_from_the_measured_steps_and_are_absent_before_two_were_seen() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let mut clock = EtaClock::default();
        assert_eq!(clock.observe(0, 10, at(0)), None);
        assert_eq!(clock.observe(1, 10, at(1000)), None);
        assert_eq!(clock.observe(2, 10, at(2000)), Some(8.0));
        assert_eq!(clock.observe(3, 10, at(3000)), Some(7.0));
        let slower = clock.observe(4, 10, at(5000)).unwrap();
        assert!((slower - 6.0 * 1.3).abs() < 1e-9, "{slower}");
        assert_eq!(clock.observe(10, 10, at(11_000)).map(|left| left == 0.0), Some(true));
        assert_eq!(clock.observe(1, 10, at(12_000)), None);
        assert_eq!(clock.observe(11, 10, at(12_500)), None);
    }

    #[tokio::test]
    async fn the_snapshot_of_a_sampling_job_carries_the_seconds_left_after_two_steps() {
        let q = JobQueue::new();
        let (tx, rx) = mpsc::channel();
        let body: JobFn = Box::new(move |p| {
            for step in 1..=3u64 {
                p(json!({ "stage": "sampling", "step": step, "steps": 9, "preview": step * 4 }));
                std::thread::sleep(Duration::from_millis(20));
            }
            rx.recv_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?;
            Ok(json!(1))
        });
        let id = q.enqueue(JobMeta::new(JobKind::Image, None), body).await.unwrap();
        for _ in 0..300 {
            if q.snapshot(&id).await.unwrap()["eta_s"].is_number() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let live = q.snapshot(&id).await.unwrap();
        assert!(live["eta_s"].is_number());
        assert_eq!(live["steps"], 9);
        assert_eq!(live["preview"], live["step"].as_u64().unwrap() * 4);
        tx.send(()).unwrap();
        until_status(&q, &id, "done").await;
        assert_eq!(q.snapshot(&id).await.unwrap()["eta_s"], 0);
    }

    #[tokio::test]
    async fn only_loading_progress_keeps_measured_asset_reads() {
        let q = JobQueue::new();
        q.set_paused(true).await;
        let body: JobFn = Box::new(|progress| {
            progress(json!({ "stage": "loading" }));
            progress(json!({ "stage": "loading", "asset_read_bytes": 2_000_000, "asset_read_bps": 1_000_000.0 }));
            progress(json!({ "stage": "encoding", "asset_read_bytes": 2_000_000, "asset_read_bps": 1_000_000.0, "eta_s": 0 }));
            Ok(json!(1))
        });
        let id = q.enqueue(JobMeta::new(JobKind::Image, None), body).await.unwrap();
        let mut events = q.subscribe(&id).await.unwrap().rx;
        q.set_paused(false).await;
        let mut progress = Vec::new();
        loop {
            let event = tokio::time::timeout(Duration::from_secs(5), events.recv()).await.unwrap().unwrap();
            if event["type"] == "progress" {
                progress.push(event);
            } else if is_terminal_event(&event) {
                assert_eq!(event["type"], "done");
                assert_eq!(event["eta_s"], 0);
                break;
            }
        }
        assert_eq!(progress.len(), 3);
        assert!(progress[0]["asset_read_bps"].is_null());
        assert_eq!(progress[1]["asset_read_bps"], 1_000_000.0);
        assert_eq!(progress[1]["asset_read_bytes"], 2_000_000);
        assert!(progress[2]["asset_read_bps"].is_null());
        assert!(progress[2]["asset_read_bytes"].is_null());
        assert!(progress[2]["eta_s"].is_null());
        let done = q.snapshot(&id).await.unwrap();
        assert!(done["asset_read_bps"].is_null());
        assert!(done["asset_read_bytes"].is_null());
    }

    #[tokio::test]
    async fn the_end_of_a_unit_of_a_task_is_told_to_the_observer() {
        let q = JobQueue::new();
        let ends = Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = ends.clone();
        q.set_unit_observer(move |end| seen.lock().unwrap().push((end.task.clone(), end.status, end.result.clone())));
        let (tx, first) = waiting_behind_a_gate(&q).await;
        let unit = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("t"), Box::new(|_| Ok(json!({ "work": "w1" })))).await.unwrap();
        let cancelled = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("t"), Box::new(|_| Ok(json!(1)))).await.unwrap();
        q.cancel(&cancelled).await.unwrap();
        tx.send(()).unwrap();
        until_status(&q, &unit, "done").await;
        until_status(&q, &first, "done").await;
        assert_eq!(*ends.lock().unwrap(), [("t".to_string(), "cancelled", None), ("t".to_string(), "done", Some(json!({ "work": "w1" })))]);
    }
}
