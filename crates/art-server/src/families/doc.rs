//! The catalogue document as it is written and what makes one acceptable. The document decides where files are
//! written, so nothing of it is trusted before `parse` has passed: an address is pinned, a destination stays
//! inside the model folders, every file states its exact size and SHA-256.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

/// The newest shape of the document this build reads.
pub(crate) const SCHEMA_VERSION: u32 = 1;

/// The program the document is for.
pub(crate) const PRODUCT: &str = "art-studio";

/// Where a file of the catalogue may be written: `models/<one of these>/<name>`.
const FOLDERS: &[&str] = &["image", "lora", "vae", "upscaler", "embedding", "aux", "detector", "presets"];
/// What a file of the catalogue may be: weights or tokenizer JSON, never a program.
const EXTENSIONS: &[&str] = &["gguf", "safetensors", "onnx", "json", "txt"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Doc {
    pub(crate) schema_version: u32,
    /// The program the document is for: the updater key that signs it signs other programs' files too.
    pub(crate) product: String,
    /// Grows with every published change: a document replaces the one in use only with a higher number.
    #[serde(rename = "sequence", alias = "revision")]
    pub(crate) revision: u64,
    #[serde(default, rename = "published", alias = "updated")]
    pub(crate) updated: Option<String>,
    pub(crate) files: Vec<FileEntry>,
    pub(crate) families: Vec<Family>,
    #[serde(default)]
    pub(crate) sets: Vec<Set>,
    /// The builds of each engine the program has an adapter for, by the engine's id.
    #[serde(default)]
    pub(crate) engines: BTreeMap<String, Engine>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) minipaint: Option<crate::editor::Release>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PartRole {
    Diffusion,
    UncondDiffusion,
    TextEncoder,
    Projector,
    Vae,
    PreviewDecoder,
    Connector,
    Tokenizer,
    Lora,
    Detector,
}

/// An earlier revision of a file: what an installed copy is recognised as outdated by.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Earlier {
    pub(crate) bytes: u64,
    pub(crate) sha256: String,
}

/// One downloadable file: a record of the download manifest under its `id`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct FileEntry {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) role: PartRole,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) quant: Option<String>,
    /// The address at a revision.
    pub(crate) url: String,
    pub(crate) bytes: u64,
    pub(crate) sha256: String,
    /// Under the data folder, with `/`. A file a neighbour program also has keeps that program's name.
    pub(crate) dest: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) replaces: Vec<Earlier>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Base {
    /// Values of Civitai's `baseModel`.
    #[serde(default)]
    pub(crate) civitai: Vec<String>,
    /// The original repository on Hugging Face, the target of `base_model:` tags.
    pub(crate) hf: String,
    /// What headers and sidecars call the base.
    #[serde(default)]
    pub(crate) aliases: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Licence {
    #[serde(default)]
    pub(crate) name: Option<String>,
    #[serde(default)]
    pub(crate) url: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Access {
    Open,
    OnRequest,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Defaults {
    #[serde(default)]
    pub(crate) steps: Option<u32>,
    #[serde(default)]
    pub(crate) guidance: Option<f32>,
    #[serde(default)]
    pub(crate) sampler: Option<String>,
    #[serde(default)]
    pub(crate) width: Option<u32>,
    #[serde(default)]
    pub(crate) height: Option<u32>,
    /// Both sides of a picture are multiples of this.
    #[serde(default)]
    pub(crate) size_multiple: Option<u32>,
    /// The weight a LoRA of the family starts with; 1 when absent.
    #[serde(default)]
    pub(crate) lora_weight: Option<f32>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Memory {
    /// An estimate of what a run takes on the card beyond the files themselves.
    #[serde(default)]
    pub(crate) work_bytes: u64,
}

/// A quantization of the model: the files of the slots that change with it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Variant {
    pub(crate) quant: String,
    /// Slot to file id.
    pub(crate) files: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Encoder {
    pub(crate) kind: String,
    /// The width of the encoder's hidden state: an encoder of another width does not fit the slot.
    pub(crate) width: u64,
}

/// A place of the engine a file goes to.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Slot {
    /// The engine's name of the place.
    pub(crate) slot: String,
    pub(crate) role: PartRole,
    pub(crate) required: bool,
    /// Slots that name the same group need one file among them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) one_of: Option<String>,
    /// Whether an install of the model fetches the slot's file when the slot is not required.
    #[serde(default)]
    pub(crate) default: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) encoder: Option<Encoder>,
    /// The files that fit, smallest first. Empty when the slot's file comes with the variant.
    #[serde(default)]
    pub(crate) files: Vec<String>,
}

/// A file of the set that takes no slot of the engine.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Extra {
    pub(crate) file: String,
    #[serde(default)]
    pub(crate) default: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct CataloguePreset {
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) steps: Option<u32>,
    #[serde(default)]
    pub(crate) guidance: Option<f32>,
    #[serde(default)]
    pub(crate) sampler: Option<String>,
    #[serde(default)]
    pub(crate) scheduler: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Edition {
    #[serde(default)]
    pub(crate) community: bool,
    pub(crate) published: String,
    pub(crate) billions: f64,
    pub(crate) repo: String,
    pub(crate) weights: Vec<EditionWeights>,
    pub(crate) featured: Vec<Featured>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct EditionWeights {
    pub(crate) label: String,
    pub(crate) files: Vec<String>,
    pub(crate) bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) repo: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) gated: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Featured {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) thumbnail: Option<String>,
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) downloads: u64,
    pub(crate) likes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Family {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) edition: Option<Edition>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) presets: Vec<CataloguePreset>,
    /// The id of the engine's recipe.
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) engine: String,
    pub(crate) base: Base,
    #[serde(default)]
    pub(crate) licence: Licence,
    pub(crate) access: Access,
    /// The access to the original weights, where it differs from the access to the listed files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) original_access: Option<Access>,
    #[serde(default)]
    pub(crate) can: Vec<String>,
    #[serde(default)]
    pub(crate) defaults: Defaults,
    #[serde(default)]
    pub(crate) memory: Memory,
    /// Parts of tensor names only a LoRA of this family has. `^` at the start means the name begins with it.
    #[serde(default)]
    pub(crate) lora_markers: Vec<String>,
    /// Smallest first.
    #[serde(default)]
    pub(crate) variants: Vec<Variant>,
    #[serde(default)]
    pub(crate) slots: Vec<Slot>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) extras: Vec<Extra>,
    /// How the engine runs the family, for a family the program was not built with: a new family arrives with the
    /// catalogue, no release needed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) recipe: Option<EngineRecipe>,
}

