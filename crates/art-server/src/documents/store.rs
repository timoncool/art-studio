use std::collections::{BTreeMap, BTreeSet};
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::ora::{self, CompositeOp, Ora, OraError, OraLayer, OraNode, OraStack};
use crate::projects::ProjectError;

pub(crate) const MAX_PNG_BYTES: u64 = ora::MAX_DOCUMENT_MEDIA;
const MAX_METADATA_BYTES: usize = 64 << 10;
const MAX_METADATA_DEPTH: usize = 64;
const MAX_STEPS: usize = 64;
const MAX_POINTS: usize = 5;

#[derive(Debug)]
pub(crate) enum DocumentError {
    Project(ProjectError),
    Ora(OraError),
    Invalid(String),
    Missing(String),
    Storage(String),
    Limit(String),
    Stale,
    Superseded,
}

impl From<ProjectError> for DocumentError {
    fn from(error: ProjectError) -> Self {
        Self::Project(error)
    }
}

impl From<OraError> for DocumentError {
    fn from(error: OraError) -> Self {
        Self::Ora(error)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CanvasDescriptor<Media = String> {
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) resolution: Option<(u32, u32)>,
    pub(crate) merged: Media,
    pub(crate) stack: Vec<CanvasNode<Media>>,
    #[serde(default)]
    pub(crate) work_ids: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) edit_metadata: Option<Map<String, Value>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum CanvasNode<Media = String> {
    Layer { name: String, x: i32, y: i32, opacity: f32, visible: bool, op: String, png: Media },
    Stack { name: String, opacity: f32, visible: bool, op: String, isolated: bool, children: Vec<Self> },
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum MediaRef {
    InputId(String),
    Hash(String),
}

impl<Media> CanvasNode<Media> {
    fn map<T, E>(self, media: &mut impl FnMut(Media) -> Result<T, E>) -> Result<CanvasNode<T>, E> {
        Ok(match self {
            Self::Layer { name, x, y, opacity, visible, op, png } =>
                CanvasNode::Layer { name, x, y, opacity, visible, op, png: media(png)? },
            Self::Stack { name, opacity, visible, op, isolated, children } =>
                CanvasNode::Stack { name, opacity, visible, op, isolated, children: children.into_iter().map(|child| child.map(media)).collect::<Result<_, _>>()? },
        })
    }
}

impl<Media> CanvasDescriptor<Media> {
    pub(crate) fn map<T, E>(self, mut media: impl FnMut(Media) -> Result<T, E>) -> Result<CanvasDescriptor<T>, E> {
        Ok(CanvasDescriptor {
            width: self.width, height: self.height, resolution: self.resolution,
            merged: media(self.merged)?,
            stack: self.stack.into_iter().map(|node| node.map(&mut media)).collect::<Result<_, _>>()?,
            work_ids: self.work_ids, edit_metadata: self.edit_metadata,
        })
    }

    pub(crate) fn validate(&self) -> Result<(), DocumentError> {
        check_dimensions(self.width, self.height)?;
        if self.work_ids.len() > ora::MAX_NODES {
            return Err(DocumentError::Limit("work_ids".into()));
        }
        if self.work_ids.iter().any(|id| !crate::platform::workspace::is_pid(id)) {
            return Err(DocumentError::Invalid("work_ids".into()));
        }
        if let Some(metadata) = &self.edit_metadata {
            if !metadata.values().all(|value| metadata_fits(value, MAX_METADATA_DEPTH - 1)) {
                return Err(DocumentError::Limit("edit_metadata depth".into()));
            }
            let size = serde_json::to_vec(metadata).map_err(|_| DocumentError::Invalid("edit_metadata".into()))?.len();
            if size > MAX_METADATA_BYTES {
                return Err(DocumentError::Limit("edit_metadata".into()));
            }
        }
        validate_nodes(&self.stack, 0, &mut 0, &mut 512)
    }

    pub(crate) fn media(&self) -> impl Iterator<Item = &Media> {
        let mut media = vec![&self.merged];
        let mut nodes: Vec<_> = self.stack.iter().collect();
        while let Some(node) = nodes.pop() {
            match node {
                CanvasNode::Layer { png, .. } => media.push(png),
                CanvasNode::Stack { children, .. } => nodes.extend(children),
            }
        }
        media.into_iter()
    }

    pub(crate) fn reject_credentials(&self) -> Result<(), DocumentError> {
        if let Some(metadata) = &self.edit_metadata {
            let mut filtered = metadata.clone();
            filter_metadata(&mut filtered);
            if &filtered != metadata {
                return Err(DocumentError::Invalid("edit_metadata credentials".into()));
            }
        }
        Ok(())
    }

    pub(crate) fn redact_credentials(&mut self) {
        if let Some(metadata) = &mut self.edit_metadata {
            filter_metadata(metadata);
        }
    }
}

fn filter_metadata(object: &mut Map<String, Value>) {
    object.remove("api_key");
    object.remove("proxy_password");
    if let Some(key) = object.remove("or_key") {
        let present = key.as_str().is_some_and(|value| !value.trim().is_empty());
        object.insert("or_key_set".into(), Value::Bool(present));
    }
    if let Some(Value::String(url)) = object.get_mut("proxy_url") {
        *url = crate::engines::selection::split_proxy_password(url).0;
    }
    for value in object.values_mut() {
        filter_metadata_value(value);
    }
}

fn filter_metadata_value(value: &mut Value) {
    match value {
        Value::Object(object) => filter_metadata(object),
        Value::Array(items) => items.iter_mut().for_each(filter_metadata_value),
        _ => {}
    }
}

fn metadata_fits(value: &Value, remaining: usize) -> bool {
    match value {
        Value::Object(object) => remaining > 0 && object.values().all(|child| metadata_fits(child, remaining - 1)),
        Value::Array(array) => remaining > 0 && array.iter().all(|child| metadata_fits(child, remaining - 1)),
        _ => true,
    }
}

fn validate_nodes<Media>(nodes: &[CanvasNode<Media>], depth: usize, count: &mut usize, markup: &mut u64) -> Result<(), DocumentError> {
    *count += nodes.len();
    if depth > ora::MAX_STACK_DEPTH || *count > ora::MAX_NODES {
        return Err(DocumentError::Limit("stack".into()));
    }
    for node in nodes {
        let (name, opacity, op) = match node {
            CanvasNode::Layer { name, opacity, op, .. } | CanvasNode::Stack { name, opacity, op, .. } => (name, opacity, op),
        };
        if !(0.0..=1.0).contains(opacity) || !ora::valid_xml_text(name) || !ora::valid_xml_text(op) {
            return Err(DocumentError::Invalid("stack: name / opacity / op".into()));
        }
        if name.len() > 4096 || op.len() > 256 {
            return Err(DocumentError::Limit("stack: name / op".into()));
        }
        *markup += 192 + [name, op].into_iter().map(|text| {
            text.bytes().map(|byte| match byte {
                b'"' | b'\'' => 6,
                b'&' | b'\n' | b'\r' => 5,
                b'<' | b'>' | b'\t' => 4,
                _ => 1,
            }).sum::<u64>()
        }).sum::<u64>();
        if *markup > ora::MAX_STACK_BYTES {
            return Err(DocumentError::Limit("stack".into()));
        }
        if let CanvasNode::Stack { children, .. } = node {
            validate_nodes(children, depth + 1, count, markup)?;
        }
    }
    Ok(())
}

fn check_dimensions(width: u32, height: u32) -> Result<(), DocumentError> {
    if width == 0 || height == 0 || width.max(height) > 32768 {
        return Err(DocumentError::Invalid(format!("{width} × {height}")));
    }
    if u64::from(width) * u64::from(height) * 4 > ora::MAX_IMAGE_BYTES {
        return Err(DocumentError::Limit(format!("{width} × {height}")));
    }
    Ok(())
}

pub(crate) fn valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(crate) fn digest(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

pub(crate) fn png_dimensions(bytes: &[u8]) -> Result<(u32, u32), DocumentError> {
    if bytes.len() as u64 > MAX_PNG_BYTES {
        return Err(DocumentError::Limit("PNG".into()));
    }
    let broken = |_| DocumentError::Invalid("PNG".into());
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    let info = decoder.read_header_info().map_err(broken)?;
    let dimensions = (info.width, info.height);
    check_dimensions(dimensions.0, dimensions.1)?;
    let mut reader = decoder.read_info().map_err(broken)?;
    if reader.info().animation_control.is_some() {
        return Err(DocumentError::Invalid("APNG".into()));
    }
    let size = reader.output_buffer_size().filter(|size| *size as u64 <= ora::MAX_IMAGE_BYTES)
        .ok_or_else(|| DocumentError::Limit("PNG".into()))?;
    reader.next_frame(&mut vec![0; size]).map_err(broken)?;
    reader.finish().map_err(broken)?;
    Ok(dimensions)
}

pub(crate) fn read_png_file(path: &Path) -> Result<Vec<u8>, DocumentError> {
    let storage = || DocumentError::Storage(path.display().to_string());
    let file = std::fs::File::open(path).map_err(|_| storage())?;
    if file.metadata().map_err(|_| storage())?.len() > MAX_PNG_BYTES {
        return Err(DocumentError::Limit(path.display().to_string()));
    }
    let mut bytes = Vec::new();
    file.take(MAX_PNG_BYTES + 1).read_to_end(&mut bytes).map_err(|_| storage())?;
    if bytes.len() as u64 > MAX_PNG_BYTES {
        return Err(DocumentError::Limit(path.display().to_string()));
    }
    Ok(bytes)
}

fn media_path(project: &Path, hash: &str) -> PathBuf {
    project.join("canvas").join("media").join(format!("{hash}.png"))
}

fn owned_directory(path: &Path, create: bool) -> Result<(), DocumentError> {
    let failed = || DocumentError::Storage(path.display().to_string());
    match path.symlink_metadata() {
        Ok(metadata) if metadata.is_dir() => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                const REPARSE_POINT: u32 = 0x400;
                if metadata.file_attributes() & REPARSE_POINT != 0 {
                    return Err(failed());
                }
            }
            Ok(())
        }
        Err(error) if create && error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir(path).map_err(|_| failed())
        }
        _ => Err(failed()),
    }
}

