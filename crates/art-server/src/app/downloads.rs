//! Background download of components (first run and the model manager): on its own thread, outside the GPU job
//! queue, so a large model never blocks creations and a download never waits behind a running job. The state is
//! visible in GET /setup/status (`active`), kept in models/.setup-download.json and survives a restart: a broken
//! download shows as interrupted and resumes where it stopped (Range + chunk manifest); pause is the same by button.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::families_api::ReplacementContext;
use crate::setup::{self, DlError, Fetched, LooseFile, Replacement};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DownloadStatus {
    Downloading,
    Completed,
    /// Остановлена кнопкой: скачанное лежит в .part и докачается следующим запуском.
    Paused,
    /// Оборвана закрытием или падением приложения; докачивается так же, как после паузы.
    Interrupted,
    Failed,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartProgress {
    pub id: String,
    pub done: u64,
    pub total: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadJob {
    pub id: String,
    /// Компоненты этой закачки (их же шлёт кнопка «Продолжить»).
    pub ids: Vec<String>,
    /// What a download of files outside the manifest fetches, as a person reads it; absent for components.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub status: DownloadStatus,
    /// Current phase: waiting, verify, download, extract, or metadata for verified catalogue files.
    pub phase: String,
    pub downloaded: u64,
    pub total: u64,
    pub speed_bps: u64,
    /// Сколько секунд сервер просит подождать (429/5xx или исчерпанное окно RateLimit); 0 — не ждём.
    pub waiting_s: u64,
    pub parts: Vec<PartProgress>,
    /// Код ошибки (disk_space, hash_mismatch, size_mismatch, rate_limited, network, http_status, io, extract,
    /// proxy, interrupted) и подробность для журнала.
    pub error_code: Option<String>,
    pub error: Option<String>,
    pub started_at: u64,
    pub updated_at: u64,
}

#[derive(Default, Serialize, Deserialize)]
struct PersistentState {
    active: Option<DownloadJob>,
    /// The files of `active` when it fetches files outside the manifest: what "continue" resumes after a pause
    /// or a restart. Empty for a download of components.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    files: Vec<LooseFile>,
    /// Verified files still waiting for their metadata, even if another job becomes active.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    metadata: Vec<LooseFile>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    replacements: Vec<Replacement>,
}

/// What the owner of loose files does around their download.
pub(crate) trait FileHooks: Send + Sync {
    /// The key the download of `file` carries; none when its site has none stored.
    fn bearer(&self, file: &LooseFile) -> Option<String>;
    /// Runs on the download thread once `file` is on disk and verified; its failure fails the job.
    fn fetched(&self, file: &LooseFile, fetched: &Fetched) -> Result<(), DlError>;
    /// The address of `file` asked from its site again, after the one it had stopped answering; none when the
    /// site gives none.
    fn renewed(&self, _file: &LooseFile) -> Option<String> {
        None
    }
}

/// How many times one download asks its sites for an address again.
const MOST_RENEWALS: usize = 5;

enum Work {
    Components(Vec<String>, Vec<Replacement>),
    Files(Vec<LooseFile>),
}

struct Inner {
    repo_root: PathBuf,
    state_path: PathBuf,
    state: Mutex<PersistentState>,
    /// Флаг паузы текущей закачки. У каждой закачки свой: поток прошлой, ещё дочитывающий кусок после паузы,
    /// не оживает от старта следующей.
    pause: Mutex<Arc<AtomicBool>>,
    last_persist: Mutex<Instant>,
    hooks: Mutex<Option<Arc<dyn FileHooks>>>,
    gate: Mutex<Option<Gate>>,
    replacement_context: Mutex<Option<ReplacementContext>>,
    /// Download threads still alive, by job id, with the ids they fetch: a paused job's thread may still be
    /// publishing what it finished after another job became the active one.
    alive: Mutex<Vec<(String, Vec<String>)>>,
}

/// What stands between a request for components and the start of their download: it is given the ids and the start
/// itself, and may refuse or run the start under whatever it must hold.
pub(crate) type Gate = Arc<dyn Fn(&[String], &mut dyn FnMut() -> Result<DownloadJob, DlError>) -> Result<DownloadJob, DlError> + Send + Sync>;

#[derive(Clone)]
pub struct Downloads {
    inner: Arc<Inner>,
}

fn now_s() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Закачка, оставшаяся «идущей» в файле состояния, оборвалась вместе с прошлым процессом.
fn recover_interrupted(state: &mut PersistentState) -> bool {
    let Some(job) = state.active.as_mut() else { return false };
    if job.status != DownloadStatus::Downloading {
        return false;
    }
    job.status = DownloadStatus::Interrupted;
    job.error_code = Some("interrupted".into());
    job.error = Some(t!("downloads-interrupted"));
    job.speed_bps = 0;
    job.waiting_s = 0;
    true
}

fn persist(path: &Path, state: &PersistentState) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(state).map_err(std::io::Error::other)?)?;
    std::fs::rename(&tmp, path)
}

