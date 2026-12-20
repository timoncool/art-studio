//! The models the program can make pictures with: each is a set of files and the engine that runs it, shown as
//! a card. A set comes from the catalogue of families (`families`: files the downloads put on the disk) or from
//! the engine itself (the test engine, which has no files).

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

use art_engine_api::{Capabilities, Defaults, EngineError, EngineManifest, Family, ModelPart, ModelSet, ParamSpec, Place, Role, SizeRule, Unavailable};
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::assets::Assets;
use crate::engines::{Engines, Entry, Model};
use crate::families::{self, Doc, PartFile, PartRole, Presence};

/// A model as the window shows it and as a recipe names it (`id`).
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Card {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) engine: String,
    pub(crate) engine_name: String,
    pub(crate) family: String,
    pub(crate) place: Place,
    /// Why the model cannot run on this computer now, as a code with its detail; absent when it can.
    pub(crate) unavailable: Option<Unavailable>,
    /// Missing parts of the local quantization this card resolves, when described by the catalogue.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) model_parts: Option<ModelParts>,
    /// The downloads the model consists of, by their ids in the manifest of downloads.
    pub(crate) components: Vec<String>,
    pub(crate) caps: Capabilities,
    /// Available single-pass inpainting method for the resolved files (not a download offer).
    #[serde(skip_serializing_if = "Option::is_none")]
    inpaint: Option<InpaintMethod>,
    pub(crate) defaults: Defaults,
    pub(crate) size: SizeRule,
    pub(crate) params: Vec<ParamSpec>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct ModelParts {
    quant: String,
    missing: Vec<MissingPart>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    reference_downloads: Vec<AccessoryDownload>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct AccessoryDownload {
    name: String,
    #[serde(flatten)]
    download: PartDownload,
}

#[derive(Clone, Debug, Serialize)]
struct MissingPart {
    slot: String,
    label: String,
    role: PartRole,
    requirement: PartRequirement,
    reason: MissingPartReason,
    download: Option<PartDownload>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum PartRequirement {
    Required,
    OneOf,
    Optional,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum MissingPartReason {
    MissingFile,
    Unrecognised,
    SavedChoiceUnavailable,
    NoCatalogueFile,
}

#[derive(Clone, Debug, Serialize)]
struct PartDownload {
    family: String,
    quant: String,
    only: [String; 1],
    bytes: u64,
}

/// A model resolved for a run.
#[derive(Clone, Debug)]
pub(crate) struct Resolved {
    pub(crate) model: Model,
    pub(crate) family: Family,
    pub(crate) place: Place,
    /// The quantization of the catalogue's files the model runs on; none for a model an engine brings itself.
    pub(crate) quant: Option<String>,
}

const ENCODER_FOLDER: &str = "models/image";
pub(crate) const LOCAL_ENCODER_CHANGED: &str = "local_encoder_changed";
pub(crate) const LOCAL_ENCODER_UNTRUSTED: &str = "local_encoder_untrusted";

#[derive(Clone, Debug, PartialEq, Eq)]
struct EncoderStamp {
    kind: &'static str,
    width: u64,
    bytes: u64,
    header_sha256: [u8; 32],
}

#[derive(Clone, Debug)]
pub(crate) struct LocalEncoder {
    relative: PathBuf,
    slot: String,
    role: Role,
    stamp: EncoderStamp,
}

impl LocalEncoder {
    pub(crate) fn verify(&self, root: &Path, set: &ModelSet) -> Result<(), EngineError> {
        let bound = set.parts.iter().any(|part| {
            part.path == root.join(&self.relative) && part.slot == self.slot && part.role == self.role
        });
        if !bound || read_local_encoder(root, &self.relative)? != self.stamp {
            return Err(encoder_refusal(LOCAL_ENCODER_CHANGED, &self.relative));
        }
        Ok(())
    }
}

fn encoder_refusal(code: &str, relative: &Path) -> EngineError {
    EngineError::Unavailable { code: code.into(), detail: relative.display().to_string() }
}

fn read_local_encoder(root: &Path, relative: &Path) -> Result<EncoderStamp, EngineError> {
    let untrusted = || encoder_refusal(LOCAL_ENCODER_UNTRUSTED, relative);
    let changed = || encoder_refusal(LOCAL_ENCODER_CHANGED, relative);
    let io = |error: std::io::Error| match error.kind() {
        std::io::ErrorKind::NotFound => EngineError::MissingFile { path: relative.display().to_string() },
        _ => changed(),
    };
    let mut name = relative.strip_prefix(ENCODER_FOLDER).map_err(|_| untrusted())?.components();
    let Some(Component::Normal(name_part)) = name.next() else { return Err(untrusted()) };
    if name.next().is_some() {
        return Err(untrusted());
    }
    let parent = root.canonicalize().map_err(io)?.join("models").join("image");
    if parent.canonicalize().map_err(io)? != parent {
        return Err(untrusted());
    }
    let path = parent.join(name_part);
    if !path.symlink_metadata().map_err(io)?.is_file() || path.canonicalize().map_err(io)? != path {
        return Err(untrusted());
    }
    let opened = std::fs::File::open(&path).map_err(io)?;
    let (kind, width, bytes, header_sha256) = Assets::encoder_stamp(&opened, &path).ok_or_else(changed)?;
    Ok(EncoderStamp { kind, width, bytes, header_sha256 })
}

/// A file's role as the engine contract names it; the engine's own slot goes with the part.
fn engine_role(role: PartRole) -> Role {
    match role {
        PartRole::Diffusion | PartRole::UncondDiffusion => Role::Diffusion,
        PartRole::TextEncoder => Role::TextEncoder,
        PartRole::Vae => Role::Vae,
        PartRole::PreviewDecoder => Role::PreviewDecoder,
        PartRole::Lora => Role::Lora,
        PartRole::Projector | PartRole::Connector | PartRole::Tokenizer | PartRole::Detector => Role::Other,
    }
}

/// The downloads of the engine build a listed model runs on at this computer, ahead of the model's own. Picks the
/// best backend published for this platform and hardware from the active catalogue (`cuda13`/`cuda12` on a compatible
/// NVIDIA GPU, else `metal` on Apple Silicon, `vulkan`, or `cpu`) along with every runtime `needs` lists for it.
pub(crate) fn engine_downloads(engine: &str) -> Vec<&'static str> {
    let listed: Vec<&str> = crate::setup::manifest().iter().map(|component| component.id).collect();
    engine_downloads_from(engine, crate::engines::builds::builds(), &listed, crate::engines::hw::gpu_report().cuda_build)
}

fn engine_downloads_from(
    engine: &str,
    builds: &[crate::engines::builds::Build],
    listed: &[&str],
    cuda: Option<crate::engines::hw::CudaBuild>,
) -> Vec<&'static str> {
    use art_engine_api::BackendId;
    use crate::engines::hw::CudaBuild;

    let preference: &[BackendId] = match cuda {
        Some(CudaBuild::Cuda13) => &[BackendId::Cuda13, BackendId::Cuda12, BackendId::Metal, BackendId::Vulkan, BackendId::Cpu],
        Some(CudaBuild::Cuda12) => &[BackendId::Cuda12, BackendId::Metal, BackendId::Vulkan, BackendId::Cpu],
        None => &[BackendId::Metal, BackendId::Vulkan, BackendId::Cpu],
    };
    for &backend in preference {
        let Some(found) = builds.iter().find(|build| {
            build.engine == engine
                && build.backend == backend
                && listed.contains(&build.component)
                && build.needs.iter().all(|need| listed.contains(need))
        }) else {
            continue;
        };
        let mut ids = Vec::with_capacity(1 + found.needs.len());
        ids.push(found.component);
        ids.extend_from_slice(found.needs);
        return ids;
    }
    Vec::new()
}

fn engine_unavailable(manifest: &EngineManifest) -> Option<Unavailable> {
    match manifest.usable_backend() {
        Some(_) => None,
        None => manifest.backends.iter().find_map(|backend| backend.unavailable.clone()),
    }
}

fn card(id: &str, name: &str, manifest: &EngineManifest, family: &Family, unavailable: Option<Unavailable>, components: &[&str]) -> Card {
    Card {
        id: id.to_string(),
        name: name.to_string(),
        engine: manifest.id.clone(),
        engine_name: manifest.name.clone(),
        family: family.id.clone(),
        place: manifest.place,
        unavailable,
        model_parts: None,
        components: components.iter().map(|component| component.to_string()).collect(),
        caps: family.caps.clone(),
        inpaint: None,
        defaults: family.defaults.clone(),
        size: family.size.clone(),
        params: family.params.clone(),
    }
}

fn resolved(manifest: &EngineManifest, family: &Family, model: Model, quant: Option<String>) -> Resolved {
    Resolved { model, family: family.clone(), place: manifest.place, quant }
}

fn of_entry(entry: &Entry) -> Vec<(Card, Resolved)> {
    let manifest = entry.engine.describe();
    let unavailable = engine_unavailable(&manifest);
    entry
        .own_sets
        .iter()
        .filter_map(|set| {
            let family = manifest.family(&set.family)?;
            Some((card(&set.id, &family.name, &manifest, family, unavailable.clone(), &[]), resolved(&manifest, family, Model::new(manifest.id.clone(), set.clone()), None)))
        })
        .collect()
}

/// The quantization of `family` a person chose (a way out of a memory problem, `settings_set quant.<family>`);
/// None for the choice the card makes.
pub(crate) fn chosen_quant(selection: &serde_json::Value, family: &str) -> Option<String> {
    let chosen = selection.get(crate::engines::quant_slot(family))?.as_str()?.trim();
    (!chosen.is_empty() && chosen != "auto").then(|| chosen.to_string())
}

#[derive(Clone, Copy)]
struct ModelFiles<'a> {
    root: &'a Path,
    disk: &'a dyn families::Disk,
    vram: u64,
    /// Cards can offer an install against these settings. Run resolution needs only the model files.
    download_models_root: Option<&'a Path>,
}