fn check_media_dir(project: &Path, create: bool) -> Result<(), DocumentError> {
    let canvas = project.join("canvas");
    owned_directory(project, false)?;
    owned_directory(&canvas, create)?;
    owned_directory(&canvas.join("media"), create)
}

pub(crate) fn read_media(project: &Path, hash: &str) -> Result<Vec<u8>, DocumentError> {
    if !valid_hash(hash) {
        return Err(DocumentError::Storage(hash.into()));
    }
    check_media_dir(project, false)?;
    let path = media_path(project, hash);
    if !path.symlink_metadata().is_ok_and(|metadata| metadata.is_file()) {
        return Err(DocumentError::Storage(hash.into()));
    }
    let bytes = read_png_file(&path)?;
    if digest(&bytes) != hash {
        return Err(DocumentError::Storage(hash.into()));
    }
    Ok(bytes)
}

pub(crate) fn store_media(project: &Path, hash: &str, bytes: &[u8]) -> Result<(), DocumentError> {
    write_media(project, hash, bytes).map(|_| ())
}

fn write_media(project: &Path, hash: &str, bytes: &[u8]) -> Result<Option<PathBuf>, DocumentError> {
    if !valid_hash(hash) || digest(bytes) != hash {
        return Err(DocumentError::Storage(hash.into()));
    }
    check_media_dir(project, true)?;
    let path = media_path(project, hash);
    match path.symlink_metadata() {
        Ok(_) => return read_media(project, hash).map(|_| None),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(DocumentError::Storage(hash.into())),
    }
    crate::platform::fs::write_atomic(&path, bytes).map_err(|_| DocumentError::Storage(hash.into()))?;
    Ok(Some(path))
}

