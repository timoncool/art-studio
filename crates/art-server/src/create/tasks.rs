//! The tasks of the queue: a task is one press of the button, and its record `data/tasks/<task>/batch.json` lists
//! its units. A unit is a persistent job whose record `data/tasks/<task>/<index>/job.json` says what became of it,
//! so a restart finds the unfinished units `interrupted` and `continue` queues only those.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{failed, kind_of, prepare, run_unit, preview, CreateError, Deps, Prepared, Recipe};
use super::recipe::SourceRef;
use crate::app::Localize;
use crate::jobs::store as job_store;
use crate::jobs::{AdmissionError, EnqueueError, JobMeta, MoveTo, QueueError, Target, UnitEnd};
use crate::library::{Library, Query};
use crate::upscale::{self, UpscaleRecord};

const BATCH: &str = "batch.json";
const BROKEN_CODE: &str = "task_record_broken";
/// How many finished tasks the folder keeps: the oldest go when a restart finds more.
const KEPT_FINISHED: usize = 200;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Batch {
    pub(super) id: String,
    pub(super) created_at: u64,
    /// The prepared recipe of the whole task: repeating it makes the same pictures, seeds included.
    recipe: BatchRecipe,
    /// The units go before the pictures that wait in turn.
    pub(super) ahead: bool,
    /// The project the works belong to; a unit continued after a restart keeps it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) project: Option<String>,
    /// Why the program makes the pictures when the person did not ask for them; a continued unit keeps it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) purpose: Option<String>,
    /// The comparison grid the task is a cell of.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) grid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) auto_batch: Option<super::auto_batch::Decision>,
    pub(super) units: Vec<UnitRec>,
    /// Set when a restart could not read the library: interrupted units are not yet checked against the pictures
    /// already saved, so they are not continued until they are.
    #[serde(skip)]
    pub(super) unreconciled: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
enum BatchRecipe {
    Upscale(Box<UpscaleRecord>),
    Image(Box<Recipe>),
}

impl BatchRecipe {
    fn view(&self) -> Value {
        match self {
            Self::Upscale(record) => record.recipe(),
            Self::Image(recipe) => json!(recipe),
        }
    }

    fn image(self) -> Result<Recipe, TaskError> {
        match self {
            Self::Image(recipe) => Ok(*recipe),
            Self::Upscale(_) => Err(TaskError::BadPatch("Use the saved Upscale recipe with POST /tasks".into())),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct UnitRec {
    pub(super) index: u32,
    pub(super) seed: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) seeds: Vec<u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) works: Vec<String>,
    #[serde(default)]
    pub(super) job_id: String,
    /// queued, done, error, cancelled or interrupted; the unit's `job.json` is the truth, this is its copy.
    pub(super) state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) work: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) error: Option<String>,
}

impl UnitRec {
    pub(super) fn group(&self) -> &[u64] {
        if self.seeds.is_empty() { std::slice::from_ref(&self.seed) } else { &self.seeds }
    }

    fn result(&mut self, result: Option<&Value>) {
        if let Some(result) = result {
            self.work = result["work"].as_str().map(str::to_string);
            if let Some(works) = result["works"].as_array() {
                self.works = works.iter().filter_map(|id| id.as_str().map(str::to_owned)).collect();
            }
        }
    }

    fn is_finished(&self) -> bool {
        matches!(self.state.as_str(), "done" | "error" | "cancelled")
    }
}

/// The tasks the service knows: the ones of this run and the ones the folder kept.
#[derive(Clone)]
pub(crate) struct Tasks {
    shared: Arc<Shared>,
    /// Tasks whose units changed state: a writer thread copies them to their `batch.json`, so the queue never
    /// waits for the disk while it tells a task how a unit ended.
    changed: std::sync::mpsc::Sender<String>,
}

struct Shared {
    recordings: Mutex<HashMap<String, Vec<super::preview::Pending>>>,
    dir: PathBuf,
    batches: Mutex<HashMap<String, Batch>>,
    /// Held from taking a task's latest state to the end of writing it: the last write is the latest state.
    files: Mutex<()>,
    /// Folders whose `batch.json` could not be read: task id to the reason. They are listed, never silently lost.
    broken: Mutex<HashMap<String, String>>,
}

fn state_of_record(record: &job_store::JobRecord) -> &'static str {
    match record.state.as_str() {
        job_store::STATE_DONE => "done",
        job_store::STATE_FAILED => "error",
        job_store::STATE_CANCELLED => "cancelled",
        _ => "interrupted",
    }
}

fn now_secs() -> u64 {
    crate::platform::time::unix_seconds()
}

