//! The model files a person added that are not components of the download manifest: LoRAs first, and in the same
//! shape checkpoints, VAEs, upscalers and embeddings. A file lies at `models/<kind>/<family or "other">/<name>`,
//! is known by the first 32 hex digits of its SHA-256, has a sidecar beside it and its pictures under
//! `models/.previews/<id>/`. Nothing here downloads a model file: the downloader does, and hands the file over.

mod layout;
pub(crate) mod checkpoints;
mod previews;
mod safetensors;
mod scan;
mod sidecar;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::catalog::{Installed, Kind, Licence};

pub(crate) use previews::{Picture, Pictures};
#[cfg(test)]
pub(crate) use safetensors::{check_export_header_for_known_home_roots, ExportHeaderError, ExportHomeRoot};
pub(crate) use safetensors::{complete as header_complete, header_of as tensor_header, Facts, HeaderError, MOST_HEADER};
pub(crate) use sidecar::Origin;

/// How many of the header's most frequent tags count as trigger words.
const HEADER_TRIGGERS: usize = 8;

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum AssetError {
    NotFound(String),
    /// The asset has no such picture: `cover` or the number of an example.
    NoPicture { id: String, what: String },
    /// The site did not state what a download is checked against, and the person did not confirm it.
    Unverified { file: String, missing: Vec<&'static str> },
    NotSafetensors(String),
    HeaderTooLarge { header_bytes: u64 },
    Io(String),
    Bin(String),
}

impl AssetError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            AssetError::NotFound(_) => "asset_not_found",
            AssetError::NoPicture { .. } => "asset_no_picture",
            AssetError::Unverified { .. } => "unverified_file",
            AssetError::NotSafetensors(_) => "not_safetensors",
            AssetError::HeaderTooLarge { .. } => "header_too_large",
            AssetError::Io(_) => "assets_failed",
            AssetError::Bin(_) => "bin_failed",
        }
    }

    pub(crate) fn details(&self) -> Value {
        let mut details = match self {
            AssetError::NotFound(id) => json!({ "id": id }),
            AssetError::NoPicture { id, what } => json!({ "id": id, "picture": what }),
            AssetError::Unverified { file, missing } => json!({ "file": file, "missing": missing }),
            AssetError::NotSafetensors(detail) | AssetError::Io(detail) | AssetError::Bin(detail) => json!({ "cause": detail }),
            AssetError::HeaderTooLarge { header_bytes } => json!({ "header_bytes": header_bytes }),
        };
        details["code"] = json!(self.code());
        details
    }
}

impl From<HeaderError> for AssetError {
    fn from(error: HeaderError) -> Self {
        match error {
            HeaderError::NotSafetensors(detail) => AssetError::NotSafetensors(detail),
            HeaderError::TooLarge { header_bytes } => AssetError::HeaderTooLarge { header_bytes },
            HeaderError::Io(detail) => AssetError::Io(detail),
        }
    }
}

/// Where deleted files go. The program's is the system's recycle bin; a test passes its own.
pub(crate) trait Bin: Send + Sync {
    fn discard(&self, paths: &[PathBuf]) -> Result<(), String>;
}

pub(crate) struct SystemBin;

impl Bin for SystemBin {
    fn discard(&self, paths: &[PathBuf]) -> Result<(), String> {
        trash::delete_all(paths).map_err(|error| error.to_string())
    }
}

/// A trigger word and where it was read: `site`, `sidecar` (another manager's) or `header` (the tags the
/// training captions had most).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Trigger {
    pub(crate) word: String,
    pub(crate) from: &'static str,
}

/// The words of the three places in that order, each once whatever its case.
pub(crate) fn merge_triggers(site: &[String], sidecar: &[String], header: &[String]) -> Vec<Trigger> {
    let mut seen = HashSet::new();
    let mut merged = Vec::new();
    for (from, words) in [("site", site), ("sidecar", sidecar), ("header", header)] {
        for word in words.iter().map(|word| word.trim()).filter(|word| !word.is_empty()) {
            if seen.insert(word.to_lowercase().replace('ς', "σ")) {
                merged.push(Trigger { word: word.to_string(), from });
            }
        }
    }
    merged
}

fn header_triggers(header: &Facts) -> Vec<String> {
    header.tags.iter().take(HEADER_TRIGGERS).map(|tag| tag.word.clone()).collect()
}

/// What a file's header says before the file is downloaded.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Peek {
    pub(crate) header: Facts,
    /// `__metadata__` as the file has it.
    pub(crate) metadata: Map<String, Value>,
    pub(crate) triggers: Vec<Trigger>,
}