pub(crate) fn unreferenced_media(project: &Path, retained: &BTreeSet<&str>) -> Result<Vec<PathBuf>, DocumentError> {
    check_media_dir(project, false)?;
    let dir = project.join("canvas").join("media");
    let failed = |_| DocumentError::Storage(dir.display().to_string());
    let mut expired = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(failed)? {
        let entry = entry.map_err(failed)?;
        let name = entry.file_name();
        let Some(hash) = name.to_str().and_then(|name| name.strip_suffix(".png")) else { continue };
        if valid_hash(hash) && !retained.contains(hash) && entry.file_type().map_err(failed)?.is_file() {
            expired.push(entry.path());
        }
    }
    Ok(expired)
}

pub(crate) struct Prepared {
    pub(crate) descriptor: CanvasDescriptor,
    pub(crate) preview: String,
    pub(crate) existing: BTreeSet<String>,
    bytes: BTreeMap<String, Vec<u8>>,
}

impl Prepared {
    pub(crate) fn from_work(id: &str, name: String, path: &Path) -> Result<Self, DocumentError> {
        let mut head=[0u8;8];
        let mut file=std::fs::File::open(path).map_err(|_|DocumentError::Storage(id.into()))?;
        if file.metadata().map_err(|_|DocumentError::Storage(id.into()))?.len()>MAX_PNG_BYTES{return Err(DocumentError::Limit(id.into()))}
        file.read_exact(&mut head).map_err(|_|DocumentError::Storage(id.into()))?;
        let png = if !head.starts_with(b"\x89PNG") && matches!(path.extension().and_then(|s|s.to_str()),Some("webp"|"jph"|"jxl")) {
            crate::library::Library::png_for_display(path,id).map_err(|_|DocumentError::Storage(id.into()))?
        } else { read_png_file(path)? };
        let (width, height) = png_dimensions(&png).map_err(|error| match error {
            DocumentError::Limit(_) => error,
            _ => DocumentError::Storage(id.into()),
        })?;
        Self::from_ora_document(Ora {
            width, height, resolution: None, merged_png: png.clone(),
            stack: vec![OraNode::Layer(OraLayer { name, x: 0, y: 0, opacity: 1.0, visible: true, op: CompositeOp::SrcOver, png })],
        }, BTreeSet::from([id.to_owned()]))
    }