impl Tasks {
    /// The folders of the tasks kept under `dir`. No folder yet is normal; anything else that cannot be read is said.
    fn folders(dir: &Path) -> Vec<PathBuf> {
        let entries = match std::fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
            Err(error) => {
                tracing::error!("[ERROR] {}: {error}", dir.display());
                return Vec::new();
            }
        };
        let mut folders = Vec::new();
        for entry in entries {
            match entry {
                Ok(entry) if entry.path().is_dir() => folders.push(entry.path()),
                Ok(_) => {}
                Err(error) => tracing::error!("[ERROR] {}: {error}", dir.display()),
            }
        }
        folders
    }

    pub(crate) fn open(data: &Path, library: &Library) -> (Tasks, usize) {
        let dir = data.join("tasks");
        let mut batches = HashMap::new();
        let mut broken = HashMap::new();
        let mut interrupted = 0;
        for folder in Self::folders(&dir) {
            let mut batch = match read_batch(&folder) {
                Ok(batch) => batch,
                Err(error) => {
                    tracing::error!("[ERROR] task folder {}: {error}", folder.display());
                    if let Some(name) = folder.file_name().and_then(|name| name.to_str()) {
                        broken.insert(name.to_string(), error);
                    }
                    continue;
                }
            };
            interrupted += job_store::recover(&folder);
            let mut unsubmitted = matches!(&batch.recipe, BatchRecipe::Upscale(_))
                && batch.units.iter().all(|unit| unit.job_id.is_empty());
            for unit in &mut batch.units {
                match job_store::read(&folder.join(unit.index.to_string())) {
                    Ok(Some(record)) => {
                        unsubmitted = false;
                        unit.job_id = record.job_id.clone();
                        unit.state = state_of_record(&record).into();
                        unit.result(record.result.as_ref());
                        unit.error = record.error.as_ref().map(|error| error.code.clone());
                    }
                    Ok(None) => unit.state = "interrupted".into(),
                    Err(error) => {
                        unsubmitted = false;
                        tracing::error!("[ERROR] {error}");
                        unit.state = "interrupted".into();
                    }
                }
            }
            if unsubmitted {
                // A crash before the first job record was written did not submit the task.
                remove_folder(&folder);
                continue;
            }
            if batch.units.iter().any(|unit| unit.state == "interrupted") {
                match saved_members(library, &batch) {
                    Ok(made) => {
                        adopt_saved(&folder, &mut batch, &made);
                    }
                    Err(error) => {
                        tracing::error!("[ERROR] task {}: its saved pictures cannot be read, so its interrupted units cannot be continued yet: {}", batch.id, error.localize());
                        batch.unreconciled = true;
                    }
                }
            }
            batches.insert(batch.id.clone(), batch);
        }
        let ids: Vec<String> = batches.keys().cloned().collect();
        let shared = Arc::new(Shared { recordings: Mutex::default(), dir, batches: Mutex::new(batches), files: Mutex::new(()), broken: Mutex::new(broken) });
        let (changed, told) = std::sync::mpsc::channel::<String>();
        let writer = shared.clone();
        let spawned = std::thread::Builder::new().name("task-records".into()).spawn(move || {
            while let Ok(first) = told.recv() {
                let mut tasks = vec![first];
                tasks.extend(told.try_iter());
                tasks.sort();
                tasks.dedup();
                for id in tasks {
                    if let Err(error) = Self::persist_in(&writer, &id) {
                        tracing::error!("[ERROR] {error}");
                    }
                }
            }
        });
        if let Err(error) = spawned {
            tracing::error!("[ERROR] the writer of task records did not start: {error}");
        }
        let tasks = Tasks { shared, changed };
        for id in &ids {
            if let Err(error) = tasks.persist(id) {
                tracing::error!("[ERROR] {error}");
            }
        }
        tasks.forget_oldest_finished();
        let remaining = tasks.lock().values().flat_map(|batch| &batch.units)
            .filter(|unit| unit.state == "interrupted").count();
        tracing::info!("ART_RECOVERY {}", json!({
            "pid": std::process::id(), "interrupted": interrupted, "resumable": remaining
        }));
        (tasks, interrupted)
    }

    /// Checks the interrupted units of a task whose restart could not read the library against the pictures it
    /// holds now: a unit whose picture was saved is done, the others stay interrupted.
    fn reconcile(&self, task: &str, made: &[SavedMember]) {
        {
            let mut all = self.lock();
            let Some(batch) = all.get_mut(task) else { return };
            adopt_saved(&self.shared.dir.join(task), batch, made);
            batch.unreconciled = false;
        }
        if let Err(error) = self.persist(task) {
            tracing::error!("[ERROR] {error}");
        }
    }

    /// The task folders that could not be read: id and reason.
    pub(super) fn broken(&self) -> Vec<(String, String)> {
        let mut all: Vec<(String, String)> = self.shared.broken.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).iter().map(|(id, reason)| (id.clone(), reason.clone())).collect();
        all.sort();
        all
    }

    pub(super) fn broken_reason(&self, id: &str) -> Option<String> {
        self.shared.broken.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(id).cloned()
    }

    /// Gives up a task whose record cannot be read: its folder is removed first, and only then does it leave the list.
    pub(super) fn forget_broken(&self, id: &str) -> Result<bool, TaskError> {
        let mut broken = self.shared.broken.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if !broken.contains_key(id) {
            return Ok(false);
        }
        let folder = self.shared.dir.join(id);
        match std::fs::remove_dir_all(&folder) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(TaskError::File(t!("common-write", what = folder.display().to_string(), error = error.to_string()))),
        }
        broken.remove(id);
        Ok(true)
    }

    /// The tasks learn how their units end from the queue.
    pub(crate) fn attach(&self, jobs: &crate::jobs::JobQueue) {
        let tasks = self.clone();
        jobs.set_unit_observer(move |end| tasks.note(end));
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Batch>> {
        self.shared.batches.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Writes the task's latest state to its `batch.json`.
    fn persist(&self, id: &str) -> Result<(), String> {
        Self::persist_in(&self.shared, id)
    }

    fn persist_in(shared: &Shared, id: &str) -> Result<(), String> {
        let _writing = shared.files.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let batch = shared.batches.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(id).cloned();
        match batch {
            Some(batch) => write_batch(&shared.dir, &batch),
            None => Ok(()),
        }
    }

    pub(super) fn unit_dir(&self, task: &str, index: u32) -> PathBuf {
        self.shared.dir.join(task).join(index.to_string())
    }

    pub(super) fn recording_limit(&self, task: &str) -> usize {
        (256 << 20) / self.lock().get(task).map_or(1, |b| b.units.len().max(1))
    }

    pub(super) fn defer_gif(&self, task: &str, index: u32, slot: &super::preview::Slot, library: Arc<Library>, id: String) {
        let mut recordings = self.shared.recordings.lock().unwrap_or_else(|e| e.into_inner());
        slot.defer(recordings.entry(task.to_owned()).or_default(), index, library, id);
    }

    fn note(&self, end: &UnitEnd) {
        {
            let mut all = self.lock();
            let Some(batch) = all.get_mut(&end.task) else { return };
            let Some(index) = end.index else { return };
            let Some(unit) = batch.units.iter_mut().find(|unit| unit.index == index) else { return };
            unit.job_id = end.job_id.clone();
            unit.state = end.status.to_string();
            unit.result(end.result.as_ref());
            unit.error = end.error_code.clone();
            if batch.units.iter().all(|u| u.is_finished() || u.state == "interrupted") {
                let jobs = self.shared.recordings.lock().unwrap_or_else(|e| e.into_inner()).remove(&end.task);
                for job in jobs.into_iter().flatten() { job.submit(); }
            }
        }
        if self.changed.send(end.task.clone()).is_err() {
            tracing::error!("[ERROR] the writer of task records has stopped: {} is not written", end.task);
        }
    }

    pub(super) fn create(&self, batch: Batch) -> Result<(), String> {
        let (id, units) = (batch.id.clone(), batch.units.len() as u32);
        self.lock().insert(id.clone(), batch);
        let made = self.persist(&id).and_then(|()| {
            (0..units).try_for_each(|index| {
                let folder = self.unit_dir(&id, index);
                std::fs::create_dir_all(&folder).map_err(|error| t!("common-read", path = folder.display().to_string(), error = error.to_string()))
            })
        });
        if made.is_err() {
            self.discard(&id);
        }
        made
    }

    pub(crate) fn create_upscale(
        &self, id: &str, recipe: UpscaleRecord, project: Option<String>, ahead: bool, seed: u64,
    ) -> Result<(), String> {
        self.create(batch_of(id, BatchRecipe::Upscale(Box::new(recipe)), project, ahead, seed, 1))
    }

    pub(crate) fn upscale_unit_dir(&self, task: &str) -> PathBuf {
        self.unit_dir(task, 0)
    }

    pub(crate) fn set_upscale_job(&self, task: &str, job: &str) {
        self.set_unit(task, 0, |unit| unit.job_id = job.to_owned());
    }

    pub(crate) fn discard_upscale(&self, id: &str) {
        self.discard(id);
    }

    pub(super) fn get(&self, id: &str) -> Option<Batch> {
        self.lock().get(id).cloned()
    }

    fn predecessor_work(&self, task: &str, index: u32) -> Result<String, CreateError> {
        // The serial queue tells our observer the terminal state before it runs the next job.
        self.lock().get(task)
            .and_then(|batch| batch.units.iter().find(|unit| unit.index == index))
            .filter(|unit| unit.state == "done")
            .and_then(|unit| unit.work.clone())
            .ok_or_else(|| CreateError::Engine(art_engine_api::EngineError::BadRequest {
                field: "source.work".into(),
                detail: format!("loopback stage {} has no completed predecessor work", index + 2),
            }))
    }

    fn newest_first(&self) -> Vec<Batch> {
        let mut all: Vec<Batch> = self.lock().values().cloned().collect();
        all.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.id.cmp(&a.id)));
        all
    }

    pub(super) fn set_unit(&self, task: &str, index: u32, change: impl FnOnce(&mut UnitRec)) {
        {
            let mut all = self.lock();
            let Some(batch) = all.get_mut(task) else { return };
            if let Some(unit) = batch.units.iter_mut().find(|unit| unit.index == index) {
                change(unit);
            }
        }
        if let Err(error) = self.persist(task) {
            tracing::error!("[ERROR] {error}");
        }
    }

    /// Moves every unit that is in `from` to `to` in one step under the lock and returns the task as it was seen
    /// with the units taken. Of two calls that overlap, the second finds nothing: a unit is taken once.
    pub(super) fn claim(&self, task: &str, from: &str, to: &str) -> Result<(Batch, Vec<UnitRec>), TaskError> {
        let taken = {
            let mut all = self.lock();
            let batch = all.get_mut(task).ok_or_else(|| TaskError::NotFound(task.to_string()))?;
            let seen = batch.clone();
            let mut before = Vec::new();
            for unit in batch.units.iter_mut().filter(|unit| unit.state == from) {
                before.push(unit.clone());
                unit.state = to.to_string();
                if unit.works.is_empty() { unit.work = None; }
                unit.error = None;
            }
            (seen, before)
        };
        if !taken.1.is_empty() {
            if let Err(error) = self.persist(task) {
                tracing::error!("[ERROR] {error}");
            }
        }
        Ok(taken)
    }

    /// Puts units taken by `claim` back as they were.
    pub(super) fn give_back(&self, task: &str, units: &[UnitRec]) {
        for before in units {
            self.set_unit(task, before.index, |unit| *unit = before.clone());
        }
    }

    pub(super) fn discard(&self, task: &str) {
        let _writing = self.shared.files.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        self.lock().remove(task);
        remove_folder(&self.shared.dir.join(task));
    }

    // A concurrent retry or resume can claim a terminal unit. Check the
    // predicate under the same lock that removes the record, not on a snapshot.
    fn clear_matching(&self, eligible: fn(&Batch) -> bool) -> std::collections::HashSet<String> {
        let candidates: Vec<String> = self.lock().values()
            .filter(|batch| eligible(batch)).map(|batch| batch.id.clone()).collect();
        candidates.into_iter().filter(|id| self.discard_if(id, eligible)).collect()
    }

    fn discard_if(&self, task: &str, eligible: fn(&Batch) -> bool) -> bool {
        let _writing = self.shared.files.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        {
            let mut all = self.lock();
            if !all.get(task).is_some_and(eligible) {
                return false;
            }
            all.remove(task);
        }
        remove_folder(&self.shared.dir.join(task));
        true
    }

    pub(crate) fn clear_finished(&self) -> usize {
        self.clear_matching(finished_task).len()
    }

    pub(crate) fn clear_errors(&self) -> usize {
        self.clear_matching(error_task).len() + self.clear_broken()
    }

    pub(crate) fn clear_all(&self) -> usize {
        self.clear_matching(clearable_task).len() + self.clear_broken()
    }

    fn clear_broken(&self) -> usize {
        let ids: Vec<String> = self.shared.broken.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).keys().cloned().collect();
        let mut gone = 0;
        for id in ids {
            let folder = self.shared.dir.join(&id);
            match std::fs::remove_dir_all(&folder) {
                Ok(()) => {
                    self.shared.broken.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&id);
                    gone += 1;
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    self.shared.broken.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&id);
                    gone += 1;
                }
                Err(error) => tracing::error!("[ERROR] {}: {error}", folder.display()),
            }
        }
        gone
    }

    fn forget_oldest_finished(&self) {
        let finished: Vec<String> = self.newest_first().into_iter().filter(|batch| batch.units.iter().all(UnitRec::is_finished)).map(|batch| batch.id).collect();
        for id in finished.iter().skip(KEPT_FINISHED) {
            self.discard(id);
        }
    }
}