impl Downloads {
    pub fn open(repo_root: &Path) -> Self {
        let state_path = repo_root.join("models").join(".setup-download.json");
        let mut state: PersistentState = match std::fs::read_to_string(&state_path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
                tracing::warn!("{} is unreadable ({e}); the previous download is forgotten", state_path.display());
                PersistentState::default()
            }),
            Err(_) => PersistentState::default(),
        };
        if recover_interrupted(&mut state) {
            if let Err(e) = persist(&state_path, &state) {
                tracing::warn!("{}: {e}", state_path.display());
            }
        }
        Downloads {
            inner: Arc::new(Inner {
                repo_root: repo_root.to_path_buf(),
                state_path,
                state: Mutex::new(state),
                pause: Mutex::new(Arc::new(AtomicBool::new(false))),
                last_persist: Mutex::new(Instant::now()),
                hooks: Mutex::new(None),
                gate: Mutex::new(None),
                replacement_context: Mutex::new(None),
                alive: Mutex::new(Vec::new()),
            }),
        }
    }

    pub(super) fn downloading(&self) -> bool {
        lock(&self.inner.state).active.as_ref().is_some_and(|job| job.status == DownloadStatus::Downloading)
    }

    pub fn active(&self) -> Option<DownloadJob> {
        lock(&self.inner.state).active.clone()
    }

    /// The first of `components` that a download is fetching now: the active job is downloading it, or a thread
    /// of an earlier job that fetches it is still alive after a pause and may yet publish, whatever job is active
    /// since. A paused, interrupted, failed or completed job whose thread ended holds nothing: continuing it is a
    /// new start and passes the gate again.
    pub(crate) fn downloading_among(&self, components: &[&str]) -> Option<String> {
        let state = lock(&self.inner.state);
        let running = state.active.as_ref().filter(|job| job.status == DownloadStatus::Downloading).map(|job| job.ids.clone());
        let alive = lock(&self.inner.alive);
        running.into_iter().flatten().chain(alive.iter().flat_map(|(_, ids)| ids.iter().cloned())).find(|id| components.contains(&id.as_str()))
    }

    fn thread_ended(&self, job_id: &str) {
        lock(&self.inner.alive).retain(|(id, _)| id != job_id);
    }

    fn save(&self, state: &PersistentState) {
        if let Err(e) = persist(&self.inner.state_path, state) {
            tracing::warn!("{}: {e}", self.inner.state_path.display());
        }
        *lock(&self.inner.last_persist) = Instant::now();
    }

    /// Запустить закачку компонентов своим потоком. Вторая, пока идёт первая, — отказ «busy»; нехватка места
    /// на томе моделей — отказ «disk_space» до первого байта. The ids of a stopped download of files outside the
    /// manifest continue that download: "continue" sends a job's ids whatever it fetches.
    pub fn start(&self, ids: Vec<String>) -> Result<DownloadJob, DlError> {
        let state = lock(&self.inner.state);
        if let Some((label, files)) = Self::stopped_files(&state, &ids) {
            return self.start_files_locked(state, label, files);
        }
        drop(state);
        self.start_after(ids, || Ok(()))
    }

    /// Starts a download of components once `before` has run. `before` runs only when nothing refuses the
    /// download (its ids are components, no other download runs, the disk has the space), so what it does to
    /// make room for the download is never done for a download that does not start.
    pub(crate) fn start_after(&self, ids: Vec<String>, before: impl FnOnce() -> Result<(), DlError>) -> Result<DownloadJob, DlError> {
        if let Some(resumed) = self.resume_replacements(&ids) {
            return resumed;
        }
        self.start_components(ids, Vec::new(), false, before)
    }

    pub(super) fn set_replacement_context(&self, context: ReplacementContext) {
        *lock(&self.inner.replacement_context) = Some(context);
    }

    pub(super) fn start_replacements(&self, ids: Vec<String>, replacements: Vec<Replacement>) -> Result<DownloadJob, DlError> {
        if let Some(resumed) = self.resume_replacements(&ids) {
            return resumed;
        }
        self.start_components(ids, replacements, false, || Ok(()))
    }

    pub(super) fn resume_replacements(&self, ids: &[String]) -> Option<Result<DownloadJob, DlError>> {
        let state = lock(&self.inner.state);
        let replacement = state.replacements.iter().find(|replacement| ids.contains(&replacement.id))?;
        let job = state.active.as_ref()?;
        if job.ids.len() != ids.len() || !job.ids.iter().all(|id| ids.contains(id)) {
            return Some(Err(replacement.changed()));
        }
        let replacements = state.replacements.clone();
        drop(state);
        Some(self.start_components(ids.to_vec(), replacements, true, || Ok(())))
    }

    fn start_components(&self, ids: Vec<String>, replacements: Vec<Replacement>, resuming: bool, before: impl FnOnce() -> Result<(), DlError>) -> Result<DownloadJob, DlError> {
        let known: Vec<String> = setup::manifest()
            .iter()
            .filter(|c| c.delivery == setup::Delivery::Download && ids.iter().any(|x| x == c.id))
            .map(|c| c.id.to_string())
            .collect();
        if known.is_empty() {
            return Err(DlError::new("nothing_to_download", t!("downloads-nothing-to-download")));
        }
        let mut before = Some(before);
        let mut go = || {
            let state = lock(&self.inner.state);
            if state.active.as_ref().is_some_and(|j| j.status == DownloadStatus::Downloading) {
                return Err(DlError::new("busy", t!("downloads-busy")));
            }
            if resuming && replacements.iter().any(|planned| !state.replacements.iter().any(|held| held.token == planned.token)) {
                return Err(replacements[0].changed());
            }
            if let Some(replacement) = state.replacements.iter().find(|replacement| {
                known.contains(&replacement.id) && !replacements.iter().any(|planned| planned.token == replacement.token)
            }) {
                return Err(replacement.changed());
            }
            let components: Vec<String> = known.iter().filter(|id| !replacements.iter().any(|replacement| &replacement.id == *id)).cloned().collect();
            if let Some(replacement) = replacements.iter().find(|replacement| !known.contains(&replacement.id)) {
                return Err(replacement.changed());
            }
            if !replacements.is_empty() {
                if lock(&self.inner.alive).iter().any(|(_, ids)| known.iter().any(|id| ids.contains(id))) {
                    return Err(DlError::new("busy", t!("downloads-busy")));
                }
                if lock(&self.inner.replacement_context).is_none() {
                    return Err(replacements[0].changed());
                }
                setup::check_space_replacements(&self.inner.repo_root, &replacements)?;
            }
            setup::check_space(&self.inner.repo_root, &components)?;
            if let Some(before) = before.take() {
                before()?;
            }
            self.begin(state, known.clone(), None, Vec::new(), Work::Components(components, replacements.clone()))
        };
        let gate = lock(&self.inner.gate).clone();
        match gate {
            Some(gate) => gate(&known, &mut go),
            None => go(),
        }
    }

    /// Puts the gate in front of the starts of component downloads, in place of the one there was.
    pub(crate) fn set_gate(&self, gate: Gate) {
        *lock(&self.inner.gate) = Some(gate);
    }

    /// Starts a download of files that are not manifest components, through the same thread, state, pause and
    /// resume as components. `label` is what the job is called where it shows.
    pub(crate) fn start_files(&self, label: String, files: Vec<LooseFile>) -> Result<DownloadJob, DlError> {
        self.start_files_locked(lock(&self.inner.state), label, files)
    }

    fn start_files_locked(&self, state: MutexGuard<'_, PersistentState>, label: String, files: Vec<LooseFile>) -> Result<DownloadJob, DlError> {
        if files.is_empty() {
            return Err(DlError::new("nothing_to_download", t!("downloads-nothing-to-download")));
        }
        if state.active.as_ref().is_some_and(|j| j.status == DownloadStatus::Downloading) {
            return Err(DlError::new("busy", t!("downloads-busy")));
        }
        if lock(&self.inner.alive).iter().any(|(_, ids)| files.iter().any(|file| ids.contains(&file.id))) {
            return Err(DlError::new("busy", t!("downloads-busy")));
        }
        setup::check_space_files(&self.inner.repo_root, &files)?;
        let ids = files.iter().map(|file| file.id.clone()).collect();
        self.begin(state, ids, Some(label), files.clone(), Work::Files(files))
    }

    pub(crate) fn set_file_hooks(&self, hooks: Arc<dyn FileHooks>) {
        *lock(&self.inner.hooks) = Some(hooks);
    }

    /// The files of the stopped download that `ids` name, with its label.
    fn stopped_files(state: &PersistentState, ids: &[String]) -> Option<(String, Vec<LooseFile>)> {
        if let Some(job) = state.active.as_ref().filter(|job| job.status != DownloadStatus::Downloading && !state.files.is_empty()) {
            if job.ids.len() == ids.len() && job.ids.iter().all(|id| ids.contains(id)) {
                return Some((job.label.clone().unwrap_or_default(), state.files.clone()));
            }
        }
        let files: Vec<_> = state.metadata.iter().filter(|file| ids.contains(&file.id)).cloned().collect();
        if files.is_empty() || files.len() != ids.len() {
            return None;
        }
        let label = files[0].meta.get("name").and_then(Value::as_str).unwrap_or(&files[0].dest_rel).to_string();
        Some((label, files))
    }

    fn begin(&self, mut state: MutexGuard<'_, PersistentState>, ids: Vec<String>, label: Option<String>, files: Vec<LooseFile>, work: Work) -> Result<DownloadJob, DlError> {
        let pause = Arc::new(AtomicBool::new(false));
        *lock(&self.inner.pause) = pause.clone();
        let now = now_s();
        let job = DownloadJob {
            id: uuid::Uuid::new_v4().simple().to_string(),
            ids,
            label,
            status: DownloadStatus::Downloading,
            phase: String::new(),
            downloaded: 0,
            total: 0,
            speed_bps: 0,
            waiting_s: 0,
            parts: Vec::new(),
            error_code: None,
            error: None,
            started_at: now,
            updated_at: now,
        };
        match &work {
            Work::Components(_, replacements) if !replacements.is_empty() => {
                let next = PersistentState { active: Some(job.clone()), files: Vec::new(), replacements: replacements.clone(), metadata: state.metadata.clone() };
                persist(&self.inner.state_path, &next).map_err(|error| {
                    DlError::new("io", t!("common-write", what = self.inner.state_path.display().to_string(), error = error.to_string()))
                })?;
                *state = next;
                *lock(&self.inner.last_persist) = Instant::now();
            }
            _ => {
                state.active = Some(job.clone());
                state.files = files;
                state.replacements.clear();
                self.save(&state);
            }
        }
        lock(&self.inner.alive).push((job.id.clone(), job.ids.clone()));
        drop(state);
        let me = self.clone();
        let id = job.id.clone();
        std::thread::Builder::new()
            .name("setup-download".into())
            .spawn(move || {
                me.run(&id, work, pause);
                me.thread_ended(&id);
            })
            .map_err(|e| {
                self.thread_ended(&job.id);
                let mut state = lock(&self.inner.state);
                if let Some(j) = state.active.as_mut().filter(|active| active.id == job.id) {
                    j.status = DownloadStatus::Failed;
                    j.error_code = Some("io".into());
                    j.error = Some(t!("downloads-thread-failed", error = e.to_string()));
                }
                self.save(&state);
                DlError::new("io", t!("downloads-thread-failed", error = e.to_string()))
            })?;
        Ok(job)
    }

    fn run(&self, id: &str, work: Work, pause: Arc<AtomicBool>) {
        let stop = move || pause.load(Ordering::SeqCst);
        let on_progress = |ev: Value| self.apply_progress(id, &ev);
        // what another program has is taken first, by copy too when it sits on another drive: still faster than the network
        // a panic in the download must end the job as failed: a thread gone silently leaves it «downloading» for good
        let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match &work {
            Work::Components(ids, replacements) => {
                if replacements.is_empty() {
                    setup::import_from_neighbors(&self.inner.repo_root, &crate::app::hub::neighbors(), true);
                } else {
                    let context = lock(&self.inner.replacement_context).clone().ok_or_else(|| replacements[0].changed())?;
                    for replacement in replacements {
                        context.replace(&self.inner.repo_root, replacement, &stop, &on_progress)?;
                    }
                }
                if ids.is_empty() {
                    Ok(())
                } else {
                    super::engine_setup::download_components(&self.inner.repo_root, ids, &stop, &on_progress).map(|_| ())
                }
            }
            Work::Files(files) => self.fetch_files(id, files, &stop, &on_progress),
        }))
        .unwrap_or_else(|panic| {
            let why = panic.downcast_ref::<String>().cloned().or_else(|| panic.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_default();
            tracing::error!("[ERROR] the download thread panicked: {why}");
            Err(setup::DlError::new("panic", t!("downloads-panicked", error = why)))
        });
        // the hub counts components of the manifest; a file of a model site is not one of them
        let components = matches!(work, Work::Components(..));
        let mut state = lock(&self.inner.state);
        let mut completed = false;
        // Закачку уже сменила следующая — итог этой никому не нужен.
        if let Some(job) = state.active.as_mut().filter(|j| j.id == id) {
            job.speed_bps = 0;
            job.waiting_s = 0;
            job.updated_at = now_s();
            match res {
                Ok(()) => {
                    job.status = DownloadStatus::Completed;
                    job.phase.clear();
                    job.downloaded = job.total;
                    for p in job.parts.iter_mut() {
                        p.done = p.total;
                    }
                }
                Err(e) if e.code == setup::CANCELLED || job.status == DownloadStatus::Paused => {
                    job.status = DownloadStatus::Paused;
                }
                Err(e) => {
                    tracing::warn!("download {:?}: {} ({})", job.ids, e.detail, e.code);
                    if components {
                        crate::app::hub::setup_failed(e.code, &job.ids, &e.detail);
                    }
                    job.status = DownloadStatus::Failed;
                    job.error_code = Some(e.code.to_string());
                    job.error = Some(e.detail);
                }
            }
            completed = job.status == DownloadStatus::Completed;
            if completed && components {
                crate::app::hub::setup_ready();
            }
        }
        if completed {
            state.files.clear();
            state.replacements.clear();
        }
        self.save(&state);
    }

    fn fetch_files(&self, job_id: &str, files: &[LooseFile], stop: &dyn Fn() -> bool, progress: &setup::ProgressCb) -> Result<(), DlError> {
        let hooks = lock(&self.inner.hooks).clone();
        let bearer = |file: &LooseFile| hooks.as_ref().and_then(|hooks| hooks.bearer(file));
        #[cfg(not(test))]
        let agent = setup::dl_agent()?;
        #[cfg(test)]
        let agent = setup::direct_agent();
        let mut files = files.to_vec();
        let mut renewals = 0;
        let fetched = loop {
            let error = match setup::fetch_files(&self.inner.repo_root, &agent, &files, &bearer, stop, progress) {
                Ok(fetched) => break fetched,
                Err(error) if error.code == setup::LINK_EXPIRED && renewals < MOST_RENEWALS => error,
                Err(error) => return Err(error),
            };
            // what came is in `.part` with its chunk manifest: the next round fetches only the rest, from the new address
            let id = error.details.as_ref().and_then(|details| details.get("id")).and_then(Value::as_str).map(str::to_string);
            // the site gives no other address: the server refused the file, which is not a link that ran out
            let refused = |error: &DlError| {
                let details = error.details.clone().unwrap_or_default();
                DlError::new("http_status", details["cause"].as_str().unwrap_or(&error.detail).to_string()).with(serde_json::json!({ "status": details["status"], "url": details["url"] }))
            };
            let Some(at) = files.iter().position(|file| Some(&file.id) == id.as_ref()) else { return Err(refused(&error)) };
            crate::netpolicy::ensure_online(&crate::app::models_root(&self.inner.repo_root))?;
            match hooks.as_ref().and_then(|hooks| hooks.renewed(&files[at])).filter(|url| url != &files[at].url) {
                Some(url) => {
                    tracing::info!("the address of {} expired; the site gave a new one and the download goes on", files[at].dest_rel);
                    files[at].url = url;
                }
                None => return Err(refused(&error)),
            }
            renewals += 1;
            let mut state = lock(&self.inner.state);
            if state.active.as_ref().is_some_and(|job| job.id == job_id) {
                state.files = files.clone();
                self.save(&state);
            }
        };
        let Some(hooks) = hooks else { return Ok(()) };
        let cancelled = || DlError::new(setup::CANCELLED, t!("setup-paused"));
        {
            let mut state = lock(&self.inner.state);
            if !state.active.as_ref().is_some_and(|job| job.id == job_id) {
                return Err(cancelled());
            }
            for (file, verified) in files.iter_mut().zip(&fetched) {
                file.size = Some(verified.bytes);
                file.sha256 = Some(verified.sha256.clone());
                state.metadata.retain(|pending| pending.id != file.id);
                state.metadata.push(file.clone());
            }
            state.files = files.clone();
            self.save(&state);
        }
        let bytes: u64 = fetched.iter().map(|file| file.bytes).sum();
        let parts: Vec<_> = files.iter().zip(&fetched).map(|(file, verified)| {
            serde_json::json!({ "component": file.id, "done": verified.bytes, "total": verified.bytes })
        }).collect();
        progress(serde_json::json!({
            "phase": "metadata", "downloaded": bytes, "total": bytes, "parts": parts, "speed_bps": 0, "waiting_s": 0
        }));
        let mut failed = None;
        for (file, verified) in files.iter().zip(&fetched) {
            if stop() {
                return Err(cancelled());
            }
            match hooks.fetched(file, verified) {
                Ok(()) => {
                    let mut state = lock(&self.inner.state);
                    if state.active.as_ref().is_some_and(|job| job.id == job_id) {
                        state.files.retain(|pending| pending.id != file.id);
                    }
                    state.metadata.retain(|pending| pending.id != file.id);
                    self.save(&state);
                }
                Err(error) => { failed.get_or_insert(error); }
            }
        }
        failed.map_or(Ok(()), Err)
    }

    fn apply_progress(&self, id: &str, ev: &Value) {
        let mut state = lock(&self.inner.state);
        let Some(job) = state.active.as_mut().filter(|j| j.id == id && j.status == DownloadStatus::Downloading) else { return };
        let num = |k: &str| ev.get(k).and_then(Value::as_u64);
        if let Some(phase) = ev.get("phase").and_then(Value::as_str) {
            job.phase = phase.to_string();
        }
        if let Some(v) = num("downloaded") {
            job.downloaded = v;
        }
        if let Some(v) = num("total") {
            job.total = v;
        }
        if let Some(v) = num("speed_bps") {
            job.speed_bps = v;
        }
        if let Some(v) = num("waiting_s") {
            job.waiting_s = v;
        }
        if let Some(parts) = ev.get("parts").and_then(Value::as_array) {
            job.parts = parts
                .iter()
                .map(|p| PartProgress {
                    id: p.get("component").and_then(Value::as_str).unwrap_or_default().to_string(),
                    done: p.get("done").and_then(Value::as_u64).unwrap_or(0),
                    total: p.get("total").and_then(Value::as_u64).unwrap_or(0),
                })
                .collect();
        }
        job.updated_at = now_s();
        // Диск — не на каждый тик: после перезапуска достаточно снимка раз в пару секунд.
        if lock(&self.inner.last_persist).elapsed() > Duration::from_secs(2) {
            self.save(&state);
        }
    }

    /// Поставить закачку на паузу: статус «пауза» сразу, воркеры останавливаются на ближайшем чтении, скачанное
    /// остаётся. Поток, дочитывающий кусок, держит компоненты занятыми — следующий старт их подождёт.
    pub fn pause(&self, expected_job_id: Option<&str>) -> bool {
        let mut state = lock(&self.inner.state);
        let Some(job) = state.active.as_mut().filter(|job| {
            job.status == DownloadStatus::Downloading && expected_job_id.is_none_or(|id| job.id == id)
        }) else { return false };
        lock(&self.inner.pause).store(true, Ordering::SeqCst);
        job.status = DownloadStatus::Paused;
        job.speed_bps = 0;
        job.waiting_s = 0;
        job.updated_at = now_s();
        self.save(&state);
        true
    }

    /// Забыть остановленную закачку удалённых компонентов, чтобы «Продолжить» не вернуло удалённые гигабайты.
    pub fn forget_covering(&self, removed: &[String]) {
        let mut state = lock(&self.inner.state);
        let stale = state.active.as_ref().is_some_and(|j| {
            j.status != DownloadStatus::Downloading && j.ids.iter().any(|id| removed.contains(id))
        });
        if stale {
            state.active = None;
            state.replacements.clear();
            self.save(&state);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(status: DownloadStatus) -> DownloadJob {
        DownloadJob {
            id: "x".into(),
            ids: vec!["model-a-q8_0".into()],
            label: None,
            status,
            phase: "download".into(),
            downloaded: 5,
            total: 10,
            speed_bps: 7,
            waiting_s: 3,
            parts: vec![],
            error_code: None,
            error: None,
            started_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn a_download_running_at_exit_comes_back_as_interrupted() {
        let mut st = PersistentState { active: Some(job(DownloadStatus::Downloading)), ..Default::default() };
        assert!(recover_interrupted(&mut st));
        let j = st.active.unwrap();
        assert_eq!(j.status, DownloadStatus::Interrupted);
        assert_eq!(j.error_code.as_deref(), Some("interrupted"));
        assert_eq!((j.speed_bps, j.waiting_s, j.downloaded), (0, 0, 5), "скачанное не обнуляется");

        let mut done = PersistentState { active: Some(job(DownloadStatus::Completed)), ..Default::default() };
        assert!(!recover_interrupted(&mut done));
    }

    #[test]
    fn state_survives_a_restart_and_removal_forgets_it() {
        let root = std::env::temp_dir().join(format!("art-dl-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(root.join("models")).unwrap();
        persist(&root.join("models/.setup-download.json"), &PersistentState { active: Some(job(DownloadStatus::Downloading)), ..Default::default() }).unwrap();
        let d = Downloads::open(&root);
        assert_eq!(d.active().unwrap().status, DownloadStatus::Interrupted);
        assert!(!d.pause(None), "пауза без идущей закачки ничего не делает");
        d.forget_covering(&["model-b".into()]);
        assert!(d.active().is_some(), "чужие компоненты не забываются");
        d.forget_covering(&["model-a-q8_0".into()]);
        assert!(d.active().is_none());
        assert!(Downloads::open(&root).active().is_none(), "забытое не возвращается после перезапуска");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn pause_is_immediate_and_a_late_result_of_an_old_job_is_ignored() {
        let root = std::env::temp_dir().join(format!("art-dl-{}", uuid::Uuid::new_v4().simple()));
        let d = Downloads::open(&root);
        let flag = Arc::new(AtomicBool::new(false));
        *lock(&d.inner.pause) = flag.clone();
        lock(&d.inner.state).active = Some(job(DownloadStatus::Downloading));
        assert!(!d.pause(Some("old")));
        assert!(!flag.load(Ordering::SeqCst));
        assert!(d.pause(Some("x")));
        assert!(flag.load(Ordering::SeqCst), "воркеры получают стоп");
        let j = d.active().unwrap();
        assert_eq!((j.status, j.speed_bps), (DownloadStatus::Paused, 0), "статус «пауза» сразу");
        d.apply_progress("x", &serde_json::json!({ "downloaded": 9 }));
        assert_eq!(d.active().unwrap().downloaded, 5, "прогресс остановленной закачки не пишется");
        lock(&d.inner.state).active.as_mut().unwrap().id = "next".into();
        lock(&d.inner.state).active.as_mut().unwrap().status = DownloadStatus::Downloading;
        d.apply_progress("x", &serde_json::json!({ "downloaded": 9 }));
        assert_eq!(d.active().unwrap().downloaded, 5, "прогресс старой закачки не попадает в новую");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_component_is_held_only_while_its_download_runs_or_its_thread_is_still_alive() {
        let root = std::env::temp_dir().join(format!("art-dl-{}", uuid::Uuid::new_v4().simple()));
        let d = Downloads::open(&root);
        assert_eq!(d.downloading_among(&["model-a-q8_0"]), None);
        for (status, held) in [
            (DownloadStatus::Downloading, true),
            (DownloadStatus::Paused, false),
            (DownloadStatus::Interrupted, false),
            (DownloadStatus::Failed, false),
            (DownloadStatus::Completed, false),
        ] {
            lock(&d.inner.state).active = Some(job(status));
            assert_eq!(d.downloading_among(&["other", "model-a-q8_0"]).is_some(), held, "{status:?}");
            assert_eq!(d.downloading_among(&["other"]), None);
        }
        let paused = job(DownloadStatus::Paused);
        lock(&d.inner.state).active = Some(paused.clone());
        lock(&d.inner.alive).push((paused.id.clone(), paused.ids.clone()));
        assert_eq!(d.downloading_among(&["model-a-q8_0"]).as_deref(), Some("model-a-q8_0"), "a paused job whose thread may still publish holds");

        let mut next = job(DownloadStatus::Downloading);
        next.id = "next".into();
        next.ids = vec!["model-b".into()];
        lock(&d.inner.state).active = Some(next);
        assert_eq!(d.downloading_among(&["model-a-q8_0"]).as_deref(), Some("model-a-q8_0"), "another job started after the pause does not free the build the old thread still publishes");
        assert_eq!(d.downloading_among(&["model-b"]).as_deref(), Some("model-b"));
        lock(&d.inner.state).active = None;
        assert_eq!(d.downloading_among(&["model-a-q8_0"]).as_deref(), Some("model-a-q8_0"), "a job forgotten while its thread lives still holds");

        d.thread_ended(&paused.id);
        assert_eq!(d.downloading_among(&["model-a-q8_0"]), None);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn unknown_ids_are_refused_before_anything_starts() {
        let root = std::env::temp_dir().join(format!("art-dl-{}", uuid::Uuid::new_v4().simple()));
        let d = Downloads::open(&root);
        assert_eq!(d.start(vec!["vcruntime".into(), "nope".into()]).unwrap_err().code, "nothing_to_download");
        assert!(d.active().is_none());
        std::fs::remove_dir_all(&root).ok();
    }


    struct Seen(Mutex<Vec<(String, String)>>);

    impl FileHooks for Seen {
        fn bearer(&self, _file: &LooseFile) -> Option<String> {
            Some("the-key".into())
        }

        fn fetched(&self, file: &LooseFile, fetched: &Fetched) -> Result<(), DlError> {
            lock(&self.0).push((file.id.clone(), fetched.sha256.clone()));
            Ok(())
        }
    }

    fn ended(d: &Downloads) -> DownloadJob {
        for _ in 0..600 {
            let job = d.active().expect("a job");
            if job.status != DownloadStatus::Downloading && lock(&d.inner.alive).is_empty() {
                return job;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("the download did not end");
    }

    fn sha_of(bytes: &[u8]) -> String {
        <sha2::Sha256 as sha2::Digest>::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn files_outside_the_manifest_are_a_job_like_any_other_and_resume_by_their_ids() {
        let root = tempfile::tempdir().unwrap();
        let body: Vec<u8> = (0..40_000u32).map(|n| (n % 7) as u8).collect();
        let served = setup::testserver::serve(body.clone(), true);
        let file = |name: &str| LooseFile {
            id: format!("catalog:{name}"),
            url: served.url.clone(),
            dest_rel: format!("models/lora/other/{name}"),
            size: Some(body.len() as u64),
            sha256: Some(sha_of(&body)),
            key_of: Some("civitai".into()),
            meta: serde_json::json!({ "name": name }),
        };
        let d = Downloads::open(root.path());
        let seen = Arc::new(Seen(Mutex::new(Vec::new())));
        d.set_file_hooks(seen.clone());
        let started = d.start_files("First LoRA".into(), vec![file("one.safetensors")]).unwrap();
        assert_eq!((started.ids.clone(), started.label.as_deref()), (vec!["catalog:one.safetensors".to_string()], Some("First LoRA")));
        let job = ended(&d);
        assert_eq!((job.status, job.error.clone()), (DownloadStatus::Completed, None));
        assert_eq!(job.parts[0].id, "catalog:one.safetensors");
        assert_eq!(std::fs::read(root.path().join("models/lora/other/one.safetensors")).unwrap(), body);
        assert_eq!(*lock(&seen.0), vec![("catalog:one.safetensors".to_string(), sha_of(&body))]);
        assert!(served.heads().iter().all(|head| head.contains("authorization: bearer the-key")));
        let kept = std::fs::read_to_string(root.path().join("models/.setup-download.json")).unwrap();
        assert!(!kept.contains("the-key"), "a key is never written with the job");
        assert!(!kept.contains("\"files\""), "a finished download keeps no files to resume");

        // a download that was running when the app closed: its files are in the state file, and its ids continue it
        let mut interrupted = job.clone();
        interrupted.ids = vec!["catalog:two.safetensors".into()];
        interrupted.status = DownloadStatus::Downloading;
        persist(&root.path().join("models/.setup-download.json"), &PersistentState { active: Some(interrupted), files: vec![file("two.safetensors")], ..Default::default() }).unwrap();
        let reopened = Downloads::open(root.path());
        reopened.set_file_hooks(seen.clone());
        assert_eq!(reopened.active().unwrap().status, DownloadStatus::Interrupted);
        assert_eq!(reopened.start(vec!["something-else".into()]).unwrap_err().code, "nothing_to_download");
        let resumed = reopened.start(vec!["catalog:two.safetensors".into()]).unwrap();
        assert_eq!(resumed.label.as_deref(), Some("First LoRA"));
        assert_eq!(ended(&reopened).status, DownloadStatus::Completed);
        assert_eq!(lock(&seen.0).len(), 2);
        assert_eq!(d.start_files("nothing".into(), Vec::new()).unwrap_err().code, "nothing_to_download");
    }


    struct MetadataHooks<F> {
        publish: F,
        calls: Mutex<Vec<String>>,
        registered: Mutex<Vec<String>>,
    }

    impl<F> MetadataHooks<F> {
        fn new(publish: F) -> Self {
            Self { publish, calls: Mutex::new(Vec::new()), registered: Mutex::new(Vec::new()) }
        }
    }

    impl<F: Fn(&str, bool) -> Result<(), DlError> + Send + Sync> FileHooks for MetadataHooks<F> {
        fn bearer(&self, _file: &LooseFile) -> Option<String> {
            None
        }

        fn fetched(&self, file: &LooseFile, _fetched: &Fetched) -> Result<(), DlError> {
            let mut calls = lock(&self.calls);
            let first = !calls.contains(&file.id);
            calls.push(file.id.clone());
            (self.publish)(&file.id, first)?;
            lock(&self.registered).push(file.id.clone());
            Ok(())
        }
    }

    fn verified_file(root: &Path, name: &str, url: &str) -> LooseFile {
        let dest_rel = format!("models/{name}.safetensors");
        std::fs::write(root.join(&dest_rel), name.as_bytes()).unwrap();
        LooseFile {
            id: format!("catalog:{name}"),
            url: url.into(),
            dest_rel,
            size: Some(name.len() as u64),
            sha256: Some(sha_of(name.as_bytes())),
            key_of: None,
            meta: serde_json::json!({ "name": name }),
        }
    }

    #[test]
    fn only_failed_metadata_is_retried_after_the_active_job_changes() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("models")).unwrap();
        let file = |name| verified_file(root.path(), name, "http://127.0.0.1:1/unused");
        let downloads = Downloads::open(root.path());
        let hooks = Arc::new(MetadataHooks::new(|id: &str, first| {
            if id == "catalog:b" && first { Err(DlError::new("io", "metadata write failed")) } else { Ok(()) }
        }));
        downloads.set_file_hooks(hooks.clone());
        downloads.start_files("models".into(), vec![file("a"), file("b"), file("c")]).unwrap();
        let failed = ended(&downloads);
        assert_eq!((failed.status, failed.phase.as_str()), (DownloadStatus::Failed, "metadata"));
        assert_eq!(*lock(&hooks.calls), ["catalog:a", "catalog:b", "catalog:c"]);

        {
            let mut state = lock(&downloads.inner.state);
            state.active = Some(job(DownloadStatus::Completed));
            state.files.clear();
            downloads.save(&state);
        }
        let reopened = Downloads::open(root.path());
        reopened.set_file_hooks(hooks.clone());
        assert_eq!(reopened.start(vec!["catalog:a".into()]).unwrap_err().code, "nothing_to_download");
        let resumed = reopened.start(vec!["catalog:b".into()]).unwrap();
        assert_eq!(resumed.ids, ["catalog:b"]);
        assert_eq!(ended(&reopened).status, DownloadStatus::Completed);
        assert_eq!(*lock(&hooks.calls), ["catalog:a", "catalog:b", "catalog:c", "catalog:b"]);
    }

    #[test]
    fn cancelled_multi_file_metadata_resumes_only_unfinished() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("models")).unwrap();
        let served = setup::testserver::serve(b"b".to_vec(), true);
        let a = verified_file(root.path(), "a", &served.url);
        let b = verified_file(root.path(), "b", &served.url);
        let target = root.path().join(&b.dest_rel);
        let downloads = Downloads::open(root.path());
        let pause = Mutex::new(Some(downloads.clone()));
        let hooks = Arc::new(MetadataHooks::new(move |id: &str, _| {
            if id == "catalog:a" {
                let downloads = lock(&pause).take().expect("A publishes only once");
                let active = downloads.active().unwrap();
                assert_eq!(active.status, DownloadStatus::Downloading);
                assert_eq!(active.phase, "metadata");
                assert_eq!((active.downloaded, active.total), (2, 2));
                assert!(downloads.pause(Some(&active.id)));
            }
            Ok(())
        }));
        downloads.set_file_hooks(hooks.clone());
        downloads.start_files("models".into(), vec![a.clone(), b.clone()]).unwrap();
        let paused = ended(&downloads);
        assert_eq!((paused.status, paused.phase.as_str()), (DownloadStatus::Paused, "metadata"));
        assert_eq!(*lock(&hooks.calls), ["catalog:a"]);
        assert_eq!(*lock(&hooks.registered), ["catalog:a"]);
        drop(downloads);

        let reopened = Downloads::open(root.path());
        reopened.set_file_hooks(hooks.clone());
        let saved = reopened.active().unwrap();
        assert_eq!((saved.status, saved.phase.as_str()), (DownloadStatus::Paused, "metadata"));
        assert_eq!(reopened.start(vec![a.id]).unwrap_err().code, "nothing_to_download");

        std::fs::write(&target, b"x").unwrap();
        reopened.start(vec![b.id.clone()]).unwrap();
        let failed = ended(&reopened);
        assert_eq!((failed.status, failed.error_code.as_deref()), (DownloadStatus::Failed, Some("destination_taken")));
        assert_eq!(*lock(&hooks.calls), ["catalog:a"]);
        assert_eq!(*lock(&hooks.registered), ["catalog:a"]);

        std::fs::write(&target, b"b").unwrap();
        let resumed = reopened.start(vec![b.id]).unwrap();
        assert_eq!(resumed.ids, ["catalog:b"]);
        assert_eq!(ended(&reopened).status, DownloadStatus::Completed);
        assert_eq!(*lock(&hooks.calls), ["catalog:a", "catalog:b"]);
        assert_eq!(*lock(&hooks.registered), ["catalog:a", "catalog:b"]);
        assert!(served.heads().is_empty(), "verified files never need a byte request");
    }

    struct Renewing {
        fresh: String,
        asked: Mutex<Vec<String>>,
    }

    impl FileHooks for Renewing {
        fn bearer(&self, _file: &LooseFile) -> Option<String> {
            None
        }

        fn fetched(&self, _file: &LooseFile, _fetched: &Fetched) -> Result<(), DlError> {
            Ok(())
        }

        fn renewed(&self, file: &LooseFile) -> Option<String> {
            lock(&self.asked).push(file.url.clone());
            Some(self.fresh.clone())
        }
    }

    #[test]
    fn a_link_that_expires_mid_download_is_asked_again_and_the_download_resumes() {
        let root = tempfile::tempdir().unwrap();
        // three chunks of the downloader: 16 MiB, 16 MiB and 8 MiB
        let body: Vec<u8> = (0..40 * 1024 * 1024u32).map(|n| (n % 251) as u8).collect();
        // the signed address answers the first look and one chunk, then refuses
        let served = setup::testserver::serve_expiring(body.clone(), 2);
        let base = served.url.trim_end_matches("/file.safetensors").to_string();
        let (signed, fresh) = (format!("{base}/signed/model.safetensors"), format!("{base}/fresh/model.safetensors"));
        let file = LooseFile {
            id: "catalog:civitai:1:2:model.safetensors".into(),
            url: signed.clone(),
            dest_rel: "models/lora/other/model.safetensors".into(),
            size: Some(body.len() as u64),
            sha256: Some(sha_of(&body)),
            key_of: None,
            meta: Value::Null,
        };
        let d = Downloads::open(root.path());
        let hooks = Arc::new(Renewing { fresh: fresh.clone(), asked: Mutex::new(Vec::new()) });
        d.set_file_hooks(hooks.clone());
        d.start_files("Model".into(), vec![file]).unwrap();
        let job = ended(&d);
        assert_eq!((job.status, job.error.clone()), (DownloadStatus::Completed, None));
        assert_eq!(std::fs::read(root.path().join("models/lora/other/model.safetensors")).unwrap(), body);
        assert_eq!(*lock(&hooks.asked), vec![signed], "the site is asked once, for the address that expired");
        let heads = served.heads();
        let ranges = |part: &str| -> Vec<String> {
            heads.iter().filter(|head| head.lines().next().is_some_and(|line| line.contains(part))).filter_map(|head| head.lines().find_map(|line| line.strip_prefix("range: bytes=")).map(|span| span.trim().to_string())).collect()
        };
        let kept: Vec<String> = ranges("/signed/").into_iter().filter(|span| span != "0-0").take(1).collect();
        let mut from_fresh = ranges("/fresh/");
        assert_eq!(from_fresh.iter().filter(|span| *span == "0-0").count(), 1, "one look at the new address");
        from_fresh.retain(|span| span != "0-0");
        assert_eq!(from_fresh.len(), 2, "only the two chunks that had not come are asked again: {from_fresh:?}");
        assert!(!from_fresh.contains(&kept[0]), "the chunk that came from the expired address is kept: {kept:?}");

        // a server that refuses the file while the site gives the same address: that is the server's refusal,
        // not a link that ran out
        let never = setup::testserver::serve_expiring(b"0123456789".to_vec(), 0);
        let dead = format!("{}/signed/dead.safetensors", never.url.trim_end_matches("/file.safetensors"));
        let loose = |id: &str, url: &str| LooseFile { id: id.into(), url: url.into(), dest_rel: format!("models/lora/other/{id}.safetensors"), size: Some(10), sha256: None, key_of: None, meta: Value::Null };
        let d = Downloads::open(root.path());
        d.set_file_hooks(Arc::new(Renewing { fresh: dead.clone(), asked: Mutex::new(Vec::new()) }));
        d.start_files("Refused".into(), vec![loose("refused", &dead)]).unwrap();
        let job = ended(&d);
        assert_eq!((job.status, job.error_code.as_deref()), (DownloadStatus::Failed, Some("http_status")), "{:?}", job.error);

        // every address the site gives runs out at once: the download ends with the code after a bounded number of tries
        let d = Downloads::open(root.path());
        let hooks = Arc::new(Rotating { base: format!("{}/signed/", never.url.trim_end_matches("/file.safetensors")), asked: std::sync::atomic::AtomicUsize::new(0) });
        d.set_file_hooks(hooks.clone());
        d.start_files("Expiring".into(), vec![loose("expiring", &format!("{}first", hooks.base))]).unwrap();
        let job = ended(&d);
        assert_eq!((job.status, job.error_code.as_deref()), (DownloadStatus::Failed, Some("link_expired")), "{:?}", job.error);
        assert_eq!(hooks.asked.load(Ordering::SeqCst), MOST_RENEWALS);
    }

    /// A site that gives another address each time it is asked.
    struct Rotating {
        base: String,
        asked: std::sync::atomic::AtomicUsize,
    }

    impl FileHooks for Rotating {
        fn bearer(&self, _file: &LooseFile) -> Option<String> {
            None
        }

        fn fetched(&self, _file: &LooseFile, _fetched: &Fetched) -> Result<(), DlError> {
            Ok(())
        }

        fn renewed(&self, _file: &LooseFile) -> Option<String> {
            Some(format!("{}{}", self.base, self.asked.fetch_add(1, Ordering::SeqCst)))
        }
    }

    #[test]
    fn what_makes_room_for_a_download_runs_only_when_the_download_starts() {
        let root = tempfile::tempdir().unwrap();
        let d = Downloads::open(root.path());
        let ran = AtomicBool::new(false);
        let make_room = || {
            ran.store(true, Ordering::SeqCst);
            Ok(())
        };
        assert_eq!(d.start_after(vec!["no-such-component".into()], make_room).unwrap_err().code, "nothing_to_download");
        lock(&d.inner.state).active = Some(job(DownloadStatus::Downloading));
        assert_eq!(d.start_after(vec!["test-variant".into()], make_room).unwrap_err().code, "busy");
        assert!(!ran.load(Ordering::SeqCst), "nothing went to the bin for a download that did not start");
        // a refusal of what makes room stops the download before it starts
        lock(&d.inner.state).active = None;
        let refused = d.start_after(vec!["test-variant".into()], || Err(DlError::new("bin_failed", "the bin is full"))).unwrap_err();
        assert_eq!(refused.code, "bin_failed");
        assert!(d.active().is_none());
    }


    #[test]
    fn files_that_do_not_fit_the_disk_are_refused_before_the_first_byte_with_the_bytes_needed_and_free() {
        let root = tempfile::tempdir().unwrap();
        let served = setup::testserver::serve(b"x".to_vec(), true);
        let file = |name: &str, size: u64| LooseFile {
            id: format!("catalog:{name}"),
            url: served.url.clone(),
            dest_rel: format!("models/lora/other/{name}"),
            size: Some(size),
            sha256: None,
            key_of: None,
            meta: Value::Null,
        };
        let d = Downloads::open(root.path());
        let each = u64::MAX / 4;
        let refused = d.start_files("Two files".into(), vec![file("a.safetensors", each), file("b.safetensors", each)]).unwrap_err();
        assert_eq!(refused.code, "disk_space");
        let details = refused.details.expect("the bytes needed and free");
        assert_eq!(details["need_bytes"].as_u64(), Some(each * 2), "the sum of the batch");
        assert!(details["free_bytes"].as_u64().is_some_and(|free| free > 0 && free < each));
        assert!(d.active().is_none(), "nothing started");
        assert!(served.heads().is_empty(), "nothing was asked: {:?}", served.heads());
    }
}
