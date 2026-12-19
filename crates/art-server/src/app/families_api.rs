//! HTTP adapters of the catalogue of families: what the catalogue offers and what of it is on this computer, an
//! install of everything a model or a set is missing, and a refresh of the catalogue from the network.

use std::path::Path;
use std::sync::Arc;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::http::joined;
use super::setup_api::install_error_response;
use super::Downloads;
use crate::engines::Engines;
use crate::families::{self, Doc, Folder, PartFile, Refused, Runs};
use crate::setup::{self, DlError, Replacement};
use crate::AppState;

/// What the engines of this build run, read from their manifests.
pub(super) struct EngineRuns {
    /// Keep engine identity so equally named families cannot borrow defaults from another adapter.
    families: Vec<art_engine_api::EngineManifest>,
    upscales: bool,
}

impl EngineRuns {
    pub(super) fn of(engines: &Engines) -> Self {
        EngineRuns {
            families: engines.entries().iter().map(|entry| entry.engine.describe()).collect(),
            upscales: engines.upscaler_engine().is_some(),
        }
    }
}

impl Runs for EngineRuns {
    fn profile(&self, engine: &str, family: &str) -> Option<&art_engine_api::Defaults> {
        self.families.iter().find(|manifest| manifest.id == engine)?.family(family).map(|family| &family.defaults)
    }

    fn family(&self, family: &str) -> bool {
        self.families.iter().any(|manifest| manifest.family(family).is_some())
    }

    fn lora(&self, family: &str) -> bool {
        self.families.iter().any(|manifest| manifest.family(family).is_some_and(|entry| entry.caps.lora))
    }

    fn upscale(&self) -> bool {
        self.upscales
    }
}

#[cfg(test)]
pub(super) struct SelectionFixture {
    doc: Doc,
    evidence: String,
}

fn overview(state: &AppState, #[cfg(test)] fixture: Option<&SelectionFixture>) -> Result<Value, String> {
    let network = families::network(&state.models_root);
    let store = families::store();
    let loaded = store.current();
    let disk = Folder::new(&state.repo_root);
    let selection = crate::engines::selection::load_selection(&state.models_root);
    let chosen = |family: &str| crate::models::chosen_quant(&selection, family);
    let cards = families::Cards { choice: state.engines.card_for_choice(), fit: state.engines.card_for_fit() };
    let runs = EngineRuns::of(&state.engines);
    let mut view = families::overview(loaded, store.refreshes(), cards, &disk, &runs, &chosen);
    let configured = Folder::new(&state.repo_root).with_selection(&selection);
    let doc = loaded.doc;
    let evidence = None;
    #[cfg(test)]
    let (doc, evidence) = fixture.map_or((doc, evidence), |fixture| (&fixture.doc, Some(fixture.evidence.as_str())));
    view.add_selection(doc, cards, &configured, &runs, &chosen, state.engines.rules().weights == crate::engines::rules::Weights::Full, evidence)?;
    let mut answer = json!(view);
    for family in answer["families"].as_array_mut().into_iter().flatten() {
        let measured = family["id"].as_str().and_then(|id| crate::models::resolve(&state.engines, id)).and_then(|model| {
            let defaults = &model.family.defaults;
            state.engines.measured_seconds(&model.model.set, defaults.width as u64 * defaults.height as u64, defaults.steps)
        });
        family["seconds_per_picture"] = json!(measured);
    }
    answer["card_limited"] = json!(state.engines.rules().limit_bytes.is_some());
    answer["on_disk_bytes"] = json!(store.current().doc.files.iter().filter(|file| families::presence(file, &disk) != families::Presence::Missing).map(|file| file.bytes).sum::<u64>());
    answer["free_bytes"] = json!(crate::setup::free_bytes(&state.models_root));
    answer["url"] = json!(families::bare_address(&network.url));
    answer["offline"] = json!(network.offline);
    Ok(answer)
}

/// GET /families — the catalogue: every family with its quantizations, parts, files on disk and missing, the
/// quantization for this card with the reason, the sets with "N of M files", the weight formats in plain words.
pub(super) async fn list(
    State(state): State<AppState>,
    #[cfg(test)] fixture: Option<axum::Extension<Arc<SelectionFixture>>>,
) -> Response {
    match joined(tokio::task::spawn_blocking(move || overview(&state, #[cfg(test)] fixture.as_ref().map(|fixture| fixture.0.as_ref()))).await) {
        Ok(Ok(answer)) => Json(answer).into_response(),
        Ok(Err(detail)) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({
            "error": "selection_evidence_invalid", "code": "selection_evidence_invalid",
            "detail": t!("families-refused", code = "selection_evidence_invalid", detail = detail),
        }))).into_response(),
        Err(response) => response,
    }
}

