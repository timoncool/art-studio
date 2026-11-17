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
}

impl JobKind {
    const ALL: [JobKind; 7] =
        [JobKind::Image, JobKind::Edit, JobKind::Upscale, JobKind::Caption, JobKind::Train, JobKind::Pipeline, JobKind::Download];

    pub fn as_str(self) -> &'static str {
        match self {
            JobKind::Image => "image",
            JobKind::Edit => "edit",
            JobKind::Upscale => "upscale",
            JobKind::Caption => "caption",
            JobKind::Train => "train",
            JobKind::Pipeline => "pipeline",
            JobKind::Download => "download",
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
            JobKind::Image | JobKind::Edit | JobKind::Upscale | JobKind::Pipeline | JobKind::Download => None,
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
}

impl JobMeta {
    pub fn new(kind: JobKind, pid: Option<&str>) -> Self {
        JobMeta { kind, pid: pid.map(str::to_string), store: None, info: None, ahead: false }
    }

    /// Джоба проекта с записью workspace/<pid>/job.json (переживает рестарт, её можно продолжить).
    pub fn persistent(kind: JobKind, pid: &str, dir: PathBuf, args: Value) -> Self {
        JobMeta { kind, pid: Some(pid.to_string()), store: Some((dir, args)), info: None, ahead: false }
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
    /// What a failing body tells beside its message: a stable code and what the window can offer instead.
    failure: std::sync::Mutex<Option<Value>>,
    /// Called once when the job is cancelled: how a body that waits inside an engine learns of it at once.
    on_cancel: std::sync::Mutex<Vec<Box<dyn Fn() + Send + Sync>>>,
    /// Asked to finish what is in hand and start nothing new; a cancel ends the job anyway.
    finish_current: AtomicBool,
    on_finish_current: std::sync::Mutex<Vec<Box<dyn Fn() + Send + Sync>>>,
    children: std::sync::Mutex<HashSet<u32>>,
    last: std::sync::Mutex<Option<Value>>,
    tx: broadcast::Sender<Value>,
    /// Каталог проекта и id джобы для job.json (обновляется, только пока запись принадлежит этой джобе).
    store: Option<(PathBuf, String)>,
    stage_write: std::sync::Mutex<StageWrite>,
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
            failure: std::sync::Mutex::new(None),
            on_cancel: std::sync::Mutex::new(Vec::new()),
            finish_current: AtomicBool::new(false),
            on_finish_current: std::sync::Mutex::new(Vec::new()),
            children: std::sync::Mutex::new(HashSet::new()),
            last: std::sync::Mutex::new(None),
            tx,
            store,
            stage_write: std::sync::Mutex::new(StageWrite::default()),
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    /// Asks a running job to finish its picture and take no further one.
    fn request_finish_current(&self) {
        if !self.finish_current.swap(true, Ordering::SeqCst) {
            for told in self.on_finish_current.lock().unwrap_or_else(|p| p.into_inner()).iter() {
                told();
            }
        }
    }

    /// Взвести отмену и убить дочерние процессы джобы.
    fn request_cancel(&self) {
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
        let stage = obj.get("stage").and_then(Value::as_str).map(str::to_string);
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
        *self.last.lock().unwrap_or_else(|p| p.into_inner()) = None;
        let _ = self.tx.send(json!({ "type": "running" }));
        if let Some((dir, id)) = &self.store {
            if let Err(e) = job_store::update_owned(dir, id, |r| r.state = job_store::STATE_RUNNING.into()) {
                eprintln!("[jobs] job.json running: {e}");
            }
        }
    }

    /// Терминал: job.json (состояние + последняя стадия + ошибка) и событие подписчикам.
    fn finish(&self, status: JobStatus, error: Option<&str>, ev: Value) {
        if let Some((dir, id)) = &self.store {
            let stage = self.stage_write.lock().map(|s| s.stage.clone()).unwrap_or_default();
            let state = match status {
                JobStatus::Done => job_store::STATE_DONE,
                JobStatus::Cancelled => job_store::STATE_CANCELLED,
                _ => job_store::STATE_FAILED,
            };
            let err = error.map(job_store::JobError::from_message);
            if let Err(e) = job_store::update_owned(dir, id, |r| {
                r.state = state.into();
                if !stage.is_empty() {
                    r.stage = stage.clone();
                }
                r.error = err.clone();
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

/// Calls `told` when the job of this thread is asked to finish its picture and start no other, at once if it
/// already was. Outside a job it is never called.
pub fn on_finish_current(told: impl Fn() + Send + Sync + 'static) {
    let Some(ctl) = current() else { return };
    let mut waiting = ctl.on_finish_current.lock().unwrap_or_else(|p| p.into_inner());
    if ctl.finish_current.load(Ordering::SeqCst) {
        told();
    } else {
        waiting.push(Box::new(told));
    }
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
    ahead: bool,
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
}

impl Inner {
    /// A job that waits in the queue never starts: it ends as cancelled at once.
    fn cancel_waiting(&mut self, job_id: &str) {
        if let Some(j) = self.jobs.get_mut(job_id) {
            j.status = JobStatus::Cancelled;
            j.finished_at = Some(now_ms());
            j.finished = Some(Instant::now());
            j.ctl.finish(JobStatus::Cancelled, None, json!({ "type": "cancelled" }));
            if let Some(sender) = j.result_sender.take() {
                let _ = sender.send(Err(CANCELLED.to_string()));
            }
        }
        self.queue.retain(|x| x != job_id);
        self.bodies.remove(job_id);
        self.announce_positions();
    }

    /// Позиция в очереди = сколько джоб впереди (включая выполняемую).
    fn position(&self, id: &str) -> Option<usize> {
        let ahead = self.queue.iter().position(|x| x == id)?;
        Some(ahead + usize::from(self.running.is_some()))
    }

    fn announce_positions(&self) {
        for id in &self.queue {
            if let (Some(j), Some(pos)) = (self.jobs.get(id), self.position(id)) {
                j.ctl.publish_last(json!({ "type": "queued", "position": pos }));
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
        let mut v = json!({
            "id": id,
            "kind": j.kind.as_str(),
            "pid": j.pid,
            "status": j.status.as_str(),
            "stage": field("stage"),
            "msg": field("msg"),
            "pct": field("pct"),
            "created_at": j.created_at,
            "started_at": j.started_at,
            "finished_at": j.finished_at,
        });
        if j.status == JobStatus::Queued {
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
            JobStatus::Done => Some(json!({ "type": "done", "result": j.result })),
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
    wake: Arc<tokio::sync::Notify>,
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

        let worker_inner = inner.clone();
        let worker_wake = wake.clone();
        tokio::spawn(async move {
            loop {
                // The head of the queue is read again after every job: what was put ahead meanwhile runs next.
                let next = {
                    let mut g = worker_inner.lock().await;
                    let mut next = None;
                    while let Some(job_id) = g.queue.pop_front() {
                        let body = g.bodies.remove(&job_id);
                        let picked = match g.jobs.get_mut(&job_id) {
                            Some(j) if j.status == JobStatus::Queued => {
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
                ctl.mark_running();

                let ctl_p = ctl.clone();
                let progress: ProgressFn = Arc::new(move |ev: Value| ctl_p.progress(ev));
                let ctl_b = ctl.clone();
                // Тело джобы синхронное и тяжёлое -> в блокирующий пул, поток привязан к джобе.
                let res = tokio::task::spawn_blocking(move || {
                    let _entered = enter(ctl_b);
                    fn_(progress)
                })
                .await
                .unwrap_or_else(|e| Err(format!("job panicked: {e}")));
                let cancelled = ctl.is_cancelled() && res.is_err();

                let (completion, sender) = {
                    let mut g = worker_inner.lock().await;
                    g.running = None;
                    if let Some(j) = g.jobs.get_mut(&job_id) {
                        j.finished_at = Some(now_ms());
                        j.finished = Some(Instant::now());
                        let (status, err, ev) = if cancelled {
                            (JobStatus::Cancelled, None, json!({ "type": "cancelled" }))
                        } else {
                            match &res {
                                Ok(v) => {
                                    j.result = Some(v.clone());
                                    (JobStatus::Done, None, json!({ "type": "done", "result": v }))
                                }
                                Err(e) => {
                                    tracing::warn!("[ERROR] job {job_id} ({kind:?}) failed: {e}");
                                    j.error = Some(e.clone());
                                    j.error_details = ctl.failure.lock().unwrap_or_else(|p| p.into_inner()).take();
                                    let mut ev = json!({ "type": "error", "error": e });
                                    if let Some(details) = &j.error_details {
                                        ev["details"] = details.clone();
                                    }
                                    (JobStatus::Error, Some(e.clone()), ev)
                                }
                            }
                        };
                        j.status = status;
                        ctl.finish(status, err.as_deref(), ev);
                        let completion = JobCompletion {
                            job_id: job_id.clone(),
                            kind,
                            status,
                            error: err,
                            pid: j.pid.clone(),
                        };
                        (Some(completion), j.result_sender.take())
                    } else {
                        (None, None)
                    }
                };
                if let Some(completion) = &completion {
                    notify_completion(observer.as_ref(), completion);
                }
                if let Some(sender) = sender {
                    let _ = if cancelled { sender.send(Err(CANCELLED.to_string())) } else { sender.send(res) };
                }
                let mut g = worker_inner.lock().await;
                g.announce_positions();
                g.prune();
            }
        });

        JobQueue { inner, wake }
    }

    async fn insert(
        &self,
        meta: JobMeta,
        result_sender: Option<oneshot::Sender<Result<Value, String>>>,
        body: JobFn,
    ) -> Result<String, EnqueueError> {
        let mut g = self.inner.lock().await;
        g.prune();
        if let (Some(pid), Some(class)) = (meta.pid.as_deref(), meta.kind.class()) {
            if let Some((job_id, kind)) = g.conflict(pid, class) {
                return Err(EnqueueError::Conflict { job_id, kind });
            }
        }
        let job_id = new_job_id();
        let store_dir = match meta.store {
            Some((dir, args)) => {
                job_store::write_queued(&dir, meta.kind.as_str(), &args, &job_id)
                    .map_err(EnqueueError::Store)?;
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
                ahead: meta.ahead,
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
                ctl.publish_last(json!({ "type": "queued", "position": pos }));
            }
        }
        drop(g);
        self.wake.notify_one();
        Ok(job_id)
    }

    /// Поставить джобу в очередь; вернуть job_id. Персистентная джоба сначала пишет job.json. Её сохранения
    /// проекта — автора запроса, который её поставил (app::context::carry_job).
    pub async fn enqueue(&self, meta: JobMeta, fn_: JobFn) -> Result<String, EnqueueError> {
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

    /// Отменить: в очереди — сразу cancelled; выполняется — кооперативная отмена + kill дочерних
    /// процессов (терминал cancelled придёт от воркера).
    pub async fn cancel(&self, job_id: &str) -> Result<Value, CancelError> {
        let mut g = self.inner.lock().await;
        let j = g.jobs.get_mut(job_id).ok_or(CancelError::NotFound)?;
        match j.status {
            JobStatus::Queued => g.cancel_waiting(job_id),
            JobStatus::Running => {
                j.ctl.request_cancel();
                return Ok(json!({ "id": job_id, "status": "cancelling" }));
            }
            _ => return Err(CancelError::Finished),
        }
        Ok(json!({ "id": job_id, "status": "cancelled" }))
    }

    /// Stops the units of one task: the ones that wait never start; the one running ends at once (`now`) or
    /// finishes its picture. `Finished` when no unit of the task is waiting or running.
    pub async fn stop_task(&self, task: &str, now: bool) -> Result<Value, CancelError> {
        let mut g = self.inner.lock().await;
        let of_task = |job: &Job| job.info.as_ref().is_some_and(|info| info["task"] == task);
        let units: Vec<(String, JobStatus)> = g.jobs.iter().filter(|(_, job)| of_task(job)).map(|(id, job)| (id.clone(), job.status)).collect();
        if units.is_empty() {
            return Err(CancelError::NotFound);
        }
        let (mut cancelled, mut running) = (Vec::new(), Vec::new());
        for (id, status) in units {
            match status {
                JobStatus::Queued => {
                    g.cancel_waiting(&id);
                    cancelled.push(id);
                }
                JobStatus::Running => {
                    let ctl = &g.jobs[&id].ctl;
                    if now {
                        ctl.request_cancel();
                    } else {
                        ctl.request_finish_current();
                    }
                    running.push(id);
                }
                _ => {}
            }
        }
        if cancelled.is_empty() && running.is_empty() {
            return Err(CancelError::Finished);
        }
        Ok(json!({ "task": task, "stop": if now { "now" } else { "after_current" }, "cancelled": cancelled, "running": running }))
    }

    pub async fn remove(&self, job_id: &str) {
        self.inner.lock().await.jobs.remove(job_id);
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
    async fn a_task_stopped_after_the_current_picture_finishes_it_and_never_starts_the_rest() {
        let q = JobQueue::new();
        let unit = |task: &str| JobMeta::new(JobKind::Image, None).with_info(json!({ "task": task }));
        let told = Arc::new(AtomicBool::new(false));
        let hears = told.clone();
        let first = q
            .enqueue(
                unit("a"),
                Box::new(move |p: ProgressFn| {
                    let finishing = Arc::new(AtomicBool::new(false));
                    let set = finishing.clone();
                    on_finish_current(move || set.store(true, Ordering::SeqCst));
                    p(json!({ "stage": "sampling" }));
                    while !finishing.load(Ordering::SeqCst) {
                        check_cancelled()?;
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    hears.store(true, Ordering::SeqCst);
                    Ok(json!({ "picture": true }))
                }),
            )
            .await
            .unwrap();
        until_status(&q, &first, "running").await;
        let ran = Arc::new(AtomicBool::new(false));
        let mut waiting = Vec::new();
        for task in ["a", "a", "b"] {
            let ran = ran.clone();
            let id = q
                .enqueue(
                    unit(task),
                    Box::new(move |_| {
                        if task == "a" {
                            ran.store(true, Ordering::SeqCst);
                        }
                        Ok(json!({}))
                    }),
                )
                .await
                .unwrap();
            waiting.push(id);
        }
        let stopped = q.stop_task("a", false).await.unwrap();
        assert_eq!(stopped["stop"], "after_current");
        assert_eq!(stopped["running"], json!([first.clone()]));
        assert_eq!(stopped["cancelled"].as_array().unwrap().len(), 2);
        let done = until_status(&q, &first, "done").await;
        assert_eq!(done["result"]["picture"], true);
        assert!(told.load(Ordering::SeqCst));
        until_status(&q, &waiting[2], "done").await;
        assert!(!ran.load(Ordering::SeqCst), "a unit of a stopped task never starts");
        assert_eq!(q.stop_task("a", false).await, Err(CancelError::Finished));
        assert_eq!(q.stop_task("nothing", true).await, Err(CancelError::NotFound));
    }

    #[tokio::test]
    async fn a_task_stopped_now_ends_the_unit_in_hand_too() {
        let q = JobQueue::new();
        let (_tx, rx) = mpsc::channel();
        let meta = JobMeta::new(JobKind::Image, None).with_info(json!({ "task": "t" }));
        let id = q.enqueue(meta, gated(rx)).await.unwrap();
        until_status(&q, &id, "running").await;
        assert_eq!(q.stop_task("t", true).await.unwrap()["stop"], "now");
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
}
