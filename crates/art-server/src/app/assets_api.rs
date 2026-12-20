//! HTTP adapters of installing a file of the catalogue and of the assets: what a header says before a download,
//! the download job, the installed files with their pictures, a scan of the folders, deletion to the bin.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path as AxPath, Query, State};
use axum::http::{Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::catalog_api::{bad, failed as site_failed, switch};
use super::downloads::FileHooks;
use super::http::joined;
use super::setup_api::install_error_response;
use super::{serve_file_range, Localize};
use crate::assets::{self, AssetError, Assets, Filter, Install, InstalledIndex, Origin, Picture, Pictures, Place};
use crate::catalog::{Catalog, CatalogError, Example, Kind, MediaKind, Picked};
use crate::models::{self, FileConsumer};
use crate::setup::{DlError, Fetched, LooseFile};
use crate::AppState;

/// Examples of a version kept with an installed file.
const KEPT_EXAMPLES: usize = 8;

fn failed(error: &AssetError) -> Response {
    let status = match error {
        AssetError::NotFound(_) | AssetError::NoPicture { .. } => StatusCode::NOT_FOUND,
        AssetError::Unverified { .. } => StatusCode::CONFLICT,
        AssetError::NotSafetensors(_) | AssetError::HeaderTooLarge { .. } => StatusCode::UNPROCESSABLE_ENTITY,
        AssetError::Io(_) | AssetError::Bin(_) => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (status, Json(json!({ "error": error.code(), "detail": error.localize(), "details": error.details() }))).into_response()
}

/// The pictures of a site through the catalogue's client, for the download thread, which has no runtime.
struct SitePictures<'a> {
    catalog: &'a Catalog,
    runtime: tokio::runtime::Runtime,
}

impl Pictures for SitePictures<'_> {
    fn get(&self, url: &str) -> Result<Vec<u8>, String> {
        self.runtime.block_on(self.catalog.picture(url)).map_err(|error| error.to_string())
    }
}

/// What turns a downloaded file of the catalogue into an asset.
struct Installer {
    catalog: Arc<Catalog>,
    assets: Arc<Assets>,
}

impl FileHooks for Installer {
    fn bearer(&self, file: &LooseFile) -> Option<String> {
        self.catalog.download_key(file.key_of.as_deref()?, &file.url)
    }

    fn fetched(&self, file: &LooseFile, fetched: &Fetched) -> Result<(), DlError> {
        let install: Install = serde_json::from_value(file.meta.clone()).map_err(|error| DlError::new("install_record", t!("downloads-install-record", error = error.to_string())))?;
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|error| DlError::new("io", t!("downloads-thread-failed", error = error.to_string())))?;
        let pictures = SitePictures { catalog: &self.catalog, runtime };
        let asset = self.assets.finish_install(&install, &fetched.path, &fetched.sha256, fetched.bytes, &pictures).map_err(|error| DlError::new(error.code(), error.localize()))?;
        super::publish(json!({ "changed": "assets", "asset": asset.id }));
        Ok(())
    }

    /// The file's page is read again and the address it gives now is taken: a signed link of a site is good
    /// for a while only.
    fn renewed(&self, file: &LooseFile) -> Option<String> {
        let origin = serde_json::from_value::<Install>(file.meta.clone()).ok()?.origin;
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().ok()?;
        match runtime.block_on(self.catalog.pick(&origin.source, &origin.entry, &origin.version, &origin.file, true)) {
            Ok(picked) => Some(picked.file().url.clone()),
            Err(error) => {
                tracing::warn!("[ERROR] the address of {} was not given again: {error}", file.dest_rel);
                None
            }
        }
    }
}

pub(super) fn installer(catalog: &Arc<Catalog>, assets: &Arc<Assets>) -> Arc<dyn FileHooks> {
    Arc::new(Installer { catalog: catalog.clone(), assets: assets.clone() })
}

