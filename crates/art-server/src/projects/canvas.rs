use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::error::ProjectError;
use super::listing::Entry;
use super::model::Project;
use super::store::{now, Projects};
#[cfg(test)]
use super::CanvasWorkUse;
use crate::documents::{
    self, CanvasDescriptor, CanvasHistory, DocumentError, MediaRef, Prepared, SaveReason, StepInfo,
};
use crate::library::Library;
use crate::platform::{ids::new_id, workspace::is_pid};

pub(super) const CANVAS_MEDIA_MAX: usize = 32_768;
pub(super) const CANVAS_BYTES_MAX: u64 = 2 << 30;
pub(super) const CANVAS_INDEX_MAX: u64 = 16 << 20;

#[allow(dead_code)]
#[derive(Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum WorkUse {
    Board { pid: String, board_id: String },
    Canvas { pid: String, document_id: String, step_id: String },
}

#[derive(Serialize)]
pub(crate) struct CanvasVersion {
    pub(crate) pid: String,
    pub(crate) id: String,
    pub(crate) head: String,
    pub(crate) revision: u64,
}

#[derive(Serialize)]
pub(crate) struct CanvasView {
    #[serde(flatten)]
    pub(crate) version: CanvasVersion,
    pub(crate) active: String,
    pub(crate) steps: Vec<StepInfo>,
    pub(crate) points: Vec<StepInfo>,
    pub(crate) document: CanvasDescriptor<MediaRef>,
}

pub(crate) struct CanvasSave {
    base: String,
    head_revision: u64,
    reason: SaveReason,
    prepared: Prepared,
}

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum CanvasTempItem {
    UnreferencedCanvasMedia(String),
}

impl CanvasSave {
    pub(crate) fn pending_bytes(&self) -> usize {
        self.prepared.pending_bytes()
    }
}

fn version(pid: &str, id: &str, head: &str, revision: u64) -> CanvasVersion {
    CanvasVersion { pid: pid.into(), id: id.into(), head: head.into(), revision }
}

fn checked_id(id: &str) -> Result<(), DocumentError> {
    if !is_pid(id) {
        return Err(DocumentError::Invalid(id.chars().take(40).collect()));
    }
    Ok(())
}

fn history<'a>(project: &'a Project, id: &str) -> Result<&'a CanvasHistory, DocumentError> {
    let history = project.canvas.get(id).ok_or_else(|| DocumentError::Missing(id.into()))?;
    history.validate()?;
    Ok(history)
}

fn source_document(project: &Project, work: &str) -> Result<Option<(String, String)>, DocumentError> {
    let Some((id, document)) = project.canvas.iter().find(|(_, document)| document.source_work.as_deref() == Some(work)) else {
        return Ok(None);
    };
    if !is_pid(id) {
        return Err(DocumentError::Storage(id.clone()));
    }
    document.validate()?;
    Ok(Some((id.clone(), document.head.clone())))
}

fn work_links(project: &Project) -> impl Iterator<Item = (&str, &str, &str)> {
    project.canvas.iter().flat_map(|(id, history)| {
        history.retained().flat_map(move |step| {
            step.document.work_ids.iter().map(move |work| (id.as_str(), step.info.id.as_str(), work.as_str()))
        })
    })
}

pub(super) fn canvas_work_ids(project: &Project) -> BTreeSet<&str> {
    work_links(project).map(|(_, _, work)| work)
        .chain(project.canvas.values().filter_map(|history| history.source_work.as_deref())).collect()
}

pub(super) fn validate_canvas(project: &Project) -> Result<(), DocumentError> {
    for (id, history) in &project.canvas {
        if !is_pid(id) {
            return Err(DocumentError::Storage(id.clone()));
        }
        history.validate()?;
    }
    Ok(())
}

#[allow(clippy::type_complexity)]
pub(super) fn canvas_media(project: &Project) -> Result<BTreeMap<&str, Option<(u32, u32)>>, DocumentError> {
    validate_canvas(project)?;
    let mut needed = BTreeMap::new();
    for step in project.canvas.values().flat_map(CanvasHistory::retained) {
        for hash in step.media() {
            needed.entry(hash.as_str()).or_insert(None);
        }
        let dimensions = (step.document.width, step.document.height);
        let merged = needed.entry(step.document.merged.as_str()).or_default();
        if merged.is_some_and(|prior| prior != dimensions) {
            return Err(DocumentError::Storage(step.document.merged.clone()));
        }
        *merged = Some(dimensions);
    }
    Ok(needed)
}

pub(super) fn check_canvas_index(project: &Project) -> Result<(), DocumentError> {
    if serde_json::to_vec(&project.canvas).map_err(|_| DocumentError::Storage("canvas".into()))?.len() as u64 > CANVAS_INDEX_MAX {
        return Err(DocumentError::Limit("project canvas index".into()));
    }
    Ok(())
}

fn check_canvas_budget(dir: &Path, project: &Project, staged: &BTreeMap<String, u64>) -> Result<BTreeSet<String>, DocumentError> {
    check_canvas_index(project)?;
    let media = canvas_media(project)?;
    if media.len() > CANVAS_MEDIA_MAX {
        return Err(DocumentError::Limit("project canvas media count".into()));
    }
    let mut remaining = CANVAS_BYTES_MAX;
    for hash in media.keys() {
        let size = match staged.get(*hash) {
            Some(size) => *size,
            None => {
                let file = dir.join("canvas").join("media").join(format!("{hash}.png"));
                let info = file.symlink_metadata().map_err(|_| DocumentError::Storage((*hash).into()))?;
                if !info.is_file() || info.len() > documents::MAX_PNG_BYTES {
                    return Err(DocumentError::Storage((*hash).into()));
                }
                info.len()
            }
        };
        remaining = remaining.checked_sub(size).ok_or_else(|| DocumentError::Limit("project canvas media bytes".into()))?;
    }
    Ok(media.into_keys().map(str::to_owned).collect())
}