enum Failure {
    Refused(StatusCode, &'static str, String),
    Download(DlError),
}

fn refused(status: StatusCode, code: &'static str, detail: String) -> Failure {
    Failure::Refused(status, code, detail)
}

/// What an install names: a family and a set may share an id, so the request says which it means.
#[derive(Clone, Copy)]
enum Target<'a> {
    Family(&'a str),
    Set(&'a str),
}

/// The families of a target; none when the catalogue has no such family or set.
fn members<'d>(doc: &'d Doc, target: Target<'_>) -> Option<Vec<&'d families::Family>> {
    match target {
        Target::Family(id) => doc.family(id).map(|family| vec![family]),
        Target::Set(id) => doc.set(id).map(|set| set.families.iter().filter_map(|id| doc.family(id)).collect()),
    }
}

/// The files an install of `target` puts on disk: for a family, those of the named quantization, else of the
/// quantization the catalogue view marks as picked (the chosen one once on disk, else the card's choice), on the
/// card `vram` of `Engines::card_for_choice`, so the view and the download it starts agree.
fn wanted(doc: &Doc, target: Target<'_>, quant: Option<&str>, root: &Path, vram: u64, chosen: &dyn Fn(&str) -> Option<String>) -> Result<Vec<PartFile>, Failure> {
    let unknown_quant = |name: &str| refused(StatusCode::BAD_REQUEST, "unknown_quant", t!("families-unknown-quant", family = name.to_string(), quant = quant.unwrap_or_default().to_string()));
    let members = match (target, members(doc, target)) {
        (Target::Family(id) | Target::Set(id), None) => return Err(refused(StatusCode::NOT_FOUND, "unknown_family", t!("families-unknown", id = id.to_string()))),
        (Target::Set(id), Some(_)) if quant.is_some() => return Err(unknown_quant(id)),
        (_, Some(members)) => members,
    };
    let disk = Folder::new(root);
    let mut lists = Vec::new();
    for family in members {
        if family.variants.is_empty() {
            return Err(refused(StatusCode::CONFLICT, "nothing_listed", t!("families-nothing-listed", family = family.name.clone())));
        }
        let picked = match quant {
            Some(_) => families::pick(doc, family, vram, &disk, quant),
            None => families::in_use(doc, family, vram, &disk, chosen(&family.id).as_deref()),
        };
        let picked = picked.ok_or_else(|| unknown_quant(&family.name))?;
        lists.push(families::files_of(doc, family, &picked.chosen, &disk));
    }
    Ok(families::union(lists))
}

fn wanted_install_files(doc: &Doc, target: Target<'_>, quant: Option<&str>, root: &Path, vram: u64, chosen: &dyn Fn(&str) -> Option<String>, only: Option<&[String]>) -> Result<Vec<PartFile>, Failure> {
    let mut files = wanted(doc, target, quant, root, vram, chosen)?;
    // A single optional download is consented to separately, never added to an ordinary set install.
    if let (Target::Family(id), Some(only)) = (target, only) {
        let disk = Folder::new(root);
        for extra in doc.family(id).into_iter().flat_map(|family| &family.extras) {
            if !extra.default && only.contains(&extra.file) && !files.iter().any(|file| file.id == extra.file) {
                if let Some(file) = doc.file(&extra.file) {
                    files.push(families::part_file(file, None, false, &disk));
                }
            }
        }
    }
    if let Some(unknown) = only.into_iter().flatten().find(|id| !files.iter().any(|file| &file.id == *id)) {
        return Err(refused(StatusCode::BAD_REQUEST, "unknown_file", t!("families-unknown-file", id = unknown.clone())));
    }
    Ok(files)
}

/// The bytes a fresh `{family, quant, only: [file]}` install would fetch for one missing catalogue
/// file now. This is a read of the plan; the install still checks it again when the person starts it.
pub(crate) fn exact_part_download_bytes(doc: &Doc, root: &Path, models_root: &Path, vram: u64, family: &str, quant: &str, file: &str) -> Option<u64> {
    let entry = doc.file(file)?;
    // These are the single-file catalogue entries used by the setup download manifest.
    let listed = families::current().downloads.iter().any(|known| known.id == file && known.files.len() == 1);
    if !listed || families::network(models_root).offline {
        return None;
    }
    let only = [entry.id.clone()];
    let files = wanted_install_files(doc, Target::Family(family), Some(quant), root, vram, &|_| None, Some(&only)).ok()?;
    let plan = families::plan(&files, Some(&only), false);
    if plan.ids.as_slice() != only.as_slice() {
        return None;
    }
    // An occupied destination is not an available one-click download, even if it is not a regular file.
    matches!(std::fs::symlink_metadata(root.join(&entry.dest)), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
        .then_some(plan.bytes)
}

/// The engine builds the models of `target` run on that are not on disk: a model is installed with what runs
/// it.
fn engine_builds(doc: &Doc, target: Target<'_>, root: &Path) -> Vec<String> {
    let manifest = crate::setup::manifest();
    let mut ids: Vec<String> = Vec::new();
    for id in members(doc, target).unwrap_or_default().into_iter().flat_map(|family| crate::models::engine_downloads(&family.engine)) {
        let missing = manifest.iter().find(|component| component.id == id).is_some_and(|component| !crate::setup::component_status(root, component).installed);
        if missing && !ids.iter().any(|known| known == id) {
            ids.push(id.to_string());
        }
    }
    ids
}

type AdmitPromotion = dyn Fn(&families::Store, &Replacement, &mut dyn FnMut() -> Result<(), DlError>) -> Result<(), DlError> + Send + Sync;

#[derive(Clone)]
pub(super) struct ReplacementContext {
    catalogue: Arc<families::Store>,
    admit: Arc<AdmitPromotion>,
    discard: Arc<setup::DiscardPredecessor>,
    #[cfg(test)]
    download_url: Option<String>,
    #[cfg(test)]
    #[allow(clippy::type_complexity)]
    after_stage: Arc<dyn Fn(&Path, &Replacement) + Send + Sync>,
    #[cfg(test)]
    before_record: Arc<dyn Fn() -> Result<(), DlError> + Send + Sync>,
}

fn references_pin(family: &families::Family, id: &str) -> bool {
    family.variants.iter().flat_map(|variant| variant.files.values())
        .chain(family.slots.iter().flat_map(|slot| &slot.files))
        .chain(family.extras.iter().map(|extra| &extra.file))
        .any(|file| file == id)
}

fn replacement_shared(replacement: &Replacement) -> DlError {
    DlError::new("replacement_shared", t!("families-replacement-shared", file = replacement.dest.clone()))
}

fn replacement_family<'a>(doc: &'a Doc, replacement: &Replacement) -> Result<(&'a families::Family, &'a str), DlError> {
    let file = doc.file(&replacement.id).filter(|file| {
        file.dest == replacement.dest && file.sha256 == replacement.next && file.bytes == replacement.next_bytes
            && file.replaces.iter().any(|old| old.bytes == replacement.old_bytes && old.sha256 == replacement.old_sha)
    }).ok_or_else(|| replacement.changed())?;
    let family = doc.family(&replacement.family).filter(|family| references_pin(family, &file.id)).ok_or_else(|| replacement.changed())?;
    let shared_across_sets = doc.sets.iter().filter(|set| set.families.contains(&family.id)).nth(1).is_some();
    if shared_across_sets || doc.families.iter().any(|other| other.id != family.id && references_pin(other, &file.id)) {
        return Err(replacement_shared(replacement));
    }
    Ok((family, &file.url))
}

impl ReplacementContext {
    pub(super) fn replace(&self, root: &Path, replacement: &Replacement, stop: &dyn Fn() -> bool, progress: &setup::ProgressCb) -> Result<(), DlError> {
        let (_, url) = replacement_family(self.catalogue.current().doc, replacement)?;
        #[cfg(test)]
        let url = self.download_url.as_deref().unwrap_or(url);
        setup::stage_replacement(root, replacement, url, stop, progress)?;
        #[cfg(test)]
        (self.after_stage)(root, replacement);
        setup::promote_replacement(root, replacement, url, stop, |publish| {
            // A refusal from an already accepted revision takes precedence over engine contention.
            replacement_family(self.catalogue.current().doc, replacement)?;
            (self.admit)(&self.catalogue, replacement, publish)
        }, &*self.discard, #[cfg(test)] &*self.before_record)
    }
}

fn replacement_in_use(replacement: &Replacement) -> DlError {
    DlError::new("replacement_in_use", t!("families-replacement-in-use", file = replacement.dest.clone()))
}

fn publish_current_replacement(
    catalogue: &families::Store,
    replacement: &Replacement,
    in_use: impl FnOnce(&Doc, &families::Family) -> Result<bool, DlError>,
    publish: &mut dyn FnMut() -> Result<(), DlError>,
) -> Result<(), DlError> {
    catalogue.with_current_doc(|doc| {
        let (family, _) = replacement_family(doc, replacement)?;
        if in_use(doc, family)? {
            return Err(replacement_in_use(replacement));
        }
        publish()
    })
}

fn selected_for_replacement(doc: &Doc, family: &families::Family, replacement: &Replacement, root: &Path, models_root: &Path) -> Result<bool, DlError> {
    let settings = match std::fs::read_to_string(models_root.join("active.json")) {
        Ok(text) => serde_json::from_str::<Value>(&text).ok().filter(Value::is_object).ok_or_else(|| replacement.changed())?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(_) => return Err(replacement.changed()),
    };
    let disk = Folder::new(root).with_selection(&settings);
    if doc.file(&replacement.id).is_some_and(|pin| pin.role == families::PartRole::TextEncoder) {
        let referenced_locally = doc.families.iter().filter(|other| other.id != family.id).any(|other| {
            let quant = crate::models::chosen_quant(&settings, &other.id);
            families::in_use(doc, other, 0, &disk, quant.as_deref()).is_some_and(|picked| {
                picked.chosen.parts.iter().any(|(_, file)| file.file == replacement.dest)
            })
        });
        if referenced_locally {
            return Err(replacement_shared(replacement));
        }
    }
    let quant = crate::models::chosen_quant(&settings, &family.id);
    let pinned_variant = family.variants.iter().any(|variant| {
        Some(variant.quant.as_str()) == quant.as_deref() && variant.files.values().any(|id| id == &replacement.id)
    });
    Ok(pinned_variant || families::pick(doc, family, 0, &disk, quant.as_deref()).is_some_and(|picked| {
        let explicitly_selected = picked.chosen.parts.iter().any(|(slot, file)| {
            file.id == replacement.id && families::Disk::chosen_part(&disk, &family.id, &slot.slot).is_some()
        });
        explicitly_selected || (quant.is_some() && families::files_of(doc, family, &picked.chosen, &disk).iter().any(|file| file.id == replacement.id))
    }))
}

pub(super) fn replacement_context(state: &AppState) -> ReplacementContext {
    let engines = Arc::downgrade(&state.engines);
    let jobs = state.jobs.clone();
    let root = state.repo_root.clone();
    let models_root = state.models_root.clone();
    let runtime = tokio::runtime::Handle::current();
    ReplacementContext {
        catalogue: families::store(),
        admit: Arc::new(move |catalogue, replacement, publish| {
            let engines = engines.upgrade().ok_or_else(|| replacement.changed())?;
            // A weight promotion needs the run lock, not an unmapped engine library.
            engines.while_library_free("", || {
                let _selection = crate::engines::selection::selection_writes();
                let active = runtime.block_on(jobs.list(None));
                let loaded = engines.status().loaded;
                publish_current_replacement(catalogue, replacement, |doc, family| {
                    if loaded.is_some_and(|loaded| loaded.family == family.id)
                        || active.iter().any(|job| {
                            matches!(job["status"].as_str(), Some("queued" | "running"))
                                && job["info"]["model"].as_str().is_some_and(|model| model == family.id)
                        })
                    {
                        return Ok(true);
                    }
                    selected_for_replacement(doc, family, replacement, &root, &models_root)
                }, publish)
            }).map_err(|_| replacement_in_use(replacement))?
        }),
        discard: Arc::new(|paths| trash::delete_all(paths).map_err(|error| error.to_string())),
        #[cfg(test)]
        download_url: None,
        #[cfg(test)]
        after_stage: Arc::new(|_, _| ()),
        #[cfg(test)]
        before_record: Arc::new(|| Ok(())),
    }
}

/// `card` is the one the catalogue view picks on (`Engines::card_for_choice`).
#[allow(clippy::too_many_arguments)]
fn install_now(doc: &Doc, root: &Path, models_root: &Path, downloads: &Downloads, runs: &dyn Runs, card: u64, body: &Value, context: ReplacementContext) -> Result<Value, Failure> {
    let text = |name: &str| body.get(name).and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty());
    let wrong = |field: &str, detail: &str| refused(StatusCode::BAD_REQUEST, "bad_request", t!("engine-bad-request", field = field.to_string(), detail = detail.to_string()));
    if text("family").is_some() && text("set").is_some() {
        return Err(wrong("set", "a family or a set, not both"));
    }
    let Some(target) = text("family").map(Target::Family).or_else(|| text("set").map(Target::Set)) else {
        return Err(refused(StatusCode::BAD_REQUEST, "unknown_family", t!("families-unknown", id = String::new())));
    };
    let only: Option<Vec<String>> = match body.get("only") {
        None | Some(Value::Null) => None,
        Some(Value::Array(ids)) if ids.is_empty() => return Err(wrong("only", "at least one file id")),
        Some(Value::Array(ids)) => Some(ids.iter().map(|id| id.as_str().map(str::to_string)).collect::<Option<Vec<String>>>().ok_or_else(|| wrong("only", "a list of file ids"))?),
        Some(_) => return Err(wrong("only", "a list of file ids")),
    };
    let update = match body.get("update") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(on)) => *on,
        Some(_) => return Err(wrong("update", "true or false")),
    };
    if families::network(models_root).offline {
        return Err(refused(StatusCode::CONFLICT, "offline", t!("families-offline")));
    }
    let selection = crate::engines::selection::load_selection(models_root);
    let chosen = |family: &str| crate::models::chosen_quant(&selection, family);
    let mut files = wanted_install_files(doc, target, text("quant"), root, card, &chosen, only.as_deref())?;
    // a model that installs and will not run is installed all the same, and the answer says so
    let wont_run: Vec<Value> = members(doc, target)
        .unwrap_or_default()
        .into_iter()
        .map(|family| (family, families::family_compat(family, runs)))
        .filter(|(_, compat)| compat.state != families::State::Works)
        .map(|(family, compat)| json!({ "family": family.id, "state": compat.state, "reason": compat.reason, "text": compat.text }))
        .collect();
    let mut replacements = Vec::new();
    if update {
        let target_families = members(doc, target).expect("wanted_install_files checked the target");
        for part in files.iter_mut().filter(|part| only.as_ref().is_none_or(|ids| ids.contains(&part.id))) {
            let Some(file) = doc.file(&part.id) else { continue };
            let possible_predecessor = part.presence == families::Presence::Outdated
                || (part.presence == families::Presence::Installed && file.replaces.iter().any(|old| old.bytes == file.bytes));
            if !possible_predecessor {
                continue;
            }
            let Ok(path) = setup::replacement_file(root, &file.dest) else {
                part.presence = families::Presence::Unrecognised;
                continue;
            };
            let digest = setup::sha256_file(&path, &|| false).map_err(|error| Failure::Download(DlError::new("io", {
                t!("common-read", path = path.display().to_string(), error = error.to_string())
            })))?.expect("a hash that nothing stops ends");
            let bytes = std::fs::metadata(&path).map_err(|error| Failure::Download(DlError::new("io", {
                t!("common-read", path = path.display().to_string(), error = error.to_string())
            })))?.len();
            if bytes == file.bytes && digest == file.sha256 {
                part.presence = families::Presence::Installed;
                continue;
            }
            let Some(old) = file.replaces.iter().find(|old| old.bytes == bytes && old.sha256 == digest) else {
                part.presence = families::Presence::Unrecognised;
                continue;
            };
            let family = target_families.iter().find(|family| references_pin(family, &file.id))
                .ok_or_else(|| Failure::Download(DlError::new("replacement_changed", t!("families-replacement-changed", file = file.dest.clone()))))?;
            let replacement = Replacement {
                id: file.id.clone(), family: family.id.clone(), dest: file.dest.clone(), old_bytes: bytes,
                old_sha: old.sha256.clone(), next: file.sha256.clone(), next_bytes: file.bytes, token: *uuid::Uuid::new_v4().as_bytes(),
            };
            replacement_family(doc, &replacement).map_err(Failure::Download)?;
            if !setup::owns_predecessor(root, &replacement) {
                return Err(Failure::Download(replacement.changed()));
            }
            part.presence = families::Presence::Outdated;
            if !replacements.iter().any(|planned: &Replacement| planned.id == replacement.id) {
                replacements.push(replacement);
            }
        }
    }
    let plan = families::plan(&files, only.as_deref(), update);
    let unrecognised_text = (!plan.unrecognised.is_empty()).then(|| t!("families-unrecognised-file", files = plan.unrecognised.join(", ")));
    let outdated = json!({ "files": plan.outdated, "text": (!plan.outdated.is_empty()).then(|| t!("families-update-needs-consent", files = plan.outdated.join(", "))) });
    let builds = if only.is_some() { Vec::new() } else { engine_builds(doc, target, root) };
    let build_bytes: u64 = crate::setup::manifest().iter().filter(|component| builds.iter().any(|id| id == component.id)).map(|component| component.size).sum();
    let ids: Vec<String> = builds.into_iter().chain(plan.ids.iter().cloned()).collect();
    if ids.is_empty() {
        return match unrecognised_text {
            Some(text) => Err(Failure::Download(DlError::new("unrecognised_file", text).with(json!({ "outdated": plan.outdated, "unrecognised": plan.unrecognised })))),
            None => Ok(json!({ "installed": true, "outdated": outdated, "wont_run": wont_run })),
        };
    }
    let unrecognised = json!({ "files": plan.unrecognised, "text": unrecognised_text });
    let job = if replacements.is_empty() {
        downloads.start_after(ids.clone(), || Ok(()))
    } else {
        downloads.set_replacement_context(context);
        downloads.start_replacements(ids.clone(), replacements)
    };
    let job = job.map_err(Failure::Download)?;
    Ok(json!({ "download": job, "ids": ids, "bytes": plan.bytes + build_bytes, "free_bytes": crate::setup::free_bytes(models_root), "outdated": outdated, "unrecognised": unrecognised, "wont_run": wont_run }))
}

