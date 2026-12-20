//! Finding the model files under `models/<kind>/` and knowing each by its SHA-256. A hash is computed once and
//! kept by (path, length, modification time) in `models/.assets.json`. A file put into a folder by hand is taken
//! only when its length is the same in two sweeps in a row: one that is still being copied is not hashed.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use super::safetensors::{self, Facts, HeaderError};
use super::{layout, sidecar};
use crate::catalog::Kind;

const CACHE: &str = ".assets.json";
const HEADER_FILES: [&str; 2] = ["safetensors", "sft"];

/// What is known about a file as long as its length and modification time stay.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Known {
    pub(crate) bytes: u64,
    /// Nanoseconds since the Unix epoch.
    pub(crate) modified: u128,
    pub(crate) sha256: String,
    pub(crate) header: Option<Facts>,
    /// Why the header of a safetensors file could not be read.
    pub(crate) header_error: Option<String>,
    /// The family the names of the file's tensors belong to, by the markers of the catalogue of families; none
    /// when no marker is among them.
    #[serde(default)]
    pub(crate) tensor_family: Option<String>,
    /// The revision of the catalogue `tensor_family` was read with: another revision may know other markers.
    #[serde(default)]
    pub(crate) markers_revision: u64,
}

#[derive(Default, Serialize, Deserialize)]
struct Stored {
    #[serde(default)]
    checked_digests: bool,
    files: BTreeMap<String, Known>,
}

pub(crate) struct Found {
    /// Under the root, with `/`.
    pub(crate) rel: String,
    pub(crate) path: PathBuf,
    pub(crate) kind: Kind,
    /// The folder under the kind's folder, when it is a family of the program.
    pub(crate) folder_family: Option<String>,
    pub(crate) known: Known,
}

pub(crate) struct Index {
    cache: PathBuf,
    loaded: bool,
    known: BTreeMap<String, Known>,
    /// The length each not yet hashed file had at the last sweep.
    seen: HashMap<String, u64>,
}

fn walk(dir: &Path, files: &mut Vec<PathBuf>) -> Result<(), String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("{}: {error}", dir.display())),
    };
    for entry in entries {
        let path = entry.map_err(|error| format!("{}: {error}", dir.display()))?.path();
        if path.is_dir() {
            walk(&path, files)?;
        } else if layout::is_model_file(&path) {
            files.push(path);
        }
    }
    Ok(())
}

fn stamp(path: &Path) -> Result<(u64, u128), String> {
    let meta = std::fs::metadata(path).map_err(|error| format!("{}: {error}", path.display()))?;
    let modified = meta.modified().map_err(|error| format!("{}: {error}", path.display()))?;
    Ok((meta.len(), modified.duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_nanos())))
}

/// What the header of a safetensors file says: the trainer's facts, the family its tensors are named for, or
/// why it could not be read.
fn header_of(path: &Path) -> (Option<Facts>, Option<String>, Option<String>) {
    let reads_header = path.extension().and_then(|extension| extension.to_str()).is_some_and(|extension| HEADER_FILES.contains(&extension.to_ascii_lowercase().as_str()));
    if !reads_header {
        return (None, None, None);
    }
    let failed = |detail: String| (None, Some(detail), None);
    match safetensors::header_of(path).and_then(|header| Ok((safetensors::metadata_in(&header)?, header))) {
        Ok((metadata, header)) => {
            let family = crate::families::doc().family_of_tensors(safetensors::tensor_names(&header)).map(|family| family.id.clone());
            (Some(safetensors::facts(&metadata)), None, family)
        }
        Err(HeaderError::NotSafetensors(detail)) => failed(format!("{}: not a safetensors file: {detail}", path.display())),
        Err(HeaderError::TooLarge { header_bytes }) => failed(format!("{}: a header of {header_bytes} bytes is not a safetensors header", path.display())),
        Err(HeaderError::Io(detail)) => failed(detail),
    }
}

impl super::Assets {
    pub(crate) fn encoder_stamp(file: &std::fs::File, path: &Path) -> Option<(&'static str, u64, u64, [u8; 32])> {
        if !is_safetensors(path) {
            return None;
        }
        let before = file.metadata().ok()?;
        if !before.is_file() {
            return None;
        }
        let bytes = safetensors::read_header(file, path).ok()?;
        let (kind, width) = encoder_profile(&safetensors::header(&bytes).ok()?)?;
        let after = file.metadata().ok()?;
        if before.len() != after.len() || before.modified().ok()? != after.modified().ok()? {
            return None;
        }
        let sha256 = Sha256::digest(&bytes[8..]).into();
        Some((kind, width, after.len(), sha256))
    }
}

fn is_safetensors(path: &Path) -> bool {
    path.extension().and_then(|extension| extension.to_str())
        .is_some_and(|extension| HEADER_FILES.iter().any(|known| extension.eq_ignore_ascii_case(known)))
}

/// The standalone HF-profile Qwen3-VL encoder, established by text and vision tensors and their shapes.
fn encoder_profile(header: &Map<String, Value>) -> Option<(&'static str, u64)> {
    if safetensors::tensor_names(header).any(|name| {
        !name.starts_with("model.language_model.") && !name.starts_with("model.visual.") && name != "lm_head.weight"
    }) {
        return None;
    }
    let shape = |name: &str, rank: usize| {
        let dims = header.get(name)?.get("shape")?.as_array()?;
        (dims.len() == rank && dims.iter().all(|dim| dim.as_u64().is_some_and(|n| n > 0))).then_some(dims)
    };
    let embedding = shape("model.language_model.embed_tokens.weight", 2)?;
    let width = embedding[1].as_u64()?;
    let norm = shape("model.language_model.layers.0.input_layernorm.weight", 1)?;
    let attention = shape("model.language_model.layers.0.self_attn.q_proj.weight", 2)?;
    let patch = shape("model.visual.patch_embed.proj.weight", 5)?;
    let merger = shape("model.visual.deepstack_merger_list.0.linear_fc2.weight", 2)?;
    if norm[0].as_u64() != Some(width) || attention[1].as_u64() != Some(width)
        || patch[1].as_u64() != Some(3) || merger[0].as_u64() != Some(width)
    {
        return None;
    }
    Some(("qwen3vl", width))
}