fn successful_task(batch: &Batch) -> bool {
    !batch.units.is_empty() && batch.units.iter().all(|unit| unit.state == "done")
}

fn finished_task(batch: &Batch) -> bool {
    batch.units.iter().all(UnitRec::is_finished)
}

fn clearable_task(batch: &Batch) -> bool {
    batch.units.iter().all(|unit| unit.is_finished() || unit.state == "interrupted")
}

/// Remove only successful series. Keep every job belonging to a mixed or active series.
pub(crate) async fn clear_done(deps: &Deps) -> Value {
    let tasks = deps.tasks.clear_matching(successful_task);
    let jobs = deps.jobs.clear_done(&tasks).await;
    json!({ "jobs": jobs.len(), "tasks": tasks.len() })
}

fn error_task(batch: &Batch) -> bool {
    clearable_task(batch) && batch.units.iter().any(|unit| matches!(unit.state.as_str(), "error" | "cancelled" | "interrupted"))
}

struct SavedMember {
    id: String,
    seed: u64,
    position: Option<(u64, u64)>,
}

fn saved_members(library: &Library, batch: &Batch) -> Result<Vec<SavedMember>, crate::library::LibraryError> {
    let indexed = matches!(&batch.recipe, BatchRecipe::Image(recipe)
        if recipe.batch_size > 1 || recipe.seed_mode == Some(super::recipe::SeedMode::Locked));
    let page = library.list(&Query { limit: 200, task: Some(batch.id.clone()), with_purposes: true, ..Default::default() })?;
    page.works.into_iter().map(|row| {
        let position = if indexed {
            let settings = library.get(&row.id)?.work.origin.settings;
            let group = settings.get("batch_group").and_then(Value::as_u64);
            let slot = settings.get("batch_index").and_then(Value::as_u64);
            Some(group.zip(slot).ok_or_else(|| crate::library::LibraryError::Io(format!("missing batch coordinates for {}", row.id)))?)
        } else { None };
        Ok(SavedMember { id: row.id, seed: row.seed, position })
    }).collect()
}

/// Seeds alone are not identities: locked batches intentionally repeat them. The saver commits
/// in slot order, so even a crash between the library write and the job record leaves a prefix.
fn adopt_saved(folder: &Path, batch: &mut Batch, made: &[SavedMember]) {
    for unit in batch.units.iter_mut().filter(|unit| unit.state == "interrupted") {
        let seeds = unit.group().to_vec();
        for (slot, seed) in seeds.iter().enumerate().skip(unit.works.len()) {
            let Some(member) = made.iter().find(|item| item.seed == *seed &&
                item.position.is_none_or(|pos| pos == (unit.index as u64, slot as u64))) else { break };
            unit.works.push(member.id.clone());
        }
        unit.work = unit.works.first().cloned();
        if unit.works.len() != seeds.len() { continue; }
        unit.state = "done".into();
        let id = unit.works[0].clone();
        if let Err(error) = job_store::update(&folder.join(unit.index.to_string()), |record| {
            record.state = job_store::STATE_DONE.into();
            record.error = None;
            record.result = Some(json!({ "work": id, "works": unit.works, "seeds": seeds }));
        }) {
            tracing::error!("[ERROR] {error}");
        }
    }
}

fn read_batch(folder: &Path) -> Result<Batch, String> {
    let path = folder.join(BATCH);
    let text = std::fs::read_to_string(&path).map_err(|error| t!("common-read", path = path.display().to_string(), error = error.to_string()))?;
    let batch: Batch = serde_json::from_str(&text).map_err(|error| t!("common-parse", path = path.display().to_string(), error = error.to_string()))?;
    let size = match &batch.recipe { BatchRecipe::Image(recipe) => recipe.batch_size as usize, BatchRecipe::Upscale(_) => 1 };
    let mut saved = std::collections::HashSet::new();
    if !(1..=super::recipe::MAX_COUNT as usize).contains(&size) || batch.units.is_empty() || batch.units.len() > super::recipe::MAX_COUNT as usize / size ||
        batch.units.iter().enumerate().any(|(index, unit)| {
            unit.index as usize != index || unit.group().len() != size || unit.group()[0] != unit.seed ||
                unit.works.len() > size || unit.works.iter().any(|id| id.is_empty() || !saved.insert(id))
        }) {
        return Err(t!("common-parse", path = path.display().to_string(), error = "invalid batch members"));
    }
    Ok(batch)
}

fn write_batch(root: &Path, batch: &Batch) -> Result<(), String> {
    let folder = root.join(&batch.id);
    std::fs::create_dir_all(&folder).map_err(|error| t!("common-read", path = folder.display().to_string(), error = error.to_string()))?;
    let body = serde_json::to_vec_pretty(batch).map_err(|error| t!("jobs-serialize-record", error = error.to_string()))?;
    crate::platform::fs::write_atomic(&folder.join(BATCH), &body)
}

/// The queue's own record of a task: nothing of the person's is in it, the pictures are works of the library.
fn remove_folder(folder: &Path) {
    if let Err(error) = std::fs::remove_dir_all(folder) {
        if error.kind() != std::io::ErrorKind::NotFound {
            tracing::error!("[ERROR] {}: {error}", folder.display());
        }
    }
}

#[derive(Debug)]
pub(crate) enum TaskError {
    NotFound(String),
    /// What the order was about found nothing to act on.
    Nothing(&'static str),
    BadPatch(String),
    /// A queue file that could not be written or read: the localized reason.
    File(String),
    /// A task whose record cannot be read: its id and the localized reason. Only giving it up is possible.
    Broken(String, String),
    Queue(QueueError),
    Create(CreateError),
}

impl From<CreateError> for TaskError {
    fn from(error: CreateError) -> Self {
        TaskError::Create(error)
    }
}

impl TaskError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            TaskError::NotFound(_) | TaskError::Queue(QueueError::NotFound(_)) => "not_found",
            TaskError::Nothing(_) | TaskError::Queue(QueueError::Nothing) => "nothing_to_do",
            TaskError::BadPatch(_) => "bad_patch",
            TaskError::File(_) => "queue_file",
            TaskError::Broken(..) => BROKEN_CODE,
            TaskError::Queue(QueueError::NotWaiting(_)) => "not_waiting",
            TaskError::Queue(QueueError::NotRemoved(_)) => "not_removed",
            TaskError::Queue(QueueError::Project(error)) => crate::projects::ProjectError::from(error.clone()).code(),
            TaskError::Create(error) => error.code(),
        }
    }
}