fn project_canvas_save(dir: &Path, project: &mut Project, id: &str, save: &CanvasSave) -> Result<BTreeSet<String>, DocumentError> {
    let history = project.canvas.get_mut(id).expect("the history was checked under the lock");
    if matches!(save.reason, SaveReason::Clear | SaveReason::Discard) {
        verify_step(dir, history.get(&save.base)?.media())?;
    }
    history.append(&save.prepared, save.reason, now())?;
    check_canvas_budget(dir, project, &save.prepared.media_sizes())
}

impl Projects {
    // This snapshot is not a deletion permit: producers may still hold unpublished references.
    #[allow(dead_code, reason = "internal inventory for a future paired REST/MCP capability")]
    pub(crate) fn canvas_temp_inventory(&self, pid: &str) -> Result<Vec<CanvasTempItem>, DocumentError> {
        checked_id(pid)?;
        let _guard = self.guard();
        let dir = self.dir_of(pid)?;
        let index = dir.join("project.json");
        for (path, directory) in [(&self.dir, true), (&dir, true), (&index, false)] {
            let storage = || DocumentError::Storage(path.display().to_string());
            let metadata = path.symlink_metadata().map_err(|_| storage())?;
            if !(if directory { metadata.is_dir() } else { metadata.is_file() }) {
                return Err(storage());
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                const REPARSE_POINT: u32 = 0x400;
                if metadata.file_attributes() & REPARSE_POINT != 0 {
                    return Err(storage());
                }
            }
        }
        let project = self.load(pid)?;
        let media = canvas_media(&project)?;
        let retained = media.keys().copied().collect();
        let candidates = documents::unreferenced_media(&dir, &retained)?;
        for (hash, dimensions) in media {
            let bytes = documents::read_media(&dir, hash)?;
            let actual = documents::png_dimensions(&bytes)?;
            if dimensions.is_some_and(|expected| expected != actual) {
                return Err(DocumentError::Storage(hash.into()));
            }
        }
        let mut items = Vec::new();
        for path in candidates {
            let hash = path.file_stem().and_then(|stem| stem.to_str())
                .ok_or_else(|| DocumentError::Storage("canvas/media".into()))?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                const REPARSE_POINT: u32 = 0x400;
                let metadata = path.symlink_metadata()
                    .map_err(|_| DocumentError::Storage(hash.into()))?;
                if metadata.file_attributes() & REPARSE_POINT != 0 {
                    continue;
                }
            }
            if documents::digest(&documents::read_png_file(&path)?) != hash {
                return Err(DocumentError::Storage(hash.into()));
            }
            items.push(CanvasTempItem::UnreferencedCanvasMedia(hash.to_owned()));
        }
        items.sort_unstable();
        Ok(items)
    }

    pub(crate) fn canvas_open_work(&self, library: &Library, pid: Option<&str>, work_id: &str) -> Result<CanvasVersion, DocumentError> {
        if let Some(pid) = pid {
            checked_id(pid)?;
        }
        checked_id(work_id)?;
        let _guard = self.guard();
        let shown = library.get(work_id).map_err(ProjectError::Works)?;
        let target = match (pid, shown.work.project.as_deref()) {
            (Some(pid), _) => Some((pid.to_owned(), self.load(pid)?)),
            (None, Some(pid)) => match self.load(pid) {
                Ok(project) => Some((pid.to_owned(), project)),
                Err(ProjectError::NotFound(_)) => None,
                Err(error) => return Err(error.into()),
            },
            (None, None) => None,
        };
        if let Some((pid, project)) = target {
            if let Some((id, head)) = source_document(&project, work_id)? {
                return Ok(version(&pid, &id, &head, project.revision));
            }
            let prepared = prepare_work(library, work_id)?;
            return self.canvas_insert(Some((pid, project)), Some(work_id.to_owned()), &prepared);
        }

        // Keep discovery, insertion and publication under the same project lock.
        // Legacy documents stay in place. Only a marked store accepts unrelated works.
        let mut stores = Vec::new();
        let mut entries = self.scan()?;
        entries.sort_by(|left, right| entry_id(left).cmp(entry_id(right)));
        for entry in entries {
            if let Entry::Open(pid, project) = entry {
                if let Some((id, head)) = source_document(&project, work_id)? {
                    return Ok(version(&pid, &id, &head, project.revision));
                }
                if project.canvas_storage == Some(true) && project.is_canvas_storage() {
                    stores.push((project.created_at, pid));
                }
            }
        }
        let prepared = prepare_work(library, work_id)?;
        stores.sort_unstable();
        for (_, pid) in stores.into_iter().rev() {
            let project = self.load(&pid)?;
            match self.canvas_insert(Some((pid, project)), Some(work_id.to_owned()), &prepared) {
                // The budget check precedes publication. Never roll over on a
                // revision conflict, damaged media or another I/O error.
                Err(DocumentError::Limit(detail)) if matches!(detail.as_str(),
                    "project canvas index" | "project canvas media count" | "project canvas media bytes"
                ) => continue,
                outcome => return outcome,
            }
        }
        self.canvas_insert(None, Some(work_id.to_owned()), &prepared)
    }

    pub(crate) fn canvas_open_work_in_new_project(&self, library: &Library, work_id: &str) -> Result<CanvasVersion, DocumentError> {
        checked_id(work_id)?;
        let _guard = self.guard();
        library.get(work_id).map_err(ProjectError::Works)?;
        let prepared = prepare_work(library, work_id)?;
        // The work remains in the canvas links, but ordinary open must not resolve to this copy.
        self.canvas_insert(None, None, &prepared)
    }

    pub(crate) fn canvas_open_ora(&self, pid: Option<&str>, bytes: &[u8]) -> Result<CanvasVersion, DocumentError> {
        if let Some(pid) = pid {
            checked_id(pid)?;
        }
        let ora = documents::read(bytes)?;
        let prepared = Prepared::from_ora_document(ora, BTreeSet::new()).map_err(|error| match error {
            DocumentError::Limit(detail) => documents::OraError::TooLarge(detail).into(),
            DocumentError::Invalid(detail) => documents::OraError::Broken(detail).into(),
            other => other,
        })?;
        let _guard = self.guard();
        let target = pid.map(|pid| self.load(pid).map(|project| (pid.to_owned(), project))).transpose()?;
        self.canvas_insert(target, None, &prepared)
    }

    pub(crate) fn canvas_open_blank(
        &self, pid: Option<&str>, width: u32, height: u32,
    ) -> Result<CanvasVersion, DocumentError> {
        if let Some(pid) = pid {
            checked_id(pid)?;
        }
        let document = CanvasDescriptor {
            width,
            height,
            resolution: None,
            merged: MediaRef::InputId("blank".into()),
            stack: Vec::new(),
            work_ids: BTreeSet::new(),
            edit_metadata: None,
        };
        // Preparation validates dimensions before allocating the raster.
        let prepared = Prepared::from_request(document, |_| {
            let mut merged = Vec::new();
            let mut encoder = png::Encoder::new(&mut merged, width, height);
            encoder.set_color(png::ColorType::Rgba);
            let storage = |_| DocumentError::Storage("blank PNG".into());
            let mut writer = encoder.write_header().map_err(storage)?;
            writer.write_image_data(&vec![0; width as usize * height as usize * 4]).map_err(storage)?;
            writer.finish().map_err(storage)?;
            Ok(merged)
        })?;
        let _guard = self.guard();
        let target = pid.map(|pid| self.load(pid).map(|project| (pid.to_owned(), project))).transpose()?;
        self.canvas_insert(target, None, &prepared)
    }

    fn canvas_insert(
        &self,
        target: Option<(String, Project)>,
        source: Option<String>,
        prepared: &Prepared,
    ) -> Result<CanvasVersion, DocumentError> {
        // New standalone ORA, blank and forced-copy projects have no source.
        let loose_work = source.is_some();
        let id = new_id();
        let stage = |dir: &Path, project: &mut Project| {
            if project.canvas.contains_key(&id) {
                return Err(DocumentError::Storage(id.clone()));
            }
            let history = CanvasHistory::new(source, prepared, now());
            let head = history.head.clone();
            project.canvas.insert(id.clone(), history);
            check_canvas_budget(dir, project, &prepared.media_sizes())?;
            project.changed_at = now();
            Ok(head)
        };
        match target {
            Some((pid, mut project)) => {
                self.check_write_revision(&pid)?;
                let dir = self.dir_of(&pid)?;
                let head = stage(&dir, &mut project)?;
                self.publish_canvas(&dir, prepared, || self.write_revised(&pid, &mut project))?;
                Ok(version(&pid, &id, &head, project.revision))
            }
            None => {
                let (shown, head) = self.create_locked(None, |dir, project| {
                    project.canvas_storage = Some(loose_work);
                    let head = stage(dir, project)?;
                    prepared.publish(dir, &mut Vec::new())?;
                    Ok::<_, DocumentError>(head)
                })?;
                Ok(version(&shown.id, &id, &head, shown.project.revision))
            }
        }
    }

    pub(crate) fn canvas_get(&self, pid: &str, id: &str, step: Option<&str>) -> Result<CanvasView, DocumentError> {
        self.canvas_view(pid, id, step, true)
    }

    pub(crate) fn canvas_descriptor(&self, pid: &str, id: &str, step: Option<&str>) -> Result<CanvasView, DocumentError> {
        self.canvas_view(pid, id, step, false)
    }

    fn canvas_view(&self, pid: &str, id: &str, step: Option<&str>, verify_media: bool) -> Result<CanvasView, DocumentError> {
        checked_id(pid)?;
        checked_id(id)?;
        if let Some(step) = step {
            checked_id(step)?;
        }
        let _guard = self.guard();
        let project = self.load(pid)?;
        let history = history(&project, id)?;
        let active = step.unwrap_or(&history.head);
        let selected = history.get(active)?;
        if verify_media {
            verify_step(&self.dir_of(pid)?, selected.media())?;
        }
        let mut document = selected.document.clone().map(|hash| Ok::<_, DocumentError>(MediaRef::Hash(hash)))?;
        document.redact_credentials();
        Ok(CanvasView {
            version: version(pid, id, &history.head, project.revision),
            active: active.into(),
            steps: history.steps.iter().map(|step| step.info.clone()).collect(),
            points: history.points.iter().map(|step| step.info.clone()).collect(),
            document,
        })
    }

    pub(crate) fn canvas_prepare(
        &self,
        library: &Library,
        pid: &str,
        id: &str,
        base: String,
        reason: SaveReason,
        document: CanvasDescriptor<MediaRef>,
    ) -> Result<CanvasSave, DocumentError> {
        checked_id(pid)?;
        checked_id(id)?;
        checked_id(&base)?;
        let _guard = self.guard();
        let mut project = self.load(pid)?;
        let history = history(&project, id)?;
        current_base(history, &base)?;
        self.check_write_revision(pid)?;
        let head_revision = history.head_revision;
        let dir = self.dir_of(pid)?;
        let available = canvas_media(&project)?;
        let prepared = Prepared::from_request(document, |reference| match reference {
            MediaRef::InputId(input) => {
                if input.len() != 32 || !input.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)) {
                    return Err(DocumentError::Invalid("input_id".into()));
                }
                let path = library.input(input).map_err(ProjectError::Works)?;
                documents::read_png_file(&path)
            }
            MediaRef::Hash(hash) => {
                if !documents::valid_hash(hash) {
                    return Err(DocumentError::Invalid("hash".into()));
                }
                if !available.contains_key(hash.as_str()) {
                    return Err(DocumentError::Missing(hash.clone()));
                }
                documents::read_media(&dir, hash)
            }
        })?;
        let save = CanvasSave { base, head_revision, reason, prepared };
        project_canvas_save(&dir, &mut project, id, &save)?;
        Ok(save)
    }

    pub(crate) fn canvas_commit(&self, pid: &str, id: &str, save: CanvasSave) -> Result<CanvasVersion, DocumentError> {
        let _guard = self.guard();
        let mut project = self.load(pid)?;
        let history = history(&project, id)?;
        if history.head != save.base || history.head_revision != save.head_revision {
            return Err(DocumentError::Stale);
        }
        let dir = self.dir_of(pid)?;
        if !save.prepared.existing.is_empty() {
            let available = canvas_media(&project)?;
            for hash in &save.prepared.existing {
                if !available.contains_key(hash.as_str()) {
                    return Err(DocumentError::Missing(hash.clone()));
                }
            }
        }
        self.check_write_revision(pid)?;
        let retained = project_canvas_save(&dir, &mut project, id, &save)?;
        let head = project.canvas[id].head.clone();
        project.changed_at = now();
        self.publish_canvas(&dir, &save.prepared, || self.write_revised_with_head(pid, &mut project, Some(id)))?;
        self.reclaim_canvas_media(&dir, &retained);
        Ok(version(pid, id, &head, project.revision))
    }

    fn publish_canvas(&self, dir: &Path, prepared: &Prepared, write: impl FnOnce() -> Result<(), ProjectError>) -> Result<(), DocumentError> {
        let mut created = Vec::new();
        let result = prepared.publish(dir, &mut created).and_then(|()| write().map_err(DocumentError::from));
        if result.is_err() {
            self.trash_canvas_files(created);
        }
        result
    }

    fn trash_canvas_files(&self, files: Vec<PathBuf>) {
        for path in files {
            if let Err(error) = self.bin.discard(&path) {
                tracing::error!("[ERROR] trash canvas media {}: {error:?}", path.display());
            }
        }
    }

    fn reclaim_canvas_media(&self, dir: &Path, retained: &BTreeSet<String>) {
        let retained = retained.iter().map(String::as_str).collect();
        match documents::unreferenced_media(dir, &retained) {
            Ok(expired) => self.trash_canvas_files(expired),
            Err(error) => tracing::error!("[ERROR] reclaim canvas media {}: {error:?}", dir.display()),
        }
    }

    pub(crate) fn canvas_checkout(&self, pid: &str, id: &str, step: &str, prune_history: bool) -> Result<CanvasVersion, DocumentError> {
        checked_id(pid)?;
        checked_id(id)?;
        checked_id(step)?;
        let _guard = self.guard();
        let mut project = self.load(pid)?;
        let selected = history(&project, id)?.get(step)?;
        let dir = self.dir_of(pid)?;
        verify_step(&dir, selected.media())?;
        let history = project.canvas.get_mut(id).expect("the history was checked under the lock");
        history.head = step.to_owned();
        let retained = if prune_history {
            history.prune_to_head()?;
            Some(canvas_media(&project)?.into_keys().map(str::to_owned).collect())
        } else {
            None
        };
        project.changed_at = now();
        self.write_revised_with_head(pid, &mut project, Some(id))?;
        if let Some(retained) = retained {
            self.reclaim_canvas_media(&dir, &retained);
        }
        Ok(version(pid, id, step, project.revision))
    }

    pub(crate) fn canvas_png(&self, pid: &str, id: &str, hash: &str) -> Result<Vec<u8>, DocumentError> {
        checked_id(pid)?;
        checked_id(id)?;
        if !documents::valid_hash(hash) {
            return Err(DocumentError::Invalid("hash".into()));
        }
        let _guard = self.guard();
        let project = self.load(pid)?;
        if !history(&project, id)?.retained().any(|step| step.media().any(|candidate| candidate == hash)) {
            return Err(DocumentError::Missing(hash.into()));
        }
        documents::read_media(&self.dir_of(pid)?, hash)
    }

    pub(crate) fn canvas_ora(&self, pid: &str, id: &str, step: Option<&str>) -> Result<Vec<u8>, DocumentError> {
        checked_id(pid)?;
        checked_id(id)?;
        if let Some(step) = step {
            checked_id(step)?;
        }
        let ora = {
            let _guard = self.guard();
            let project = self.load(pid)?;
            let history = history(&project, id)?;
            let selected = history.get(step.unwrap_or(&history.head))?;
            selected.document.to_ora(&self.dir_of(pid)?)?
        };
        Ok(documents::write(&ora)?)
    }

    #[allow(dead_code)]
    pub(crate) fn work_uses(&self, work_id: &str) -> Result<Vec<WorkUse>, ProjectError> {
        let _guard = self.guard();
        let mut uses = BTreeSet::new();
        for entry in self.scan()? {
            let (pid, project) = match entry {
                Entry::Open(pid, project) => (pid, project),
                Entry::Broken(pid, why) => return Err(ProjectError::Broken { pid, why }),
            };
            validate_canvas(&project).map_err(|_| ProjectError::Io(format!("{pid}/project.json: canvas")))?;
            for board in &project.boards {
                if board.works.iter().any(|work| work == work_id) {
                    uses.insert(WorkUse::Board { pid: pid.clone(), board_id: board.id.clone() });
                }
            }
            for (document, step, work) in work_links(&project) {
                if work == work_id {
                    uses.insert(WorkUse::Canvas { pid: pid.clone(), document_id: document.into(), step_id: step.into() });
                }
            }
        }
        Ok(uses.into_iter().collect())
    }

    #[cfg(test)]
    pub(crate) fn canvas_work_uses(&self, work_id: &str) -> Result<Vec<CanvasWorkUse>, ProjectError> {
        Ok(self.work_uses(work_id)?.into_iter().filter_map(|usage| match usage {
            WorkUse::Canvas { pid, document_id, step_id } => Some(CanvasWorkUse { pid, document: document_id, step: step_id }),
            WorkUse::Board { .. } => None,
        }).collect())
    }
}