/// A family's recipe for its engine. A recipe of another `schema`, or one that `needs` what this program does not
/// have, is not run: the family is shown and says the program needs an update.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct EngineRecipe {
    pub(crate) schema: u32,
    /// The engine's own recipe (for sd.cpp, the JSON of `recipes/*.json`).
    pub(crate) spec: serde_json::Value,
    /// What was verified through the adapter before the catalogue was signed.
    #[serde(default)]
    pub(crate) verified: serde_json::Value,
    /// The oldest release of the engine that runs the family; a build older than it says the engine needs an update.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) min_release: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) needs: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct ForGb {
    pub(crate) from: u32,
    pub(crate) with_swap_from: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Set {
    pub(crate) id: String,
    pub(crate) name: String,
    /// What the set is for: `main`, `light`, `top`, `text`, `composition`, `photo`.
    pub(crate) role: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) category_labels: BTreeMap<String, String>,
    pub(crate) families: Vec<String>,
    #[serde(default)]
    pub(crate) for_gb: ForGb,
    /// The set is the one offered first on a card with at least this much memory; absent for a set that is
    /// never offered first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) recommend_from_gb: Option<u32>,
}


/// The published builds of one engine: its releases, newest first, and the runtimes their builds need.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Engine {
    pub(crate) releases: Vec<Release>,
    #[serde(default)]
    pub(crate) runtimes: Vec<Program>,
}

/// One revision of an engine's source and its builds. `protocol` is how the adapter talks to the library: a
/// release of a protocol this program does not speak is passed over, so a newer engine does not reach an older
/// program.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Release {
    pub(crate) version: String,
    pub(crate) protocol: String,
    #[serde(default)]
    pub(crate) withdrawn: bool,
    pub(crate) builds: Vec<Build>,
}

/// A build of a release for one platform and one kind of computing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Build {
    /// `windows-x86_64`, `linux-x86_64`, `macos-aarch64`.
    pub(crate) platform: String,
    /// `cuda13`, `cuda12`, `vulkan`, `metal`, `cpu`.
    pub(crate) accelerator: String,
    #[serde(flatten)]
    pub(crate) program: Program,
    /// The runtimes of the engine this build loads its libraries from.
    #[serde(default)]
    pub(crate) needs: Vec<String>,
}