/// The installed assets as the catalogue's cards are marked with.
pub(super) async fn installed(state: &AppState) -> Result<InstalledIndex, super::fail::Fail> {
    let assets = state.assets.clone();
    match joined(tokio::task::spawn_blocking(move || assets.installed()).await) {
        Ok(Ok(installed)) => Ok(installed),
        Ok(Err(error)) => Err(super::fail::Fail::of(failed(&error))),
        Err(response) => Err(super::fail::Fail::of(response)),
    }
}

/// `source`, `entry`, `version`, `file` and the "18+" switch of an install or a peek.
struct Asked {
    source: String,
    entry: String,
    version: String,
    file: String,
    adult: bool,
}

fn asked(field: impl Fn(&str) -> Option<String>, adult: bool) -> Result<Asked, CatalogError> {
    let need = |name: &str| field(name).map(|value| value.trim().to_string()).filter(|value| !value.is_empty()).ok_or_else(|| bad(name, "source, entry, version and file are required"));
    Ok(Asked { source: need("source")?, entry: need("entry")?, version: need("version")?, file: need("file")?, adult })
}

fn picture(example: &Example) -> Option<Picture> {
    (example.media.kind == MediaKind::Image).then(|| Picture {
        url: example.media.url.clone(),
        prompt: example.prompt.clone(),
        negative: example.negative.clone(),
        params: example.params.clone(),
        width: example.media.width,
        height: example.media.height,
        adult_level: example.media.adult_level,
    })
}

enum Planned {
    Installed(String),
    Download { label: String, file: Box<LooseFile> },
}

/// Where the picked file goes and what is kept about it.
fn plan(assets: &Assets, source: &str, picked: &Picked, accept_unverified: bool) -> Result<Planned, AssetError> {
    let (entry, version, file) = (&picked.entry, picked.version(), picked.file());
    let size = (file.bytes > 0).then_some(file.bytes);
    let sha256 = file.normalized_sha256();
    let missing: Vec<&'static str> = [("size", size.is_none()), ("sha256", sha256.is_none())].into_iter().filter(|(_, absent)| *absent).map(|(what, _)| what).collect();
    if !missing.is_empty() && !accept_unverified {
        return Err(AssetError::Unverified { file: file.name.clone(), missing });
    }
    let family = version.family.clone().or_else(|| entry.card.family.clone());
    let dest_rel = match assets.place(entry.card.kind, family.as_deref(), &file.name, sha256.as_deref())? {
        Place::Installed(id) => return Ok(Planned::Installed(id)),
        Place::Free(dest_rel) => dest_rel,
    };
    let shown: Vec<Picture> = version.examples.iter().filter_map(picture).collect();
    let cover = entry.card.cover.as_ref().filter(|cover| cover.kind == MediaKind::Image).map(|cover| Picture {
        url: cover.url.clone(),
        prompt: None,
        negative: None,
        params: Default::default(),
        width: cover.width,
        height: cover.height,
        adult_level: cover.adult_level,
    });
    let install = Install {
        name: entry.card.name.clone(),
        description: entry.description.clone(),
        kind: entry.card.kind,
        sub_kind: entry.card.sub_kind.clone(),
        base: version.base.clone().or_else(|| entry.card.base.clone()),
        family,
        origin: Origin { source: source.to_string(), entry: entry.card.id.clone(), version: version.id.clone(), file: file.name.clone(), url: entry.card.url.clone() },
        triggers: version.triggers.clone(),
        licence: Some(entry.licence.clone()),
        verified: missing.is_empty(),
        cover: cover.or_else(|| shown.first().cloned()),
        examples: shown.into_iter().take(KEPT_EXAMPLES).collect(),
    };
    let meta = serde_json::to_value(&install).map_err(|error| AssetError::Io(error.to_string()))?;
    Ok(Planned::Download {
        label: entry.card.name.clone(),
        file: Box::new(LooseFile {
            id: format!("catalog:{source}:{}:{}:{}", entry.card.id, version.id, file.name),
            url: file.url.clone(),
            dest_rel,
            size,
            sha256,
            key_of: Some(source.to_string()),
            meta,
        }),
    })
}