impl Localize for TaskError {
    fn localize(&self) -> String {
        match self {
            TaskError::NotFound(id) | TaskError::Queue(QueueError::NotFound(id)) => t!("queue-not-found", id = id.clone()),
            TaskError::Nothing(order) => match *order {
                "stop" => t!("queue-nothing-stop"),
                "cancel" => t!("queue-nothing-cancel"),
                "move" => t!("queue-nothing-move"),
                "remove" => t!("queue-nothing-remove"),
                "restore" => t!("queue-nothing-restore"),
                "retry" => t!("queue-nothing-retry"),
                "continue" => t!("queue-nothing-continue"),
                "save" => t!("queue-nothing-save"),
                _ => t!("queue-nothing-discard"),
            },
            TaskError::Queue(QueueError::Nothing) => t!("queue-nothing-stop"),
            TaskError::BadPatch(detail) => t!("queue-bad-patch", detail = detail.clone()),
            TaskError::File(message) => message.clone(),
            TaskError::Broken(id, detail) => t!("queue-task-broken", id = id.clone(), detail = detail.clone()),
            TaskError::Queue(QueueError::NotWaiting(id)) => t!("queue-not-waiting", id = id.clone()),
            TaskError::Queue(QueueError::NotRemoved(id)) => t!("queue-not-removed", id = id.clone()),
            TaskError::Queue(QueueError::Project(error)) => crate::projects::ProjectError::from(error.clone()).localize(),
            TaskError::Create(error) => error.localize(),
        }
    }
}

/// An order of the queue over a task: a refusal says which order found nothing.
fn about(order: &'static str, error: QueueError) -> TaskError {
    match error {
        QueueError::Nothing | QueueError::NotFound(_) => TaskError::Nothing(order),
        other => TaskError::Queue(other),
    }
}

fn queue_error(error: AdmissionError) -> CreateError {
    match error {
        AdmissionError::Queue(EnqueueError::Store(detail)) => CreateError::Queue(t!("queue-store-failed", detail = detail)),
        AdmissionError::Queue(EnqueueError::Conflict { job_id, .. }) => CreateError::Queue(t!("queue-conflict", job = job_id)),
        AdmissionError::Project(error) => CreateError::Project(error.into()),
    }
}

/// One pass owns one durable job. A retry submits only its uncommitted suffix.
pub(super) async fn enqueue_unit(deps: &Deps, task: &str, prepared: &Prepared, project: Option<&str>, unit: &UnitRec, ahead: bool) -> Result<String, CreateError> {
    let index = unit.index;
    let seeds = unit.group().to_vec();
    let saved = unit.works.clone();
    if seeds.len() != prepared.recipe.batch_size as usize || saved.len() >= seeds.len() {
        return Err(CreateError::Queue(format!("invalid batch record for task {task}, group {index}")));
    }
    let seed = seeds[saved.len()];
    let loopback = prepared.recipe.loopback_count > 1;
    let mut one = prepared.clone();
    one.recipe.seed = Some(seed);
    one.recipe.count = 1;
    one.recipe.loopback_count = 1;
    let mut info = json!({
        "task": task,
        "index": index,
        "count": prepared.recipe.unit_count(),
        "batch_size": seeds.len(),
        "seeds": seeds,
        "operation": one.recipe.operation.name(),
        "model": one.recipe.model,
        "prompt": one.recipe.prompt,
        "width": one.recipe.width,
        "height": one.recipe.height,
        "seed": seed,
        "project": project,
    });
    if let Some(purpose) = &one.purpose {
        info["purpose"] = json!(purpose);
    }
    let args = json!({ "task": task, "index": index, "recipe": one.recipe, "seeds": seeds });
    let mut meta = JobMeta::new(kind_of(one.recipe.operation), None).with_task(task).with_unit(index).with_info(info).stored(deps.tasks.unit_dir(task, index), args);
    if ahead || one.recipe.source.is_some() {
        meta = meta.ahead();
    }
    let slot = Arc::new(preview::Slot::for_pass(seeds.len(), prepared.recipe.unit_count() as usize));
    let (unit_deps, unit_task, unit_slot, unit_project) = (deps.clone(), task.to_string(), slot.clone(), project.map(str::to_string));
    let body: crate::jobs::JobFn = Box::new(move |progress| {
        if let Some(predecessor) = index.checked_sub(1).filter(|_| loopback) {
            let work = unit_deps.tasks.predecessor_work(&unit_task, predecessor).map_err(failed)?;
            one.recipe.source = Some(SourceRef {
                work: Some(work),
                strength: one.recipe.source.as_ref().and_then(|source| source.strength),
                ..Default::default()
            });
        }
        run_unit(&unit_deps, &one, &unit_task, unit_project.as_deref(), index, &unit_slot, progress, loopback, &seeds, saved)
    });
    let job_id = deps.jobs.enqueue_with_admission(meta, body).await.map_err(queue_error)?;
    deps.previews.bind(&job_id, &slot);
    Ok(job_id)
}

async fn requeue(deps: &Deps, id: &str, from: &str, what: &'static str) -> Result<(), TaskError> {
    let (batch, taken) = deps.tasks.claim(id, from, "queued")?;
    if taken.is_empty() {
        return Err(TaskError::Nothing(what));
    }
    let recipe = match batch.recipe {
        BatchRecipe::Upscale(record) => {
            return match upscale::enqueue_recorded(deps.clone(), *record, id.to_owned(), batch.project, batch.ahead).await {
                Ok(_) => Ok(()),
                Err(error) => {
                    deps.tasks.give_back(id, &taken);
                    Err(CreateError::Queue(error.detail).into())
                }
            };
        }
        BatchRecipe::Image(recipe) => *recipe,
    };
    let (library, engines, assets, prompts) = (deps.library.clone(), deps.engines.clone(), deps.assets.clone(), deps.prompts.clone());
    let prepared = tokio::task::spawn_blocking(move || {
        let mut prepared = prepare(recipe, &library, &engines, &assets)?;
        super::prompting::omit_ignored_negative(&mut prepared);
        let written = super::prompting::texts(&prepared, &prompts, &super::seeds_of(&prepared.recipe))?;
        Ok::<_, CreateError>((prepared, written))
    })
    .await;
    let (mut prepared, written) = match prepared {
        Ok(Ok(prepared)) => prepared,
        Ok(Err(error)) => {
            deps.tasks.give_back(id, &taken);
            return Err(error.into());
        }
        Err(error) => {
            deps.tasks.give_back(id, &taken);
            return Err(CreateError::Queue(error.to_string()).into());
        }
    };
    prepared.purpose = batch.purpose.clone();
    for (position, unit) in taken.iter().enumerate() {
        let text_index = if prepared.recipe.loopback_count > 1 { 0 } else { unit.index as usize };
        let Some(launch) = written.get(text_index) else {
            deps.tasks.give_back(id, &taken[position..]);
            return Err(CreateError::Queue(format!("task {id}: no text for picture {}", unit.index)).into());
        };
        let mut one = prepared.clone();
        super::prompting::apply(&mut one, launch.clone());
        match enqueue_unit(deps, id, &one, batch.project.as_deref(), unit, batch.ahead).await {
            Ok(job_id) => deps.tasks.set_unit(id, unit.index, |rec| rec.job_id = job_id),
            Err(error) => {
                deps.tasks.give_back(id, &taken[position..]);
                return Err(error.into());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
fn indexes_in(batch: &Batch, state: &str) -> Vec<u32> {
    batch.units.iter().filter(|unit| unit.state == state).map(|unit| unit.index).collect()
}

fn known(deps: &Deps, id: &str) -> Result<Batch, TaskError> {
    if let Some(reason) = deps.tasks.broken_reason(id) {
        return Err(TaskError::Broken(id.to_string(), reason));
    }
    deps.tasks.get(id).ok_or_else(|| TaskError::NotFound(id.to_string()))
}

pub(crate) async fn retry(deps: &Deps, id: &str) -> Result<Value, TaskError> {
    known(deps, id)?;
    requeue(deps, id, "error", "retry").await?;
    view_of(deps, id).await
}

pub(crate) async fn resume(deps: &Deps, id: &str) -> Result<Value, TaskError> {
    let batch = known(deps, id)?;
    if batch.unreconciled {
        let library = deps.library.clone();
        let listed = tokio::task::spawn_blocking(move || saved_members(&library, &batch))
        .await
        .map_err(|error| CreateError::Queue(error.to_string()))?;
        let made = listed.map_err(CreateError::Library)?;
        deps.tasks.reconcile(id, &made);
    }
    requeue(deps, id, "interrupted", "continue").await?;
    view_of(deps, id).await
}

pub(crate) async fn discard(deps: &Deps, id: &str) -> Result<Value, TaskError> {
    if deps.tasks.forget_broken(id)? {
        crate::app::publish(json!({ "changed": "queue", "why": "discarded", "task": id }));
        return Ok(json!({ "id": id, "status": "discarded" }));
    }
    let (_, taken) = deps.tasks.claim(id, "interrupted", "cancelled")?;
    if taken.is_empty() {
        return Err(TaskError::Nothing("discard"));
    }
    for (position, unit) in taken.iter().enumerate() {
        let dir = deps.tasks.unit_dir(id, unit.index);
        let written = match job_store::read(&dir) {
            Ok(Some(_)) => job_store::update(&dir, |record| record.state = job_store::STATE_CANCELLED.into()),
            Ok(None) => Ok(()),
            Err(error) => Err(error),
        };
        if let Err(error) = written {
            deps.tasks.give_back(id, &taken[position..]);
            return Err(TaskError::Create(CreateError::Queue(error)));
        }
    }
    crate::app::publish(json!({ "changed": "queue", "why": "discarded", "task": id }));
    view_of(deps, id).await
}

const QUEUE_FILE: &str = "art-studio-queue";

/// Where the first waiting picture of a task stands in the queue by the queue's own word, or `None` when no
/// picture of it waits. A picture the queue is making is not waiting; one taken out of the queue still is, and
/// stands last.
async fn waiting_place(deps: &Deps, batch: &Batch) -> Option<u64> {
    let mut best: Option<u64> = None;
    for unit in batch.units.iter().filter(|unit| unit.state == "queued") {
        let place = if unit.job_id.is_empty() {
            Some(u64::MAX)
        } else {
            match deps.jobs.snapshot(&unit.job_id).await {
                Some(job) => match job["status"].as_str() {
                    Some("queued") => Some(job["position"].as_u64().unwrap_or(u64::MAX)),
                    Some("removed") => Some(u64::MAX),
                    _ => None,
                },
                None => None,
            }
        };
        if let Some(place) = place {
            best = Some(best.map_or(place, |found| found.min(place)));
        }
    }
    best
}

/// Writes the recipes of the tasks that still wait (with their seeds) to a file `load_queue` can read later. The
/// queue itself is not changed; a task is saved whole.
pub(crate) async fn save_queue(deps: &Deps, path: &Path) -> Result<Value, TaskError> {
    // the order the queue runs them in; a task whose waiting pictures were all taken out of the queue goes last
    let mut ordered = Vec::new();
    for batch in deps.tasks.newest_first() {
        if let Some(place) = waiting_place(deps, &batch).await {
            ordered.push((place, batch));
        }
    }
    if ordered.is_empty() {
        return Err(TaskError::Nothing("save"));
    }
    ordered.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.created_at.cmp(&b.1.created_at)));
    let waiting: Vec<Batch> = ordered.into_iter().map(|(_, batch)| batch).collect();
    let file = json!({
        "format": QUEUE_FILE,
        "version": 1,
        "tasks": waiting.iter().map(|batch| json!({ "recipe": batch.recipe, "first": batch.ahead })).collect::<Vec<_>>(),
    });
    let text = serde_json::to_vec_pretty(&file).map_err(|error| TaskError::File(t!("queue-file-write", path = path.display().to_string(), error = error.to_string())))?;
    let target = path.to_path_buf();
    let written = tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let mut out = std::fs::OpenOptions::new().write(true).create_new(true).open(&target)?;
        out.write_all(&text)?;
        out.sync_all()
    })
    .await
    .map_err(|error| TaskError::File(t!("queue-file-write", path = path.display().to_string(), error = error.to_string())))?;
    match written {
        Ok(()) => Ok(json!({ "path": path.display().to_string(), "tasks": waiting.len() })),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Err(TaskError::File(t!("queue-file-exists", path = path.display().to_string()))),
        Err(error) => Err(TaskError::File(t!("queue-file-write", path = path.display().to_string(), error = error.to_string()))),
    }
}