/// Reads the header at the start of `bytes`, the first bytes of a download.
pub(crate) fn peek(bytes: &[u8], site_triggers: &[String]) -> Result<Peek, AssetError> {
    let metadata = safetensors::metadata(bytes)?;
    let header = safetensors::facts(&metadata);
    Ok(Peek { triggers: merge_triggers(site_triggers, &[], &header_triggers(&header)), header, metadata })
}

/// What the catalogue knows about a file when its download starts: enough to write its sidecar and fetch its
/// pictures once the file is on disk.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Install {
    pub(crate) name: String,
    pub(crate) description: Option<String>,
    pub(crate) kind: Kind,
    pub(crate) sub_kind: Option<String>,
    pub(crate) base: Option<String>,
    pub(crate) family: Option<String>,
    pub(crate) origin: Origin,
    pub(crate) triggers: Vec<String>,
    pub(crate) licence: Option<Licence>,
    /// Whether the site stated the SHA-256 the download is checked against.
    pub(crate) verified: bool,
    pub(crate) cover: Option<Picture>,
    pub(crate) examples: Vec<Picture>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Asset {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) kind: Kind,
    pub(crate) sub_kind: Option<String>,
    /// The program's family; none when it is not known, and such a LoRA is offered to every model.
    pub(crate) family: Option<String>,
    /// Additional targets confirmed for this exact file; not an alias of the entire family.
    pub(crate) also_fits: &'static [&'static str],
    /// The base as the site, a sidecar or the header names it.
    pub(crate) base: Option<String>,
    /// Under the data folder, with `/`.
    pub(crate) file: String,
    pub(crate) bytes: u64,
    pub(crate) sha256: String,
    /// Whether the file was checked against a SHA-256 its site stated.
    pub(crate) verified: bool,
    pub(crate) origin: Option<Origin>,
    pub(crate) triggers: Vec<Trigger>,
    pub(crate) licence: Option<Licence>,
    pub(crate) description: Option<String>,
    pub(crate) installed_at: Option<u64>,
    /// `art.json` (ours), `civitai.info`, `metadata.json`, `cm-info.json`, or none.
    pub(crate) sidecar: Option<&'static str>,
    pub(crate) header: Option<Facts>,
    pub(crate) cover: bool,
    pub(crate) examples: Vec<previews::Kept>,
    /// Other files with the same content, under the data folder.
    pub(crate) copies: Vec<String>,
    /// What could not be read about the file (a broken sidecar, a header, pictures that did not come).
    pub(crate) problems: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Filter {
    pub(crate) kind: Option<Kind>,
    pub(crate) family: Option<String>,
    pub(crate) text: Option<String>,
}

impl Filter {
    fn takes(&self, asset: &Asset) -> bool {
        let text = self.text.as_deref().map(str::to_lowercase);
        self.kind.is_none_or(|kind| kind == asset.kind)
            && self.family.as_deref().is_none_or(|family| asset.family.as_deref() == Some(family))
            && text.is_none_or(|text| {
                asset.name.to_lowercase().contains(&text) || asset.file.to_lowercase().contains(&text) || asset.triggers.iter().any(|trigger| trigger.word.to_lowercase().contains(&text))
            })
    }
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Scan {
    pub(crate) assets: Vec<Asset>,
    /// Files seen for the first time or still growing: taken by the next scan if their length stays.
    pub(crate) pending: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Place {
    /// The free path under the data folder a download goes to.
    Free(String),
    /// A file with this content is an asset already.
    Installed(String),
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Deleted {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) freed_bytes: u64,
    /// What went to the bin, under the data folder.
    pub(crate) files: Vec<String>,
}

/// The installed assets by what a card of the catalogue is found with.
pub(crate) struct InstalledIndex {
    by_sha256: HashMap<String, String>,
    by_page: HashMap<(String, String), String>,
}

impl Installed for InstalledIndex {
    fn by_sha256(&self, sha256: &str) -> Option<String> {
        self.by_sha256.get(&sha256.to_ascii_lowercase()).cloned()
    }

    fn by_page(&self, source: &str, entry: &str) -> Option<String> {
        self.by_page.get(&(source.to_string(), entry.to_string())).cloned()
    }
}

struct State {
    index: scan::Index,
    assets: Vec<Asset>,
    swept: bool,
}

pub(crate) struct Assets {
    root: PathBuf,
    bin: Arc<dyn Bin>,
    state: Mutex<State>,
}

/// What was read, or nothing with the reason written among the asset's problems.
fn noted<T>(problems: &mut Vec<String>, read: Result<T, String>) -> Option<T> {
    read.map_err(|error| problems.push(error)).ok()
}

// Optional catalogue downloads have no third-party sidecar. Only infer their
// base when the exact bytes are listed for one unambiguous model family.
fn catalogue_lora<'a>(doc: &'a crate::families::Doc, bytes: u64, hash: &str) -> Option<(&'a str, &'a str)> {
    let mut matches = doc.families.iter().filter_map(|family| {
        family.extras.iter().filter_map(|extra| doc.file(&extra.file)).find(|file| {
            file.role == crate::families::PartRole::Lora && file.bytes == bytes && file.sha256.eq_ignore_ascii_case(hash)
        }).map(|file| (family.id.as_str(), file.name.as_str()))
    });
    let first = matches.next()?;
    matches.next().is_none().then_some(first)
}

// Civitai 3012015 / 3492213: the author also specifies P-H3. All 208 pairs
// address the fused H3 projections. Split-QKV adapters are not interchangeable.
fn extra_lora_targets(source: Option<&str>, sha256: &str) -> &'static [&'static str] {
    match (source, sha256) {
        (Some("minimax-h3-image"), "1ff65dc8e810abfc282c7dcbfb60906645e7ce5756c7af62ed2998ba21f87186") => &["p-h3-image"],
        _ => &[],
    }
}