enum Refused {
    Asset(AssetError),
    Download(DlError),
    /// A file the program does not support: its name and why.
    Unsupported(String, crate::families::State, &'static str, String),
}

/// What an install of files of one version starts: the job with the bytes it fetches, or the assets the files
/// are already.
fn start(state: &AppState, source: &str, picked: &[Picked], accept_unverified: bool) -> Result<Value, Refused> {
    let (runs, doc) = (super::families_api::EngineRuns::of(&state.engines), crate::families::doc());
    let (mut installed, mut files, mut label) = (Vec::new(), Vec::new(), String::new());
    for one in picked {
        let family = one.version().family.as_deref().or(one.entry.card.family.as_deref());
        let compat = crate::families::file_compat(doc, &one.file().name, one.entry.card.kind, family, &runs);
        if compat.state == crate::families::State::NotSupported {
            return Err(Refused::Unsupported(one.file().name.clone(), compat.state, compat.reason, compat.text));
        }
        match plan(&state.assets, source, one, accept_unverified).map_err(Refused::Asset)? {
            Planned::Installed(id) => installed.push(id),
            Planned::Download { label: name, file } => {
                label = name;
                files.push(*file);
            }
        }
    }
    if files.is_empty() {
        return Ok(match picked.len() {
            1 => json!({ "installed": installed[0] }),
            _ => json!({ "installed": installed }),
        });
    }
    let places: Vec<String> = files.iter().map(|file| file.dest_rel.clone()).collect();
    let bytes: u64 = files.iter().filter_map(|file| file.size).sum();
    // a file the site stated no size for is not counted in the sum: the answer names it
    let unsized_files: Vec<&str> = files.iter().filter(|file| file.size.is_none()).map(|file| file.dest_rel.as_str()).collect();
    let mut answer = json!({ "bytes": bytes, "free_bytes": crate::setup::free_bytes(&state.models_root), "unsized": unsized_files });
    let job = state.downloads.start_files(label, files.clone()).map_err(Refused::Download)?;
    answer["download"] = json!(job);
    match picked.len() {
        1 => answer["file"] = json!(places[0]),
        _ => {
            answer["files"] = json!(places);
            answer["installed"] = json!(installed);
        }
    }
    Ok(answer)
}

/// `{source, entry, version, file | files, accept_unverified?, adult?}`: starts the download of one file of a
/// model's page, or of several files of one version, as one job of the downloader and answers it with the sum
/// of the bytes it fetches and the free space; `{installed}` when the file is an asset already. Before the first
/// byte the sum is checked against the free space (`disk_space` with the bytes needed and free), and a file the
/// program does not support is refused with the reason (`not_supported`).
pub(super) async fn install(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let flag = |name: &str| match body.get(name) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(on)) => Ok(*on),
        Some(_) => Err(bad(name, "true or false")),
    };
    // every name is a text, and a name said twice is one file
    let named = |names: &[Value]| {
        let mut files: Vec<String> = Vec::new();
        for name in names {
            let name = name.as_str().map(str::trim).filter(|name| !name.is_empty())?.to_string();
            if !files.contains(&name) {
                files.push(name);
            }
        }
        Some(files).filter(|files| !files.is_empty())
    };
    let several: Option<Vec<String>> = match body.get("files") {
        None | Some(Value::Null) => None,
        Some(Value::Array(names)) => match named(names) {
            Some(files) => Some(files),
            None => return site_failed(&bad("files", "a list of file names of one version")),
        },
        Some(_) => return site_failed(&bad("files", "a list of file names of one version")),
    };
    let first = several.as_ref().and_then(|names| names.first().cloned());
    let field = |name: &str| match (name, &first) {
        ("file", Some(first)) => Some(first.clone()),
        _ => body.get(name).and_then(Value::as_str).map(str::to_string),
    };
    let parsed = flag("adult").and_then(|adult| Ok((asked(field, adult)?, flag("accept_unverified")?)));
    let (asked, accept_unverified) = match parsed {
        Ok(parsed) => parsed,
        Err(error) => return site_failed(&error),
    };
    let names = several.unwrap_or_else(|| vec![asked.file.clone()]);
    let picked = match state.catalog.picks(&asked.source, &asked.entry, &asked.version, &names, asked.adult).await {
        Ok(picked) => picked,
        Err(error) => return site_failed(&error),
    };
    match joined(tokio::task::spawn_blocking(move || start(&state, &asked.source, &picked, accept_unverified)).await) {
        Ok(Ok(answer)) => Json(answer).into_response(),
        Ok(Err(Refused::Asset(error))) => failed(&error),
        Ok(Err(Refused::Download(error))) => install_error_response(error),
        Ok(Err(Refused::Unsupported(file, state, reason, text))) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "error": "not_supported", "detail": t!("families-not-supported", file = file.clone(), reason = text), "details": { "code": "not_supported", "file": file, "state": state, "reason": reason } })),
        )
            .into_response(),
        Err(response) => response,
    }
}