#[derive(Debug)]
pub(crate) enum QueueTransferError {
    Json(serde_json::Error),
    FormatVersion,
    Tasks,
    Recipe(usize, serde_json::Error),
    First(usize),
}

impl QueueTransferError {
    fn load_detail(self) -> String {
        match self {
            Self::Json(error) => error.to_string(),
            Self::FormatVersion => format!("format {QUEUE_FILE}, version 1"),
            Self::Tasks => "tasks".into(),
            Self::Recipe(position, error) => format!("tasks[{position}].recipe: {error}"),
            Self::First(position) => format!("tasks[{position}].first"),
        }
    }
}

fn decode_queue_transfer(bytes: &[u8]) -> Result<Vec<(BatchRecipe, bool)>, QueueTransferError> {
    let file: Value = serde_json::from_slice(bytes).map_err(QueueTransferError::Json)?;
    if file["format"] != QUEUE_FILE || file["version"] != 1 {
        return Err(QueueTransferError::FormatVersion);
    }
    let entries = file["tasks"].as_array().ok_or(QueueTransferError::Tasks)?;
    let mut recipes = Vec::with_capacity(entries.len());
    for (position, entry) in entries.iter().enumerate() {
        let recipe = serde_json::from_value(entry["recipe"].clone())
            .map_err(|error| QueueTransferError::Recipe(position, error))?;
        let first = entry["first"].as_bool().ok_or(QueueTransferError::First(position))?;
        recipes.push((recipe, first));
    }
    Ok(recipes)
}

#[allow(dead_code)]
pub(crate) fn preview_queue_transfer(bytes: &[u8]) -> Result<Value, QueueTransferError> {
    let entries = decode_queue_transfer(bytes)?;
    let tasks: Vec<Value> = entries.into_iter().map(|(recipe, first)| {
        let operation = match recipe {
            BatchRecipe::Image(recipe) => recipe.operation.name(),
            BatchRecipe::Upscale(record) => match *record {
                UpscaleRecord::ImageUpscale(_) => "upscale",
                UpscaleRecord::ImageDetailZones(_) => "refine",
            },
        };
        json!({ "operation": operation, "first": first })
    }).collect();
    Ok(json!({ "tasks": tasks }))
}

/// Queues the tasks of a file `save_queue` wrote, each as a new task with its saved recipe and seeds. A task the
/// studio cannot make now is named in `refused` with its reason; the others are queued.
pub(crate) async fn load_queue(deps: &Deps, path: &Path) -> Result<Value, TaskError> {
    let shown = path.display().to_string();
    let bytes = tokio::fs::read(path).await.map_err(|error| TaskError::File(t!("queue-file-read", path = shown.clone(), error = error.to_string())))?;
    let bad = |detail: String| TaskError::File(t!("queue-file-bad", path = shown.clone(), detail = detail));
    let recipes = decode_queue_transfer(&bytes).map_err(|error| bad(error.load_detail()))?;
    let (mut queued, mut refused) = (Vec::new(), Vec::new());
    for (position, (recipe, first)) in recipes.into_iter().enumerate() {
        let submitted = match recipe {
            BatchRecipe::Image(recipe) => super::submit_with(deps, *recipe, None, first, None, None, true).await.map_err(TaskError::from)
                .and_then(|task| serde_json::to_value(task).map_err(|error| bad(error.to_string()))),
            BatchRecipe::Upscale(record) => {
                let id = uuid::Uuid::new_v4().simple().to_string();
                match upscale::enqueue(deps.clone(), record.request(None), Some((id.clone(), first))).await {
                    Ok(_) => view_of(deps, &id).await,
                    Err(error) => {
                        refused.push(json!({ "index": position, "code": error.code, "detail": error.detail }));
                        continue;
                    }
                }
            }
        };
        match submitted {
            Ok(task) => queued.push(task),
            Err(error) => refused.push(json!({ "index": position, "code": error.code(), "detail": error.localize() })),
        }
    }
    Ok(json!({ "queued": queued, "refused": refused }))
}

/// The same task again, seeds included: the recipe as it was kept.
pub(crate) async fn repeat(deps: &Deps, id: &str) -> Result<super::Task, TaskError> {
    let batch = known(deps, id)?;
    let repeated = super::submit_with(deps, batch.recipe.image()?, batch.project, false, None, None, true).await?;
    tracing::info!("ART_REPEAT {}", json!({ "original": id, "task": repeated.id }));
    Ok(repeated)
}

impl Deps {
    pub(crate) async fn repeat_upscale(&self, id: &str) -> Result<Option<Value>, TaskError> {
        self.copy_upscale(id, None).await
    }

    pub(crate) async fn duplicate_upscale(&self, id: &str, patch: &Value) -> Result<Option<Value>, TaskError> {
        self.copy_upscale(id, Some(patch)).await
    }