    pub(crate) fn from_ora_document(ora: Ora, work_ids: BTreeSet<String>) -> Result<Self, DocumentError> {
        let document = CanvasDescriptor {
            width: ora.width, height: ora.height, resolution: ora.resolution, merged: ora.merged_png,
            stack: ora.stack.into_iter().map(from_ora_node).collect(), work_ids, edit_metadata: None,
        };
        let mut prepared = MediaBuilder::new(document.width, document.height);
        document.validate()?;
        let descriptor = document.map(|bytes| prepared.add(bytes, false))?;
        prepared.finish(descriptor)
    }

    pub(crate) fn from_request(
        document: CanvasDescriptor<MediaRef>,
        mut load: impl FnMut(&MediaRef) -> Result<Vec<u8>, DocumentError>,
    ) -> Result<Self, DocumentError> {
        document.validate()?;
        document.reject_credentials()?;
        let mut prepared = MediaBuilder::new(document.width, document.height);
        let mut seen = BTreeMap::new();
        let descriptor = document.map(|reference| {
            if let Some((hash, size)) = seen.get(&reference) {
                prepared.charge(*size)?;
                return Ok(String::clone(hash));
            }
            let bytes = load(&reference)?;
            let size = bytes.len() as u64;
            let hash = prepared.add(bytes, matches!(reference, MediaRef::Hash(_)))?;
            seen.insert(reference, (hash.clone(), size));
            Ok::<_, DocumentError>(hash)
        })?;
        prepared.finish(descriptor)
    }

    pub(crate) fn publish(&self, project: &Path, created: &mut Vec<PathBuf>) -> Result<(), DocumentError> {
        for hash in &self.existing {
            read_media(project, hash)?;
        }
        for (hash, bytes) in &self.bytes {
            if let Some(path) = write_media(project, hash, bytes)? {
                created.push(path);
            }
        }
        Ok(())
    }

    pub(crate) fn pending_bytes(&self) -> usize {
        self.bytes.values().map(Vec::len).sum()
    }

    pub(crate) fn media_sizes(&self) -> BTreeMap<String, u64> {
        self.bytes.iter().map(|(hash, bytes)| (hash.clone(), bytes.len() as u64)).collect()
    }
}

struct MediaBuilder {
    dimensions: (u32, u32),
    preview: Option<String>,
    remaining: u64,
    existing: BTreeSet<String>,
    bytes: BTreeMap<String, Vec<u8>>,
}

impl MediaBuilder {
    fn new(width: u32, height: u32) -> Self {
        Self { dimensions: (width, height), preview: None, remaining: ora::MAX_DOCUMENT_MEDIA, existing: BTreeSet::new(), bytes: BTreeMap::new() }
    }

    fn charge(&mut self, size: u64) -> Result<(), DocumentError> {
        charge_media(&mut self.remaining, size)
    }