fn asset_answer(
    state: &AppState,
    asset: &assets::Asset,
    runs: &dyn crate::families::Runs,
    consumers: &HashMap<PathBuf, Vec<FileConsumer>>,
) -> Value {
    let name = asset.file.rsplit('/').next().unwrap_or(&asset.file);
    let used_by = consumers.get(&state.assets.file(asset)).map_or(&[][..], Vec::as_slice);
    let mut answer = json!(asset);
    let doc = crate::families::doc();
    // Only the exact installed path matched to a live route is usable; the
    // website's family tag by itself does not make a file runnable.
    let matched = asset.family.as_deref().filter(|family| {
        asset.kind == Kind::Checkpoint && asset.verified && used_by.iter().any(|consumer| consumer.id == *family)
    }).and_then(|family| doc.family(family));
    answer["compat"] = json!(match matched {
        Some(family) => crate::families::family_compat(family, runs),
        None => crate::families::file_compat(doc, name, asset.kind, asset.family.as_deref(), runs),
    });
    answer["used_by"] = json!(used_by);
    answer["read_only"] = json!(Assets::is_component_id(&asset.id));
    answer
}

fn assets_answer(state: &AppState, found: &[assets::Asset]) -> Vec<Value> {
    if found.is_empty() {
        return Vec::new();
    }
    let runs = super::families_api::EngineRuns::of(&state.engines);
    let consumers = models::file_consumers(&state.engines);
    found.iter().map(|asset| asset_answer(state, asset, &runs, &consumers)).collect()
}

/// `GET /assets/{id}/updates?adult=`: the versions of the model an installed file came from, asked from its
/// site and marked against the file on disk. An update is only ever a version of the same base.
pub(super) async fn updates(State(state): State<AppState>, AxPath(id): AxPath<String>, Query(pairs): Query<HashMap<String, String>>) -> Response {
    let adult = match pairs.get("adult").map(|value| switch("adult", value)).transpose() {
        Ok(adult) => adult.unwrap_or(false),
        Err(error) => return site_failed(&error),
    };
    let assets = state.assets.clone();
    let asset = match joined(tokio::task::spawn_blocking(move || assets.get(&id)).await) {
        Ok(Ok(asset)) => asset,
        Ok(Err(error)) => return failed(&error),
        Err(response) => return response,
    };
    let Some(origin) = asset.origin.clone() else {
        return (StatusCode::CONFLICT, Json(json!({ "error": "no_origin", "detail": t!("assets-no-origin"), "details": { "code": "no_origin", "id": asset.id } }))).into_response();
    };
    let mut entry = match state.catalog.entry(&origin.source, &origin.entry, adult).await {
        Ok(entry) => entry,
        Err(error) => return site_failed(&error),
    };
    match installed(&state).await {
        Ok(installed) => entry.mark_installed(&installed),
        Err(fail) => return fail.into_response(),
    }
    let marks = entry.updates_for_file(&asset.sha256, &origin.version, asset.family.as_deref(), asset.base.as_deref());
    let versions: Vec<Value> = entry
        .versions
        .iter()
        .zip(&marks.versions)
        .map(|(version, (_, mark))| json!({ "id": version.id, "name": version.name, "base": version.base, "family": version.family, "published": version.published, "access": version.access, "mark": mark, "installed": version.installed }))
        .collect();
    Json(json!({ "asset": asset.id, "source": origin.source, "entry": origin.entry, "mark": marks.mark, "update": marks.update, "versions": versions })).into_response()
}

