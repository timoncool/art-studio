use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{validate_definition, validate_layout, Definition, Pipeline, PipelineError, BODY_LIMIT};
use crate::platform::fs::write_atomic;

const VERSION: u32 = 1;
const RECORD_LIMIT: usize = BODY_LIMIT + 1024;
// AppState may be reopened on the same root while another handle still exists.
static DEFINITIONS: Mutex<()> = Mutex::new(());

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: u32,
    pipeline: Pipeline,
}

pub(crate) struct PipelineStore {
    definitions: PathBuf,
}

impl PipelineStore {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            definitions: root.join("data").join("pipelines").join("definitions"),
        }
    }

    pub(crate) fn list(&self) -> Result<Vec<Pipeline>, PipelineError> {
        let _guard = lock()?;
        let entries = match fs::read_dir(&self.definitions) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(storage(&self.definitions, error)),
        };
        let mut pipelines = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|error| storage(&self.definitions, error))?;
            let path = entry.path();
            if path.extension().and_then(|extension| extension.to_str()) != Some("json") {
                continue;
            }
            let id = path
                .file_stem()
                .and_then(|name| name.to_str())
                .filter(|id| canonical_id(id))
                .ok_or_else(|| storage(&path, "invalid definition filename"))?;
            pipelines.push(read(&path, id).map_err(|error| match error {
                PipelineError::Missing => storage(&path, "definition disappeared while listing"),
                error => error,
            })?);
        }
        pipelines.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
        Ok(pipelines)
    }

    pub(crate) fn get(&self, id: &str) -> Result<Pipeline, PipelineError> {
        let file = self.path_for(id)?;
        let _guard = lock()?;
        read(&file, id)
    }

    pub(crate) fn create(&self, definition: Definition) -> Result<Pipeline, PipelineError> {
        validate_definition(
            &definition.name,
            &definition.steps,
            &definition.pins,
            definition.layout.as_deref(),
        )?;
        let _guard = lock()?;
        fs::create_dir_all(&self.definitions).map_err(|error| storage(&self.definitions, error))?;
        let (id, file) = loop {
            let id = Uuid::new_v4().to_string();
            let file = self.path_for(&id)?;
            match fs::symlink_metadata(&file) {
                Ok(_) => continue,
                Err(error) if error.kind() == io::ErrorKind::NotFound => break (id, file),
                Err(error) => return Err(storage(&file, error)),
            }
        };
        write(&file, id, 1, definition)
    }

    pub(crate) fn update(
        &self,
        id: &str,
        expected: u64,
        mut definition: Definition,
    ) -> Result<Pipeline, PipelineError> {
        let file = self.path_for(id)?;
        validate_definition(
            &definition.name,
            &definition.steps,
            &definition.pins,
            definition.layout.as_deref(),
        )?;
        let _guard = lock()?;
        let current = read(&file, id)?;
        if current.revision != expected {
            return Err(PipelineError::Conflict {
                current: current.revision,
            });
        }
        if definition.layout.is_none() {
            validate_layout(&definition.pins, current.layout.as_deref())?;
            definition.layout = current.layout;
        }
        let revision = current
            .revision
            .checked_add(1)
            .ok_or_else(|| storage(&file, "revision exhausted"))?;
        write(&file, id.to_string(), revision, definition)
    }

    pub(crate) fn delete(&self, id: &str, expected: u64) -> Result<(), PipelineError> {
        self.delete_with(id, expected, |file| trash::delete(file))
    }

    fn delete_with<E: std::fmt::Display>(
        &self,
        id: &str,
        expected: u64,
        discard: impl FnOnce(&Path) -> Result<(), E>,
    ) -> Result<(), PipelineError> {
        let file = self.path_for(id)?;
        let _guard = lock()?;
        let current = read(&file, id)?.revision;
        if current != expected {
            return Err(PipelineError::Conflict { current });
        }
        discard(&file).map_err(|error| storage(&file, error))
    }

    fn path_for(&self, id: &str) -> Result<PathBuf, PipelineError> {
        if !canonical_id(id) {
            return Err(PipelineError::Invalid("id"));
        }
        Ok(self.definitions.join(format!("{id}.json")))
    }
}

fn canonical_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id)
}