/// POST /families/install `{family | set, quant?, only?, update?}` — downloads everything the model or the set
/// is missing as one job of the downloader: `{download, ids, bytes, free_bytes}`; `{installed: true}` when
/// nothing is missing. `only` narrows it to the named downloads (one missing part; an empty list is refused); `update` also replaces the
/// files that are an earlier revision, which without it are only listed in `outdated`; such a file is read
/// first, and one that is not that revision is left as it is. A file the catalogue does not know at a place of
/// the install is never fetched over: it is named in `unrecognised`, and when nothing else is left to fetch the
/// request is refused with 409 `unrecognised_file`, as `/setup/download` does. `wont_run` names the
/// models of the install that do not work in this build, each with its reason. An error carries its code as
/// `error` and as `code`.
pub(super) async fn install(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    install_body(state, body).await
}

/// The install of `install`, for the routes that start one for the person (the first run's download).
pub(super) async fn install_body(state: AppState, body: Value) -> Response {
    let context = replacement_context(&state);
    let answer = tokio::task::spawn_blocking(move || install_now(families::doc(), &state.repo_root, &state.models_root, &state.downloads, &EngineRuns::of(&state.engines), state.engines.card_for_choice(), &body, context)).await;
    match joined(answer) {
        Ok(Ok(answer)) => Json(answer).into_response(),
        Ok(Err(Failure::Refused(status, code, detail))) => (status, Json(json!({ "error": code, "code": code, "detail": detail }))).into_response(),
        Ok(Err(Failure::Download(error))) if matches!(error.code, "replacement_shared" | "replacement_in_use" | "replacement_changed") => {
            (StatusCode::CONFLICT, Json(json!({ "error": error.code, "code": error.code, "detail": error.detail }))).into_response()
        }
        Ok(Err(Failure::Download(error))) => install_error_response(error),
        Err(response) => response,
    }
}

