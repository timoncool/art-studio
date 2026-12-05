use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs::{self, File};
use std::io::{self, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
#[cfg(test)]
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::watch;
use uuid::Uuid;

use crate::assets::{self, Assets, Install, Origin, Pictures, Place};
use crate::catalog::Kind;

#[cfg(test)]
const MAX_STEPS: u32 = 1000;
#[cfg(test)]
const MAX_QUEUE: usize = 32;
const MAX_DATASETS_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug)]
pub(crate) enum Error {
    Invalid,
    Missing,
    Conflict,
    Storage(String),
    ArtifactMissing,
    Unavailable,
}

impl Error {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::Invalid => "trainer_invalid",
            Self::Missing => "trainer_missing",
            Self::Conflict => "trainer_conflict",
            Self::Storage(_) => "trainer_storage",
            Self::ArtifactMissing => "trainer_artifact_missing",
            Self::Unavailable => "trainer_unavailable",
        }
    }
}

fn storage(error: impl std::fmt::Display) -> Error {
    Error::Storage(error.to_string())
}

mod id {
    use serde::{Deserialize, Deserializer, Serializer};
    use uuid::Uuid;

    pub(super) fn serialize<S: Serializer>(id: &Uuid, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(id)
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Uuid, D::Error> {
        String::deserialize(deserializer)?
            .parse()
            .map_err(serde::de::Error::custom)
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DatasetItem {
    pub(crate) image: String,
    pub(crate) caption: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DatasetInput {
    pub(crate) name: String,
    pub(crate) items: Vec<DatasetItem>,
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Dataset {
    #[serde(with = "id")]
    pub(crate) id: Uuid,
    pub(crate) name: String,
    pub(crate) items: Vec<DatasetItem>,
}

fn valid_name(name: &str) -> bool {
    !name.trim().is_empty() && name.len() <= 128 && !name.chars().any(char::is_control)
}

fn portable_image(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 240
        && name.split('/').all(|part| {
            let stem = part
                .split('.')
                .next()
                .unwrap_or_default()
                .to_ascii_uppercase();
            !part.is_empty()
                && !part.ends_with(['.', ' '])
                && !part
                    .chars()
                    .any(|c| c.is_control() || "<>:\"\\|?*".contains(c))
                && !matches!(
                    stem.as_str(),
                    "CON"
                        | "PRN"
                        | "AUX"
                        | "NUL"
                        | "COM1"
                        | "COM2"
                        | "COM3"
                        | "COM4"
                        | "COM5"
                        | "COM6"
                        | "COM7"
                        | "COM8"
                        | "COM9"
                        | "LPT1"
                        | "LPT2"
                        | "LPT3"
                        | "LPT4"
                        | "LPT5"
                        | "LPT6"
                        | "LPT7"
                        | "LPT8"
                        | "LPT9"
                )
        })
}

fn valid_dataset(name: &str, items: &[DatasetItem]) -> bool {
    let mut seen = BTreeSet::new();
    valid_name(name)
        && (1..=1000).contains(&items.len())
        && items.iter().all(|item| {
            portable_image(&item.image)
                && seen.insert(item.image.to_lowercase())
                && !item.caption.trim().is_empty()
                && item.caption.len() <= 4096
        })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JobRequest {
    #[serde(with = "id")]
    pub(crate) dataset_id: Uuid,
    pub(crate) steps: u32,
    pub(crate) checkpoint_every: u32,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ResumeRequest {
    pub(crate) checkpoint_step: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RegisterRequest {
    pub(crate) checkpoint_step: u32,
    pub(crate) name: String,
}

#[derive(Clone, Copy, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum JobState {
    Queued,
    Running,
    Cancelled,
    Done,
}

impl JobState {
    pub(crate) fn terminal(self) -> bool {
        matches!(self, Self::Cancelled | Self::Done)
    }
}

#[derive(Clone, Serialize)]
pub(crate) struct JobSnapshot {
    #[serde(serialize_with = "id::serialize")]
    pub(crate) id: Uuid,
    #[serde(serialize_with = "id::serialize")]
    pub(crate) dataset_id: Uuid,
    pub(crate) state: JobState,
    pub(crate) backend: &'static str,
    pub(crate) persistence: &'static str,
    pub(crate) attempt: u32,
    pub(crate) step: u32,
    pub(crate) steps: u32,
    pub(crate) loss: Option<f64>,
    pub(crate) checkpoints: Vec<u32>,
}

struct Job {
    _dataset: Dataset,
    #[cfg(test)]
    checkpoint_every: u32,
    progress: watch::Sender<JobSnapshot>,
}

#[derive(Default)]
struct Jobs {
    queue: VecDeque<Uuid>,
    by_id: BTreeMap<Uuid, Job>,
    #[cfg(test)]
    draining: bool,
}

pub(crate) struct TrainerService {
    root: PathBuf,
    datasets: Mutex<Option<BTreeMap<Uuid, Dataset>>>,
    jobs: Mutex<Jobs>,
    registrations: Mutex<()>,
    #[cfg(test)]
    gate: Option<Arc<tokio::sync::Semaphore>>,
}

impl TrainerService {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            root,
            datasets: Mutex::default(),
            jobs: Mutex::default(),
            registrations: Mutex::default(),
            #[cfg(test)]
            gate: None,
        }
    }

    fn datasets_path(&self) -> PathBuf {
        self.root.join("data/trainer/datasets.json")
    }

    fn with_datasets<T>(
        &self,
        use_records: impl FnOnce(&mut BTreeMap<Uuid, Dataset>) -> Result<T, Error>,
    ) -> Result<T, Error> {
        let mut records = self.datasets.lock().map_err(storage)?;
        if records.is_none() {
            let mut loaded = BTreeMap::new();
            match File::open(self.datasets_path()) {
                Ok(file) => {
                    let mut bytes = Vec::new();
                    file.take((MAX_DATASETS_BYTES + 1) as u64)
                        .read_to_end(&mut bytes)
                        .map_err(storage)?;
                    if bytes.len() > MAX_DATASETS_BYTES {
                        return Err(storage("dataset store exceeds its size limit"));
                    }
                    for dataset in
                        serde_json::from_slice::<Vec<Dataset>>(&bytes).map_err(storage)?
                    {
                        if !valid_dataset(&dataset.name, &dataset.items)
                            || loaded.insert(dataset.id, dataset).is_some()
                        {
                            return Err(storage("invalid record in dataset store"));
                        }
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(storage(error)),
            }
            *records = Some(loaded);
        }
        use_records(records.as_mut().expect("loaded datasets"))
    }

    fn publish(&self, datasets: &BTreeMap<Uuid, Dataset>) -> Result<(), Error> {
        let bytes = serde_json::to_vec(&datasets.values().collect::<Vec<_>>()).map_err(storage)?;
        if bytes.len() > MAX_DATASETS_BYTES {
            return Err(Error::Conflict);
        }
        let path = self.datasets_path();
        fs::create_dir_all(path.parent().expect("dataset store parent")).map_err(storage)?;
        crate::platform::fs::write_atomic(&path, &bytes).map_err(storage)
    }

    pub(crate) fn datasets(&self) -> Result<Vec<Dataset>, Error> {
        self.with_datasets(|records| Ok(records.values().cloned().collect()))
    }

    pub(crate) fn dataset(&self, id: Uuid) -> Result<Dataset, Error> {
        self.with_datasets(|records| records.get(&id).cloned().ok_or(Error::Missing))
    }

    pub(crate) fn put_dataset(
        &self,
        id: Option<Uuid>,
        input: DatasetInput,
    ) -> Result<Dataset, Error> {
        if !valid_dataset(&input.name, &input.items) {
            return Err(Error::Invalid);
        }
        self.with_datasets(|records| {
            if id.is_some_and(|id| !records.contains_key(&id)) {
                return Err(Error::Missing);
            }
            let new = Dataset {
                id: id.unwrap_or_else(Uuid::new_v4),
                name: input.name,
                items: input.items,
            };
            let mut next = records.clone();
            next.insert(new.id, new.clone());
            self.publish(&next)?;
            *records = next;
            Ok(new)
        })
    }

    pub(crate) fn delete_dataset(&self, id: Uuid) -> Result<(), Error> {
        self.with_datasets(|records| {
            let mut next = records.clone();
            next.remove(&id).ok_or(Error::Missing)?;
            self.publish(&next)?;
            *records = next;
            Ok(())
        })
    }

    pub(crate) fn jobs(&self) -> Result<Vec<JobSnapshot>, Error> {
        let jobs = self.jobs.lock().map_err(storage)?;
        Ok(jobs
            .by_id
            .values()
            .map(|job| job.progress.borrow().clone())
            .collect())
    }

    pub(crate) fn job(&self, id: Uuid) -> Result<JobSnapshot, Error> {
        Ok(self.subscribe(id)?.borrow().clone())
    }

    pub(crate) fn subscribe(&self, id: Uuid) -> Result<watch::Receiver<JobSnapshot>, Error> {
        let jobs = self.jobs.lock().map_err(storage)?;
        Ok(jobs
            .by_id
            .get(&id)
            .ok_or(Error::Missing)?
            .progress
            .subscribe())
    }

    pub(crate) fn enqueue(self: &Arc<Self>, _request: JobRequest) -> Result<JobSnapshot, Error> {
        #[cfg(test)]
        if let Some(gate) = &self.gate {
            return self.enqueue_mock(_request, gate);
        }
        Err(Error::Unavailable)
    }

    pub(crate) fn cancel(&self, id: Uuid) -> Result<JobSnapshot, Error> {
        let mut jobs = self.jobs.lock().map_err(storage)?;
        let job = jobs.by_id.get(&id).ok_or(Error::Missing)?;
        let mut snapshot = job.progress.borrow().clone();
        if snapshot.state.terminal() {
            return Err(Error::Conflict);
        }
        snapshot.state = JobState::Cancelled;
        job.progress.send_replace(snapshot.clone());
        jobs.queue.retain(|queued| *queued != id);
        Ok(snapshot)
    }

    pub(crate) fn resume(
        self: &Arc<Self>,
        _id: Uuid,
        _request: ResumeRequest,
    ) -> Result<JobSnapshot, Error> {
        #[cfg(test)]
        if let Some(gate) = &self.gate {
            return self.resume_mock(_id, _request, gate);
        }
        Err(Error::Unavailable)
    }
}

#[cfg(test)]
impl TrainerService {
    fn enqueue_mock(
        self: &Arc<Self>,
        request: JobRequest,
        gate: &Arc<tokio::sync::Semaphore>,
    ) -> Result<JobSnapshot, Error> {
        if !(1..=MAX_STEPS).contains(&request.steps)
            || !(1..=request.steps).contains(&request.checkpoint_every)
        {
            return Err(Error::Invalid);
        }
        let dataset = self.dataset(request.dataset_id)?;
        let mut jobs = self.jobs.lock().map_err(storage)?;
        if jobs.queue.len() >= MAX_QUEUE {
            return Err(Error::Conflict);
        }
        let snapshot = JobSnapshot {
            id: Uuid::new_v4(),
            dataset_id: dataset.id,
            state: JobState::Queued,
            backend: "mock",
            persistence: "process_local",
            attempt: 1,
            step: 0,
            steps: request.steps,
            loss: None,
            checkpoints: Vec::new(),
        };
        jobs.by_id.insert(
            snapshot.id,
            Job {
                _dataset: dataset,
                checkpoint_every: request.checkpoint_every,
                progress: watch::channel(snapshot.clone()).0,
            },
        );
        self.queue(&mut jobs, snapshot.id, gate);
        Ok(snapshot)
    }

    fn resume_mock(
        self: &Arc<Self>,
        id: Uuid,
        request: ResumeRequest,
        gate: &Arc<tokio::sync::Semaphore>,
    ) -> Result<JobSnapshot, Error> {
        let mut jobs = self.jobs.lock().map_err(storage)?;
        if jobs.queue.len() >= MAX_QUEUE {
            return Err(Error::Conflict);
        }
        let job = jobs.by_id.get_mut(&id).ok_or(Error::Missing)?;
        let mut snapshot = job.progress.borrow().clone();
        if snapshot.state != JobState::Cancelled {
            return Err(Error::Conflict);
        }
        let step = request
            .checkpoint_step
            .or_else(|| snapshot.checkpoints.last().copied())
            .unwrap_or(0);
        if (step == 0 && !snapshot.checkpoints.is_empty())
            || (step != 0 && !snapshot.checkpoints.contains(&step))
        {
            return Err(Error::Invalid);
        }
        snapshot.attempt = snapshot.attempt.checked_add(1).ok_or(Error::Conflict)?;
        snapshot.state = JobState::Queued;
        snapshot.step = step;
        snapshot.loss = (step > 0).then(|| loss(step));
        snapshot.checkpoints.retain(|saved| *saved <= step);
        // Old subscribers retain the terminal snapshot for the old attempt.
        job.progress = watch::channel(snapshot.clone()).0;
        self.queue(&mut jobs, id, gate);
        Ok(snapshot)
    }

    fn queue(self: &Arc<Self>, jobs: &mut Jobs, id: Uuid, gate: &Arc<tokio::sync::Semaphore>) {
        jobs.queue.push_back(id);
        if !jobs.draining {
            jobs.draining = true;
            let service = Arc::clone(self);
            let gate = Arc::clone(gate);
            tokio::spawn(async move { service.work_mock(&gate).await });
        }
    }

    async fn work_mock(&self, gate: &tokio::sync::Semaphore) {
        loop {
            let (id, attempt) = {
                let Ok(mut jobs) = self.jobs.lock() else {
                    return;
                };
                let Some(id) = jobs.queue.pop_front() else {
                    jobs.draining = false;
                    return;
                };
                let job = &jobs.by_id[&id];
                let mut snapshot = job.progress.borrow().clone();
                snapshot.state = JobState::Running;
                let attempt = snapshot.attempt;
                job.progress.send_replace(snapshot);
                (id, attempt)
            };
            loop {
                gate.acquire().await.expect("test gate open").forget();
                let Ok(jobs) = self.jobs.lock() else { return };
                let job = &jobs.by_id[&id];
                let mut snapshot = job.progress.borrow().clone();
                if snapshot.attempt != attempt || snapshot.state != JobState::Running {
                    break;
                }
                snapshot.step += 1;
                snapshot.loss = Some(loss(snapshot.step));
                if snapshot.step == snapshot.steps {
                    snapshot.state = JobState::Done;
                }
                if snapshot.state == JobState::Done
                    || snapshot.step.is_multiple_of(job.checkpoint_every)
                {
                    snapshot.checkpoints.push(snapshot.step);
                }
                let done = snapshot.state.terminal();
                job.progress.send_replace(snapshot);
                if done {
                    break;
                }
            }
        }
    }
}

#[cfg(test)]
fn loss(step: u32) -> f64 {
    1.0 / (f64::from(step) + 1.0)
}

#[cfg(test)]
mod tests;

#[cfg(test)]
#[allow(clippy::items_after_test_module)]
mod tests_without_runner {
    use super::*;

    #[test]
    fn enqueue_and_resume_refuse_without_creating_a_job() {
        let root = tempfile::tempdir().unwrap();
        let service = Arc::new(TrainerService::new(root.path().to_owned()));
        let dataset = service
            .put_dataset(
                None,
                DatasetInput {
                    name: "subject".into(),
                    items: vec![DatasetItem {
                        image: "sample.png".into(),
                        caption: "subject".into(),
                    }],
                },
            )
            .unwrap();
        let result = service.enqueue(JobRequest {
            dataset_id: dataset.id,
            steps: 3,
            checkpoint_every: 1,
        });

        assert!(matches!(result, Err(error) if error.code() == "trainer_unavailable"));
        let result = service.resume(Uuid::new_v4(), ResumeRequest::default());
        assert!(matches!(result, Err(error) if error.code() == "trainer_unavailable"));
        assert!(service.jobs().unwrap().is_empty());
        let reopened = TrainerService::new(root.path().to_owned());
        assert_eq!(reopened.dataset(dataset.id).unwrap().name, "subject");
    }
}

impl TrainerService {
    pub(crate) fn register(
        &self,
        assets: &Assets,
        id: Uuid,
        request: RegisterRequest,
    ) -> Result<String, Error> {
        if !valid_name(&request.name) {
            return Err(Error::Invalid);
        }
        let snapshot = self.job(id)?;
        if snapshot.state != JobState::Done
            || !snapshot.checkpoints.contains(&request.checkpoint_step)
        {
            return Err(Error::Conflict);
        }
        let _registration = self.registrations.lock().map_err(storage)?;
        let source_rel = PathBuf::from("data/trainer/checkpoints")
            .join(id.to_string())
            .join(format!("{}.safetensors", request.checkpoint_step));
        let source = checked_path(&self.root, &source_rel, false).map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                Error::ArtifactMissing
            } else {
                storage(error)
            }
        })?;
        let mut input = open_checkpoint(&source)?;
        let file_name = format!("{id}-{}.safetensors", request.checkpoint_step);
        let install = Install {
            name: request.name,
            description: None,
            kind: Kind::Lora,
            sub_kind: None,
            base: None,
            family: None,
            origin: Origin {
                source: "trainer".into(),
                entry: id.to_string(),
                version: request.checkpoint_step.to_string(),
                file: file_name.clone(),
                url: String::new(),
            },
            triggers: Vec::new(),
            licence: None,
            verified: false,
            cover: None,
            examples: Vec::new(),
        };

        let output_parent =
            checked_path(&self.root, Path::new("models/lora/other"), true).map_err(storage)?;
        let mut staged = tempfile::Builder::new()
            .prefix(".trainer-")
            .suffix(".tmp")
            .tempfile_in(&output_parent)
            .map_err(storage)?;
        let (sha, bytes) = copy_checkpoint(&mut input, staged.as_file_mut())?;
        validate_lora(staged.path(), bytes)?;
        let destination = match assets
            .place(Kind::Lora, None, &file_name, Some(&sha))
            .map_err(|e| storage(e.code()))?
        {
            Place::Installed(existing) => {
                let asset = assets.get(&existing).map_err(|e| storage(e.code()))?;
                return if asset.kind == Kind::Lora {
                    Ok(existing)
                } else {
                    Err(Error::Conflict)
                };
            }
            Place::Free(rel) => {
                let relative = Path::new(&rel);
                let file = relative.file_name().ok_or(Error::Invalid)?;
                if relative.parent() != Some(Path::new("models/lora/other")) {
                    return Err(Error::Invalid);
                }
                output_parent.join(file)
            }
        };
        let sidecar = destination.with_file_name(format!(
            "{}.art.json",
            destination
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or(Error::Invalid)?
        ));
        if sidecar.symlink_metadata().is_ok() {
            return Err(Error::Conflict);
        }
        staged.as_file().sync_all().map_err(storage)?;
        drop(
            staged
                .persist_noclobber(&destination)
                .map_err(|e| storage(e.error))?,
        );
        match assets.finish_install(&install, &destination, &sha, bytes, &NoPictures) {
            Ok(asset) if asset.kind == Kind::Lora => Ok(asset.id),
            result => {
                let rights = [sidecar, destination];
                let mut failures = Vec::new();
                for path in rights {
                    match fs::remove_file(&path) {
                        Err(error) if error.kind() != io::ErrorKind::NotFound => {
                            failures.push(error.to_string())
                        }
                        _ => {}
                    }
                }
                if !failures.is_empty() {
                    return Err(storage(format!(
                        "could not roll back registration: {}",
                        failures.join(", ")
                    )));
                }
                Err(result
                    .err()
                    .map_or(Error::Conflict, |error| storage(error.code())))
            }
        }
    }
}

struct NoPictures;

impl Pictures for NoPictures {
    fn get(&self, _url: &str) -> Result<Vec<u8>, String> {
        Err("staged training checkpoints do not use remote pictures".into())
    }
}

fn checked_path(root: &Path, relative: &Path, create_directories: bool) -> io::Result<PathBuf> {
    let root = root.canonicalize()?;
    let mut path = root.clone();
    for component in relative.components() {
        let std::path::Component::Normal(name) = component else {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "nonlocal path"));
        };
        path.push(name);
        if create_directories {
            match fs::create_dir(&path) {
                Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(error),
                _ => {}
            }
        }
        let metadata = fs::symlink_metadata(&path)?;
        if is_reparse(&metadata) || (create_directories && !metadata.is_dir()) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "untrusted trainer path",
            ));
        }
    }
    let canonical = path.canonicalize()?;
    if !canonical.starts_with(&root) || canonical != path {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "untrusted trainer path",
        ));
    }
    Ok(canonical)
}