fn lock() -> Result<MutexGuard<'static, ()>, PipelineError> {
    DEFINITIONS
        .lock()
        .map_err(|_| PipelineError::Storage("definitions lock is poisoned".into()))
}

fn storage(path: &Path, error: impl std::fmt::Display) -> PipelineError {
    PipelineError::Storage(format!("{}: {error}", path.display()))
}

fn read(path: &Path, id: &str) -> Result<Pipeline, PipelineError> {
    let metadata = fs::symlink_metadata(path).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            PipelineError::Missing
        } else {
            storage(path, error)
        }
    })?;
    if !metadata.is_file() {
        return Err(storage(path, "definition is not a regular file"));
    }
    let file = File::open(path).map_err(|error| storage(path, error))?;
    let mut bytes = Vec::new();
    file.take(RECORD_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| storage(path, error))?;
    if bytes.len() > RECORD_LIMIT {
        return Err(storage(path, "definition exceeds the size limit"));
    }
    let Record { version, pipeline } =
        serde_json::from_slice(&bytes).map_err(|error| storage(path, error))?;
    if version != VERSION || pipeline.revision == 0 || pipeline.id != id {
        return Err(storage(path, "invalid definition envelope"));
    }
    validate_definition(
        &pipeline.name,
        &pipeline.steps,
        &pipeline.pins,
        pipeline.layout.as_deref(),
    )
    .map_err(|_| storage(path, "invalid stored definition"))?;
    Ok(pipeline)
}

fn write(
    path: &Path,
    id: String,
    revision: u64,
    definition: Definition,
) -> Result<Pipeline, PipelineError> {
    let portable = serde_json::to_vec(&definition).map_err(|error| storage(path, error))?;
    if portable.len() > BODY_LIMIT {
        return Err(PipelineError::TooLarge);
    }
    let Definition {
        name,
        steps,
        pins,
        layout,
    } = definition;
    let record = Record {
        version: VERSION,
        pipeline: Pipeline {
            id,
            revision,
            name,
            steps,
            pins,
            layout,
        },
    };
    let bytes = serde_json::to_vec(&record).map_err(|error| storage(path, error))?;
    if bytes.len() > RECORD_LIMIT {
        return Err(PipelineError::Invalid("body"));
    }
    write_atomic(path, &bytes).map_err(PipelineError::Storage)?;
    Ok(record.pipeline)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delete_checks_revision_and_preserves_run_files() {
        let root = tempfile::tempdir().unwrap();
        let store = PipelineStore::new(root.path().to_path_buf());
        let definition = || Definition {
            name: "Review".into(),
            steps: Vec::new(),
            pins: Vec::new(),
            layout: None,
        };
        let id = store.create(definition()).unwrap().id;
        let reviewed = store.update(&id, 1, definition()).unwrap();
        let other = store.create(definition()).unwrap();
        let run = root.path().join("data/pipelines/runs/run.json");
        let work = root.path().join("data/works/work.png");
        for (path, bytes) in [(&run, b"run"), (&work, b"png")] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
        }
        let discard = |file: &Path| fs::remove_file(file);

        assert!(matches!(
            store.delete_with(&id, 1, discard),
            Err(PipelineError::Conflict { current: 2 })
        ));
        assert_eq!(store.get(&id).unwrap(), reviewed);
        assert_eq!(fs::read(&run).unwrap(), b"run");

        assert!(matches!(
            store.delete_with("../runs/run", 2, discard),
            Err(PipelineError::Invalid("id"))
        ));
        assert!(matches!(
            store.delete_with(&id, 2, |_| Err("bin refused")),
            Err(PipelineError::Storage(detail)) if detail.ends_with(": bin refused")
        ));
        assert_eq!(store.get(&id).unwrap(), reviewed);

        store.delete_with(&id, 2, discard).unwrap();
        assert!(matches!(store.get(&id), Err(PipelineError::Missing)));
        assert_eq!(store.get(&other.id).unwrap(), other);
        assert_eq!(fs::read(&run).unwrap(), b"run");
        assert_eq!(fs::read(&work).unwrap(), b"png");

        let file = store.path_for(&id).unwrap();
        fs::write(&file, b"corrupt").unwrap();
        assert!(matches!(
            store.delete_with(&id, 2, discard),
            Err(PipelineError::Storage(_))
        ));
        assert_eq!(fs::read(file).unwrap(), b"corrupt");
    }
}