    fn add(&mut self, bytes: Vec<u8>, existing: bool) -> Result<String, DocumentError> {
        self.charge(bytes.len() as u64)?;
        let hash = digest(&bytes);
        if self.bytes.contains_key(&hash) || self.existing.contains(&hash) {
            if existing {
                self.existing.insert(hash.clone());
            }
            return Ok(hash);
        }
        let dimensions = png_dimensions(&bytes)?;
        if self.preview.is_none() {
            if dimensions != self.dimensions {
                return Err(DocumentError::Invalid("merged: w / h".into()));
            }
            let thumbnail = ora::thumbnail(&bytes).map_err(|error| match error {
                OraError::TooLarge(_) => DocumentError::Limit("merged".into()),
                _ => DocumentError::Invalid("merged: PNG".into()),
            })?;
            let preview = digest(&thumbnail);
            self.bytes.insert(preview.clone(), thumbnail);
            self.preview = Some(preview);
        }
        if existing {
            self.existing.insert(hash.clone());
        } else {
            self.bytes.insert(hash.clone(), bytes);
        }
        Ok(hash)
    }

    fn finish(self, descriptor: CanvasDescriptor) -> Result<Prepared, DocumentError> {
        Ok(Prepared { descriptor, preview: self.preview.ok_or_else(|| DocumentError::Invalid("merged".into()))?, existing: self.existing, bytes: self.bytes })
    }
}

fn from_ora_node(node: OraNode) -> CanvasNode<Vec<u8>> {
    match node {
        OraNode::Layer(OraLayer { name, x, y, opacity, visible, op, png }) =>
            CanvasNode::Layer { name, x, y, opacity, visible, op: op.as_xml().into(), png },
        OraNode::Stack(OraStack { name, opacity, visible, op, isolated, children }) =>
            CanvasNode::Stack { name, opacity, visible, op: op.as_xml().into(), isolated, children: children.into_iter().map(from_ora_node).collect() },
    }
}

fn to_ora_node(node: CanvasNode<Vec<u8>>) -> OraNode {
    match node {
        CanvasNode::Layer { name, x, y, opacity, visible, op, png } =>
            OraNode::Layer(OraLayer { name, x, y, opacity, visible, op: CompositeOp::from_xml(op), png }),
        CanvasNode::Stack { name, opacity, visible, op, isolated, children } =>
            OraNode::Stack(OraStack { name, opacity, visible, op: CompositeOp::from_xml(op), isolated, children: children.into_iter().map(to_ora_node).collect() }),
    }
}

fn charge_media(remaining: &mut u64, size: u64) -> Result<(), DocumentError> {
    *remaining = remaining.checked_sub(size).ok_or_else(|| DocumentError::Limit("PNG".into()))?;
    Ok(())
}

impl CanvasDescriptor {
    pub(crate) fn check_media_budget(&self, mut size: impl FnMut(&str) -> Result<u64, DocumentError>) -> Result<(), DocumentError> {
        let mut remaining = ora::MAX_DOCUMENT_MEDIA;
        for hash in self.media() {
            charge_media(&mut remaining, size(hash)?)?;
        }
        Ok(())
    }