impl Index {
    pub(crate) fn new(root: &Path) -> Self {
        Index { cache: root.join("models").join(CACHE), loaded: false, known: BTreeMap::new(), seen: HashMap::new() }
    }

    fn load(&mut self) -> Result<(), String> {
        if self.loaded {
            return Ok(());
        }
        match std::fs::read_to_string(&self.cache) {
            Ok(text) => {
                let stored: Stored = serde_json::from_str(&text).map_err(|error| format!("{}: {error}", self.cache.display()))?;
                if stored.checked_digests {
                    self.known = stored.files;
                } else {
                    // Older caches could contain sidecar digests that were never checked against the file.
                    self.seen = stored.files.into_iter().map(|(rel, known)| (rel, known.bytes)).collect();
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("{}: {error}", self.cache.display())),
        }
        self.loaded = true;
        Ok(())
    }

    fn save(&self) -> Result<(), String> {
        let body = serde_json::to_vec(&Stored { checked_digests: true, files: self.known.clone() }).map_err(|error| error.to_string())?;
        if let Some(parent) = self.cache.parent() {
            std::fs::create_dir_all(parent).map_err(|error| format!("{}: {error}", parent.display()))?;
        }
        crate::platform::fs::write_atomic(&self.cache, &body)
    }

    // Read-only: a /models call must never hash gigabytes or race a sweep writing its index.
    pub(super) fn known_checkpoints(root: &Path) -> Vec<(PathBuf, Known)> {
        let mut index = Self::new(root);
        if !root.join("models/checkpoint").is_dir() || index.load().is_err() {
            return Vec::new();
        }
        index.known.into_iter().filter_map(|(rel, known)| {
            if !rel.starts_with("models/checkpoint/") || !rel.split('/').all(|part|
                !part.is_empty() && part != "." && part != ".." && !part.contains(['\\', ':'])) {
                return None;
            }
            let path = root.join(rel);
            (stamp(&path).ok()? == (known.bytes, known.modified)).then_some((path, known))
        }).collect()
    }

    /// Every model file under the kinds' folders that is known by its hash, and the files not taken yet (their
    /// paths under the root). A folder that cannot be read fails the sweep: nothing is forgotten on a guess.
    pub(crate) fn sweep(&mut self, root: &Path) -> Result<(Vec<Found>, Vec<String>), String> {
        self.load()?;
        let mut files: Vec<(Kind, PathBuf, PathBuf)> = Vec::new();
        for (kind, folder) in layout::kinds() {
            let top = root.join("models").join(folder);
            let mut inside = Vec::new();
            walk(&top, &mut inside)?;
            files.extend(inside.into_iter().map(|path| (kind, top.clone(), path)));
        }
        files.sort_by(|a, b| a.2.cmp(&b.2));
        let (mut found, mut pending, mut live, mut changed) = (Vec::new(), Vec::new(), HashSet::new(), false);
        for (kind, top, path) in files {
            let (bytes, modified) = stamp(&path)?;
            let rel = layout::relative(root, &path);
            live.insert(rel.clone());
            let revision = crate::families::doc().revision;
            let known = match self.known.get(&rel).filter(|known| known.bytes == bytes && known.modified == modified) {
                Some(known) if known.markers_revision == revision => known.clone(),
                Some(known) => {
                    // the catalogue changed since the tensors were looked at: its markers are asked again
                    let known = Known { tensor_family: header_of(&path).2, markers_revision: revision, ..known.clone() };
                    self.known.insert(rel.clone(), known.clone());
                    changed = true;
                    known
                }
                None => {
                    let record = sidecar::path_of(&path);
                    let managed = record.try_exists().map_err(|error| format!("{}: {error}", record.display()))?;
                    if !managed && self.seen.get(&rel) != Some(&bytes) {
                        self.seen.insert(rel.clone(), bytes);
                        pending.push(rel);
                        continue;
                    }
                    let sha256 = crate::setup::sha256_file(&path, &|| false)
                        .map_err(|error| format!("{}: {error}", path.display()))?
                        .expect("a hash that nothing stops ends");
                    let (header, header_error, tensor_family) = header_of(&path);
                    if stamp(&path)? != (bytes, modified) {
                        return Err(format!("{}: file changed while scanning", path.display()));
                    }
                    let known = Known { bytes, modified, sha256, header, header_error, tensor_family, markers_revision: revision };
                    self.known.insert(rel.clone(), known.clone());
                    changed = true;
                    known
                }
            };
            self.seen.remove(&rel);
            let folder_family = path
                .strip_prefix(&top)
                .ok()
                .filter(|inside| inside.components().count() > 1)
                .and_then(|inside| inside.components().next())
                .map(|first| first.as_os_str().to_string_lossy().into_owned())
                .filter(|name| crate::catalog::is_family(name));
            found.push(Found { rel, path, kind, folder_family, known });
        }
        let before = self.known.len();
        self.known.retain(|rel, _| live.contains(rel));
        self.seen.retain(|rel, _| live.contains(rel));
        if changed || self.known.len() != before {
            self.save()?;
        }
        Ok((found, pending))
    }
}