fn describe(root: &Path, found: &scan::Found) -> Asset {
    let mut problems: Vec<String> = found.known.header_error.iter().cloned().collect();
    let own = noted(&mut problems, sidecar::read(&found.path)).flatten().filter(|own| {
        own.bytes == found.known.bytes && own.sha256.eq_ignore_ascii_case(&found.known.sha256)
    });
    let foreign_source = noted(&mut problems, sidecar::foreign(&found.path)).flatten();
    let foreign = foreign_source.as_ref().filter(|_| own.is_none());
    let id = layout::id_of(&found.known.sha256);
    let pictures = noted(&mut problems, previews::index(&layout::previews_dir(root, &id))).unwrap_or_default();
    problems.extend(pictures.failed.iter().map(|failed| format!("{}: {}", failed.url, failed.error)));
    let header = found.known.header.clone();
    let stem = found.path.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
    let title = header.as_ref().and_then(|header| header.modelspec.get("title")).and_then(Value::as_str).map(str::to_string);
    let from_header = header.as_ref().map(header_triggers).unwrap_or_default();
    let kind = own.as_ref().map_or(found.kind, |own| own.kind);
    let listed = (kind == Kind::Lora)
        .then(|| catalogue_lora(crate::families::doc(), found.known.bytes, &found.known.sha256)).flatten();
    // A repo can contain adapters for several derivatives (e.g. Qwen and Omni).
    // An exact, unique signed catalogue match describes the file, not the repository.
    // For other files prefer the site's record, then the tensor names, folder and base metadata.
    let named = |base: Option<&str>| base.and_then(|base| crate::families::doc().family_of_base(base)).map(|family| family.id.clone());
    let family = listed.map(|(family, _)| family.to_owned())
        .or_else(|| own.as_ref().and_then(|own| own.family.clone()))
        .or_else(|| named(foreign.and_then(|foreign| foreign.base.as_deref())))
        .or_else(|| (kind == Kind::Lora).then(|| found.known.tensor_family.clone()).flatten())
        .or_else(|| found.folder_family.clone())
        .or_else(|| named(own.as_ref().and_then(|own| own.base.as_deref())))
        .or_else(|| named(header.as_ref().and_then(|header| header.base.as_deref())));
    let site_words: &[String] = own.as_ref().map_or(&[], |own| &own.triggers);
    let sidecar_words: &[String] = foreign_source
        .as_ref()
        .filter(|source| own.is_none() || source.file_hashes.is_empty() || source.file_hashes.iter().any(|hash| hash.eq_ignore_ascii_case(&found.known.sha256)))
        .map_or(&[], |foreign| &foreign.triggers);
    Asset {
        also_fits: if kind == Kind::Lora { extra_lora_targets(family.as_deref(), &found.known.sha256) } else { &[] },
        triggers: merge_triggers(site_words, sidecar_words, &from_header),
        name: listed.map(|(_, name)| name.to_owned()).or_else(|| own.as_ref().map(|own| own.name.clone())).or_else(|| foreign.and_then(|foreign| foreign.name.clone())).or(title).unwrap_or(stem),
        kind,
        sub_kind: own.as_ref().and_then(|own| own.sub_kind.clone()).or_else(|| foreign.and_then(|foreign| foreign.sub_kind.clone())),
        family,
        base: own
            .as_ref()
            .and_then(|own| own.base.clone())
            .or_else(|| foreign.and_then(|foreign| foreign.base.clone()))
            .or_else(|| header.as_ref().and_then(|header| header.base.clone())),
        file: found.rel.clone(),
        bytes: found.known.bytes,
        sha256: found.known.sha256.clone(),
        verified: own.as_ref().is_some_and(|own| own.verified),
        origin: own.as_ref().and_then(|own| own.origin.clone()).or_else(|| foreign.and_then(|foreign| foreign.origin.clone())),
        licence: own.as_ref().and_then(|own| own.licence.clone()),
        description: own.as_ref().and_then(|own| own.description.clone()).or_else(|| foreign.and_then(|foreign| foreign.description.clone())),
        installed_at: own.as_ref().map(|own| own.installed_at),
        sidecar: if own.is_some() { Some("art.json") } else { foreign.map(|foreign| foreign.format) },
        header,
        cover: pictures.cover.is_some() || previews::beside(&found.path).is_some(),
        examples: pictures.examples,
        copies: Vec::new(),
        problems,
        id,
    }
}