    async fn copy_upscale(&self, id: &str, patch: Option<&Value>) -> Result<Option<Value>, TaskError> {
        let batch = known(self, id)?;
        let BatchRecipe::Upscale(record) = batch.recipe else { return Ok(None) };
        if let Some(patch) = patch {
            let fields = patch.as_object().ok_or_else(|| TaskError::BadPatch(t!("queue-patch-not-object")))?;
            if !fields.is_empty() {
                let allowed = match record.as_ref() {
                    UpscaleRecord::ImageUpscale(_) => &["scale", "mode", "options", "tile", "overlap"][..],
                    UpscaleRecord::ImageDetailZones(_) => &["settings"][..],
                };
                if let Some(field) = fields.keys().find(|field| !allowed.contains(&field.as_str())) {
                    return Err(TaskError::BadPatch(field.clone()));
                }
                if let (UpscaleRecord::ImageDetailZones(_), Some(settings)) = (record.as_ref(), fields.get("settings")) {
                    let settings = settings.as_object().ok_or_else(|| TaskError::BadPatch("settings".into()))?;
                    if let Some(field) = settings.keys().find(|field| !matches!(field.as_str(), "expansion" | "blend" | "softness")) {
                        return Err(TaskError::BadPatch(format!("settings.{field}")));
                    }
                }
                let mut recipe = record.recipe();
                merge_patch(&mut recipe, patch);
                let asked = upscale::replay(&recipe, batch.project, None)
                    .map_err(|error| TaskError::BadPatch(error.localize()))?;
                let fresh = uuid::Uuid::new_v4().simple().to_string();
                return asked.enqueue_duplicate(self.clone(), fresh).await.map(Some).map_err(|error| {
                    if error.code == "upscale_request_failed" {
                        CreateError::Queue(error.detail).into()
                    } else {
                        TaskError::BadPatch(error.detail)
                    }
                });
            }
        }
        let [unit] = batch.units.as_slice() else {
            return Err(TaskError::Broken(id.to_owned(), "Upscale task must have one unit".into()));
        };
        let fresh = uuid::Uuid::new_v4().simple().to_string();
        let job_id = upscale::enqueue(self.clone(), record.request(batch.project), Some((fresh.clone(), false)))
            .await
            .map_err(|error| CreateError::Queue(error.detail))?;
        Ok(Some(json!({
            "id": fresh,
            "recipe": record.recipe(),
            "units": [{ "index": 0, "job_id": job_id, "seed": unit.seed }],
        })))
    }
}

/// A task made from this one's recipe with changes: `patch` is a JSON merge patch (a null removes a field, so a
/// removed seed asks for new ones).
pub(crate) async fn duplicate(deps: &Deps, id: &str, patch: &Value) -> Result<super::Task, TaskError> {
    let batch = known(deps, id)?;
    if !patch.is_object() {
        return Err(TaskError::BadPatch(t!("queue-patch-not-object")));
    }
    let mut recipe = serde_json::to_value(batch.recipe.image()?).map_err(|error| TaskError::BadPatch(error.to_string()))?;
    if patch.get("batch_count").is_some() { recipe.as_object_mut().unwrap().remove("count"); }
    merge_patch(&mut recipe, patch);
    let changed: Recipe = serde_json::from_value(recipe).map_err(|error| TaskError::BadPatch(error.to_string()))?;
    Ok(super::submit_in(deps, changed, batch.project.clone(), false).await?)
}

fn merge_patch(target: &mut Value, patch: &Value) {
    let Value::Object(changes) = patch else {
        *target = patch.clone();
        return;
    };
    if !target.is_object() {
        *target = json!({});
    }
    if let Value::Object(fields) = target {
        for (key, change) in changes {
            if change.is_null() {
                fields.remove(key);
            } else {
                merge_patch(fields.entry(key.clone()).or_insert(Value::Null), change);
            }
        }
    }
}

/// How a stop reaches the task: `now` tells the picture in hand to stop at its next step.
pub(crate) async fn stop(deps: &Deps, id: &str, now: bool) -> Result<Value, TaskError> {
    known(deps, id)?;
    let stopped = deps.jobs.stop(&Target::Task(id.to_string()), now).await.map_err(|error| about("stop", error))?;
    tracing::info!("ART_STOP {}", json!({
        "task": id, "when": if now { "now" } else { "after_current" },
        "waiting": stopped.waiting_cancelled.len(), "stopping": stopped.running_stopping, "finishing": stopped.running_finishing
    }));
    let mut answer = view_of(deps, id).await?;
    answer["stopped"] = json!({
        "waiting_cancelled": stopped.waiting_cancelled.len(),
        "running_stopping": stopped.running_stopping,
        "running_finishing": stopped.running_finishing,
    });
    Ok(answer)
}

pub(crate) async fn move_task(deps: &Deps, id: &str, to: MoveTo) -> Result<Value, TaskError> {
    known(deps, id)?;
    deps.jobs.move_jobs(&Target::Task(id.to_string()), to).await.map_err(|error| about("move", error))?;
    view_of(deps, id).await
}

pub(crate) async fn remove_task(deps: &Deps, id: &str) -> Result<Value, TaskError> {
    known(deps, id)?;
    deps.jobs.remove_waiting(&Target::Task(id.to_string())).await.map_err(|error| about("remove", error))?;
    view_of(deps, id).await
}

pub(crate) async fn restore_task(deps: &Deps, id: &str) -> Result<Value, TaskError> {
    known(deps, id)?;
    deps.jobs.restore(&Target::Task(id.to_string())).await.map_err(|error| about("restore", error))?;
    view_of(deps, id).await
}

/// Empties the history of the queue: the finished jobs and the records of the tasks that are all over.
pub(crate) async fn clear_finished(deps: &Deps) -> Value {
    let jobs = deps.jobs.clear_finished().await;
    let tasks = deps.tasks.clear_finished();
    json!({ "jobs": jobs.len(), "tasks": tasks })
}

/// Empties failed, cancelled and interrupted tasks plus failed jobs; completed tasks stay.
pub(crate) async fn clear_errors(deps: &Deps) -> Value {
    let jobs = deps.jobs.clear_errors().await;
    let tasks = deps.tasks.clear_errors();
    json!({ "jobs": jobs.len(), "tasks": tasks })
}

/// Empties every task that is not active (done, failed, cancelled, interrupted, unreadable) and all terminal jobs.
pub(crate) async fn clear_all(deps: &Deps) -> Value {
    let jobs = deps.jobs.clear_finished().await;
    let tasks = deps.tasks.clear_all();
    json!({ "jobs": jobs.len(), "tasks": tasks })
}

pub(crate) async fn list(deps: &Deps) -> Value {
    let mut tasks = Vec::new();
    for batch in deps.tasks.newest_first() {
        tasks.push(view(deps, &batch).await);
    }
    for (id, reason) in deps.tasks.broken() {
        tasks.push(broken_view(&id, &reason));
    }
    json!({ "tasks": tasks, "queue": deps.jobs.state().await })
}

/// A task whose record cannot be read, as the window and the agent see it: the person can only give it up.
fn broken_view(id: &str, reason: &str) -> Value {
    json!({ "id": id, "status": "broken", "code": BROKEN_CODE, "error_text": reason, "count": 0, "units": [] })
}

pub(crate) async fn view_of(deps: &Deps, id: &str) -> Result<Value, TaskError> {
    if let Some(reason) = deps.tasks.broken_reason(id) {
        return Ok(broken_view(id, &reason));
    }
    Ok(view(deps, &known(deps, id)?).await)
}

fn status_of(counts: &HashMap<String, u64>) -> &'static str {
    let has = |state: &str| counts.get(state).copied().unwrap_or(0) > 0;
    if has("running") {
        "running"
    } else if has("queued") {
        "queued"
    } else if has("removed") {
        "removed"
    } else if has("interrupted") {
        "interrupted"
    } else if has("error") {
        "failed"
    } else if has("cancelled") {
        "cancelled"
    } else {
        "done"
    }
}

