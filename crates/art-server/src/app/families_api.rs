//! HTTP adapters of the catalogue of families: what the catalogue offers and what of it is on this computer, an
//! install of everything a model or a set is missing, and a refresh of the catalogue from the network.

use std::path::Path;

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
use crate::setup::DlError;
use crate::AppState;

/// What the engines of this build run, read from their manifests.
pub(super) struct EngineRuns {
    /// A family an engine offers, with whether it takes LoRAs there.
    families: Vec<(String, bool)>,
}

impl EngineRuns {
    pub(super) fn of(engines: &Engines) -> Self {
        EngineRuns { families: engines.entries().iter().flat_map(|entry| entry.engine.describe().families).map(|family| (family.id, family.caps.lora)).collect() }
    }
}

impl Runs for EngineRuns {
    fn family(&self, family: &str) -> bool {
        self.families.iter().any(|(id, _)| id == family)
    }

    fn lora(&self, family: &str) -> bool {
        self.families.iter().any(|(id, lora)| id == family && *lora)
    }
}

fn overview(state: &AppState) -> Value {
    let network = families::network(&state.models_root);
    let store = families::store();
    let disk = Folder::new(&state.repo_root);
    let selection = crate::engines::selection::load_selection(&state.models_root);
    let chosen = |family: &str| crate::models::chosen_quant(&selection, family);
    let view = families::overview(store.current(), store.refreshes(), families::Cards { choice: state.engines.card_for_choice(), fit: state.engines.card_for_fit() }, &disk, &EngineRuns::of(&state.engines), &chosen);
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
    answer
}

/// GET /families — the catalogue: every family with its quantizations, parts, files on disk and missing, the
/// quantization for this card with the reason, the sets with "N of M files", the weight formats in plain words.
pub(super) async fn list(State(state): State<AppState>) -> Response {
    match joined(tokio::task::spawn_blocking(move || overview(&state)).await) {
        Ok(answer) => Json(answer).into_response(),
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
    let files = wanted(doc, target, quant, root, vram, chosen)?;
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

/// `discard` takes files to the recycle bin; `card` is the one the catalogue view picks on (`Engines::card_for_choice`).
#[allow(clippy::too_many_arguments)]
fn install_now(doc: &Doc, root: &Path, models_root: &Path, downloads: &Downloads, runs: &dyn Runs, card: u64, body: &Value, discard: &dyn Fn(&[std::path::PathBuf]) -> Result<(), String>) -> Result<Value, Failure> {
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
    if update {
        // an update writes over the file at the place, so a file told by its length alone is read first
        families::read_outdated(doc, &mut files, only.as_deref(), &Folder::reading(root));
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
    // the earlier revision leaves through the recycle bin, and only once the download is sure to start
    let replaced: Vec<std::path::PathBuf> = files.iter().filter(|file| file.presence == families::Presence::Outdated && plan.ids.contains(&file.id)).map(|file| root.join(&file.file)).collect();
    let make_room = || match replaced.is_empty() {
        true => Ok(()),
        false => discard(&replaced).map_err(|error| DlError::new("bin_failed", t!("assets-bin-failed", detail = error))),
    };
    let job = downloads.start_after(ids.clone(), make_room).map_err(Failure::Download)?;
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
    let to_bin = |paths: &[std::path::PathBuf]| trash::delete_all(paths).map_err(|error| error.to_string());
    let answer = tokio::task::spawn_blocking(move || install_now(families::doc(), &state.repo_root, &state.models_root, &state.downloads, &EngineRuns::of(&state.engines), state.engines.card_for_choice(), &body, &to_bin)).await;
    match joined(answer) {
        Ok(Ok(answer)) => Json(answer).into_response(),
        Ok(Err(Failure::Refused(status, code, detail))) => (status, Json(json!({ "error": code, "code": code, "detail": detail }))).into_response(),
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