impl Assets {
    pub(crate) fn studio_root(&self) -> &Path { &self.root }

    pub(crate) fn new(root: &Path) -> Self {
        Assets::with_bin(root, Arc::new(SystemBin))
    }

    pub(crate) fn with_bin(root: &Path, bin: Arc<dyn Bin>) -> Self {
        Assets { root: root.to_path_buf(), bin, state: Mutex::new(State { index: scan::Index::new(root), assets: Vec::new(), swept: false }) }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn sweep(&self, state: &mut State) -> Result<Vec<String>, AssetError> {
        let (found, pending) = state.index.sweep(&self.root).map_err(AssetError::Io)?;
        let mut assets: Vec<Asset> = Vec::new();
        for one in &found {
            let asset = describe(&self.root, one);
            match assets.iter_mut().find(|kept| kept.id == asset.id) {
                Some(first) => first.copies.push(asset.file),
                None => assets.push(asset),
            }
        }
        state.assets = assets;
        state.swept = true;
        Ok(pending)
    }

    /// Looks through the folders: new files are hashed once their length stopped changing, gone ones leave.
    pub(crate) fn scan(&self) -> Result<Scan, AssetError> {
        let mut state = self.state();
        let pending = self.sweep(&mut state)?;
        Ok(Scan { assets: state.assets.clone(), pending })
    }

    pub(crate) fn list(&self, filter: &Filter) -> Result<Vec<Asset>, AssetError> {
        Ok(self.scan()?.assets.into_iter().filter(|asset| filter.takes(asset)).collect())
    }

    /// One asset whose file is on disk now. A file deleted or added behind the program is found by looking
    /// through the folders again.
    pub(crate) fn get(&self, id: &str) -> Result<Asset, AssetError> {
        if !layout::is_id(id) {
            return Err(AssetError::NotFound(id.to_string()));
        }
        let mut state = self.state();
        let present = |state: &State| state.assets.iter().find(|asset| asset.id == id && self.root.join(&asset.file).is_file()).cloned();
        if let Some(asset) = present(&state).filter(|_| state.swept) {
            return Ok(asset);
        }
        self.sweep(&mut state)?;
        present(&state).ok_or_else(|| AssetError::NotFound(id.to_string()))
    }

    /// The file of an asset, for the engine.
    pub(crate) fn file(&self, asset: &Asset) -> PathBuf {
        self.root.join(&asset.file)
    }

    pub(crate) fn installed(&self) -> Result<InstalledIndex, AssetError> {
        let assets = self.scan()?.assets;
        Ok(InstalledIndex {
            by_sha256: assets.iter().map(|asset| (asset.sha256.clone(), asset.id.clone())).collect(),
            by_page: assets.iter().filter_map(|asset| Some(((asset.origin.as_ref()?.source.clone(), asset.origin.as_ref()?.entry.clone()), asset.id.clone()))).collect(),
        })
    }

    /// Where a file of a site goes: `models/<kind>/<family or "other">/<name>`, with a number after the name
    /// when another file holds it. A file whose stated hash is an asset's is installed already.
    pub(crate) fn place(&self, kind: Kind, family: Option<&str>, site_name: &str, sha256: Option<&str>) -> Result<Place, AssetError> {
        let assets = self.scan()?.assets;
        if let Some(same) = sha256.and_then(|sha256| assets.iter().find(|asset| asset.sha256.eq_ignore_ascii_case(sha256))) {
            return Ok(Place::Installed(same.id.clone()));
        }
        let name = layout::file_name(site_name);
        let free = (1u32..).map(|copy| layout::dest_rel(kind, family, &name, copy)).find(|rel| !self.root.join(rel).exists());
        Ok(Place::Free(free.expect("a number that is free exists")))
    }

    /// Makes a downloaded file an asset: its sidecar beside it, then its pictures. A picture that does not
    /// come is written into the pictures' index and does not fail the install.
    pub(crate) fn finish_install(&self, install: &Install, file: &Path, sha256: &str, bytes: u64, pictures: &dyn Pictures) -> Result<Asset, AssetError> {
        let written = sidecar::Sidecar {
            schema: sidecar::Sidecar::schema(),
            name: install.name.clone(),
            description: install.description.clone(),
            kind: install.kind,
            sub_kind: install.sub_kind.clone(),
            base: install.base.clone(),
            family: install.family.clone(),
            sha256: sha256.to_string(),
            bytes,
            verified: install.verified,
            origin: Some(install.origin.clone()),
            triggers: install.triggers.clone(),
            licence: install.licence.clone(),
            installed_at: crate::platform::time::unix_seconds(),
        };
        sidecar::write(file, &written).map_err(AssetError::Io)?;
        let id = layout::id_of(sha256);
        if let Err(error) = previews::store(&layout::previews_dir(&self.root, &id), install.cover.as_ref(), &install.examples, pictures) {
            tracing::warn!("[ERROR] the pictures of {} were not kept: {error}", install.name);
        }
        self.scan()?.assets.into_iter().find(|asset| asset.id == id).ok_or(AssetError::NotFound(id))
    }

    fn picture(&self, id: &str, what: &str, thumb: bool, find: impl FnOnce(&Asset, &Path) -> Result<Option<PathBuf>, AssetError>) -> Result<PathBuf, AssetError> {
        let asset = self.get(id)?;
        let dir = layout::previews_dir(&self.root, &asset.id);
        let picture = find(&asset, &dir)?.filter(|picture| picture.is_file()).ok_or_else(|| AssetError::NoPicture { id: id.to_string(), what: what.to_string() })?;
        if thumb {
            previews::thumb(&dir, &picture).map_err(AssetError::Io)
        } else {
            Ok(picture)
        }
    }

    /// The cover kept at install, else the picture another manager left beside the file.
    pub(crate) fn cover(&self, id: &str, thumb: bool) -> Result<PathBuf, AssetError> {
        self.picture(id, "cover", thumb, |asset, dir| {
            let kept = previews::index(dir).map_err(AssetError::Io)?.cover.map(|name| dir.join(name));
            Ok(kept.or_else(|| previews::beside(&self.root.join(&asset.file))))
        })
    }

    pub(crate) fn example(&self, id: &str, n: u32, thumb: bool) -> Result<PathBuf, AssetError> {
        self.picture(id, &n.to_string(), thumb, |asset, dir| Ok(asset.examples.iter().find(|example| example.n == n).map(|example| dir.join(&example.file))))
    }

    /// Moves an asset to the bin: its file, our sidecar and its pictures. Another manager's sidecar stays where
    /// it is: those files are only read.
    pub(crate) fn delete(&self, id: &str) -> Result<Deleted, AssetError> {
        // A rescan could promote a copy under the same id after the selected file disappears.
        let cached = self.state().assets.iter().find(|asset| asset.id == id).cloned();
        let asset = match cached {
            Some(asset) => asset,
            None => self.get(id)?,
        };
        let file = self.root.join(&asset.file);
        let mut gone = vec![file.clone()];
        gone.extend([sidecar::path_of(&file)].into_iter().filter(|path| path.exists()));
        // the pictures are kept by content: a copy of the file under another name still shows them
        if asset.copies.is_empty() {
            gone.extend([layout::previews_dir(&self.root, &asset.id)].into_iter().filter(|path| path.exists()));
        }
        let digest = crate::setup::sha256_file(&file, &|| false)
            .map_err(|error| match error.kind() {
                std::io::ErrorKind::NotFound => AssetError::NotFound(id.to_string()),
                _ => AssetError::Io(error.to_string()),
            })?
            .expect("a hash that nothing stops ends");
        if !digest.eq_ignore_ascii_case(&asset.sha256) {
            return Err(AssetError::NotFound(id.to_string()));
        }
        self.bin.discard(&gone).map_err(AssetError::Bin)?;
        self.sweep(&mut self.state())?;
        Ok(Deleted { id: asset.id, name: asset.name, freed_bytes: asset.bytes, files: gone.iter().map(|path| layout::relative(&self.root, path)).collect() })
    }
}

#[cfg(test)]
pub(crate) mod tests;