/// A task as the window and the agent read it: the status of the whole, then each unit with what is known of
/// it now (the job's own state while the queue still has the job, the kept one after).
async fn view(deps: &Deps, batch: &Batch) -> Value {
    let mut counts: HashMap<String, u64> = HashMap::new();
    let mut units = Vec::with_capacity(batch.units.len());
    let (mut eta, mut cancelling) = (None, false);
    for unit in &batch.units {
        let live = if unit.job_id.is_empty() { None } else { deps.jobs.snapshot(&unit.job_id).await };
        let mut row = json!({ "index": unit.index, "seed": unit.seed, "seeds": unit.group(), "works": unit.works, "job_id": unit.job_id, "status": unit.state, "work": unit.work, "error": unit.error });
        if let Some(live) = live {
            for key in ["status", "stage", "step", "steps", "preview", "pct", "eta_s", "position", "cancelling", "error_details"] {
                if !live[key].is_null() {
                    row[key] = live[key].clone();
                }
            }
            if let Some(work) = live["result"]["work"].as_str() {
                row["work"] = json!(work);
            }
            if live["result"]["works"].is_array() { row["works"] = live["result"]["works"].clone(); }
            if let Some(code) = live["error_details"]["code"].as_str() {
                row["error"] = json!(code);
            }
            if live["error"].is_string() {
                row["error_text"] = live["error"].clone();
            }
            if live["status"] == "running" {
                eta = live["eta_s"].as_u64().or(eta);
                cancelling |= live["cancelling"] == true;
            }
        }
        if row["works"].as_array().is_some_and(Vec::is_empty) && row["work"].is_string() {
            row["works"] = json!([row["work"]]);
        }
        *counts.entry(row["status"].as_str().unwrap_or("queued").to_string()).or_default() += 1;
        units.push(row);
    }
    let saved: usize = units.iter().filter_map(|row| row["works"].as_array()).map(Vec::len).sum();
    let total: usize = batch.units.iter().map(|unit| unit.group().len()).sum();
    let mut view = json!({
        "id": batch.id,
        "created_at": batch.created_at,
        "status": status_of(&counts),
        "stopping": cancelling,
        "partial": saved > 0 && saved < total,
        "count": batch.units.len(),
        "batch_count": batch.units.len(),
        "batch_size": batch.units.first().map_or(1, |u| u.group().len()),
        "counts": counts,
        "eta_s": eta,
        "recipe": batch.recipe.view(),
        "grid": batch.grid,
        "units": units,
    });
    if let Some(decision) = &batch.auto_batch { view["auto_batch"] = json!(decision); }
    view
}

/// Writes a new task's record before any unit is queued: a unit whose record cannot be written is never run.
pub(super) fn new_batch(id: &str, recipe: Recipe, project: Option<String>, ahead: bool, first_seed: u64, count: u32) -> Batch {
    batch_of(id, BatchRecipe::Image(Box::new(recipe)), project, ahead, first_seed, count)
}

fn batch_of(id: &str, recipe: BatchRecipe, project: Option<String>, ahead: bool, first_seed: u64, count: u32) -> Batch {
    let groups = match &recipe {
        BatchRecipe::Image(image) => image.seed_groups(first_seed, count),
        BatchRecipe::Upscale(_) => vec![vec![first_seed]],
    };
    let units = groups.into_iter().enumerate().map(|(index, seeds)| UnitRec { index: index as u32, seed: seeds[0], seeds: if seeds.len() == 1 { Vec::new() } else { seeds }, works: Vec::new(), job_id: String::new(), state: "queued".into(), work: None, error: None }).collect();
    Batch { id: id.to_string(), created_at: now_secs(), recipe, ahead, project, purpose: None, grid: None, auto_batch: None, units, unreconciled: false }
}

#[test]
fn joint_locked_restart_matches_group_and_member_even_when_every_seed_is_the_same() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let library = Library::new(data.clone());
    let (tasks,_) = Tasks::open(&data,&library);
    let recipe = serde_json::from_value(json!({"model":"mock","prompt":"same","batch_count":2,"batch_size":2,"seed_mode":"locked"})).unwrap();
    tasks.create(new_batch("same",recipe,None,false,42,2)).unwrap();
    let mut ids = Vec::new();
    for (group,index) in [(0,0),(0,1),(1,0)] {
        let mut work = crate::library::tests::new_work("same",42);
        work.task = Some("same".into());
        work.origin.settings.insert("batch_group".into(),json!(group));
        work.origin.settings.insert("batch_index".into(),json!(index));
        ids.push(library.add(work).unwrap().id);
    }
    let (after,_) = Tasks::open(&data,&library);
    let batch = after.get("same").unwrap();
    assert_eq!(batch.units[0].state,"done");
    assert_eq!(batch.units[0].works,ids[..2]);
    assert_eq!(batch.units[1].state,"interrupted");
    assert_eq!(batch.units[1].works,ids[2..]);
}

#[test]
fn joint_recordings_are_distinct_and_reopen_for_all_sixty_four_members() {
    use image::AnimationDecoder;
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    let library = Arc::new(Library::new(data.clone()));
    let (tasks,_) = Tasks::open(&data,&library);
    let recipe = serde_json::from_value(json!({"model":"mock","prompt":"64","batch_size":64,"seed_mode":"locked"})).unwrap();
    tasks.create(new_batch("joint",recipe,None,false,7,1)).unwrap();
    let slot = preview::Slot::for_pass(64,1);
    for member in 0..64 {
        slot.record(member,tasks.recording_limit("joint")/64);
    }
    for step in 0..3 {
        for member in 0..64 {
            let image = art_engine_api::Pixels::filled(8,8,4,(step*64+member) as u8);
            slot.put_indexed(Some(member),image).unwrap();
        }
    }
    let mut paths = Vec::new();
    for member in 0..64 {
        let mut input = crate::library::tests::new_work("joint",7);
        input.task = Some("joint".into());
        input.origin.settings.insert("batch_group".into(),json!(0));
        input.origin.settings.insert("batch_index".into(),json!(member));
        let work = library.add(input).unwrap();
        paths.push(library.image(&work.id).unwrap().with_extension(format!("progress-{}.apng",work.id)));
        tasks.defer_gif("joint",member,&slot,library.clone(),work.id);
    }
    assert!(paths.iter().all(|path| !path.exists()));
    tasks.note(&UnitEnd {task:"joint".into(),index:Some(0),job_id:"one".into(),status:"done".into(),result:None,error_code:None});
    for _ in 0..1000 {
        if paths.iter().all(|path| path.exists()) { break; }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    for (member,path) in paths.iter().enumerate() {
        let input = std::io::Cursor::new(std::fs::read(path).unwrap());
        let frames = image::codecs::png::PngDecoder::new(input).unwrap().apng().unwrap().into_frames()
            .map(|frame| frame.unwrap().buffer().get_pixel(0,0).0[3]).collect::<Vec<_>>();
        assert_eq!(frames,[member as u8,64+member as u8,128+member as u8]);
    }
    let (reopened,_) = Tasks::open(&data,&library);
    let batch = reopened.get("joint").unwrap();
    assert_eq!(batch.units[0].state,"done");
    assert_eq!(batch.units[0].works.len(),64);
}

#[test]
fn apng_batch_waits_for_ten_terminal_results_and_reopens() {
    use image::AnimationDecoder;
    let temp = tempfile::tempdir().unwrap();
    let library = Arc::new(Library::new(temp.path().join("data")));
    let (tasks, _) = Tasks::open(&temp.path().join("data"), &library);
    let recipe = serde_json::from_value(json!({"model":"mock","prompt":"batch"})).unwrap();
    tasks.create(new_batch("ten", recipe, None, false, 7, 10)).unwrap();
    let mut paths = Vec::new();
    for index in 0..10 {
        let slot = preview::Slot::default();
        slot.record(0, tasks.recording_limit("ten"));
        for pixel in [index as u8, 128] {
            slot.put_owned(art_engine_api::Pixels::filled(16, 16, 3, pixel)).unwrap();
        }
        let work = library.add(crate::library::tests::new_work("batch", index as u64)).unwrap();
        paths.push(library.image(&work.id).unwrap().with_extension(format!("progress-{}.apng", work.id)));
        tasks.defer_gif("ten", 0, &slot, library.clone(), work.id);
        assert!(paths.iter().all(|path| !path.exists()));
        assert_eq!(tasks.shared.recordings.lock().unwrap()["ten"].len(), index as usize + 1);
        tasks.note(&UnitEnd {task:"ten".into(), index:Some(index), job_id:index.to_string(), status:"done", result:None, error_code:None});
    }
    for _ in 0..500 {
        if paths.iter().all(|path| path.is_file()) { break; }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    for (index, path) in paths.into_iter().enumerate() {
        let file = std::io::BufReader::new(std::fs::File::open(path).unwrap());
        let frames = image::codecs::png::PngDecoder::new(file).unwrap().apng().unwrap().into_frames().collect_frames().unwrap();
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].buffer()[(0, 0)][0], index as u8);
        assert_eq!(frames[1].buffer()[(0, 0)][0], 128);
    }
}

