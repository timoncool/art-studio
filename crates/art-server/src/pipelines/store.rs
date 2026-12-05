use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    deserialize_present, Definition, Edge, FormItem, Pin, Pipeline, PipelineError, Ports, Step,
    CREATE_BODY_LIMIT, LEGACY_RECORD_LIMIT, UPDATE_BODY_LIMIT,
};
use crate::platform::fs::write_atomic;

const LEGACY_VERSION: u32 = 1;
const EXPLICIT_GRAPH_VERSION: u32 = 2;
// The stored envelope is larger than a compact PUT made from its editable fields.
const RECORD_LIMIT: usize = UPDATE_BODY_LIMIT;
// AppState may be reopened on the same root while another handle still exists.
static DEFINITIONS: Mutex<()> = Mutex::new(());

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record<T> {
    version: u32,
    pipeline: T,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StoredPipeline {
    id: String,
    revision: u64,
    name: String,
    steps: Vec<Step>,
    pins: Vec<Pin>,
    layout: Option<Vec<FormItem>>,
    #[serde(default, deserialize_with = "deserialize_present")]
    edges: Option<Vec<Edge>>,
    #[serde(default, deserialize_with = "deserialize_present")]
    ports: Option<BTreeMap<String, Ports>>,
    #[serde(default, deserialize_with = "deserialize_present")]
    edges_derived: Option<bool>,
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
            let record = read(&path, id).map_err(|error| match error {
                PipelineError::Missing => storage(&path, "definition disappeared while listing"),
                error => error,
            })?;
            pipelines.push(record.pipeline);
        }
        pipelines.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
        Ok(pipelines)
    }

    pub(crate) fn get(&self, id: &str) -> Result<Pipeline, PipelineError> {
        let file = self.path_for(id)?;
        let _guard = lock()?;
        Ok(read(&file, id)?.pipeline)
    }

    pub(crate) fn create(&self, definition: Definition) -> Result<Pipeline, PipelineError> {
        let _guard = lock()?;
        let (id, file) = loop {
            let id = Uuid::new_v4().to_string();
            let file = self.path_for(&id)?;
            match fs::symlink_metadata(&file) {
                Ok(_) => continue,
                Err(error) if error.kind() == io::ErrorKind::NotFound => break (id, file),
                Err(error) => return Err(storage(&file, error)),
            }
        };
        let record = record_from_definition(&file, id, 1, definition, None)?;
        fs::create_dir_all(&self.definitions).map_err(|error| storage(&self.definitions, error))?;
        write(&file, record)
    }

    pub(crate) fn update(
        &self,
        id: &str,
        expected: u64,
        mut definition: Definition,
    ) -> Result<Pipeline, PipelineError> {
        let file = self.path_for(id)?;
        let _guard = lock()?;
        let saved = read(&file, id)?;
        let current = &saved.pipeline;
        if current.revision != expected {
            if saved.version == LEGACY_VERSION && definition.edges.is_none() {
                Pipeline::from_definition(id.to_string(), current.revision, definition)?;
            }
            return Err(PipelineError::Conflict {
                current: current.revision,
            });
        }
        if definition.layout.is_none() {
            definition.layout = current.layout.clone();
        }
        if saved.version == EXPLICIT_GRAPH_VERSION && definition.edges.is_none() {
            definition.edges = Some(current.edges.clone());
        }
        let revision = current
            .revision
            .checked_add(1)
            .ok_or_else(|| storage(&file, "revision exhausted"))?;
        let record = record_from_definition(&file, id.to_string(), revision, definition, Some(&saved))?;
        write(&file, record)
    }

    #[allow(dead_code)]
    pub(crate) fn delete(&self, id: &str, expected: u64) -> Result<(), PipelineError> {
        self.delete_with(id, expected, |file| trash::delete(file))
    }

    #[allow(dead_code)]
    fn delete_with<E: std::fmt::Display>(
        &self,
        id: &str,
        expected: u64,
        discard: impl FnOnce(&Path) -> Result<(), E>,
    ) -> Result<(), PipelineError> {
        let file = self.path_for(id)?;
        let _guard = lock()?;
        let current = read(&file, id)?.pipeline.revision;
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

fn read(path: &Path, id: &str) -> Result<Record<Pipeline>, PipelineError> {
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
    let Record { version, pipeline }: Record<StoredPipeline> =
        serde_json::from_slice(&bytes).map_err(|error| storage(path, error))?;
    if pipeline.revision == 0 || pipeline.id != id {
        return Err(storage(path, "invalid definition envelope"));
    }
    if version == LEGACY_VERSION && pipeline.edges.is_none() && bytes.len() > LEGACY_RECORD_LIMIT {
        return Err(storage(path, "definition exceeds the size limit"));
    }
    let StoredPipeline {
        id,
        revision,
        name,
        steps,
        pins,
        layout,
        mut edges,
        ports,
        edges_derived,
    } = pipeline;
    // In v1, saved edges are a cache of the previous markers, not their replacement.
    let cached_edges = match version {
        LEGACY_VERSION => edges.take(),
        EXPLICIT_GRAPH_VERSION if edges.is_some() => None,
        _ => return Err(storage(path, "invalid definition envelope")),
    };
    let definition = Definition {
        name,
        steps,
        pins,
        layout,
        edges,
    };
    let pipeline = Pipeline::from_definition(id, revision, definition).map_err(|error| match error {
        PipelineError::Invalid(field) => {
            storage(path, format!("invalid stored definition: {field}"))
        }
        error => error,
    })?;
    if cached_edges.is_some_and(|edges| edges != pipeline.edges) {
        return Err(storage(path, "invalid stored definition: edges"));
    }
    if ports.is_some_and(|ports| ports != pipeline.ports) {
        return Err(storage(path, "invalid stored definition: ports"));
    }
    if edges_derived.is_some() && edges_derived != pipeline.edges_derived {
        return Err(storage(path, "invalid stored definition: edges_derived"));
    }
    Ok(Record { version, pipeline })
}

fn record_from_definition(
    path: &Path,
    id: String,
    revision: u64,
    mut definition: Definition,
    saved: Option<&Record<Pipeline>>,
) -> Result<Record<Pipeline>, PipelineError> {
    let portable = serde_json::to_vec(&definition).map_err(|error| storage(path, error))?;
    if portable.len() > CREATE_BODY_LIMIT {
        let legacy_echo = saved
            .filter(|record| record.version == LEGACY_VERSION)
            .is_some_and(|record| {
                let current = &record.pipeline;
                definition.name == current.name
                    && definition.steps == current.steps
                    && definition.pins == current.pins
                    && definition.layout == current.layout
                    && definition.edges.as_ref().is_none_or(|edges| edges == &current.edges)
            });
        if !legacy_echo {
            return Err(PipelineError::TooLarge);
        }
        // Derived edges on an oversized v1 echo are not a new portable graph.
        definition.edges = None;
    }
    let version = if definition.edges.is_some() {
        EXPLICIT_GRAPH_VERSION
    } else {
        LEGACY_VERSION
    };
    let pipeline = Pipeline::from_definition(id, revision, definition)?;
    if version == EXPLICIT_GRAPH_VERSION {
        let saved = saved.filter(|record| record.version == EXPLICIT_GRAPH_VERSION);
        pipeline.validate_explicit_markers(saved.map(|record| &record.pipeline))?;
    }
    Ok(Record { version, pipeline })
}

fn write(path: &Path, record: Record<Pipeline>) -> Result<Pipeline, PipelineError> {
    let bytes = serde_json::to_vec(&record).map_err(|error| storage(path, error))?;
    // An unchanged definition must still fit when its revision gains a digit.
    let revision_headroom = (u64::MAX.ilog10() - record.pipeline.revision.ilog10()) as usize;
    if bytes.len() + revision_headroom > RECORD_LIMIT {
        return Err(PipelineError::TooLarge);
    }
    write_atomic(path, &bytes).map_err(PipelineError::Storage)?;
    Ok(record.pipeline)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn fork_definition() -> Value {
        json!({
            "name": "Fork",
            "steps": [
                {"id": "a", "label": "Draft", "kind": "recipe",
                 "recipe": {"model": "mock"}},
                {"id": "b", "label": "Edit", "kind": "recipe",
                 "recipe": {"model": "mock", "operation": "edit", "source": {"previous": true}}},
                {"id": "c", "label": "Other edit", "kind": "recipe",
                 "recipe": {"model": "mock", "operation": "edit"}}
            ],
            "edges": [
                {"from": {"step": "a", "port": "image"}, "to": {"step": "b", "port": "source"}},
                {"from": {"step": "a", "port": "image"}, "to": {"step": "c", "port": "source"}}
            ],
        })
    }

    #[test]
    fn unchanged_explicit_previous_binding_survives_reorder_and_echo() {
        let root = tempfile::tempdir().unwrap();
        let store = PipelineStore::new(root.path().to_path_buf());
        let mut body = fork_definition();
        let saved = store
            .create(serde_json::from_value(body.clone()).unwrap())
            .unwrap();
        let id = &saved.id;
        let edges = body.as_object_mut().unwrap().remove("edges").unwrap();
        body["steps"].as_array_mut().unwrap().swap(1, 2);
        let reordered = store
            .update(id, 1, serde_json::from_value(body.clone()).unwrap())
            .unwrap();
        assert_eq!(reordered.revision, 2);
        assert_eq!(reordered.steps[2].id, "b");
        assert_eq!(reordered.edges, saved.edges);
        assert_eq!(store.get(id).unwrap(), reordered);

        body["edges"] = edges;
        let echoed = store
            .update(id, 2, serde_json::from_value(body.clone()).unwrap())
            .unwrap();
        assert_eq!(echoed.revision, 3);
        assert_eq!(echoed.steps, reordered.steps);
        assert_eq!(echoed.edges, saved.edges);
        let file = store.path_for(id).unwrap();
        let before = fs::read(&file).unwrap();

        let mut new_marker = body.clone();
        new_marker["steps"].as_array_mut().unwrap().swap(1, 2);
        new_marker["steps"][2]["recipe"]["source"] = json!({"previous": true});
        let mut wrong_predecessor = body.clone();
        wrong_predecessor["steps"].as_array_mut().unwrap().swap(1, 2);
        wrong_predecessor["edges"][0]["from"]["step"] = json!("c");
        for invalid in [new_marker, wrong_predecessor] {
            assert!(matches!(
                store.update(id, 3, serde_json::from_value(invalid).unwrap()),
                Err(PipelineError::Invalid("steps.recipe.source"))
            ));
            assert_eq!(fs::read(&file).unwrap(), before);
        }

        body["edges"][0]["from"]["step"] = json!("c");
        let rebound = store
            .update(id, 3, serde_json::from_value(body.clone()).unwrap())
            .unwrap();
        assert_eq!(rebound.revision, 4);
        assert_eq!(serde_json::to_value(&rebound).unwrap()["edges"], body["edges"]);
        assert_eq!(store.get(id).unwrap(), rebound);
    }

    #[test]
    fn legacy_update_derives_edges_from_submitted_order() {
        let root = tempfile::tempdir().unwrap();
        let store = PipelineStore::new(root.path().to_path_buf());
        let mut body = fork_definition();
        let edges = body.as_object_mut().unwrap().remove("edges").unwrap();
        body["steps"][0]["recipe"]["seed"] = json!(u64::MAX);
        body["pins"] = json!([{"id": "seed", "label": "Seed", "step": "a", "field": "seed"}]);
        body["steps"][2]["recipe"]["source"] = json!({"input": "upload"});
        let saved = store
            .create(serde_json::from_value(body.clone()).unwrap())
            .unwrap();
        assert_eq!(serde_json::to_value(&saved).unwrap()["edges"], json!([edges[0]]));

        body["steps"].as_array_mut().unwrap().swap(1, 2);
        let updated = store
            .update(&saved.id, 1, serde_json::from_value(body.clone()).unwrap())
            .unwrap();
        assert_eq!(updated.revision, 2);
        assert_eq!(
            serde_json::to_value(&updated).unwrap()["edges"],
            json!([{"from": {"step": "c", "port": "image"}, "to": {"step": "b", "port": "source"}}])
        );
        assert_eq!(store.get(&saved.id).unwrap(), updated);

        body["steps"].as_array_mut().unwrap().swap(1, 2);
        body["steps"][1]["recipe"]["source"] = json!({"input": "upload"});
        body["steps"][2]["recipe"]["source"] = json!({"previous": true});
        let replaced = store
            .update(&saved.id, 2, serde_json::from_value(body.clone()).unwrap())
            .unwrap();
        assert_eq!(replaced.revision, 3);
        let replaced_json = serde_json::to_value(&replaced).unwrap();
        assert_eq!(replaced_json["steps"], body["steps"]);
        assert_eq!(replaced_json["pins"], body["pins"]);
        assert_eq!(replaced_json["edges"], json!([
            {"from": {"step": "b", "port": "image"}, "to": {"step": "c", "port": "source"}}
        ]));
        assert_eq!(replaced_json["edges_derived"], true);

        body["steps"].as_array_mut().unwrap().rotate_right(1);
        let invalid = serde_json::from_value(body).unwrap();
        let result = store.update(&saved.id, 2, invalid);
        assert!(
            matches!(&result, Err(PipelineError::Invalid("steps.recipe.source"))),
            "expected invalid positional source before revision conflict, got {result:?}"
        );
        assert_eq!(store.get(&saved.id).unwrap(), replaced);
    }

    #[test]
    fn invalid_explicit_graphs_leave_record_unchanged() {
        let root = tempfile::tempdir().unwrap();
        let store = PipelineStore::new(root.path().to_path_buf());
        let body = fork_definition();
        let saved = store
            .create(serde_json::from_value(body.clone()).unwrap())
            .unwrap();
        let file = store.path_for(&saved.id).unwrap();
        let before = fs::read(&file).unwrap();
        let mut wrong_type = body.clone();
        wrong_type["steps"][1]["recipe"]["operation"] = json!("fill");
        wrong_type["edges"].as_array_mut().unwrap().push(json!({
            "from": {"step": "a", "port": "image"}, "to": {"step": "b", "port": "mask"}
        }));
        let mut cycle = body.clone();
        cycle["steps"][0]["recipe"]["operation"] = json!("edit");
        cycle["edges"].as_array_mut().unwrap().push(json!({
            "from": {"step": "b", "port": "image"}, "to": {"step": "a", "port": "source"}
        }));
        let mut duplicate = body.clone();
        duplicate["edges"].as_array_mut().unwrap().push(body["edges"][0].clone());
        let mut direct_input = body.clone();
        direct_input["steps"][1]["recipe"]["source"] = json!({"input": "upload"});
        let mut unknown_port = body;
        unknown_port["edges"][0]["from"]["port"] = json!("unknown");
        for (invalid, field) in [
            (wrong_type, "edges.type"),
            (cycle, "steps.dependencies"),
            (duplicate, "edges.to"),
            (direct_input, "steps.recipe.source"),
            (unknown_port, "edges.from"),
        ] {
            let result = store.update(&saved.id, 1, serde_json::from_value(invalid).unwrap());
            assert!(
                matches!(&result, Err(PipelineError::Invalid(actual)) if *actual == field),
                "expected {field}, got {result:?}"
            );
            assert_eq!(fs::read(&file).unwrap(), before);
        }

        let mut cleared = fork_definition();
        cleared["edges"] = json!([]);
        for step in &mut cleared["steps"].as_array_mut().unwrap()[1..] {
            step["recipe"]["source"] = json!({"input": "upload"});
        }
        let updated = store
            .update(&saved.id, 1, serde_json::from_value(cleared.clone()).unwrap())
            .unwrap();
        assert!(updated.edges.is_empty());
        cleared.as_object_mut().unwrap().remove("edges");
        cleared["steps"][1]["recipe"]["source"] = json!({"previous": true});
        assert!(matches!(
            store.update(&saved.id, 2, serde_json::from_value(cleared).unwrap()),
            Err(PipelineError::Invalid("steps.recipe.source"))
        ));
        assert_eq!(store.get(&saved.id).unwrap(), updated);
    }

    #[test]
    fn delete_checks_revision_and_preserves_run_files() {
        let root = tempfile::tempdir().unwrap();
        let store = PipelineStore::new(root.path().to_path_buf());
        let definition = || Definition {
            name: "Review".into(),
            steps: Vec::new(),
            pins: Vec::new(),
            layout: None,
            edges: None,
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