/// A family of the catalogue as a model: the quantization chosen for it once on disk, else the one on disk,
/// else the one chosen for a card of `vram` bytes, with a file for each slot. None when no engine of this build
/// offers the family or it lists no files.
fn of_listed(doc: &Doc, listed: &families::Family, engines: &Engines, source: ModelFiles<'_>, chosen: Option<&str>) -> Option<(Card, Resolved)> {
    let ModelFiles { root, disk, vram, download_models_root } = source;
    let entry = engines.entry(&listed.engine)?;
    let manifest = entry.engine.describe();
    let family = manifest.family(&listed.id)?;
    let picked = listed.running(doc, vram, disk, chosen, engines.rules().weights == crate::engines::rules::Weights::Full)?;
    // a file of the set that takes no slot of the engine is not a part of the model
    let mut files: Vec<PartFile> = families::files_of(doc, listed, &picked.chosen, disk).into_iter().filter(|file| file.slot.is_some()).collect();
    let local = local_expectations(listed, &mut files, root);
    let explicitly_missing = listed.missing_selected_parts(&files, disk);
    let blocked = families::blocking(listed, &files);
    let quant = &picked.chosen.variant.quant;
    let mut missing: Vec<String> = blocked
        .iter()
        .map(|slot| files.iter().find(|file| file.slot.as_deref() == Some(slot)).map_or_else(|| slot.clone(), |file| file.file.clone()))
        .collect();
    let explicit_keys = || explicitly_missing.iter().map(|slot| format!("part.{}.{slot}", listed.id));
    missing.extend(explicit_keys());
    // The engine's library is a download of the model like its weights: without it the model is not installed.
    let engine = engine_unavailable(&manifest);
    if let Some(reason) = engine.as_ref().filter(|reason| reason.code == "engine_library_missing") {
        missing.push(reason.detail.clone());
    }
    let unavailable = if missing.is_empty() { engine } else { Some(Unavailable { code: "not_installed".into(), detail: missing.join(", ") }) };
    let set = ModelSet {
        id: set_id(listed, &files, root, &local),
        family: listed.id.clone(),
        parts: resolved_parts(listed, &files, root),
    };
    let mut components = engine_downloads(&listed.engine);
    components.extend(files.iter().filter(|file| doc.file(&file.id).is_some()).map(|file| file.id.as_str()));
    let model = Model::new(manifest.id.clone(), set).with_local_encoders(local)
        .with_missing_part(explicit_keys().next());
    let mut card = card(&listed.id, &listed.name, &manifest, family, unavailable, &components);
    if manifest.place == Place::Local {
        let offer = |file: &PartFile| {
            let models_root = download_models_root?;
            let bytes = crate::app::exact_part_download_bytes(doc, root, models_root, vram, &listed.id, quant, &file.id)?;
            Some(PartDownload { family: listed.id.clone(), quant: quant.clone(), only: [file.id.clone()], bytes })
        };
        let reference_downloads = download_models_root.filter(|_| blocked.is_empty()).map(|models_root| {
            reference_downloads(doc, listed, &files, root, models_root, quant)
        }).unwrap_or_default();
        card.model_parts = Some(ModelParts { quant: quant.clone(), missing: missing_parts(doc, listed, &files, &blocked, &explicitly_missing, offer), reference_downloads });
    }
    Some((card, resolved(&manifest, family, model, Some(quant.clone()))))
}

fn accessory_download(doc: &Doc, root: &Path, models_root: &Path, family: &str, quant: &str, id: &str, role: PartRole) -> Option<AccessoryDownload> {
    let file = doc.file(id).filter(|file| file.role == role)?;
    let bytes = crate::app::exact_part_download_bytes(doc, root, models_root, 0, family, quant, id)?;
    Some(AccessoryDownload {
        name: file.name.clone(),
        download: PartDownload { family: family.into(), quant: quant.into(), only: [id.into()], bytes },
    })
}

fn projector_for(encoder: &str) -> Option<&'static str> {
    if encoder.starts_with("image-encoder-qwen3-vl-4b") {
        Some(families::KREA_PROJECTOR)
    } else if encoder.starts_with("image-encoder-qwen3-vl-8b-ablit-") {
        Some("image-projector-qwen3-vl-8b-ablit")
    } else if encoder.starts_with("image-encoder-qwen3-vl-8b-") {
        Some("image-projector-qwen3-vl-8b")
    } else {
        None
    }
}

/// A shared assistant encoder may be present without any diffusion weights. A single-file
/// install never pulls in the rest of the associated image family.
pub(crate) fn assistant_projector_download(root: &Path, models_root: &Path, encoder: &str) -> Option<AccessoryDownload> {
    let doc = families::doc();
    let id = projector_for(encoder)?;
    let family = doc.families.iter().find(|family| {
        family.slots.iter().any(|slot| slot.slot == "llm" && slot.files.iter().any(|file| file == encoder))
            && (family.extras.iter().any(|extra| extra.file == id)
                || family.slots.iter().any(|slot| slot.role == PartRole::Projector && slot.files.iter().any(|file| file == id)))
    })?;
    let quant = &family.variants.first()?.quant;
    accessory_download(doc, root, models_root, &family.id, quant, id, PartRole::Projector)
}

/// Only offer the files for the selected, known encoder. A local/custom encoder can contain
/// its own vision tower. Klein uses its projector for assistant vision, not for generation.
fn reference_downloads(doc: &Doc, family: &families::Family, files: &[PartFile], root: &Path, models_root: &Path, quant: &str) -> Vec<AccessoryDownload> {
    let krea = family.id == "krea2-turbo";
    let projector = family.slots.iter().find(|slot| slot.role == PartRole::Projector && !slot.default && !slot.required);
    if !krea && projector.is_none() {
        return Vec::new();
    }
    let mut offers = Vec::new();
    let encoder = files.iter().find(|part| part.slot.as_deref() == Some("llm") && part.presence == Presence::Installed);
    if let Some(preferred) = encoder.and_then(|encoder| projector_for(&encoder.id)) {
        if !files.iter().any(|part| part.role == PartRole::Projector) {
            let id = projector.and_then(|slot| slot.files.iter().find(|file| file.as_str() == preferred).or_else(|| slot.files.first()))
                .map_or(preferred, String::as_str);
            offers.extend(accessory_download(doc, root, models_root, &family.id, quant, id, PartRole::Projector));
        }
    }
    if krea {
        offers.extend(accessory_download(doc, root, models_root, &family.id, quant, families::KREA_STYLE, PartRole::Lora));
    }
    offers
}

fn missing_parts(doc: &Doc, listed: &families::Family, files: &[PartFile], blocked: &[String], explicitly_missing: &[&str], offer: impl Fn(&PartFile) -> Option<PartDownload>) -> Vec<MissingPart> {
    listed.slots.iter().filter_map(|slot| {
        let blocking = blocked.contains(&slot.slot);
        let file = files.iter().find(|file| file.slot.as_deref() == Some(&slot.slot));
        let reason = if explicitly_missing.contains(&slot.slot.as_str()) {
            MissingPartReason::SavedChoiceUnavailable
        } else {
            match file {
                Some(file) if file.presence == Presence::Missing && doc.file(&file.id).is_some() => MissingPartReason::MissingFile,
                Some(file) if file.presence == Presence::Missing => MissingPartReason::Unrecognised,
                Some(file) if file.presence == Presence::Unrecognised && (blocking || slot.encoder.is_some()) => MissingPartReason::Unrecognised,
                None if blocking => MissingPartReason::NoCatalogueFile,
                _ => return None,
            }
        };
        let requirement = if slot.required || file.is_some_and(|part| part.required) {
            PartRequirement::Required
        } else if blocking && slot.one_of.is_some() {
            PartRequirement::OneOf
        } else {
            PartRequirement::Optional
        };
        Some(MissingPart {
            slot: slot.slot.clone(),
            label: part_role_label(slot.role),
            role: slot.role,
            requirement,
            reason,
            download: if reason == MissingPartReason::MissingFile { file.and_then(&offer) } else { None },
        })
    }).collect()
}

fn part_role_label(role: PartRole) -> String {
    match role {
        PartRole::Diffusion => t!("families-role-diffusion"),
        PartRole::UncondDiffusion => t!("families-role-uncond-diffusion"),
        PartRole::TextEncoder => t!("families-role-text-encoder"),
        PartRole::Projector => t!("families-role-projector"),
        PartRole::Vae => t!("families-role-vae"),
        PartRole::PreviewDecoder => t!("families-role-preview-decoder"),
        PartRole::Connector => t!("families-role-connector"),
        PartRole::Tokenizer => t!("families-role-tokenizer"),
        PartRole::Lora => t!("families-role-lora"),
        PartRole::Detector => t!("families-role-detector"),
    }
}