#[cfg(test)]
mod transfer_tests {
    use super::*;

    #[test]
    fn preview_validates_queue_without_submitting() {
        let mut file = json!({
            "format": QUEUE_FILE,
            "version": 1,
            "tasks": [
                { "first": false, "recipe": { "model": "mock", "seed": u64::MAX } },
                { "first": true, "recipe": {
                    "kind": "image_upscale",
                    "request": {
                        "source_work": "C:/private/source.png",
                        "pid": "private-project",
                        "mode": "fast",
                        "scale": { "kind": "factor", "factor": 2.0 }
                    }
                } },
                { "first": false, "recipe": {
                    "model": "mock", "operation": "refine", "seed": u64::MAX - 1
                } }
            ]
        });
        let bytes = serde_json::to_vec(&file).unwrap();
        let decoded = decode_queue_transfer(&bytes).unwrap();
        let [(BatchRecipe::Image(initial), false), (BatchRecipe::Upscale(upscale), true), (BatchRecipe::Image(last), false)] = decoded.as_slice() else {
            panic!("unexpected transfer entries: {decoded:?}");
        };
        assert!(matches!(upscale.as_ref(), UpscaleRecord::ImageUpscale(_)));
        assert_eq!(initial.seed, Some(u64::MAX));
        assert_eq!(last.seed, Some(u64::MAX - 1));
        assert_eq!(preview_queue_transfer(&bytes).unwrap(), json!({ "tasks": [
            { "operation": "create", "first": false },
            { "operation": "upscale", "first": true },
            { "operation": "refine", "first": false }
        ] }));

        assert!(matches!(preview_queue_transfer(&bytes[..bytes.len() - 1]),
            Err(QueueTransferError::Json(error)) if error.is_eof()));
        file["version"] = json!(2);
        assert!(matches!(preview_queue_transfer(&serde_json::to_vec(&file).unwrap()),
            Err(QueueTransferError::FormatVersion)));

        file["version"] = json!(1);
        file["tasks"][2]["first"] = json!("false");
        assert!(matches!(preview_queue_transfer(&serde_json::to_vec(&file).unwrap()),
            Err(QueueTransferError::First(2))));
        file["tasks"][2]["first"] = json!(false);
        file["tasks"][2]["recipe"]["seed"] = json!("invalid");
        assert!(matches!(preview_queue_transfer(&serde_json::to_vec(&file).unwrap()),
            Err(QueueTransferError::Recipe(2, _))));

        file["tasks"] = json!([]);
        assert_eq!(preview_queue_transfer(&serde_json::to_vec(&file).unwrap()).unwrap(),
            json!({ "tasks": [] }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(index: u32, state: &str) -> UnitRec {
        UnitRec { index, seed: u64::from(index), seeds: vec![], works: vec![], job_id: String::new(), state: state.into(), work: None, error: None }
    }

    #[test]
    fn clear_modes_keep_done_tasks_for_errors_and_keep_active_tasks_for_all() {
        let batch = |units: Vec<UnitRec>| Batch {
            id: "t".into(), created_at: 0, recipe: serde_json::from_value(json!({ "model": "mock" })).unwrap(),
            ahead: false, project: None, purpose: None, grid: None, auto_batch: None, units, unreconciled: false,
        };
        let done = batch(vec![unit(0, "done"), unit(1, "done")]);
        let failed = batch(vec![unit(0, "done"), unit(1, "error")]);
        let interrupted = batch(vec![unit(0, "interrupted")]);
        let active = batch(vec![unit(0, "running"), unit(1, "error")]);
        let cancelled = batch(vec![unit(0, "done"), unit(1, "cancelled")]);
        assert!(successful_task(&done));
        for preserved in [&failed, &cancelled, &interrupted, &active, &batch(vec![])] {
            assert!(!successful_task(preserved));
        }
        assert!(finished_task(&done) && finished_task(&failed) && !finished_task(&interrupted) && !finished_task(&active));
        assert!(!error_task(&done) && error_task(&failed) && error_task(&interrupted) && !error_task(&active));
        assert!(clearable_task(&done) && clearable_task(&failed) && clearable_task(&interrupted) && !clearable_task(&active));
    }

    #[test]
    fn only_the_units_in_the_asked_state_are_picked() {
        let batch = Batch {
            id: "t".into(),
            created_at: 0,
            recipe: serde_json::from_value(json!({ "model": "mock" })).unwrap(),
            ahead: false,
            project: None,
            purpose: None,
            grid: None,
            auto_batch: None,
            units: vec![unit(0, "done"), unit(1, "error"), unit(2, "cancelled"), unit(3, "error"), unit(4, "interrupted")],
            unreconciled: false,
        };
        assert_eq!(indexes_in(&batch, "error"), [1, 3]);
        assert_eq!(indexes_in(&batch, "interrupted"), [4]);
    }

    #[test]
    fn the_existing_recipe_shape_round_trips_through_the_task_record() {
        let recipe: Recipe = serde_json::from_value(json!({ "model": "mock", "count": 2, "seed": 9 })).unwrap();
        let expected = serde_json::to_value(&recipe).unwrap();
        let batch = new_batch("t1", recipe, None, false, 9, 2);
        let serialized = serde_json::to_value(batch).unwrap();
        assert_eq!(serialized["recipe"], expected);
        let read: Batch = serde_json::from_value(serialized).unwrap();
        assert_eq!(read.recipe.view(), expected);
    }

    #[test]
    fn history_cleanup_rechecks_a_candidate_claimed_by_retry() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let (tasks, _) = Tasks::open(&root.path().join("data"), &library);
        let recipe: Recipe = serde_json::from_value(json!({ "model": "mock" })).unwrap();
        tasks.create(new_batch("t1", recipe, None, false, 5, 1)).unwrap();
        tasks.set_unit("t1", 0, |unit| unit.state = "error".into());
        assert!(error_task(&tasks.get("t1").unwrap()));
        assert!(tasks.claim("t1", "error", "queued").is_ok());
        assert!(!tasks.discard_if("t1", error_task));
        assert!(!tasks.discard_if("t1", clearable_task));
        assert!(!tasks.discard_if("t1", finished_task));
        assert_eq!(tasks.get("t1").unwrap().units[0].state, "queued");
        assert!(tasks.shared.dir.join("t1/batch.json").is_file());
    }

    #[test]
    fn a_unit_that_ends_before_its_job_id_reached_the_task_is_still_told_by_its_index() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let (tasks, _) = Tasks::open(&root.path().join("data"), &library);
        let recipe: Recipe = serde_json::from_value(json!({ "model": "mock" })).unwrap();
        tasks.create(new_batch("t1", recipe, None, false, 5, 2)).unwrap();
        tasks.note(&UnitEnd { task: "t1".into(), index: Some(1), job_id: "fast".into(), status: "error", result: None, error_code: Some("work_file_missing".into()) });
        tasks.set_unit("t1", 1, |unit| unit.job_id = "fast".into());
        let batch = tasks.get("t1").unwrap();
        let unit = &batch.units[1];
        assert_eq!((unit.state.as_str(), unit.job_id.as_str(), unit.error.as_deref(), unit.seed), ("error", "fast", Some("work_file_missing"), 6));
        assert_eq!(batch.units[0].state, "queued");
        assert_eq!(indexes_in(&batch, "error"), [1]);
    }

    #[test]
    fn a_patch_changes_what_it_names_and_a_null_removes() {
        let mut recipe = json!({ "model": "mock", "prompt": "a", "seed": 5, "raw": { "detail": 2, "x": 1 } });
        merge_patch(&mut recipe, &json!({ "prompt": "b", "seed": null, "raw": { "detail": 3 } }));
        assert_eq!(recipe, json!({ "model": "mock", "prompt": "b", "raw": { "detail": 3, "x": 1 } }));
    }

    #[test]
    fn the_status_of_a_task_follows_its_units() {
        let of = |pairs: &[(&str, u64)]| status_of(&pairs.iter().map(|(state, n)| (state.to_string(), *n)).collect());
        assert_eq!(of(&[("done", 2), ("running", 1)]), "running");
        assert_eq!(of(&[("done", 2), ("queued", 1)]), "queued");
        assert_eq!(of(&[("done", 2), ("interrupted", 2)]), "interrupted");
        assert_eq!(of(&[("done", 1), ("error", 1), ("cancelled", 1)]), "failed");
        assert_eq!(of(&[("done", 1), ("cancelled", 3)]), "cancelled");
        assert_eq!(of(&[("done", 4)]), "done");
    }
}