fn prepare_work(library: &Library, work_id: &str) -> Result<Prepared, DocumentError> {
    let image = library.image(work_id).map_err(ProjectError::Works)?;
    Prepared::from_work(work_id, work_id.to_owned(), &image)
}

fn entry_id(entry: &Entry) -> &str {
    match entry {
        Entry::Open(pid, _) | Entry::Broken(pid, _) => pid,
    }
}

fn current_base(history: &CanvasHistory, base: &str) -> Result<(), DocumentError> {
    if history.head != base {
        history.get(base)?;
        return Err(DocumentError::Stale);
    }
    Ok(())
}

fn verify_step<'a>(dir: &Path, media: impl Iterator<Item = &'a String>) -> Result<(), DocumentError> {
    for hash in media.collect::<BTreeSet<_>>() {
        documents::read_media(dir, hash)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::documents::Ora;
    use crate::projects::FolderBin;

    fn png(shade: u8) -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, 2, 1);
            encoder.set_color(png::ColorType::Rgba);
            encoder.write_header().unwrap().write_image_data(&[shade; 8]).unwrap();
        }
        bytes
    }

    fn ora(merged_png: Vec<u8>) -> Vec<u8> {
        documents::write(&Ora { width: 2, height: 1, resolution: None, stack: Vec::new(), merged_png }).unwrap()
    }

    #[tokio::test]
    async fn canvas_open_blank_and_library_source_contract() {
        use axum::body::{to_bytes, Body};
        use axum::http::{header, Request, StatusCode};
        use crate::library::tests::new_work;
        use serde_json::{json, Value};
        use tower::ServiceExt;

        let root = tempfile::tempdir().unwrap();
        let state = crate::AppState::new(root.path());
        let projects = state.projects.clone();
        let work = state.library.add(new_work("canvas source", 71)).unwrap();
        let original_png = state.library.export_raster(&work.id, art_media::Format::Png, true).unwrap();
        let project = projects.create(None).unwrap();
        let pid = &project.id;
        let router = crate::build_router(state);
        let api = &router;
        let post = |path: &'static str, body: Value| async move {
            let request = Request::post(path)
                .header(header::HOST, "127.0.0.1:8798")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let response = api.clone().oneshot(request).await.unwrap();
            let (parts, body) = response.into_parts();
            let bytes = to_bytes(body, 1 << 20).await.unwrap();
            (parts.status, serde_json::from_slice::<Value>(&bytes).unwrap())
        };
        let mcp_open = |arguments| post("/mcp", json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "document_open", "arguments": arguments},
        }));

        let blank = json!({"width": 5, "height": 3});
        let (status, reply) = mcp_open(json!({"pid": pid, "blank": blank})).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(reply["result"]["isError"], false, "{reply}");
        let opened = &reply["result"]["structuredContent"];
        assert_eq!(opened["pid"].as_str(), Some(pid.as_str()));
        assert_eq!(opened["revision"].as_u64(), Some(project.project.revision + 1));
        let id = opened["id"].as_str().unwrap();
        let head = opened["head"].as_str().unwrap();
        let view = projects.canvas_get(pid, id, Some(head)).unwrap();
        assert_eq!((view.document.width, view.document.height), (5, 3));
        assert!(view.document.stack.is_empty());
        assert!(view.document.work_ids.is_empty());
        assert_eq!(view.steps.len(), 1);
        assert_eq!(view.active, view.steps[0].id);
        assert_eq!(view.active, view.version.head);
        assert!(view.steps[0].parent.is_none() && view.points.is_empty());
        let MediaRef::Hash(hash) = &view.document.merged else { panic!("merged PNG was not stored") };
        let bytes = projects.canvas_png(pid, id, hash).unwrap();
        let image = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png).unwrap().into_rgba8();
        assert_eq!(image.dimensions(), (5, 3));
        assert!(image.as_raw().iter().all(|&channel| channel == 0));
        let stored = projects.load(pid).unwrap();
        assert_eq!(stored.canvas[id].source_work, None);

        for (mut body, expected, code) in [
            (json!({"blank": {"width": 0, "height": 3}}), StatusCode::BAD_REQUEST, "document_invalid"),
            (json!({"blank": {"width": 5, "height": 0}}), StatusCode::BAD_REQUEST, "document_invalid"),
            (json!({"blank": {"width": 32769, "height": 1}}), StatusCode::BAD_REQUEST, "document_invalid"),
            (json!({"blank": {"width": 8192, "height": 4097}}), StatusCode::PAYLOAD_TOO_LARGE, "document_limit"),
            (json!({"blank": blank, "work_id": "other"}), StatusCode::BAD_REQUEST, "document_invalid"),
            (json!({"blank": blank, "ora_base64": "not base64"}), StatusCode::BAD_REQUEST, "document_invalid"),
            (json!({"blank": blank, "work_id": null}), StatusCode::BAD_REQUEST, "document_invalid"),
            (json!({"blank": blank, "ora_base64": null}), StatusCode::BAD_REQUEST, "document_invalid"),
            (json!({"blank": null, "work_id": work.id}), StatusCode::BAD_REQUEST, "document_invalid"),
            (json!({"blank": blank, "new_project": true}), StatusCode::BAD_REQUEST, "document_invalid"),
            (json!({"work_id": "other", "ora_base64": "not base64"}), StatusCode::BAD_REQUEST, "document_invalid"),
        ] {
            body["pid"] = json!(pid);
            let (status, reply) = post("/documents", body.clone()).await;
            assert_eq!(status, expected, "{reply}");
            assert_eq!(reply["error"], code);
            let unchanged = projects.load(pid).unwrap();
            assert_eq!(unchanged.revision, stored.revision);
            assert_eq!(unchanged.canvas, stored.canvas);

            let (status, reply) = mcp_open(body).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(reply["result"]["isError"], true, "{reply}");
            let unchanged = projects.load(pid).unwrap();
            assert_eq!(unchanged.revision, stored.revision);
            assert_eq!(unchanged.canvas, stored.canvas);
        }

        let listing = || projects.list(&Default::default(), 0, &Default::default()).unwrap();
        let before = listing();
        let invalid = json!({"blank": blank, "new_project": true});
        let (status, reply) = post("/documents", invalid.clone()).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{reply}");
        assert_eq!(reply["error"], "document_invalid");
        assert_eq!(listing(), before);
        let (status, reply) = mcp_open(invalid).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(reply["result"]["isError"], true, "{reply}");
        assert_eq!(listing(), before);

        let (status, reply) = mcp_open(json!({"blank": blank, "new_project": false})).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(reply["result"]["isError"], false, "{reply}");
        let standalone = &reply["result"]["structuredContent"];
        let standalone_pid = standalone["pid"].as_str().unwrap();
        assert_ne!(standalone_pid, pid.as_str());
        assert_eq!(standalone["revision"], 1);
        let standalone_project = projects.load(standalone_pid).unwrap();
        assert_eq!(standalone_project.canvas.len(), 1);
        let standalone_id = standalone["id"].as_str().unwrap();
        assert_eq!(standalone_project.canvas[standalone_id].head, standalone["head"].as_str().unwrap());
        assert!(canvas_work_ids(&standalone_project).is_empty());

        let forced = json!({"work_id": work.id, "new_project": true});
        let (status, first) = post("/documents", forced.clone()).await;
        assert_eq!(status, StatusCode::OK, "{first}");
        let (status, reply) = mcp_open(forced).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(reply["result"]["isError"], false, "{reply}");
        let second = &reply["result"]["structuredContent"];
        assert_ne!(first["pid"], second["pid"]);
        for opened in [&first, second] {
            let pid = opened["pid"].as_str().unwrap();
            let id = opened["id"].as_str().unwrap();
            let canvas = documents::read(&projects.canvas_ora(pid, id, None).unwrap()).unwrap();
            let [documents::OraNode::Layer(layer)] = canvas.stack.as_slice() else {
                panic!("expected one source layer");
            };
            assert_eq!(layer.png, original_png);
        }

        let ordinary = json!({"work_id": work.id});
        let (status, linked) = post("/documents", ordinary.clone()).await;
        assert_eq!(status, StatusCode::OK, "{linked}");
        assert_ne!(linked["pid"], first["pid"]);
        assert_ne!(linked["pid"], second["pid"]);
        let (status, reply) = mcp_open(ordinary).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(reply["result"]["isError"], false, "{reply}");
        assert_eq!(reply["result"]["structuredContent"], linked);
    }

    #[test]
    fn canvas_temp_inventory_lists_only_unreferenced_regular_media() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("bin");
        let projects = Projects::with_bin(root.path(), Box::new(FolderBin(bin.clone())));
        let library = Library::new(root.path().join("library"));
        let initial = png(20);
        let replacement = png(40);
        let opened = projects.canvas_open_ora(None, &ora(initial.clone())).unwrap();
        let mut descriptor = projects.canvas_get(&opened.pid, &opened.id, None).unwrap().document;
        descriptor.merged = MediaRef::InputId(library.add_input(&replacement).unwrap().id);
        let save = projects.canvas_prepare(&library, &opened.pid, &opened.id, opened.head, SaveReason::Clear, descriptor).unwrap();
        projects.canvas_commit(&opened.pid, &opened.id, save).unwrap();

        let mut project = projects.load(&opened.pid).unwrap();
        let history = project.canvas.get_mut(&opened.id).unwrap();
        history.steps.remove(0);
        history.steps[0].info.parent = None;
        history.points[0].info.parent = None;
        projects.write_revised(&opened.pid, &mut project).unwrap();

        let dir = projects.dir_of(&opened.pid).unwrap();
        let media = dir.join("canvas/media");
        let orphan = png(60);
        let orphan_hash = documents::digest(&orphan);
        let orphan_path = media.join(format!("{orphan_hash}.png"));
        let recovery_path = media.join(format!("{}.png", documents::digest(&initial)));
        let replacement_path = media.join(format!("{}.png", documents::digest(&replacement)));
        std::fs::write(&orphan_path, &orphan).unwrap();
        std::fs::create_dir(media.join(format!("{}.png", "0".repeat(64)))).unwrap();
        std::fs::write(media.join(format!("{}.png.part", "1".repeat(64))), &orphan).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&replacement_path, media.join(format!("{}.png", "2".repeat(64)))).unwrap();

        assert_eq!(projects.canvas_temp_inventory(&opened.pid).unwrap(), vec![CanvasTempItem::UnreferencedCanvasMedia(orphan_hash)]);
        assert_eq!(std::fs::read(orphan_path).unwrap(), orphan);
        assert_eq!(std::fs::read(recovery_path).unwrap(), initial);
        assert_eq!(std::fs::read(&replacement_path).unwrap(), replacement);
        assert!(!bin.exists());
        assert!(matches!(projects.canvas_temp_inventory("../outside"), Err(DocumentError::Invalid(_))));

        let alias_hash = "3".repeat(64);
        let alias = media.join(format!("{alias_hash}.png"));
        std::fs::hard_link(&replacement_path, &alias).unwrap();
        assert!(matches!(projects.canvas_temp_inventory(&opened.pid), Err(DocumentError::Storage(hash)) if hash == alias_hash));
        std::fs::remove_file(alias).unwrap();

        let moved_replacement = media.join("moved-replacement");
        std::fs::rename(&replacement_path, &moved_replacement).unwrap();
        assert!(matches!(projects.canvas_temp_inventory(&opened.pid), Err(DocumentError::Storage(_))));
        std::fs::write(&replacement_path, &orphan).unwrap();
        assert!(matches!(projects.canvas_temp_inventory(&opened.pid), Err(DocumentError::Storage(_))));
        std::fs::remove_file(replacement_path).unwrap();
        std::fs::rename(&media, dir.join("moved-media")).unwrap();
        std::fs::write(&media, b"not a directory").unwrap();
        assert!(matches!(projects.canvas_temp_inventory(&opened.pid), Err(DocumentError::Storage(_))));
    }

    #[test]
    fn media_is_trashed_only_after_the_last_document_and_recovery_reference_expires() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("bin");
        let projects = Projects::with_bin(root.path(), Box::new(FolderBin(bin.clone())));
        let library = Library::new(root.path().join("library"));
        let initial = png(20);
        let archive = ora(initial.clone());
        let one = projects.canvas_open_ora(None, &archive).unwrap();
        let mut two = projects.canvas_open_ora(Some(&one.pid), &archive).unwrap();
        let initial_hash = documents::digest(&initial);
        let preview = projects.canvas_get(&one.pid, &one.id, None).unwrap().steps[0].preview.clone();
        let next = png(40);
        let input = library.add_input(&next).unwrap();
        let mut descriptor = projects.canvas_get(&one.pid, &one.id, None).unwrap().document;
        descriptor.merged = MediaRef::InputId(input.id);
        let save = |doc: CanvasVersion, reason| {
            let prepared = projects.canvas_prepare(&library, &doc.pid, &doc.id, doc.head, reason, descriptor.clone()).unwrap();
            projects.canvas_commit(&doc.pid, &doc.id, prepared).unwrap()
        };
        let mut first = save(one, SaveReason::Clear);
        for _ in 0..63 {
            first = save(first, SaveReason::Edit);
            two = save(two, SaveReason::Edit);
        }
        assert_eq!(projects.canvas_png(&first.pid, &first.id, &initial_hash).unwrap(), initial);
        for _ in 0..5 {
            first = save(first, SaveReason::Clear);
        }
        assert!(matches!(projects.canvas_png(&first.pid, &first.id, &initial_hash), Err(DocumentError::Missing(_))));
        assert_eq!(projects.canvas_png(&two.pid, &two.id, &initial_hash).unwrap(), initial);
        assert!(!bin.join(format!("{initial_hash}.png")).exists());
        two = save(two, SaveReason::Edit);
        for hash in [&initial_hash, &preview] {
            assert!(bin.join(format!("{hash}.png")).is_file());
            assert!(!root.path().join("projects").join(&first.pid).join("canvas/media").join(format!("{hash}.png")).exists());
        }
        assert_eq!(projects.canvas_png(&two.pid, &two.id, &documents::digest(&next)).unwrap(), next);
    }

    #[test]
    fn projected_retained_bytes_use_the_same_limit_as_exchange() {
        let root = tempfile::tempdir().unwrap();
        let projects = Projects::new(root.path());
        let opened = projects.canvas_open_ora(None, &ora(png(20))).unwrap();
        let mut project = projects.load(&opened.pid).unwrap();
        let history = project.canvas.get_mut(&opened.id).unwrap();
        let step = history.steps[0].clone();
        let mut sizes = BTreeMap::from([
            (step.info.preview.clone(), 1),
            (step.document.merged.clone(), 1),
        ]);
        for index in 0..64 {
            let mut item = step.clone();
            item.info.id = format!("{index}test");
            item.document.merged = format!("{index:064x}");
            history.steps.push(item);
        }
        history.steps.remove(0);
        history.head = history.steps.last().unwrap().info.id.clone();
        for step in &history.steps {
            sizes.insert(step.document.merged.clone(), CANVAS_BYTES_MAX / 64);
        }
        assert!(matches!(check_canvas_budget(root.path(), &project, &sizes), Err(DocumentError::Limit(_))));
        *sizes.get_mut(&format!("{:064x}", 63)).unwrap() -= 1;
        assert!(check_canvas_budget(root.path(), &project, &sizes).is_ok());
    }

    #[test]
    fn preparation_rejects_the_projected_limit_and_explicit_pruning_frees_space() {
        let root = tempfile::tempdir().unwrap();
        let projects = Projects::with_bin(root.path(), Box::new(FolderBin(root.path().join("bin"))));
        let library = Library::new(root.path().join("library"));
        let opened = projects.canvas_open_ora(None, &ora(png(20))).unwrap();
        let dir = projects.dir_of(&opened.pid).unwrap();
        let mut project = projects.load(&opened.pid).unwrap();
        let mut document = projects.canvas_get(&opened.pid, &opened.id, None).unwrap().document;
        let layer = serde_json::json!({
            "kind":"layer", "name":"x".repeat(4096), "x":0, "y":0, "opacity":1, "visible":true,
            "op":"svg:src-over", "png":document.merged,
        });
        document.stack = serde_json::from_value(serde_json::json!(vec![layer; 512])).unwrap();
        let snapshot = Prepared::from_request(document.clone(), |reference| {
            let MediaRef::Hash(hash) = reference else { unreachable!() };
            documents::read_media(&dir, hash)
        }).unwrap();
        let history = project.canvas.get_mut(&opened.id).unwrap();
        for _ in 0..7 {
            history.append(&snapshot, SaveReason::Edit, now()).unwrap();
        }
        let over_limit = history.head.clone();
        check_canvas_index(&project).unwrap();
        projects.write_revised(&opened.pid, &mut project).unwrap();
        assert!(matches!(
            projects.canvas_prepare(&library, &opened.pid, &opened.id, over_limit.clone(), SaveReason::Edit, document.clone()),
            Err(DocumentError::Limit(detail)) if detail == "project canvas index"
        ));
        let unchanged = projects.canvas_get(&opened.pid, &opened.id, None).unwrap();
        assert_eq!(unchanged.version.head, over_limit);
        let trimmed = projects.canvas_checkout(&opened.pid, &opened.id, &opened.head, true).unwrap();
        let after = projects.canvas_get(&opened.pid, &opened.id, None).unwrap();
        assert_eq!(after.steps.len(), 1);
        assert_eq!(after.steps[0].id, opened.head);
        assert!(after.steps[0].parent.is_none() && after.points.is_empty());
        let save = projects.canvas_prepare(&library, &opened.pid, &opened.id, trimmed.head, SaveReason::Edit, document).unwrap();
        projects.canvas_commit(&opened.pid, &opened.id, save).unwrap();
    }

    #[test]
    fn failed_media_and_index_publication_roll_back_only_new_files() {
        use crate::documents::{CompositeOp, OraLayer, OraNode};
        for fail_index in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let bin = root.path().join("bin");
            let projects = Projects::with_bin(root.path(), Box::new(FolderBin(bin.clone())));
            let existing = png(20);
            let opened = projects.canvas_open_ora(None, &ora(existing.clone())).unwrap();
            let dir = projects.dir_of(&opened.pid).unwrap();
            let layer = |png| OraNode::Layer(OraLayer {
                name: "fixture".into(), x: 0, y: 0, opacity: 1.0, visible: true, op: CompositeOp::SrcOver, png,
            });
            let prepared = Prepared::from_ora_document(Ora {
                width: 2, height: 1, resolution: None,
                stack: vec![layer(existing.clone()), layer(png(40))], merged_png: png(60),
            }, BTreeSet::new()).unwrap();
            let media = dir.join("canvas/media");
            let mut fresh: Vec<_> = prepared.media_sizes().into_keys().map(|hash| format!("{hash}.png"))
                .filter(|name| !media.join(name).exists()).collect();
            assert!(fresh.len() >= 2);
            if !fail_index {
                std::fs::create_dir(media.join(fresh.pop().unwrap())).unwrap();
            }
            assert!(projects.publish_canvas(&dir, &prepared, || {
                assert!(fail_index, "a missing asset must prevent publishing the index");
                Err(ProjectError::Io("injected index failure".into()))
            }).is_err());
            for name in fresh {
                assert!(!media.join(&name).exists());
                assert!(bin.join(&name).is_file());
            }
            assert_eq!(projects.canvas_png(&opened.pid, &opened.id, &documents::digest(&existing)).unwrap(), existing);
        }
    }
}