fn not_taken(refused: &Refused) -> Response {
    let (status, detail) = match refused.code {
        "offline" => (StatusCode::CONFLICT, t!("families-offline")),
        "unreachable" => (StatusCode::BAD_GATEWAY, t!("families-refused", code = refused.code.to_string(), detail = refused.detail.clone())),
        _ => (StatusCode::UNPROCESSABLE_ENTITY, t!("families-refused", code = refused.code.to_string(), detail = refused.detail.clone())),
    };
    (status, Json(json!({ "error": refused.code, "detail": detail, "details": { "code": refused.code, "cause": refused.detail } }))).into_response()
}

/// POST /families/refresh — fetches the catalogue from the address of the settings now: `{taken, revision}`. A
/// document that is not acceptable is refused with its code and the catalogue in use stays.
pub(super) async fn refresh(State(state): State<AppState>) -> Response {
    let models_root = state.models_root.clone();
    match joined(tokio::task::spawn_blocking(move || families::refresh(&models_root)).await) {
        Ok(Ok(taken)) => {
            super::publish(json!({ "changed": "families" }));
            Json(json!({ "taken": taken, "revision": families::doc().revision })).into_response()
        }
        Ok(Err(refused)) => not_taken(&refused),
        Err(response) => response,
    }
}

/// How often the catalogue is refreshed while the program runs.
const REFRESH_EVERY: std::time::Duration = std::time::Duration::from_secs(6 * 60 * 60);