fn local_expectations(listed: &families::Family, files: &mut [PartFile], root: &Path) -> Vec<LocalEncoder> {
    files.iter_mut().filter(|file| file.id.starts_with("local:")).filter_map(|file| {
        let expected = listed.slots.iter().find(|slot| file.slot.as_deref() == Some(slot.slot.as_str()))
            .filter(|slot| slot.role == PartRole::TextEncoder)
            .and_then(|slot| Some((&slot.slot, slot.encoder.as_ref()?)));
        let relative = PathBuf::from(&file.file);
        if let Some(stamp) = read_local_encoder(root, &relative).ok().filter(|actual| {
            file.role == PartRole::TextEncoder && actual.bytes == file.bytes
                && expected.is_some_and(|(slot, expected)| {
                    expected.kind == actual.kind && expected.width == actual.width && file.selection_id.as_deref()
                        .is_none_or(|token| token == file.token(&listed.id, slot, &actual.header_sha256))
                })
        }) {
            return Some(LocalEncoder { relative, slot: file.slot.clone().expect("an encoder names its slot"), role: Role::TextEncoder, stamp });
        }
        file.presence = Presence::Missing;
        None
    }).collect()
}

fn resolved_parts(listed: &families::Family, files: &[PartFile], root: &Path) -> Vec<ModelPart> {
    files.iter().filter_map(|file| {
        let slot = file.slot.as_ref()?;
        let profiled = listed.slots.iter().any(|part| &part.slot == slot && part.encoder.is_some());
        if file.presence == Presence::Missing || (profiled && file.presence == Presence::Unrecognised) {
            return None;
        }
        Some(ModelPart { role: engine_role(file.role), slot: slot.clone(), path: root.join(&file.file) })
    }).collect()
}

fn set_id(listed: &families::Family, files: &[PartFile], root: &Path, local: &[LocalEncoder]) -> String {
    let mut stamp = Sha256::new();
    let mut different = false;
    let replacements = files.iter().filter(|file| {
        matches!(file.presence, Presence::Installed | Presence::Outdated) && listed.slots.iter().any(|slot| {
            file.slot.as_deref() == Some(slot.slot.as_str()) && (slot.encoder.is_some() || file.selection_id.is_some())
                && slot.files.first() != Some(&file.id)
        })
    });
    for file in replacements {
        different = true;
        stamp.update((file.id.len() as u64).to_le_bytes());
        stamp.update(file.id.as_bytes());
        stamp.update(file.bytes.to_le_bytes());
        if let Some(encoder) = local.iter().find(|encoder| encoder.relative == Path::new(&file.file)) {
            stamp.update(encoder.stamp.header_sha256);
            stamp.update(encoder.stamp.width.to_le_bytes());
        } else if let Ok(modified) = std::fs::metadata(root.join(&file.file)).and_then(|meta| meta.modified()) {
            if let Ok(modified) = modified.duration_since(std::time::UNIX_EPOCH) {
                stamp.update(modified.as_nanos().to_le_bytes());
            }
        }
    }
    if different {
        // A replacement must also replace the prepared context, even at the same file size.
        let fingerprint: String = stamp.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
        format!("{}@{fingerprint}", listed.id)
    } else {
        listed.id.clone()
    }
}

/// Style references need the vision context as well as the request LoRA.
/// Keep the ordinary model (and its context key) unchanged even when both
/// optional downloads are installed. Identity Edit is a different adapter.
pub(crate) fn with_reference_parts<'a>(model: &'a Model, root: &Path, has_refs: bool) -> std::borrow::Cow<'a, Model> {
    reference_parts(model, root, has_refs, &families::Folder::new(root))
}

fn reference_parts<'a>(model: &'a Model, root: &Path, has_refs: bool, disk: &dyn families::Disk) -> std::borrow::Cow<'a, Model> {
    if !has_refs || model.engine != "sdcpp" || model.set.family != "krea2-turbo" {
        return std::borrow::Cow::Borrowed(model);
    }
    let doc = families::doc();
    let Some(family) = doc.family(&model.set.family).filter(|family| family.engine == model.engine) else {
        return std::borrow::Cow::Borrowed(model);
    };
    let mut result = std::borrow::Cow::Borrowed(model);
    for (id, slot, role) in [
        (families::KREA_PROJECTOR, "llm_vision", PartRole::Projector),
        (families::KREA_STYLE, "krea_style_lora", PartRole::Lora),
    ] {
        if model.set.parts.iter().any(|part| part.slot == slot) || !family.extras.iter().any(|extra| extra.file == id) {
            continue;
        }
        let Some(file) = doc.file(id).filter(|file| file.role == role && families::presence(file, disk) == Presence::Installed) else {
            continue;
        };
        let set = &mut result.to_mut().set;
        set.parts.push(ModelPart { slot: slot.into(), role: engine_role(role), path: root.join(&file.dest) });
        set.id.push_str(&format!("@{slot}-{}", file.sha256));
    }
    result
}

fn all(engines: &Engines, offer_part_downloads: bool) -> Vec<(Card, Resolved)> {
    let (root, doc, vram) = (engines.root(), families::doc(), engines.card_for_choice());
    let models_root = crate::app::models_root(root);
    let selection = crate::engines::selection::load_selection(&models_root);
    let disk = families::Folder::new(root).with_selection(&selection);
    let source = ModelFiles { root, disk: &disk, vram, download_models_root: offer_part_downloads.then_some(models_root.as_path()) };
    doc.families
        .iter()
        .filter_map(|listed| of_listed(doc, listed, engines, source, chosen_quant(&selection, &listed.id).as_deref()))
        .chain(engines.entries().iter().flat_map(of_entry))
        .collect()
}

/// A catalogue download is not a new family. Reuse the installed route and
/// its exact encoders/VAE, replacing only a single compatible diffusion file.
/// An unrecognised download remains visible in Assets, never as its base.
pub(crate) fn include_checkpoints(root: &Path, rows: &mut Vec<(Card, Resolved)>, only: Option<&str>) {
    use crate::assets::checkpoints;
    let mut signatures = HashMap::new();
    for entry in checkpoints::installed(root) {
        if only.is_some_and(|id| id != entry.id) || rows.iter().any(|(card, _)| card.id == entry.id) {
            continue;
        }
        let Some((base, route)) = rows.iter().find(|(card, _)| card.id == entry.family
            && card.engine == art_engine_sdcpp::ENGINE_ID && card.place == Place::Local && card.unavailable.is_none()) else { continue };
        let mut diffusion = route.model.set.parts.iter().filter(|part| part.role == Role::Diffusion);
        let Some(original) = diffusion.next() else { continue };
        if diffusion.next().is_some() { continue; }
        let Some(expected) = *signatures.entry(original.path.clone()).or_insert_with(|| checkpoints::signature(&original.path)) else { continue };
        if checkpoints::signature(&entry.path) != Some(expected) { continue; }
        let mut card = base.clone();
        card.id = entry.id;
        card.name = entry.name;
        if let Some(parts) = card.model_parts.as_mut() {
            parts.quant.clone_from(&entry.format);
        }
        let mut derivative = route.clone();
        derivative.quant = Some(entry.format);
        let set = &mut derivative.model.set;
        set.id = format!("{}@{}", card.id, set.id);
        if let Some(part) = set.parts.iter_mut().find(|part| part.role == Role::Diffusion) {
            part.path = entry.path;
            rows.push((card, derivative));
        }
    }
}