    pub(crate) fn to_ora(&self, project: &Path) -> Result<Ora, DocumentError> {
        let mut remaining = ora::MAX_DOCUMENT_MEDIA;
        let document = self.clone().map(|hash| {
            let bytes = read_media(project, &hash)?;
            charge_media(&mut remaining, bytes.len() as u64)?;
            Ok::<_, DocumentError>(bytes)
        })?;
        Ok(Ora {
            width: document.width, height: document.height, resolution: document.resolution,
            stack: document.stack.into_iter().map(to_ora_node).collect(), merged_png: document.merged,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SaveReason {
    Edit,
    Clear,
    Discard,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct StepInfo {
    pub(crate) id: String,
    pub(crate) parent: Option<String>,
    pub(crate) reason: SaveReason,
    pub(crate) at: u64,
    pub(crate) preview: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) name: Option<SaveReason>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct CanvasStep {
    #[serde(flatten)]
    pub(crate) info: StepInfo,
    pub(crate) document: CanvasDescriptor,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct CanvasHistory {
    pub(crate) source_work: Option<String>,
    pub(crate) head: String,
    #[serde(default)]
    pub(crate) head_revision: u64,
    pub(crate) steps: Vec<CanvasStep>,
    pub(crate) points: Vec<CanvasStep>,
}

impl CanvasHistory {
    pub(crate) fn new(source_work: Option<String>, prepared: &Prepared, at: u64) -> Self {
        let initial = CanvasStep::new(None, SaveReason::Edit, at, prepared);
        Self { source_work, head: initial.info.id.clone(), head_revision: 0, steps: vec![initial], points: Vec::new() }
    }

    pub(crate) fn get(&self, id: &str) -> Result<&CanvasStep, DocumentError> {
        self.retained().find(|step| step.info.id == id).ok_or_else(|| DocumentError::Missing(id.into()))
    }

    pub(crate) fn retained(&self) -> impl Iterator<Item = &CanvasStep> {
        self.steps.iter().chain(&self.points)
    }

    pub(crate) fn retained_mut(&mut self) -> impl Iterator<Item = &mut CanvasStep> {
        self.steps.iter_mut().chain(&mut self.points)
    }

    pub(crate) fn prune_to_head(&mut self) -> Result<(), DocumentError> {
        let mut head = self.get(&self.head)?.clone();
        head.info.parent = None;
        head.info.name = None;
        self.steps = vec![head];
        self.points.clear();
        Ok(())
    }

    pub(crate) fn append(&mut self, prepared: &Prepared, reason: SaveReason, at: u64) -> Result<(), DocumentError> {
        if matches!(reason, SaveReason::Clear | SaveReason::Discard) {
            let mut point = self.get(&self.head)?.clone();
            point.info = StepInfo {
                id: crate::platform::ids::new_id(), parent: Some(self.head.clone()),
                reason: point.info.reason, at, preview: point.info.preview, name: Some(reason),
            };
            self.points.push(point);
        }
        let step = CanvasStep::new(Some(self.head.clone()), reason, at, prepared);
        self.head = step.info.id.clone();
        self.steps.push(step);
        let mut removed = Vec::new();
        if self.steps.len() > MAX_STEPS {
            removed.push(self.steps.remove(0).info.id);
        }
        if self.points.len() > MAX_POINTS {
            removed.push(self.points.remove(0).info.id);
        }
        for retained in self.retained_mut() {
            if retained.info.parent.as_ref().is_some_and(|parent| removed.contains(parent)) {
                retained.info.parent = None;
            }
        }
        Ok(())
    }

    pub(crate) fn validate(&self) -> Result<(), DocumentError> {
        let invalid = || DocumentError::Storage(self.head.clone());
        if self.steps.is_empty() || self.steps.len() > MAX_STEPS || self.points.len() > MAX_POINTS
            || self.source_work.as_deref().is_some_and(|id| !crate::platform::workspace::is_pid(id)) {
            return Err(invalid());
        }
        let mut parents = BTreeMap::new();
        for step in self.retained() {
            if !crate::platform::workspace::is_pid(&step.info.id)
                || parents.insert(step.info.id.as_str(), step.info.parent.as_deref()).is_some()
                || !valid_hash(&step.info.preview) || step.document.media().any(|hash| !valid_hash(hash)) {
                return Err(invalid());
            }
            step.document.validate().map_err(|_| invalid())?;
        }
        if !parents.contains_key(self.head.as_str())
            || self.steps.iter().any(|step| step.info.name.is_some())
            || self.points.iter().any(|step| !matches!(step.info.name, Some(SaveReason::Clear | SaveReason::Discard))) {
            return Err(invalid());
        }
        for mut ancestor in parents.values().copied() {
            for _ in 0..parents.len() {
                let Some(id) = ancestor else { break };
                ancestor = *parents.get(id).ok_or_else(invalid)?;
            }
            if ancestor.is_some() {
                return Err(invalid());
            }
        }
        Ok(())
    }
}

impl CanvasStep {
    fn new(parent: Option<String>, reason: SaveReason, at: u64, prepared: &Prepared) -> Self {
        let info = StepInfo { id: crate::platform::ids::new_id(), parent, reason, at, preview: prepared.preview.clone(), name: None };
        Self { info, document: prepared.descriptor.clone() }
    }

    pub(crate) fn media(&self) -> impl Iterator<Item = &String> {
        self.document.media().chain(std::iter::once(&self.info.preview))
    }
}