/// `?source=&entry=&version=&file=&adult=`: what the header of a safetensors file says before the download, read
/// with one Range request of its download address.
pub(super) async fn peek(State(state): State<AppState>, Query(pairs): Query<HashMap<String, String>>) -> Response {
    let adult = pairs.get("adult").map(|value| switch("adult", value)).transpose();
    let asked = match adult.and_then(|adult| asked(|name| pairs.get(name).cloned(), adult.unwrap_or(false))) {
        Ok(asked) => asked,
        Err(error) => return site_failed(&error),
    };
    let picked = match state.catalog.pick(&asked.source, &asked.entry, &asked.version, &asked.file, asked.adult).await {
        Ok(picked) => picked,
        Err(error) => return site_failed(&error),
    };
    let (version, file) = (picked.version(), picked.file());
    if !file.can_peek() {
        return failed(&AssetError::NotSafetensors(file.name.clone()));
    }
    let bytes = match state.catalog.prefix(&asked.source, file, assets::MOST_HEADER + 8, assets::header_complete).await {
        Ok(bytes) => bytes,
        Err(error) => return site_failed(&error),
    };
    let seen = match assets::peek(&bytes, &version.triggers) {
        Ok(seen) => seen,
        Err(error) => return failed(&error),
    };
    let kind = seen.header.kind.unwrap_or(picked.entry.card.kind);
    Json(json!({
        "source": asked.source,
        "entry": picked.entry.card.id,
        "version": version.id,
        "file": file.name,
        "bytes": file.bytes,
        "sha256": file.sha256,
        "kind": kind,
        "base": seen.header.base,
        "site_base": version.base,
        "family": version.family,
        "triggers": seen.triggers,
        "header": seen.header,
        "metadata": seen.metadata,
    }))
    .into_response()
}

/// `?kind=&family=&text=`: the assets, after a look through their folders.
pub(super) async fn list(State(state): State<AppState>, Query(pairs): Query<HashMap<String, String>>) -> Response {
    let given = |name: &str| pairs.get(name).map(|value| value.trim().to_string()).filter(|value| !value.is_empty());
    let kind = match given("kind").map(|word| Kind::parse(&word).ok_or_else(|| bad("kind", "checkpoint, lora, vae, upscaler, embedding or other"))).transpose() {
        Ok(kind) => kind,
        Err(error) => return site_failed(&error),
    };
    let filter = Filter { kind, family: given("family"), text: given("text") };
    let list = tokio::task::spawn_blocking(move || {
        let mut found = state.assets.list(&filter)?;
        found.extend(state.assets.image_components(&filter)?);
        Ok(assets_answer(&state, &found))
    });
    match joined(list.await) {
        Ok(Ok(answer)) => Json(json!({ "assets": answer })).into_response(),
        Ok(Err(error)) => failed(&error),
        Err(response) => response,
    }
}