/// A downloaded program: an archive unpacked into its folder, and the file that shows it is there.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Program {
    pub(crate) id: String,
    /// The name for a person, by language; `en` is required.
    pub(crate) label: BTreeMap<String, String>,
    /// What it is for, by language; `en` is required.
    pub(crate) purpose: BTreeMap<String, String>,
    pub(crate) url: String,
    pub(crate) bytes: u64,
    pub(crate) sha256: String,
    /// The archive, under the data folder with `/`; its folder is where it is unpacked.
    pub(crate) dest: String,
    pub(crate) unpack: Unpack,
    /// A file the archive leaves in its folder, and its size (0 = any).
    pub(crate) marker: String,
    #[serde(default)]
    pub(crate) marker_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Unpack {
    /// Every file, flat: the engine and its libraries.
    Flat,
    /// Only the platform's shared libraries, flat: a runtime packed as a wheel.
    Libs,
}

/// Why a document is not taken, as a stable code with what it is about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Refused {
    pub(crate) code: &'static str,
    pub(crate) detail: String,
}

impl Refused {
    fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Refused { code, detail: detail.into() }
    }
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.detail)
    }
}

fn is_id(text: &str) -> bool {
    !text.is_empty() && text.len() <= 96 && text.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '_' | '.'))
}

fn is_sha256(text: &str) -> bool {
    text.len() == 64 && text.chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
}

/// An address that always gives the same bytes: https, and a commit of 40 hex digits or a release asset in
/// its path. A branch name (`main`) is not a revision.
fn is_pinned(url: &str) -> bool {
    if !url.starts_with("https://") || url.contains(['\\', '#']) || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    let Ok(address) = reqwest::Url::parse(url) else { return false };
    if !address.username().is_empty() || address.password().is_some() {
        return false;
    }
    let parts: Vec<_> = address.path().trim_start_matches('/').split('/').collect();
    let revision = |s: &str| s.len() == 40 && s.bytes().all(|c| c.is_ascii_hexdigit());
    // A hash in a filename, later directory or query is not a pin on /resolve/main/.
    if let Some(i) = parts.iter().position(|part| matches!(part.to_ascii_lowercase().as_str(), "resolve" | "raw" | "blob")) {
        return parts.get(i + 1).is_some_and(|s| revision(s)) && parts.get(i + 2).is_some_and(|s| !s.is_empty());
    }
    if let [owner, repo, "releases", "download", tag, name] = parts.as_slice() {
        return address.host_str() == Some("github.com") && !owner.is_empty() && !repo.is_empty() && !name.is_empty()
            && tag.bytes().any(|c| c.is_ascii_digit()) && tag.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c));
    }
    parts.windows(2).any(|pair| revision(pair[0]) && !pair[1].is_empty())
}