fn is_reparse(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

fn open_checkpoint(path: &Path) -> Result<File, Error> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000).share_mode(1);
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(0x0002_0000);
    }
    let file = options.open(path).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            Error::ArtifactMissing
        } else {
            storage(error)
        }
    })?;
    let metadata = file.metadata().map_err(storage)?;
    if !metadata.is_file() || is_reparse(&metadata) {
        return Err(Error::Invalid);
    }
    Ok(file)
}

fn copy_checkpoint(source: &mut File, destination: &mut File) -> Result<(String, u64), Error> {
    let expected = source.metadata().map_err(storage)?.len();
    let mut sha = Sha256::new();
    let mut bytes = 0;
    let mut buffer = vec![0; 64 * 1024];
    let mut source = source.take(expected.saturating_add(1));
    loop {
        let count = source.read(&mut buffer).map_err(storage)?;
        if count == 0 {
            break;
        }
        destination.write_all(&buffer[..count]).map_err(storage)?;
        sha.update(&buffer[..count]);
        bytes += count as u64;
    }
    if bytes != expected {
        return Err(Error::Invalid);
    }
    destination.rewind().map_err(storage)?;
    let sha256 = sha.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
    Ok((sha256, bytes))
}

fn validate_lora(path: &Path, bytes: u64) -> Result<(), Error> {
    let header = assets::tensor_header(path).map_err(|_| Error::Invalid)?;
    let mut file = File::open(path).map_err(storage)?;
    let mut prefix = [0; 8];
    file.read_exact(&mut prefix).map_err(storage)?;
    let payload = bytes
        .checked_sub(8 + u64::from_le_bytes(prefix))
        .ok_or(Error::Invalid)?;
    let mut lora = false;
    let mut ranges = Vec::new();
    for (name, descriptor) in header.iter().filter(|(name, _)| *name != "__metadata__") {
        let offsets = descriptor["data_offsets"]
            .as_array()
            .ok_or(Error::Invalid)?;
        let [start, end] = offsets.as_slice() else {
            return Err(Error::Invalid);
        };
        let start = start.as_u64().ok_or(Error::Invalid)?;
        let end = end.as_u64().ok_or(Error::Invalid)?;
        if start > end
            || end > payload
            || !descriptor["dtype"]
                .as_str()
                .is_some_and(|value| !value.is_empty())
            || !descriptor["shape"]
                .as_array()
                .is_some_and(|shape| shape.iter().all(|size| size.is_u64()))
        {
            return Err(Error::Invalid);
        }
        lora |= start < end && name.to_ascii_lowercase().contains("lora");
        ranges.push((start, end));
    }
    ranges.sort_unstable();
    let mut covered = 0;
    for (start, end) in ranges {
        if start != covered {
            return Err(Error::Invalid);
        }
        covered = end;
    }
    if !lora || covered != payload {
        return Err(Error::Invalid);
    }
    Ok(())
}