pub(super) async fn get(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    let get = tokio::task::spawn_blocking(move || {
        let asset = if Assets::is_component_id(&id) {
            state.assets.image_components(&Filter::default())?.into_iter()
                .find(|asset| asset.id == id).ok_or(AssetError::NotFound(id))?
        } else {
            state.assets.get(&id)?
        };
        let runs = super::families_api::EngineRuns::of(&state.engines);
        let consumers = models::file_consumers(&state.engines);
        Ok(asset_answer(&state, &asset, &runs, &consumers))
    });
    match joined(get.await) {
        Ok(Ok(answer)) => Json(answer).into_response(),
        Ok(Err(error)) => failed(&error),
        Err(response) => response,
    }
}

/// `size=thumb` (default) is a small copy, `size=full` the picture as it was kept.
fn thumb(pairs: &HashMap<String, String>) -> Result<bool, CatalogError> {
    match pairs.get("size").map(String::as_str) {
        None | Some("thumb") => Ok(true),
        Some("full") => Ok(false),
        Some(_) => Err(bad("size", "thumb or full")),
    }
}

async fn served(found: Result<Result<std::path::PathBuf, AssetError>, tokio::task::JoinError>, request: Request<Body>) -> Response {
    match joined(found) {
        Ok(Ok(path)) => serve_file_range(&path, request, None).await,
        Ok(Err(error)) => failed(&error),
        Err(response) => response,
    }
}

pub(super) async fn cover(State(state): State<AppState>, AxPath(id): AxPath<String>, Query(pairs): Query<HashMap<String, String>>, request: Request<Body>) -> Response {
    let small = match thumb(&pairs) {
        Ok(small) => small,
        Err(error) => return site_failed(&error),
    };
    let assets = state.assets.clone();
    served(tokio::task::spawn_blocking(move || assets.cover(&id, small)).await, request).await
}

pub(super) async fn example(State(state): State<AppState>, AxPath((id, n)): AxPath<(String, u32)>, Query(pairs): Query<HashMap<String, String>>, request: Request<Body>) -> Response {
    let small = match thumb(&pairs) {
        Ok(small) => small,
        Err(error) => return site_failed(&error),
    };
    let assets = state.assets.clone();
    served(tokio::task::spawn_blocking(move || assets.example(&id, n, small)).await, request).await
}

/// Moves an asset to the system's recycle bin with its sidecar and pictures.
pub(super) async fn delete(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    if Assets::is_component_id(&id) {
        return failed(&AssetError::NotFound(id));
    }
    let assets = state.assets.clone();
    match joined(tokio::task::spawn_blocking(move || assets.delete(&id)).await) {
        Ok(Ok(deleted)) => {
            super::publish(json!({ "changed": "assets", "asset": deleted.id, "deleted": true }));
            Json(deleted).into_response()
        }
        Ok(Err(error)) => failed(&error),
        Err(response) => response,
    }
}