/// Refreshes the catalogue at start and every few hours. Without the network nothing is asked.
pub(super) fn keep_fresh(models_root: std::path::PathBuf) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(REFRESH_EVERY);
        loop {
            tick.tick().await;
            let models_root = models_root.clone();
            match tokio::task::spawn_blocking(move || families::refresh(&models_root)).await {
                Ok(Ok(families::Taken::Newer)) => {
                    super::publish(json!({ "changed": "families" }));
                }
                Ok(_) => {}
                Err(error) => tracing::error!("[ERROR] the refresh of the catalogue failed: {error}"),
            }
        }
    });
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod selection_tests {
    use axum::{body::Body, http::Request, Extension, Router};
    use tower::ServiceExt;

    use super::*;

    async fn krea_rows(app: &Router) -> Vec<Value> {
        let response = app.clone().oneshot(Request::builder().uri("/families")
            .header("host", "127.0.0.1:8798").body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
        let catalogue: Value = serde_json::from_slice(&body).unwrap();
        catalogue["families"].as_array().unwrap().iter().find(|family| family["id"] == "krea2-turbo")
            .unwrap()["selection"].as_array().unwrap().clone()
    }

    fn published_status(row: &Value) -> &str {
        row["platforms"].as_array().unwrap().iter().find(|build| {
            build["release"] == "b0d4b74" && build["build"] == "sd-engine-cuda12"
        }).unwrap()["status"].as_str().unwrap()
    }

    #[tokio::test]
    async fn get_families_matches_only_the_saved_parts_and_published_archive_identity() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("models/image")).unwrap();
        let mut doc = families::Store::shipped().current().doc.clone();
        let family_id = "krea2-turbo";
        let measured_encoder = "image-encoder-qwen3-vl-4b";
        let auto_encoder = "image-encoder-qwen3-vl-4b-q5_k_s";
        let decoder = "image-vae-wan21";
        let components = [("diffusion_model", "image-krea2-turbo"), ("llm", measured_encoder), ("vae", decoder)];
        let family = doc.families.iter_mut().find(|family| family.id == family_id).unwrap();
        let mut alternate = family.variants[0].clone();
        alternate.quant = "Q5_K_S".into();
        family.variants.push(alternate);
        for (id, bytes) in [
            ("image-krea2-turbo", "diffusion"), (measured_encoder, "small encoder"),
            (auto_encoder, "larger encoder fixture"), (decoder, "decoder"),
        ] {
            let pin = doc.files.iter_mut().find(|pin| pin.id == id).unwrap();
            std::fs::write(root.path().join(&pin.dest), bytes).unwrap();
            pin.bytes = bytes.len() as u64;
            pin.sha256 = setup::read_and_keep_sha256(root.path(), &pin.dest, &pin.url).unwrap();
        }
        let family = doc.family(family_id).unwrap();
        let family_engine = family.engine.clone();
        let disk = Folder::new(root.path());
        let picked = families::pick(&doc, family, 0, &disk, Some("Q4_K_M")).unwrap();
        let automatic = families::files_of(&doc, family, &picked.chosen, &disk);
        let auto = automatic.iter().find(|part| part.slot.as_deref() == Some("llm")).unwrap();
        assert_eq!(auto.id, auto_encoder);
        let token = |id| {
            let pin = doc.file(id).unwrap();
            let mut part = auto.clone();
            part.id = pin.id.clone();
            part.bytes = pin.bytes;
            part.token(family_id, "llm", pin.sha256.as_bytes())
        };
        let measured_token = token(measured_encoder);
        let auto_token = token(auto_encoder);
        let encoder_path = root.path().join(&doc.file(measured_encoder).unwrap().dest);
        let decoder_path = root.path().join(&doc.file(decoder).unwrap().dest);
        let encoder_dest = doc.file(measured_encoder).unwrap().dest.clone();
        let no_hash_path = root.path().join(format!("{encoder_dest}.json"));
        let engine = &doc.engines[&family_engine];
        let release = engine.releases.iter().find(|release| release.version == "b0d4b74").unwrap();
        let build = release.builds.iter().find(|build| build.program.id == "sd-engine-cuda12").unwrap();
        let runtimes: std::collections::BTreeMap<_, _> = build.needs.iter().map(|id| {
            (id, &engine.runtimes.iter().find(|runtime| &runtime.id == id).unwrap().sha256)
        }).collect();
        let files: std::collections::BTreeMap<_, _> = components.iter().map(|&(slot, id)| (slot, &doc.file(id).unwrap().sha256)).collect();
        let evidence = json!([{
            "family": family_id, "quant": "Q4_K_M", "files": files,
            "platform": build.platform, "release": release.version, "build": build.program.id,
            "modes": ["create"], "hardware": "Fixture only", "width": 64, "height": 64,
            "source": "https://github.com/timoncool/art-studio/blob/0000000000000000000000000000000000000001/docs/DECISIONS.md#L1-L2",
            "identity": {
                "engine": family_engine, "protocol": release.protocol, "archive_sha256": build.program.sha256,
                "runtimes": runtimes, "component_ids": components.into_iter().collect::<std::collections::BTreeMap<_, _>>()
            }
        }]).to_string();
        let state = AppState::new(root.path());
        let models_root = state.models_root.clone();
        let route = |state: AppState, doc: Doc, evidence: String| {
            crate::build_router(state).layer(Extension(Arc::new(SelectionFixture { doc, evidence })))
        };
        let app = route(state.clone(), doc.clone(), evidence.clone());
        let save = |key, value| crate::engines::selection::set_selection(&models_root, key, value).unwrap();
        save("quant.krea2-turbo", "Q4_K_M");
        let key = "part.krea2-turbo.llm";
        save(key, &measured_token);
        let rows = krea_rows(&app).await;
        let row = &rows[0];
        assert_eq!(row["quant"], "Q4_K_M");
        assert_eq!(row["configuration"], "selected");
        assert!(row["parts"].as_array().unwrap().iter().any(|part| part["id"] == measured_encoder));
        assert_eq!(published_status(row), "published_match", "no local build is installed");
        let plan = &rows[1];
        assert_eq!(plan["quant"], "Q5_K_M");
        assert_eq!(plan["configuration"], "plan");
        assert_eq!(published_status(plan), "unverified");

        let own = root.path().join("custom-engine");
        std::fs::create_dir(&own).unwrap();
        let mut settings = crate::engines::builds::Settings::default();
        settings.folders.insert(family_engine.clone(), crate::engines::builds::OwnFolder {
            backend: art_engine_api::BackendId::Cuda12, dir: own.to_str().unwrap().into(),
        });
        settings.save(root.path()).unwrap();
        let custom = route(AppState::new(root.path()), doc.clone(), evidence.clone());
        assert_eq!(published_status(&krea_rows(&custom).await[0]), "published_match", "a custom folder is not a verified build");

        for pin in ["engine", "runtime", "protocol"] {
            let mut changed = doc.clone();
            let engine = changed.engines.get_mut(&family_engine).unwrap();
            let release = engine.releases.iter_mut().find(|release| release.version == "b0d4b74").unwrap();
            match pin {
                "engine" => release.builds.iter_mut().find(|build| build.program.id == "sd-engine-cuda12").unwrap().program.sha256 = "0".repeat(64),
                "runtime" => engine.runtimes.iter_mut().find(|runtime| build.needs.contains(&runtime.id)).unwrap().sha256 = "0".repeat(64),
                _ => release.protocol = "other-protocol".into(),
            }
            let changed = route(state.clone(), changed, evidence.clone());
            assert_eq!(published_status(&krea_rows(&changed).await[0]), "unverified", "{pin}");
        }

        let mut retired = doc.clone();
        retired.engines.get_mut(&family_engine).unwrap().releases.retain(|release| release.version != "b0d4b74");
        let historical = include_str!("../../../../docs/components/1/selection-evidence.json");
        let retired = route(state, retired, historical.into());
        let retired_rows = krea_rows(&retired).await;
        assert_eq!(retired_rows[0]["recorded"][0]["release"], "b0d4b74");
        assert!(retired_rows[0]["platforms"].as_array().unwrap().iter().all(|build| {
            build["release"] != "b0d4b74" && build["status"] == "unverified"
        }));

        save(key, &auto_token);
        assert_eq!(published_status(&krea_rows(&app).await[0]), "unverified");
        save(key, &measured_token);
        std::fs::write(&decoder_path, "changed").unwrap();
        let decoder_pin = doc.file(decoder).unwrap();
        setup::read_and_keep_sha256(root.path(), &decoder_pin.dest, &decoder_pin.url).unwrap();
        assert_eq!(published_status(&krea_rows(&app).await[0]), "unverified", "replacement decoder");
        std::fs::write(decoder_path, "decoder").unwrap();
        setup::read_and_keep_sha256(root.path(), &decoder_pin.dest, &decoder_pin.url).unwrap();
        std::fs::remove_file(no_hash_path).unwrap();
        assert_eq!(published_status(&krea_rows(&app).await[0]), "unverified", "no retained digest for the saved encoder");
        std::fs::remove_file(encoder_path).unwrap();
        let missing = krea_rows(&app).await;
        assert_eq!(published_status(&missing[0]), "unverified", "saved encoder must not fall back to Auto");
        assert!(missing[0]["parts"].as_array().unwrap().iter().all(|part| part["slot"] != "llm"));
    }
}