#[cfg(test)]
pub(crate) fn checkpoint_fixture(root: &Path) -> Vec<(Card, Resolved)> {
    let (mut card, mut route) = all(&Engines::bare(), false).into_iter().find(|(card, _)| card.id == "krea2-turbo").unwrap();
    card.unavailable = None;
    let base = root.join("example.safetensors");
    std::fs::write(&base, crate::assets::tests::tiny_safetensors(serde_json::json!({}))).unwrap();
    route.model.set.parts = vec![
        ModelPart { role: Role::Diffusion, slot: "diffusion".into(), path: base },
        ModelPart { role: Role::Vae, slot: "vae".into(), path: root.join("vae.safetensors") },
    ];
    vec![(card, route)]
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum InpaintMethod {
    Dedicated,
    Latent,
    Software,
}

fn inpaint_method(card: &Card, set: &ModelSet) -> Option<InpaintMethod> {
    if card.place != Place::Local || card.unavailable.is_some() {
        return None;
    }
    if card.caps.mask == art_engine_api::MaskSupport::Native {
        let vision = set.parts.iter().any(|part| part.slot == "llm_vision");
        if card.engine == art_engine_sdcpp::ENGINE_ID && art_engine_sdcpp::model_specific_inpaint(&card.family, vision) {
            return Some(InpaintMethod::Dedicated);
        }
        return Some(InpaintMethod::Latent);
    }
    (card.caps.refine || (card.caps.references > 0 && (card.caps.edit_by_words || card.caps.create)))
        .then_some(InpaintMethod::Software)
}

pub(crate) fn cards(engines: &Engines) -> Vec<Card> {
    let mut rows = all(engines, true);
    include_checkpoints(engines.root(), &mut rows, None);
    rows.into_iter().map(|(mut card, resolved)| {
        card.inpaint = inpaint_method(&card, &resolved.model.set);
        card
    }).collect()
}

#[derive(Serialize)]
pub(crate) struct FileConsumer {
    pub(crate) id: String,
    name: String,
}

pub(crate) fn file_consumers(engines: &Engines) -> HashMap<PathBuf, Vec<FileConsumer>> {
    let mut consumers: HashMap<PathBuf, Vec<FileConsumer>> = HashMap::new();
    let mut rows = all(engines, false);
    include_checkpoints(engines.root(), &mut rows, None);
    for (card, resolved) in rows {
        if resolved.place != Place::Local {
            continue;
        }
        let with_extras = with_reference_parts(&resolved.model, engines.root(), true);
        for part in &with_extras.set.parts {
            let families = consumers.entry(part.path.clone()).or_default();
            if !families.iter().any(|family| family.id == card.family) {
                families.push(FileConsumer { id: card.family.clone(), name: card.name.clone() });
            }
        }
    }
    consumers
}

/// The model a recipe names; `None` when there is no such model.
pub(crate) fn resolve(engines: &Engines, id: &str) -> Option<Resolved> {
    let mut rows = all(engines, false);
    if id.starts_with(crate::assets::checkpoints::PREFIX) {
        include_checkpoints(engines.root(), &mut rows, Some(id));
    }
    rows.into_iter().find(|(card, _)| card.id == id).map(|(_, resolved)| resolved)
}

/// The largest quantization of the family that is smaller than the one in use and stays on this card whole;
/// None for a model that is not of the catalogue or has no such quantization.
pub(crate) fn smaller_quant(engines: &Engines, family: &str) -> Option<crate::engines::Quant> {
    let doc = families::doc();
    let listed = doc.family(family)?;
    let selection = crate::engines::selection::load_selection(&crate::app::models_root(engines.root()));
    let chosen = chosen_quant(&selection, family);
    let disk = families::Folder::new(engines.root()).with_selection(&selection);
    smaller_quant_of(doc, listed, &disk, engines.card_for_choice(), engines.card_for_fit(), chosen.as_deref(), engines.rules().weights == crate::engines::rules::Weights::Full)
}

/// `smaller_quant` on a catalogue `doc`: the weights in use are the ones the model runs with (`running` with
/// the card `choice_vram`, the person's `chosen` and the `full` weights setting), the candidates are judged
/// against `fit_vram` (the card under the limit).
fn smaller_quant_of(doc: &Doc, listed: &families::Family, disk: &dyn families::Disk, choice_vram: u64, fit_vram: u64, chosen: Option<&str>, full: bool) -> Option<crate::engines::Quant> {
    let now = listed.running(doc, choice_vram, disk, chosen, full)?;
    let bytes_of = |picked: &families::Pick<'_>| -> u64 { picked.chosen.variant.files.values().filter_map(|id| doc.file(id)).map(|file| file.bytes).sum() };
    let in_use = bytes_of(&now);
    listed
        .variants
        .iter()
        // a quantization already chosen and still on its way is not offered twice
        .filter(|variant| Some(variant.quant.as_str()) != chosen)
        .filter_map(|variant| families::pick(doc, listed, fit_vram, disk, Some(&variant.quant)))
        .filter(|picked| matches!(picked.fit, families::Fit::Fits | families::Fit::FitsWithSwap) && bytes_of(picked) < in_use)
        .max_by_key(|picked| bytes_of(picked))
        .map(|picked| {
            let files = families::files_of(doc, listed, &picked.chosen, disk);
            let own: Vec<&PartFile> = files.iter().filter(|file| picked.chosen.variant.files.values().any(|id| id == &file.id)).collect();
            crate::engines::Quant {
                family: listed.id.clone(),
                quant: picked.chosen.variant.quant.clone(),
                bytes: bytes_of(&picked),
                installed: !own.is_empty() && own.iter().all(|file| file.presence != Presence::Missing),
            }
        })
}

/// Whether a smaller quantization is a way out of a problem: the weights are what is too large. A decoder that
/// ran out of memory needs the same room with any quantization.
pub(crate) fn quant_helps(code: &str, when: &str) -> bool {
    matches!(code, "model_larger_than_card" | "memory_short" | "out_of_memory") && when != "decoding"
}

/// Adds the smaller quantization (`smaller_quant`) to the ways out of the problems it helps.
pub(crate) fn with_smaller_quant(problems: &mut [crate::engines::Problem], quant: Option<crate::engines::Quant>) {
    let Some(quant) = quant else { return };
    for problem in problems.iter_mut().filter(|problem| quant_helps(problem.code, problem.when)) {
        problem.exits.push(crate::engines::Exit::quant(quant.clone()));
    }
}

#[cfg(test)]
mod tests {
    fn fixture_files<'a>(root: &'a Path, disk: &'a dyn families::Disk) -> ModelFiles<'a> {
        ModelFiles { root, disk, vram: 0, download_models_root: None }
    }

    fn encoder_bytes(width: u64, mark: &str) -> Vec<u8> {
        let header = serde_json::json!({
            "model.language_model.embed_tokens.weight": { "shape": [4, width] },
            "model.language_model.layers.0.input_layernorm.weight": { "shape": [width] },
            "model.language_model.layers.0.self_attn.q_proj.weight": { "shape": [width, width] },
            "model.visual.patch_embed.proj.weight": { "shape": [16, 3, 2, 16, 16] },
            "model.visual.deepstack_merger_list.0.linear_fc2.weight": { "shape": [width, 16] },
            "__metadata__": { "revision": mark }
        });
        let header = serde_json::to_vec(&header).unwrap();
        let mut file = (header.len() as u64).to_le_bytes().to_vec();
        file.extend(header);
        file
    }

    #[tokio::test]
    async fn a_part_choice_is_checked_against_the_exact_slot_kept_after_reopen_and_reset_by_auto() {
        use axum::{body::Body, http::{header, Request, StatusCode}};
        use serde_json::{json, Value};
        use tower::ServiceExt;

        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("models/image");
        std::fs::create_dir_all(&dir).unwrap();
        let chosen_path = dir.join("selected.safetensors");
        let alternative = dir.join("alternative.safetensors");
        std::fs::write(&chosen_path, encoder_bytes(2560, "A")).unwrap();
        std::fs::write(&alternative, encoder_bytes(2560, "much larger header")).unwrap();
        let wrong_width_name = "wrong-width.safetensors";
        let wrong_width = dir.join(wrong_width_name);
        std::fs::write(&wrong_width, encoder_bytes(4096, "A")).unwrap();
        let (kind, width, _, _) = Assets::encoder_stamp(&std::fs::File::open(&wrong_width).unwrap(), &wrong_width).unwrap();
        assert_eq!((kind, width), ("qwen3vl", 4096));
        let untrusted = serde_json::to_vec(&json!({
            "text_model.embeddings.token_embedding.weight": { "shape": [4, 2560] },
            "text_model.encoder.layers.0.layer_norm1.weight": { "shape": [2560] }
        })).unwrap();
        std::fs::write(dir.join("same-width-other-kind.safetensors"), [(untrusted.len() as u64).to_le_bytes().as_slice(), &untrusted].concat()).unwrap();

        let state = crate::AppState::new(root.path());
        let models_root = state.models_root.clone();
        crate::engines::selection::set_selection(&models_root, "quant.flux3-klein", "Q4_K_M").unwrap();
        let app = crate::build_router(state);
        let call = |method: &'static str, path: &str, value: Option<Value>| {
            let app = app.clone();
            let path = path.to_owned();
            async move {
                let builder = Request::builder().method(method).uri(path).header(header::HOST, "127.0.0.1:8798");
                let request = match value {
                    Some(value) => builder.header(header::CONTENT_TYPE, "application/json").body(Body::from(value.to_string())),
                    None => builder.body(Body::empty()),
                }.unwrap();
                let response = app.oneshot(request).await.unwrap();
                let status = response.status();
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                (status, serde_json::from_slice::<Value>(&body).unwrap())
            }
        };
        let (status, catalogue) = call("GET", "/families", None).await;
        assert_eq!(status, StatusCode::OK);
        let llm_choices = |id: &str| {
            let family = catalogue["families"].as_array().unwrap().iter().find(|family| family["id"] == id).unwrap();
            family["slots"].as_array().unwrap().iter().find(|slot| slot["slot"] == "llm").unwrap()["choices"].as_array().unwrap()
        };
        let choices = llm_choices("flux3-klein");
        for name in ["same-width-other-kind.safetensors", wrong_width_name] {
            assert!(!choices.iter().any(|part| part["name"] == name), "{name} must not be offered");
        }
        let wrong_width_token = llm_choices("qwen-image-21-turbo").iter()
            .find(|part| part["name"] == wrong_width_name).unwrap()["selection_id"].as_str().unwrap();
        let selected = choices.iter().find(|part| part["name"] == "selected.safetensors").unwrap()["selection_id"].as_str().unwrap();
        let selected_for_krea = llm_choices("krea2-turbo").iter()
            .find(|part| part["name"] == "selected.safetensors").unwrap()["selection_id"].as_str().unwrap();
        assert!(selected.starts_with("part:") && !selected.contains("selected"));
        let key = "part.flux3-klein.llm";
        for (key, value, code) in [
            ("part.fictitious.llm", selected, "invalid_part_slot"),
            ("part.flux3-klein.diffusion_model", "auto", "invalid_part_slot"),
            ("part.flux3-klein.tae", selected, "invalid_part_candidate"),
            ("part.krea2-turbo.llm", selected, "invalid_part_candidate"),
            (key, wrong_width_token, "invalid_part_candidate"),
            (key, "models/image/selected.safetensors", "invalid_part_candidate"),
            (key, "part:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", "invalid_part_candidate"),
        ] {
            let (status, refusal) = call("POST", "/engine/select", Some(json!({ "key": key, "value": value }))).await;
            assert_eq!((status, refusal["code"].as_str()), (StatusCode::BAD_REQUEST, Some(code)), "{refusal}");
            assert!(crate::engines::selection::load_selection(&models_root).get(key).is_none());
        }
        let (status, settings) = call("POST", "/engine/select", Some(json!({ "key": key, "value": selected }))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(settings[key], selected);
        assert_eq!(settings["quant.flux3-klein"], "Q4_K_M");
        let (status, _) = call("POST", "/engine/select", Some(json!({ "key": "part.krea2-turbo.llm", "value": selected_for_krea }))).await;
        assert_eq!(status, StatusCode::OK);
        let reopened = Engines::new(root.path());
        assert_eq!(crate::engines::selection::load_selection(&models_root)[key], selected);
        let used = |engines: &Engines| {
            resolve(engines, "flux3-klein").unwrap().model.set.parts.into_iter().find(|part| part.slot == "llm").map(|part| part.path)
        };
        assert_eq!(used(&reopened), Some(chosen_path.clone()));

        let copy = root.path().join("models/other/krea2-turbo/selected.safetensors");
        std::fs::create_dir_all(copy.parent().unwrap()).unwrap();
        std::fs::copy(&chosen_path, &copy).unwrap();
        assert_eq!(call("GET", "/assets", None).await.0, StatusCode::OK);
        let (status, listed) = call("GET", "/assets", None).await;
        assert_eq!(status, StatusCode::OK);
        let listed = listed["assets"].as_array().unwrap();
        let expected_consumers = json!([
            { "id": "flux3-klein", "name": "FLUX.3 Image Klein" },
            { "id": "krea2-turbo", "name": "Krea 2 Turbo" },
        ]);
        for (file, consumers, read_only) in [
            ("models/image/selected.safetensors", expected_consumers, true),
            ("models/other/krea2-turbo/selected.safetensors", json!([]), false),
        ] {
            let asset = listed.iter().find(|asset| asset["file"] == file).unwrap();
            assert_eq!(asset["used_by"], consumers, "{file}");
            assert_eq!(asset["read_only"], read_only, "{file}");
            let uri = format!("/assets/{}", asset["id"].as_str().unwrap());
            let (status, detail) = call("GET", &uri, None).await;
            assert_eq!(status, StatusCode::OK, "{file}");
            assert_eq!(detail["file"], file);
            assert_eq!(detail["used_by"], consumers, "{file}");
            assert_eq!(detail["read_only"], read_only, "{file}");
            if read_only {
                let (status, refusal) = call("DELETE", &uri, None).await;
                assert_eq!(status, StatusCode::NOT_FOUND);
                assert_eq!(refusal["error"], "asset_not_found");
                assert!(chosen_path.is_file());
            }
        }

        let incompatible = listed.iter().find(|asset| asset["name"] == wrong_width_name).unwrap();
        assert!(!incompatible["used_by"].as_array().unwrap().iter().any(|family| family["id"] == "flux3-klein"));

        std::fs::remove_file(chosen_path).unwrap();
        assert!(used(&reopened).is_none());
        let missing = resolve(&reopened, "flux3-klein").unwrap().model;
        let request = art_engine_api::Request::new("flux3-klein", art_engine_api::Operation::Create, "a red kite", 1024, 1024, 2, 7);
        assert!(matches!(reopened.plan(&missing, &request), Err(EngineError::MissingFile { path }) if path == key));
        assert_eq!(crate::engines::selection::load_selection(&models_root)[key], selected);
        let (status, settings) = call("POST", "/engine/select", Some(json!({ "key": key, "value": "auto" }))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(settings[key], "auto");
        assert_eq!(used(&reopened).as_deref(), Some(alternative.as_path()));
        std::fs::remove_file(alternative).unwrap();
        assert!(used(&reopened).is_none(), "Auto must not resolve an incompatible encoder");
    }

    #[test]
    fn an_explicit_optional_decoder_disappearance_is_distinct_from_auto() {
        let root = tempfile::tempdir().unwrap();
        let mut doc = families::doc().clone();
        let family = doc.family("flux3-klein").unwrap().clone();
        let slot = family.slots.iter().find(|slot| slot.slot == "tae").unwrap();
        assert!(!slot.required);
        let key = "part.flux3-klein.tae";
        let entry = doc.files.iter_mut().find(|entry| entry.id == slot.files[0]).unwrap();
        let dest = root.path().join(&entry.dest);
        let sample = b"fixture";
        std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
        std::fs::write(&dest, sample).unwrap();
        entry.bytes = sample.len() as u64;
        entry.sha256 = crate::setup::read_and_keep_sha256(root.path(), &entry.dest, "").unwrap();
        let engine = Engines::bare();
        let auto = families::Folder::new(root.path());
        let (_, present) = of_listed(&doc, &family, &engine, fixture_files(root.path(), &auto), None).unwrap();
        assert!(present.model.set.parts.iter().any(|part| part.slot == "tae"));
        let selected_file = crate::families::files_of(&doc, &family, &families::pick(&doc, &family, 0, &auto, None).unwrap().chosen, &auto)
            .into_iter().find(|part| part.slot.as_deref() == Some("tae")).unwrap();
        let token = selected_file.selection_id.unwrap();
        let prefs = serde_json::json!({ (key): token });
        let selected = families::Folder::new(root.path()).with_selection(&prefs);
        let (_, present) = of_listed(&doc, &family, &engine, fixture_files(root.path(), &selected), None).unwrap();
        assert!(present.model.set.parts.iter().any(|part| part.slot == "tae"));

        std::fs::remove_file(dest).unwrap();
        let selected = families::Folder::new(root.path()).with_selection(&prefs);
        let models_root = root.path().join("model-settings");
        let source = ModelFiles { download_models_root: Some(&models_root), ..fixture_files(root.path(), &selected) };
        let (card, gone) = of_listed(&doc, &family, &engine, source, None).unwrap();
        assert!(card.unavailable.is_some_and(|reason| reason.detail.contains(key)));
        let parts = card.model_parts.unwrap();
        let decoder = parts.missing.iter().find(|part| part.slot == "tae").unwrap();
        assert_eq!(decoder.requirement, PartRequirement::Optional);
        assert_eq!(decoder.reason, MissingPartReason::SavedChoiceUnavailable);
        assert!(decoder.download.is_none());
        let request = art_engine_api::Request::new("flux3-klein", art_engine_api::Operation::Create, "a kite", 1024, 1024, 2, 7);
        assert!(matches!(engine.plan(&gone.model, &request), Err(EngineError::MissingFile { path }) if path == key));
        let (automatic, auto) = of_listed(&doc, &family, &engine, fixture_files(root.path(), &families::Folder::new(root.path())), None).unwrap();
        let parts = automatic.model_parts.unwrap();
        assert!(parts.missing.iter().any(|part| part.slot == "tae" && part.reason == MissingPartReason::MissingFile));
        assert!(!matches!(engine.plan(&auto.model, &request), Err(EngineError::MissingFile { path }) if path == key));
    }

    #[test]
    fn a_queued_run_rejects_a_same_length_header_replacement_even_with_a_warm_model() {
        use art_engine_api::{CancelFlag, Operation, Pixels, Progress, Request, Sink};

        struct Quiet;
        impl Sink for Quiet {
            fn progress(&mut self, _progress: Progress) {}
            fn preview(&mut self, _image: &Pixels) {}
        }

        let root = tempfile::tempdir().unwrap();
        let relative = "models/image/encoder.safetensors";
        let path = root.path().join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let before = encoder_bytes(2560, "A");
        let after = encoder_bytes(2560, "B");
        assert_eq!(before.len(), after.len());
        std::fs::write(&path, before).unwrap();

        let engines = Engines::new(root.path());
        let entry = engines.entry(art_engine_mock::ENGINE_ID).unwrap();
        let mut set = entry.own_sets[0].clone();
        set.parts.push(ModelPart { role: Role::TextEncoder, slot: "llm".into(), path: path.clone() });
        let part = PartFile {
            id: format!("local:{relative}"), file: relative.into(), name: "encoder.safetensors".into(),
            bytes: after.len() as u64, role: PartRole::TextEncoder, slot: Some("llm".into()), quant: None,
            presence: Presence::Installed, required: true, selection_id: None,
        };
        let family = families::doc().family("flux3-klein").unwrap();
        let local = local_expectations(family, &mut [part], root.path());
        assert_eq!(local.len(), 1);
        let model = Model::new(entry.id.clone(), set).with_local_encoders(local);
        let request = Request::new(model.set.family.clone(), Operation::Create, "a red kite", 64, 64, 2, 7);
        let run = || engines.run(&model, &request, &CancelFlag::new(), &mut Quiet);
        assert!(run().is_ok());
        assert_eq!(engines.status().loaded.map(|loaded| loaded.set), Some(model.set.id.clone()));
        std::fs::write(&path, after).unwrap();
        let error = run().unwrap_err();
        assert_eq!(error, encoder_refusal(LOCAL_ENCODER_CHANGED, Path::new(relative)));
        assert_eq!(engines.explain(&model, &request, &error, None)["reason"]["code"], LOCAL_ENCODER_CHANGED);
        assert_eq!(engines.status().loaded.map(|loaded| loaded.set), Some(model.set.id.clone()));

        std::fs::remove_file(&path).unwrap();
        assert_eq!(run().unwrap_err(), EngineError::MissingFile { path: relative.into() });
    }

    #[test]
    fn a_local_encoder_must_be_a_regular_file_in_the_trusted_directory() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join(ENCODER_FOLDER);
        std::fs::create_dir_all(&dir).unwrap();
        let path = Path::new("models/image/../encoder.safetensors");
        std::fs::write(root.path().join("models/encoder.safetensors"), encoder_bytes(2560, "A")).unwrap();
        assert_eq!(read_local_encoder(root.path(), path), Err(encoder_refusal(LOCAL_ENCODER_UNTRUSTED, path)));

        let path = Path::new("models/image/encoder.safetensors");
        std::fs::create_dir(root.path().join(path)).unwrap();
        assert_eq!(read_local_encoder(root.path(), path), Err(encoder_refusal(LOCAL_ENCODER_UNTRUSTED, path)));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_compatible_encoder_outside_the_trusted_directory_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let dir = root.path().join(ENCODER_FOLDER);
        std::fs::create_dir_all(&dir).unwrap();
        let original = outside.path().join("encoder.safetensors");
        std::fs::write(&original, encoder_bytes(2560, "A")).unwrap();
        let path = Path::new("models/image/encoder.safetensors");
        std::os::unix::fs::symlink(original, root.path().join(path)).unwrap();
        assert_eq!(read_local_encoder(root.path(), path), Err(encoder_refusal(LOCAL_ENCODER_UNTRUSTED, path)));
    }

    #[test]
    fn generation_drops_an_unrecognised_encoder_and_uses_the_resolved_local_part() {
        let doc = families::doc();
        let family = doc.family("flux3-klein").unwrap();
        let part = PartFile {
            id: "occupied".into(), name: "occupied".into(), role: PartRole::TextEncoder, slot: Some("llm".into()),
            quant: None, bytes: 500, file: "models/image/occupied.gguf".into(), presence: Presence::Unrecognised, required: true, selection_id: None,
        };
        let root = std::path::Path::new("root");
        assert!(resolved_parts(family, std::slice::from_ref(&part), root).is_empty());

        let matched = PartFile { id: "local:models/image/matched.safetensors".into(), file: "models/image/matched.safetensors".into(), presence: Presence::Installed, ..part };
        let files = std::slice::from_ref(&matched);
        let parts = resolved_parts(family, files, root);
        assert_eq!(parts.len(), 1);
        assert_eq!((parts[0].role, parts[0].slot.as_str()), (Role::TextEncoder, "llm"));
        assert_eq!(parts[0].path, root.join(&matched.file));
        let local_id = set_id(family, files, root, &[]);
        let slot = family.slots.iter().find(|slot| slot.slot == "llm").unwrap();
        let registered = |index: usize| PartFile { id: slot.files[index].clone(), ..matched.clone() };
        assert_eq!(set_id(family, &[registered(0)], root, &[]), family.id);
        let alternate = set_id(family, &[registered(1)], root, &[]);
        assert_ne!(alternate, family.id);
        assert_ne!(alternate, local_id);
    }

    use super::*;

    #[test]
    fn every_card_resolves_to_its_engine_and_family() {
        let engines = Engines::bare();
        let cards = cards(&engines);
        let own = cards.iter().find(|card| card.engine == art_engine_mock::ENGINE_ID).expect("the test engine brings a model in tests");
        let wire = serde_json::to_value(own).unwrap();
        assert!(wire.get("model_parts").is_none());
        assert_eq!(wire["id"].as_str(), Some(own.id.as_str()));
        assert!(wire.get("components").is_some());
        assert!(wire.get("unavailable").is_some());
        for card in cards {
            let resolved = resolve(&engines, &card.id).unwrap();
            assert_eq!((resolved.model.engine, resolved.family.id), (card.engine, card.family));
        }
        assert!(resolve(&engines, "no-such-model").is_none());
    }

    #[test]
    fn part_diagnostics_follow_the_effective_quant_and_only_its_family() {
        let root = tempfile::tempdir().unwrap();
        let mut doc = families::doc().clone();
        let mut flux = doc.family("flux3-klein").unwrap().clone();
        let encoder = flux.slots.iter_mut().find(|slot| slot.slot == "llm").unwrap();
        encoder.files.truncate(1);
        let occupied = root.path().join(&doc.file(&encoder.files[0]).unwrap().dest);
        std::fs::create_dir_all(occupied.parent().unwrap()).unwrap();
        std::fs::write(&occupied, b"not an encoder").unwrap();
        for quant in ["Q4_K_M", "Q8_0"] {
            let file = &flux.variants.iter().find(|variant| variant.quant == quant).unwrap().files["diffusion_model"];
            let entry = doc.files.iter_mut().find(|entry| &entry.id == file).unwrap();
            std::fs::write(root.path().join(&entry.dest), b"weight").unwrap();
            entry.bytes = 6;
        }

        let engines = Engines::bare();
        let disk = families::Folder::new(root.path());
        let models_root = root.path().join("model-settings");
        let source = ModelFiles { download_models_root: Some(&models_root), ..fixture_files(root.path(), &disk) };
        let (card, resolved) = of_listed(&doc, &flux, &engines, source, Some("Q8_0")).unwrap();
        let other = doc.family("krea2-turbo").unwrap();
        let (other_card, _) = of_listed(&doc, other, &engines, source, None).unwrap();
        let body = serde_json::to_value(&card).unwrap();
        let parts = card.model_parts.unwrap();
        assert_eq!(parts.quant, "Q8_0");
        assert_eq!(resolved.quant.as_deref(), Some(parts.quant.as_str()));
        assert_eq!(
            parts.missing.iter().map(|one| (one.slot.as_str(), one.requirement, one.reason)).collect::<Vec<_>>(),
            [
                ("llm", PartRequirement::Required, MissingPartReason::Unrecognised),
                ("vae", PartRequirement::OneOf, MissingPartReason::MissingFile),
                ("tae", PartRequirement::Optional, MissingPartReason::MissingFile),
            ],
        );
        let other_parts = other_card.model_parts.unwrap();
        assert_eq!(other_parts.quant, "Q4_K_M");
        assert!(other_parts.missing.iter().any(|part| part.slot == "diffusion_model"));
        assert!(other_parts.missing.iter().all(|part| part.slot != "tae"));
        assert_eq!(body["model_parts"]["quant"], "Q8_0");
        let missing = body["model_parts"]["missing"].as_array().unwrap();
        assert_eq!(missing[0]["role"], "text_encoder");
        assert_eq!(missing[0]["requirement"], "required");
        assert_eq!(missing[0]["reason"], "unrecognised");
        assert_eq!(missing[1]["requirement"], "one_of");
        assert!(!missing[0]["label"].as_str().unwrap().is_empty());
        assert!(missing[0].get("download").is_some_and(serde_json::Value::is_null));
        for (part, id) in [(1, "image-vae-flux2"), (2, "image-tae-flux2")] {
            assert_eq!(missing[part]["download"], serde_json::json!({
                "family": "flux3-klein", "quant": "Q8_0", "only": [id], "bytes": doc.file(id).unwrap().bytes
            }));
        }
        assert_eq!(body["unavailable"]["code"], "not_installed");

        crate::engines::selection::set_selection(&models_root, "offline", "on").unwrap();
        let (offline, _) = of_listed(&doc, &flux, &engines, source, Some("Q8_0")).unwrap();
        assert!(offline.model_parts.unwrap().missing.iter().all(|part| part.download.is_none()));
    }

    #[test]
    fn a_listed_model_whose_files_are_not_on_the_disk_says_what_is_missing() {
        let engines = Engines::bare();
        let card = cards(&engines).into_iter().find(|card| card.id == "krea2-turbo").unwrap();
        let unavailable = card.unavailable.unwrap();
        assert_eq!(unavailable.code, "not_installed");
        assert!(unavailable.detail.contains("krea2"));
        assert!(!card.components.is_empty());
    }

    #[test]
    fn the_catalogue_names_engines_families_and_downloads_that_exist() {
        let engines = Engines::bare();
        let downloads: Vec<&str> = crate::setup::manifest().iter().map(|component| component.id).collect();
        let doc = families::doc();
        let disk = families::Folder::new(engines.root());
        let source = fixture_files(engines.root(), &disk);
        for id in ["krea2-turbo", "flux3-klein"] {
            let listed = doc.family(id).unwrap();
            let (card, _) = of_listed(doc, listed, &engines, source, None).unwrap_or_else(|| panic!("{id}: no engine {} offers it", listed.engine));
            for component in &card.components {
                assert!(!cfg!(windows) && component.starts_with("sd-engine") || downloads.contains(&component.as_str()), "{id}: {component} is not in the manifest of downloads");
            }
        }
        for file in &doc.files {
            assert!(downloads.contains(&file.id.as_str()), "{} is not in the manifest of downloads", file.id);
        }
    }

    #[test]
    fn a_model_keeps_running_on_a_file_a_newer_catalogue_calls_outdated() {
        let engines = Engines::bare();
        let root = tempfile::tempdir().unwrap();
        let mut doc = families::doc().clone();
        let listed = doc.family("krea2-turbo").unwrap().clone();
        let small = |doc: &mut Doc, id: &str, bytes: u64| doc.files.iter_mut().find(|file| file.id == id).unwrap().bytes = bytes;
        for (id, bytes) in [("image-krea2-turbo", 7), ("image-encoder-qwen3-vl-4b", 5), ("image-vae-wan21", 3)] {
            small(&mut doc, id, bytes);
            let dest = root.path().join(&doc.file(id).unwrap().dest);
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::write(dest, vec![0u8; bytes as usize]).unwrap();
        }
        let parts = |doc: &Doc| of_listed(doc, &listed, &engines, fixture_files(root.path(), &families::Folder::new(root.path())), None).unwrap().1.model.set.parts.len();
        assert_eq!(parts(&doc), 3);
        // the next revision of the catalogue pins another build of the model: the file on disk is still the model
        small(&mut doc, "image-krea2-turbo", 9);
        let (card, resolved) = of_listed(&doc, &listed, &engines, fixture_files(root.path(), &families::Folder::new(root.path())), None).unwrap();
        assert_eq!(resolved.model.set.parts.len(), 3);
        assert!(card.unavailable.as_ref().is_none_or(|reason| !reason.detail.contains("krea2-turbo-Q4_K_M.gguf")), "{:?}", card.unavailable);
        // a model whose file is not there at all still says so
        std::fs::remove_file(root.path().join("models/image/krea2-turbo-Q4_K_M.gguf")).unwrap();
        let (card, _) = of_listed(&doc, &listed, &engines, fixture_files(root.path(), &families::Folder::new(root.path())), None).unwrap();
        assert!(card.unavailable.is_some_and(|reason| reason.code == "not_installed" && reason.detail.contains("krea2-turbo-Q4_K_M.gguf")));
    }

    /// A data folder holding exactly the named files of the catalogue, at their lengths.
    struct Holding(std::collections::HashMap<String, u64>);

    impl families::Disk for Holding {
        fn len(&self, dest: &str) -> Option<u64> {
            self.0.get(dest).copied()
        }

        fn sha256(&self, _dest: &str) -> Option<String> {
            None
        }
    }

    #[test]
    fn inpaint_method_follows_resolved_files_and_never_automatically_offers_cloud() {
        let engines = Engines::bare();
        let root = tempfile::tempdir().unwrap();
        let doc = families::doc();
        let disk = Holding(doc.files.iter().map(|file| (file.dest.clone(), file.bytes)).collect());
        for id in ["fibo2-dev", "fibo2-edit-turbo", "krea2-turbo", "p-h3-image", "minimax-h3-image"] {
            let family = doc.family(id).unwrap();
            let (mut card, resolved) = of_listed(doc, family, &engines, fixture_files(root.path(), &disk), None).unwrap();
            let mut set = resolved.model.set;
            card.unavailable = None; // mock an installed runtime, not a particular GPU
            let expected = match id {
                "krea2-turbo" => InpaintMethod::Latent,
                "p-h3-image" | "minimax-h3-image" => InpaintMethod::Software,
                _ => InpaintMethod::Dedicated,
            };
            assert_eq!(inpaint_method(&card, &set), Some(expected), "{id}");
            if expected == InpaintMethod::Dedicated {
                set.parts.retain(|part| part.slot != "llm_vision");
                assert_eq!(inpaint_method(&card, &set), Some(InpaintMethod::Latent));
            }
            card.unavailable = Some(Unavailable { code: "not_installed".into(), detail: String::new() });
            assert_eq!(inpaint_method(&card, &set), None);
            card.unavailable = None;
            card.place = Place::Cloud;
            assert_eq!(inpaint_method(&card, &set), None);
        }
    }

    #[test]
    fn explicit_reference_offers_are_separate_from_ordinary_model_downloads() {
        let root = tempfile::tempdir().unwrap();
        let models_root = root.path().join("models");
        let doc = families::doc();
        let mut disk = Holding(HashMap::new());
        let mut add = |id: &str| {
            let file = doc.file(id).unwrap();
            disk.0.insert(file.dest.clone(), file.bytes);
        };
        add("image-encoder-qwen3-vl-4b");
        add("image-encoder-qwen3-vl-8b-ablit-q4_k_m");
        let offered = |id: &str, disk: &Holding| {
            let family = doc.family(id).unwrap();
            let chosen = families::pick(doc, family, 0, disk, None).unwrap().chosen;
            let files = families::files_of(doc, family, &chosen, disk);
            reference_downloads(doc, family, &files, root.path(), &models_root, &chosen.variant.quant)
                .into_iter().map(|o| o.download.only[0].clone()).collect::<Vec<_>>()
        };
        assert!(offered("flux3-klein", &disk).is_empty());
        assert_eq!(offered("krea2-turbo", &disk), [families::KREA_PROJECTOR, families::KREA_STYLE]);
        assert_eq!(offered("qwen-image-21-uncensored", &disk), ["image-projector-qwen3-vl-8b-ablit"]);
        let projector = doc.file("image-projector-qwen3-vl-8b").unwrap();
        disk.0.insert(projector.dest.clone(), projector.bytes);
        assert!(offered("qwen-image-21-uncensored", &disk).is_empty(), "don't duplicate an installed compatible projector");
        std::fs::create_dir_all(models_root.join("image")).unwrap();
        for id in [families::KREA_PROJECTOR, families::KREA_STYLE] {
            std::fs::write(root.path().join(&doc.file(id).unwrap().dest), b"occupied").unwrap();
        }
        assert!(offered("krea2-turbo", &disk).is_empty());
    }

    #[test]
    fn krea_style_slots_are_request_scoped_and_do_not_use_identity_edit() {
        let doc = families::doc();
        let mut disk = Holding(doc.files.iter().map(|file| (file.dest.clone(), file.bytes)).collect());
        let root = Path::new("fixture");
        let base = Model::new("sdcpp".into(), ModelSet { family: "krea2-turbo".into(), id: "krea2-turbo@local".into(), parts: vec![] });
        let plain = reference_parts(&base, root, false, &disk);
        assert!(plain.set.parts.is_empty());
        assert_eq!(plain.set.id, base.set.id);
        let style = reference_parts(&base, root, true, &disk);
        assert_ne!(style.set.id, plain.set.id);
        assert_eq!(style.set.parts.iter().map(|p| p.slot.as_str()).collect::<Vec<_>>(), ["llm_vision", "krea_style_lora"]);
        let lora = doc.file(families::KREA_STYLE).unwrap();
        assert_eq!(style.set.parts[1].path, root.join(&lora.dest));
        let repeated = reference_parts(&style, root, true, &disk);
        assert_eq!(repeated.set.id, style.set.id);
        assert_eq!(repeated.set.parts.len(), 2);
        disk.0.insert(lora.dest.clone(), 1);
        let partial = reference_parts(&base, root, true, &disk);
        assert_eq!(partial.set.parts.len(), 1);
        assert_eq!(partial.set.parts[0].slot, "llm_vision");
        assert_ne!(partial.set.id, style.set.id);
        disk.0.remove(&doc.file(families::KREA_PROJECTOR).unwrap().dest);
        assert!(reference_parts(&base, root, true, &disk).set.parts.is_empty());
    }

    #[test]
    fn under_a_limit_the_smaller_quantization_is_offered_against_the_one_in_use() {
        const GIB: u64 = 1 << 30;
        let doc = families::doc();
        let listed = doc.family("qwen-image-21-turbo").unwrap();
        let other_quants = |id: &str| id.starts_with("image-qwen-image-21-turbo-") && !id.ends_with("q8_0") && !id.ends_with("q4_k_s");
        let disk = Holding(doc.files.iter().filter(|file| !other_quants(&file.id)).map(|file| (file.dest.clone(), file.bytes)).collect());
        let largest = families::pick(doc, listed, 24 * GIB, &disk, None).unwrap();
        assert_eq!(largest.chosen.variant.quant, "Q8_0", "the person's card holds the largest installed quantization");
        let holds = |vram: u64, quant: &str| families::pick(doc, listed, vram, &disk, Some(quant)).is_some_and(|picked| matches!(picked.fit, families::Fit::Fits | families::Fit::FitsWithSwap));
        let limit = (4..24).map(|gigabytes| gigabytes * GIB).find(|vram| !holds(*vram, "Q8_0") && holds(*vram, "Q4_K_S")).expect("a card that holds Q4_K_S and not Q8_0");
        let offered = smaller_quant_of(doc, listed, &disk, 24 * GIB, limit, None, false).expect("a smaller quantization fits the limited card");
        let q8 = doc.file("image-qwen-image-21-turbo-q8_0").unwrap().bytes;
        assert!(offered.bytes < q8, "{offered:?}");
        assert_eq!(offered.family, "qwen-image-21-turbo");
        let judged_under_the_limit = smaller_quant_of(doc, listed, &disk, limit, limit, None, false);
        assert_ne!(judged_under_the_limit.map(|quant| quant.quant), Some(offered.quant.clone()), "judging the one in use under the limit would hide this exit");

        // the click chose it: the model runs with it, and the exit is not offered again
        let exit = crate::engines::Exit::quant(offered.clone());
        let setting = exit.setting.expect("the exit chooses the quantization");
        assert_eq!((setting.key.as_str(), setting.value.as_str()), ("quant.qwen-image-21-turbo", offered.quant.as_str()));
        assert!(crate::engines::selection::is_selection_key(&setting.key) && crate::engines::selection::is_selection_value(&setting.key, &setting.value));
        assert!(!crate::engines::selection::is_selection_value(&setting.key, "Q9_X") && !crate::engines::selection::is_selection_key("quant.no-such-family"));
        let selection = serde_json::json!({ "quant.qwen-image-21-turbo": offered.quant });
        let chosen = chosen_quant(&selection, "qwen-image-21-turbo");
        assert_eq!(chosen_quant(&serde_json::json!({ "quant.qwen-image-21-turbo": "auto" }), "qwen-image-21-turbo"), None);

        // while its files are on their way the model runs as it is, and the exit is not offered twice
        let mut on_disk = disk.0.clone();
        if !offered.installed {
            assert_eq!(families::in_use(doc, listed, 24 * GIB, &disk, chosen.as_deref()).unwrap().chosen.variant.quant, "Q8_0");
            let again = smaller_quant_of(doc, listed, &disk, 24 * GIB, limit, chosen.as_deref(), false);
            assert_ne!(again.map(|quant| quant.quant), Some(offered.quant.clone()));
            let files = &listed.variants.iter().find(|variant| variant.quant == offered.quant).unwrap().files;
            on_disk.extend(files.values().map(|id| doc.file(id).unwrap()).map(|file| (file.dest.clone(), file.bytes)));
        }
        // once they are, the unlimited card no longer swaps the choice for the larger quantization on disk
        let downloaded = Holding(on_disk);
        assert_eq!(families::in_use(doc, listed, 24 * GIB, &downloaded, chosen.as_deref()).unwrap().chosen.variant.quant, offered.quant);
        let next = smaller_quant_of(doc, listed, &downloaded, 24 * GIB, limit, chosen.as_deref(), false);
        assert!(next.as_ref().is_none_or(|quant| quant.bytes < offered.bytes), "{next:?}");
    }

    #[test]
    fn a_model_larger_than_the_limited_card_offers_only_ram_and_smaller_quant() {
        const GIB: u64 = 1 << 30;
        let doc = families::doc();
        let listed = doc.family("qwen-image-21-turbo").unwrap();
        let disk = Holding(doc.files.iter().map(|file| (file.dest.clone(), file.bytes)).collect());
        let holds = |vram: u64, quant: &str| families::pick(doc, listed, vram, &disk, Some(quant)).is_some_and(|picked| matches!(picked.fit, families::Fit::Fits | families::Fit::FitsWithSwap));
        let largest = families::pick(doc, listed, 48 * GIB, &disk, None).unwrap().chosen.variant.quant.clone();
        let limit = (4..48).map(|gigabytes| gigabytes * GIB).find(|vram| !holds(*vram, &largest) && listed.variants.iter().any(|variant| holds(*vram, &variant.quant))).expect("a limit under which only a smaller quantization fits");

        let data = tempfile::tempdir().unwrap();
        let models_root = crate::app::models_root(data.path());
        crate::engines::selection::set_selection(&models_root, "vram_limit_mb", &(limit >> 20).to_string()).unwrap();
        let engines = crate::engines::heavy_bench(limit + 4 * GIB, 48 * GIB, &models_root);
        assert_eq!((engines.card_for_choice(), engines.card_for_fit()), (48 * GIB, limit));
        let entry = engines.entry(crate::engines::testing::HEAVY).unwrap();
        let model = Model::new(entry.id.clone(), entry.own_sets[0].clone());
        let request = art_engine_api::Request::new(model.set.family.clone(), art_engine_api::Operation::Create, "a red kite", 1024, 1024, 4, 7);

        let auto = engines.plan(&model, &request).unwrap();
        assert!(auto.problems.is_empty(), "automatic offload must not block generation");
        // Check advice only when the user explicitly selected GPU-only placement.
        crate::engines::selection::set_selection(&models_root, "memory_mode", "auto").unwrap();
        let mut advised = engines.plan(&model, &request).unwrap();
        let quant = smaller_quant_of(doc, listed, &disk, engines.card_for_choice(), engines.card_for_fit(), None, false);
        assert!(quant.as_ref().is_some_and(|quant| quant.installed), "{quant:?}");
        with_smaller_quant(&mut advised.problems, quant);
        assert_eq!(advised.problems.len(), 1, "Create · 1 problem");
        let problem = &advised.problems[0];
        assert_eq!((problem.code, problem.blocks, problem.memory, problem.when), ("model_larger_than_card", true, "card", "loading"));
        let exits: Vec<&str> = problem.exits.iter().map(|exit| exit.kind).collect();
        assert_eq!(exits, ["weights_to_ram", "smaller_quant"]);
        let keys: Vec<&str> = problem.exits.iter().filter_map(|exit| exit.setting.as_ref()).map(|setting| setting.key.as_str()).collect();
        assert_eq!(keys, ["memory_mode", "quant.qwen-image-21-turbo"], "each way out is a setting a click sets");
    }

    #[test]
    fn with_full_weights_the_smaller_quantization_way_out_changes_what_runs() {
        const GIB: u64 = 1 << 30;
        const FAMILY: &str = "qwen-image-21-turbo";
        const Q8: &str = "image-qwen-image-21-turbo-q8_0";
        const F16: &str = "image-qwen-image-21-turbo-f16";
        let mut doc = families::doc().clone();
        let mut full = doc.file(Q8).unwrap().clone();
        full.id = F16.into();
        full.quant = Some("F16".into());
        full.bytes *= 2;
        full.dest = "models/image/qwen-image-21-turbo-F16.safetensors".into();
        full.replaces.clear();
        let family = doc.families.iter_mut().find(|listed| listed.id == FAMILY).unwrap();
        let mut variant = family.variants.iter().find(|variant| variant.quant == "Q8_0").unwrap().clone();
        variant.quant = "F16".into();
        variant.files.values_mut().filter(|id| id.as_str() == Q8).for_each(|id| *id = F16.into());
        family.variants.push(variant);
        doc.files.push(full);
        let doc = doc;
        let listed = doc.family(FAMILY).unwrap();
        let quantized = |id: &str| id.starts_with("image-qwen-image-21-turbo-") && id != F16;
        let disk = Holding(doc.files.iter().filter(|file| !quantized(&file.id)).map(|file| (file.dest.clone(), file.bytes)).collect());

        // full weights chosen in the settings and on disk: the model runs them
        let runs = |disk: &Holding, chosen: Option<&str>| listed.running(&doc, 48 * GIB, disk, chosen, true).unwrap().chosen.variant.quant.clone();
        assert_eq!(runs(&disk, None), "F16");
        let bytes_of = |quant: &str| listed.variants.iter().find(|variant| variant.quant == quant).unwrap().files.values().filter_map(|id| doc.file(id)).map(|file| file.bytes).sum::<u64>();
        let holds = |vram: u64, quant: &str| families::pick(&doc, listed, vram, &disk, Some(quant)).is_some_and(|picked| matches!(picked.fit, families::Fit::Fits | families::Fit::FitsWithSwap));
        let limit = (4..64).map(|gigabytes| gigabytes * GIB).find(|vram| !holds(*vram, "F16") && holds(*vram, "Q8_0")).expect("a card that holds Q8_0 and not the full weights");
        let offered = smaller_quant_of(&doc, listed, &disk, 48 * GIB, limit, None, true).expect("a quantization smaller than the full weights fits the limited card");
        assert!(offered.bytes < bytes_of("F16") && !offered.installed, "{offered:?}");

        // the click sets quant.<family>; once its files are on disk the model runs that quantization, not the full weights
        let setting = crate::engines::Exit::quant(offered.clone()).setting.expect("the exit chooses the quantization");
        let mut selection = serde_json::Map::new();
        selection.insert(setting.key.clone(), serde_json::Value::String(setting.value.clone()));
        let chosen = chosen_quant(&serde_json::Value::Object(selection), FAMILY);
        assert_eq!(chosen.as_deref(), Some(offered.quant.as_str()));
        assert_eq!(runs(&disk, chosen.as_deref()), "F16", "until its files land the model runs as it is");
        let mut on_disk = disk.0.clone();
        let files = &listed.variants.iter().find(|variant| variant.quant == offered.quant).unwrap().files;
        on_disk.extend(files.values().map(|id| doc.file(id).unwrap()).map(|file| (file.dest.clone(), file.bytes)));
        let downloaded = Holding(on_disk);
        assert_eq!(runs(&downloaded, chosen.as_deref()), offered.quant, "the way out changed what runs");
        let next = smaller_quant_of(&doc, listed, &downloaded, 48 * GIB, limit, chosen.as_deref(), true);
        assert!(next.as_ref().is_none_or(|quant| quant.bytes < offered.bytes), "{next:?}");
    }

    #[test]
    fn an_nvidia_card_the_cuda_build_runs_on_takes_it_and_every_other_card_takes_vulkan() {
        use art_engine_api::BackendId;
        use crate::engines::builds::Build;
        use crate::engines::hw::CudaBuild;

        let id = art_engine_sdcpp::ENGINE_ID;
        let builds = [
            Build { engine: id, component: "sd-engine-cuda12", backend: BackendId::Cuda12, dir: "models/engine/sd-cuda12", beside: &["models/cuda12-runtime"], needs: &["cuda12-cudart-linux", "cuda12-cublas-linux"], version: "4da3dd9" },
            Build { engine: id, component: "sd-engine-vulkan", backend: BackendId::Vulkan, dir: "models/engine/sd-vulkan", beside: &[], needs: &[], version: "4da3dd9" },
            Build { engine: id, component: "sd-engine-cpu", backend: BackendId::Cpu, dir: "models/engine/sd-cpu", beside: &[], needs: &[], version: "4da3dd9" },
        ];
        let with_cuda = ["sd-engine-vulkan", "sd-engine-cuda12", "cuda12-cudart-linux", "cuda12-cublas-linux", "sd-engine-cpu"];
        assert_eq!(engine_downloads_from(id, &builds, &with_cuda, Some(CudaBuild::Cuda13)), ["sd-engine-cuda12", "cuda12-cudart-linux", "cuda12-cublas-linux"]);
        assert_eq!(engine_downloads_from(id, &builds, &with_cuda, Some(CudaBuild::Cuda12)), ["sd-engine-cuda12", "cuda12-cudart-linux", "cuda12-cublas-linux"]);
        assert_eq!(engine_downloads_from(id, &builds, &with_cuda, None), ["sd-engine-vulkan"]);
        assert_eq!(engine_downloads_from(id, &builds, &["sd-engine-vulkan"], Some(CudaBuild::Cuda12)), ["sd-engine-vulkan"]);
        assert_eq!(engine_downloads_from(id, &builds, &["sd-engine-cpu"], None), ["sd-engine-cpu"]);
        assert!(engine_downloads_from("another", &builds, &with_cuda, Some(CudaBuild::Cuda12)).is_empty());

        let mac_builds = [
            Build { engine: id, component: "sd-engine-metal", backend: BackendId::Metal, dir: "models/engine/sd-metal", beside: &[], needs: &[], version: "4da3dd9" },
        ];
        assert_eq!(engine_downloads_from(id, &mac_builds, &["sd-engine-metal"], None), ["sd-engine-metal"]);
    }
}