/// Looks through the folders now: files put there by hand become assets once their length stopped changing.
pub(super) async fn scan(State(state): State<AppState>) -> Response {
    let scan = tokio::task::spawn_blocking(move || {
        let mut found = state.assets.scan()?;
        found.assets.extend(state.assets.image_components(&Filter::default())?);
        Ok(json!({ "assets": assets_answer(&state, &found.assets), "pending": found.pending }))
    });
    match joined(scan.await) {
        Ok(Ok(answer)) => {
            super::publish(json!({ "changed": "assets" }));
            Json(answer).into_response()
        }
        Ok(Err(error)) => failed(&error),
        Err(response) => response,
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
#[tokio::test]
async fn catalogue_install_refuses_unverifiable_metadata_and_does_not_publish_bad_bytes() {
    use sha2::{Digest, Sha256};
    use tower::ServiceExt;

    let root = tempfile::tempdir().unwrap();
    let expected = assets::tests::tiny_safetensors(json!({ "ss_network_module": "networks.lora" }));
    let mut wrong = expected.clone();
    *wrong.last_mut().unwrap() ^= 1;
    let served = crate::setup::testserver::serve(wrong, true);
    let good_hash = Sha256::digest(&expected).iter().map(|byte| format!("{byte:02X}")).collect::<String>();
    let file = |name: &str, size: f64, hash: Value| json!({
        "name": name, "sizeKB": size, "metadata": { "format": "SafeTensor" },
        "hashes": hash, "downloadUrl": served.url,
    });
    let size = expected.len() as f64 / 1024.0;
    let page = json!({
        "id": 1, "name": "Ink", "type": "LORA", "modelVersions": [{
            "id": 2, "name": "v1", "baseModel": "Krea 2 Turbo", "files": [
                file("missing.safetensors", size, json!({})),
                file("malformed.safetensors", size, json!({ "SHA256": "z".repeat(64) })),
                file("zero.safetensors", 0.0, json!({ "SHA256": good_hash })),
                file("complete.safetensors", size, json!({ "SHA256": good_hash })),
                file("unsupported.bin", size, json!({ "SHA256": good_hash })),
            ],
        }],
    });
    let mut partial = crate::catalog::Reply::status(206, "");
    partial.body = expected;
    let fake = crate::catalog::Fake::new(vec![
        ("/api/v1/models/1", vec![Ok(crate::catalog::Reply::ok(&page.to_string()))]),
        ("/api/v1/model-versions/mini/2", vec![Ok(crate::catalog::Reply::ok(r#"{"requireAuth":false}"#))]),
        ("/api/v1/images?modelVersionId=2", vec![Ok(crate::catalog::Reply::ok(r#"{"items":[]}"#))]),
        (&served.url, vec![Ok(partial)]),
    ]);
    let mut state = AppState::new(root.path());
    state.set_catalog(Catalog::with_transport(fake.clone(), None));
    let downloads = state.downloads.clone();
    let app = crate::build_router(state);
    let install_request = |file: &str| {
        Request::post("/catalog/install").header("host", "127.0.0.1:8798").header("content-type", "application/json")
            .body(Body::from(json!({ "source": "civitai", "entry": "1", "version": "2", "file": file }).to_string())).unwrap()
    };
    for (file, missing) in [("missing.safetensors", "sha256"), ("malformed.safetensors", "sha256"), ("zero.safetensors", "size")] {
        let response = app.clone().oneshot(install_request(file)).await.unwrap();
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&body).unwrap()["details"]["missing"], json!([missing]));
    }
    assert!(downloads.active().is_none());
    assert!(served.heads().is_empty());

    let peek_request = |file: &str| Request::get(format!("/catalog/peek?source=civitai&entry=1&version=2&file={file}"))
        .header("host", "127.0.0.1:8798").body(Body::empty()).unwrap();
    let response = app.clone().oneshot(peek_request("unsupported.bin")).await.unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let response = app.clone().oneshot(peek_request("complete.safetensors")).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let preview: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(preview["header"]["network"], "networks.lora");
    assert_eq!(preview["sha256"], json!(good_hash.to_ascii_lowercase()));
    assert_eq!(fake.spans.lock().unwrap().iter().flatten().copied().collect::<Vec<_>>(), [(0, assets::MOST_HEADER + 7)]);
    assert!(downloads.active().is_none());

    let response = app.clone().oneshot(install_request("complete.safetensors")).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let job = tokio::time::timeout(std::time::Duration::from_secs(15), async {
        loop {
            let job = downloads.active().unwrap();
            if job.status != super::downloads::DownloadStatus::Downloading {
                break job;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
    }).await.unwrap();
    assert_eq!(job.status, super::downloads::DownloadStatus::Failed);
    assert_eq!(job.error_code.as_deref(), Some("hash_mismatch"));
    assert!(!root.path().join("models/lora/krea2-turbo/complete.safetensors").exists());
    let request = Request::get("/assets").header("host", "127.0.0.1:8798").body(Body::empty()).unwrap();
    let response = app.oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&body).unwrap()["assets"], json!([]));
}