/// `models/<folder>/<name>.<weights>`: relative, inside a model folder, no step up, nothing the system reads
/// as a drive or a stream.
fn is_dest(dest: &str) -> bool {
    let segments: Vec<&str> = dest.split('/').collect();
    let inside = segments.len() >= 3 && segments[0] == "models" && FOLDERS.contains(&segments[1]);
    let plain = segments.iter().enumerate().all(|(index, segment)| {
        // Keep the existing aux folder. Device aliases such as NUL.onnx are not file names.
        let stem = segment.split('.').next().unwrap_or_default().trim_end_matches(' ').to_ascii_uppercase();
        let device = matches!(stem.as_str(), "NUL" | "CON" | "PRN" | "AUX" | "CONIN$" | "CONOUT$")
            || stem.strip_prefix("COM").or_else(|| stem.strip_prefix("LPT"))
                .is_some_and(|n| matches!(n, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"));
        !segment.is_empty() && !segment.starts_with('.') && !segment.ends_with(['.', ' '])
            && !segment.contains(['\\', ':', '<', '>', '"', '|', '?', '*']) && !segment.chars().any(char::is_control)
            && (!device || (index == 1 && *segment == "aux"))
    });
    let weights = dest.rsplit_once('.').is_some_and(|(_, extension)| EXTENSIONS.contains(&extension));
    inside && plain && (weights || dest.ends_with(".onnx_data"))
}

// ORT external tensors are not standalone models. EdgeTAM's prompt decoder uses a local onnx_ prefix.
fn check_external_data(files: &[FileEntry]) -> Result<(), Refused> {
    let graphs: HashSet<_> = files.iter()
        .filter(|f| f.role == PartRole::Detector && f.dest.ends_with(".onnx"))
        .map(|f| f.dest.as_str()).collect();
    for file in files.iter().filter(|f| f.dest.ends_with(".onnx_data")) {
        let graph = file.dest.trim_end_matches("_data");
        let paired = graph.rsplit_once('/').is_some_and(|(dir, name)| {
            graphs.contains(graph) || graphs.contains(format!("{dir}/onnx_{name}").as_str())
        });
        if file.role != PartRole::Detector || !file.dest.starts_with("models/aux/vision/") || !paired {
            return Err(Refused::new("bad_destination", format!("{}: unpaired Vision data {}", file.id, file.dest)));
        }
    }
    Ok(())
}

/// A name of a base without what differs from one writer to another: case, spaces, punctuation.
fn plain(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

impl Family {
    /// Everything a base of this family is called: by headers and sidecars, by Civitai, its id, its name and
    /// its original repository.
    fn base_names(&self) -> impl Iterator<Item = &str> {
        self.base.aliases.iter().chain(&self.base.civitai).map(String::as_str).chain([self.id.as_str(), self.name.as_str(), self.base.hf.as_str()])
    }
}

fn check_file(file: &FileEntry) -> Result<(), Refused> {
    if !is_id(&file.id) {
        return Err(Refused::new("bad_id", file.id.clone()));
    }
    if !is_pinned(&file.url) {
        return Err(Refused::new("file_unpinned", format!("{}: {}", file.id, file.url)));
    }
    if file.bytes == 0 {
        return Err(Refused::new("file_without_size", file.id.clone()));
    }
    if !is_sha256(&file.sha256) || file.replaces.iter().any(|earlier| !is_sha256(&earlier.sha256) || earlier.bytes == 0) {
        return Err(Refused::new("file_without_sha256", file.id.clone()));
    }
    if !is_dest(&file.dest) {
        return Err(Refused::new("bad_destination", format!("{}: {}", file.id, file.dest)));
    }
    Ok(())
}


/// `models/engine/<build>/<archive>` or `models/<name>-runtime/<archive>`: a program's own folder, apart from
/// the folders of weights, with its marker beside the archive.
fn check_program(program: &Program) -> Result<(), Refused> {
    let id = program.id.clone();
    if !is_id(&program.id) {
        return Err(Refused::new("bad_id", id));
    }
    if !program.url.starts_with("https://") || program.url.contains(['@', ' ']) {
        return Err(Refused::new("file_unpinned", format!("{id}: {}", program.url)));
    }
    if program.bytes == 0 {
        return Err(Refused::new("file_without_size", id));
    }
    if !is_sha256(&program.sha256) {
        return Err(Refused::new("file_without_sha256", id));
    }
    let segments: Vec<&str> = program.dest.split('/').collect();
    let plain = segments.iter().all(|segment| !segment.is_empty() && !segment.starts_with('.') && !segment.contains(['\\', ':', '\0']) && *segment != "..");
    let own = match segments.as_slice() {
        ["models", "engine", _, _] => true,
        ["models", folder, _] => folder.ends_with("-runtime"),
        _ => false,
    };
    let archive = [".zip", ".whl", ".tar.gz", ".tar.xz"].iter().any(|extension| program.dest.ends_with(extension));
    let beside = program.marker.rsplit_once('/').is_some_and(|(folder, name)| Some(folder) == program.dest.rsplit_once('/').map(|(folder, _)| folder) && !name.is_empty() && !name.starts_with('.'));
    if !(plain && own && archive && beside) {
        return Err(Refused::new("bad_destination", format!("{id}: {} ({})", program.dest, program.marker)));
    }
    if !program.label.contains_key("en") || !program.purpose.contains_key("en") {
        return Err(Refused::new("bad_document", format!("{id}: no English name or purpose")));
    }
    Ok(())
}

fn check_family(family: &Family, files: &HashSet<&str>) -> Result<(), Refused> {
    if !is_id(&family.id) || family.engine.is_empty() {
        return Err(Refused::new("bad_id", family.id.clone()));
    }
    if let Some(info) = &family.edition {
        let repo = |name: &str| {
            let mut parts = name.split('/');
            let valid = |s: &str| !s.is_empty() && !s.starts_with('.') && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
            parts.next().is_some_and(valid) && parts.next().is_some_and(valid) && parts.next().is_none()
        };
        let number = |id: &str| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit());
        let mut ids = HashSet::new();
        if info.published.len() != 10 || chrono::NaiveDate::parse_from_str(&info.published, "%Y-%m-%d").is_err()
            || !repo(&info.repo) || info.billions <= 0.0 || !info.billions.is_finite()
            || info.weights.iter().any(|w| w.label.trim().is_empty() || w.bytes == 0 || w.repo.as_deref().is_some_and(|s| !repo(s))
                || w.files.is_empty() || w.files.iter().any(|s| !s.ends_with(".safetensors") || s.contains('\\')
                    || s.split('/').any(|part| matches!(part, "" | "." | ".."))))
            || info.featured.iter().any(|item| item.name.trim().is_empty() || !ids.insert(&item.id)
                || !match item.version.as_deref() {
                    Some(v) => number(v) && number(&item.id),
                    None => repo(&item.id),
                }
                || item.thumbnail.as_ref().is_some_and(|url| !url.starts_with("https://image.civitai.com/")))
        {
            return Err(Refused::new("bad_document", format!("{}: invalid edition", family.id)));
        }
    }
    let mut presets = HashSet::new();
    for preset in &family.presets {
        if preset.name.trim().is_empty() || !presets.insert(preset.name.trim().to_lowercase())
            || preset.steps == Some(0) || preset.guidance.is_some_and(|v| !v.is_finite() || v < 0.0)
            || (preset.steps.is_none() && preset.guidance.is_none() && preset.sampler.is_none() && preset.scheduler.is_none())
        {
            return Err(Refused::new("bad_preset", family.id.clone()));
        }
    }
    let known = |id: &String| files.contains(id.as_str()).then_some(()).ok_or_else(|| Refused::new("unknown_file", format!("{}: {id}", family.id)));
    let mut slots = HashSet::new();
    for slot in &family.slots {
        if !slots.insert(slot.slot.as_str()) {
            return Err(Refused::new("slot_twice", format!("{}: {}", family.id, slot.slot)));
        }
        slot.files.iter().try_for_each(known)?;
    }
    let by_variant: Vec<&Slot> = family.slots.iter().filter(|slot| slot.files.is_empty()).collect();
    let mut quants = HashSet::new();
    for variant in &family.variants {
        if variant.quant.trim().is_empty() || !quants.insert(variant.quant.trim().to_ascii_lowercase()) {
            return Err(Refused::new("bad_quant", format!("{}: {}", family.id, variant.quant)));
        }
        variant.files.values().try_for_each(known)?;
        let fills = by_variant.iter().all(|slot| variant.files.contains_key(&slot.slot)) && variant.files.keys().all(|slot| by_variant.iter().any(|declared| &declared.slot == slot));
        if !fills {
            return Err(Refused::new("variant_slots", format!("{}: {}", family.id, variant.quant)));
        }
    }
    if !family.variants.is_empty() && family.slots.is_empty() {
        return Err(Refused::new("variant_slots", family.id.clone()));
    }
    family.extras.iter().map(|extra| &extra.file).try_for_each(known)
}

/// Reads a document and checks all of it. Fields this build does not know are passed over, so a newer
/// document of the same schema still reads.
pub(crate) fn parse(text: &str) -> Result<Doc, Refused> {
    let version = serde_json::from_str::<serde_json::Value>(text).map_err(|error| Refused::new("bad_json", error.to_string()))?;
    match version.get("schema_version").and_then(serde_json::Value::as_u64) {
        Some(version) if version == u64::from(SCHEMA_VERSION) => {}
        // a newer schema is for a newer program; an older one is a document this program was never meant to read
        Some(version) if version < u64::from(SCHEMA_VERSION) => return Err(Refused::new("schema_old", format!("the document is of schema {version}, this build reads {SCHEMA_VERSION}"))),
        other => return Err(Refused::new("schema_version", format!("the document is of schema {other:?}, this build reads {SCHEMA_VERSION}"))),
    }
    let doc: Doc = serde_json::from_value(version).map_err(|error| Refused::new("bad_document", error.to_string()))?;
    if doc.product != PRODUCT {
        return Err(Refused::new("other_product", format!("the document is for {}, not {PRODUCT}", doc.product)));
    }
    if let Some(editor) = &doc.minipaint {
        editor.validate().map_err(|why| Refused::new("bad_document", format!("minipaint: {why}")))?;
    }
    if doc.revision == 0 {
        return Err(Refused::new("bad_document", "sequence 0"));
    }
    let (mut ids, mut places) = (HashSet::new(), HashSet::new());
    for file in &doc.files {
        check_file(file)?;
        if !ids.insert(file.id.as_str()) {
            return Err(Refused::new("file_twice", file.id.clone()));
        }
        if !places.insert(file.dest.to_ascii_lowercase()) {
            return Err(Refused::new("destination_twice", file.dest.clone()));
        }
    }
    check_external_data(&doc.files)?;
    let mut families = HashSet::new();
    let mut names: BTreeMap<String, &str> = BTreeMap::new();
    for family in &doc.families {
        check_family(family, &ids)?;
        if !families.insert(family.id.as_str()) {
            return Err(Refused::new("family_twice", family.id.clone()));
        }
        for name in family.base_names().filter(|name| !plain(name).is_empty()) {
            let owner = *names.entry(plain(name)).or_insert(family.id.as_str());
            if owner != family.id {
                return Err(Refused::new("base_name_twice", format!("{name}: {owner}, {}", family.id)));
            }
        }
    }
    let mut sets = HashSet::new();
    for set in &doc.sets {
        if !is_id(&set.id) || !sets.insert(set.id.as_str()) {
            return Err(Refused::new("bad_id", set.id.clone()));
        }
        if let Some(unknown) = set.families.iter().find(|family| !families.contains(family.as_str())) {
            return Err(Refused::new("unknown_family", format!("{}: {unknown}", set.id)));
        }
    }
    for (engine, published) in &doc.engines {
        if !is_id(engine) {
            return Err(Refused::new("bad_id", engine.clone()));
        }
        let mut runtimes = HashSet::new();
        for runtime in &published.runtimes {
            check_program(runtime)?;
            if !ids.insert(runtime.id.as_str()) || !places.insert(runtime.dest.to_ascii_lowercase()) {
                return Err(Refused::new("file_twice", runtime.id.clone()));
            }
            runtimes.insert(runtime.id.as_str());
        }
        let mut versions = HashSet::new();
        for release in &published.releases {
            if release.version.len() < 7 || !release.version.chars().all(|c| c.is_ascii_hexdigit()) || !versions.insert(release.version.as_str()) {
                return Err(Refused::new("bad_release", format!("{engine}: {}", release.version)));
            }
            if !is_id(&release.protocol) {
                return Err(Refused::new("bad_release", format!("{engine} {}: protocol {}", release.version, release.protocol)));
            }
            for build in &release.builds {
                check_program(&build.program)?;
                if !is_id(&build.platform) || !is_id(&build.accelerator) {
                    return Err(Refused::new("bad_release", format!("{}: {} {}", build.program.id, build.platform, build.accelerator)));
                }
                if let Some(unknown) = build.needs.iter().find(|need| !runtimes.contains(need.as_str())) {
                    return Err(Refused::new("unknown_runtime", format!("{}: {unknown}", build.program.id)));
                }
            }
        }
    }
    Ok(doc)
}

impl Doc {
    pub(crate) fn file(&self, id: &str) -> Option<&FileEntry> {
        self.files.iter().find(|file| file.id == id)
    }

    pub(crate) fn family(&self, id: &str) -> Option<&Family> {
        self.families.iter().find(|family| family.id == id)
    }

    pub(crate) fn set(&self, id: &str) -> Option<&Set> {
        self.sets.iter().find(|set| set.id == id)
    }


    /// The names of the families a file belongs to, in the document's order.
    pub(crate) fn users(&self, file: &str) -> Vec<&str> {
        let uses = |family: &&Family| {
            family.variants.iter().flat_map(|variant| variant.files.values()).chain(family.slots.iter().flat_map(|slot| &slot.files)).chain(family.extras.iter().map(|extra| &extra.file)).any(|id| id == file)
        };
        self.families.iter().filter(uses).map(|family| family.name.as_str()).collect()
    }

    /// The family a base is, as a site, a sidecar or a header names it: case, spaces and punctuation do not
    /// count. A name is one family's (`parse` refuses a document where it is two), so the three agree.
    pub(crate) fn family_of_base(&self, base: &str) -> Option<&Family> {
        let wanted = plain(base);
        if wanted.is_empty() {
            return None;
        }
        self.families.iter().find(|family| family.base_names().any(|name| plain(name) == wanted))
    }

    /// The family whose LoRAs have tensors named so; none when no marker is among the names.
    pub(crate) fn family_of_tensors<'a>(&self, names: impl Iterator<Item = &'a str> + Clone) -> Option<&Family> {
        let has = |marker: &str| match marker.strip_prefix('^') {
            Some(start) => names.clone().any(|name| name.starts_with(start)),
            None => names.clone().any(|name| name.contains(marker)),
        };
        self.families.iter().find(|family| family.lora_markers.iter().any(|marker| has(marker)))
    }
}
