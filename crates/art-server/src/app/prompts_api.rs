//! HTTP adapters of the prompts: the text a task would write, the wildcards a person keeps and the styles that
//! wrap a prompt, with the picture a style is shown by.

use std::collections::HashMap;
use std::path::PathBuf;

use axum::body::Body;
use axum::extract::{Path as AxPath, Query, State};
use axum::http::{Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::de::DeserializeOwned;
use serde_json::{json, Map, Value};

use super::fail::Fail;
use super::http::{joined, refuse};
use super::{publish, serve_file_range, Localize};
use crate::create::{self, Recipe};
use crate::prompts::{Ask, Conflict, CoverNote, ExportFormat, NewStyle, PreviewFailure, PromptError, StylePatch};
use crate::AppState;

#[cfg(test)]
mod tests;

const BUNDLED_EXAMPLES: &str = include_str!("../../../../prompts/examples.txt");
const EXAMPLE_LIMIT: u64 = 4 * 1024 * 1024;

// Re-read on each dice roll, including when the editor replaces the file atomically.
// Never truncate an existing list, even when it is temporarily empty or invalid.
fn read_examples(root: &std::path::Path) -> std::io::Result<String> {
    use std::{fs, io::{Error, ErrorKind, Read, Write}};
    let dir = root.join("prompts");
    fs::create_dir_all(&dir)?;
    if dir.canonicalize()?.parent() != Some(root.canonicalize()?.as_path()) {
        return Err(ErrorKind::InvalidInput.into());
    }
    let path = dir.join("examples.txt");
    match fs::symlink_metadata(&path) {
        Ok(meta) if !meta.is_file() || meta.len() > EXAMPLE_LIMIT => return Err(ErrorKind::InvalidData.into()),
        Err(e) if e.kind() == ErrorKind::NotFound => {
            match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut file) => { file.write_all(BUNDLED_EXAMPLES.as_bytes())?; }
                Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e),
            }
        }
        Err(e) => return Err(e),
        _ => {}
    }
    let mut text = String::new();
    fs::File::open(&path)?.take(EXAMPLE_LIMIT + 1).read_to_string(&mut text)?;
    if text.len() as u64 > EXAMPLE_LIMIT {
        return Err(Error::from(ErrorKind::InvalidData));
    }
    Ok(text)
}

pub(super) async fn prompt_examples(State(state): State<AppState>) -> Response {
    let root = state.repo_root;
    let source = tokio::task::spawn_blocking(move || read_examples(&root)).await;
    let text = match &source {
        Ok(Ok(contents)) => contents.as_str(),
        _ => BUNDLED_EXAMPLES,
    };
    let mut seen = std::collections::HashSet::new();
    let prompts: Vec<_> = text.trim_start_matches('\u{feff}').lines().map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#') && seen.insert(*line)).collect();
    ([(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(json!({ "prompts": prompts, "path": "prompts/examples.txt" }))).into_response()
}

/// The most wildcards a list answers at once.
const LIST_LIMIT: usize = 2000;
const VARIANTS_LISTED: u32 = 200;

fn refused(error: &PromptError) -> Response {
    let status = if error.is_missing() {
        StatusCode::NOT_FOUND
    } else if error.is_conflict() {
        StatusCode::CONFLICT
    } else if error.is_refusal() {
        StatusCode::BAD_REQUEST
    } else {
        StatusCode::INTERNAL_SERVER_ERROR
    };
    let mut body = error.details();
    body["error"] = body["code"].take();
    body["detail"] = json!(error.localize());
    if let Some(fields) = body.as_object_mut() {
        fields.remove("code");
    }
    (status, Json(body)).into_response()
}

fn body_of<T: DeserializeOwned>(body: Value) -> Result<T, Fail> {
    serde_json::from_value(body).map_err(|error| Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_request", error.to_string())))
}

fn number(asked: &HashMap<String, String>, key: &str) -> Result<Option<u64>, Fail> {
    asked.get(key).map(|value| value.parse::<u64>().map_err(|_| Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_request", format!("{key}: a number"))))).transpose()
}

/// Runs a blocking call of the prompts and answers its result as JSON.
async fn answered<T: serde::Serialize + Send + 'static>(call: impl FnOnce() -> Result<T, PromptError> + Send + 'static) -> Response {
    match joined(tokio::task::spawn_blocking(call).await) {
        Ok(Ok(answer)) => Json(answer).into_response(),
        Ok(Err(error)) => refused(&error),
        Err(response) => response,
    }
}

// ---------------------------------------------------------------- wildcards

pub(super) async fn wildcards_list(State(state): State<AppState>, Query(asked): Query<HashMap<String, String>>) -> Response {
    let limit = match number(&asked, "limit") {
        Ok(limit) => limit.map_or(500, |limit| (limit as usize).clamp(1, LIST_LIMIT)),
        Err(fail) => return fail.into_response(),
    };
    let (prompts, text) = (state.prompts.clone(), asked.get("text").cloned());
    answered(move || prompts.wildcards.list(text.as_deref(), limit)).await
}

pub(super) async fn wildcard_get(State(state): State<AppState>, Query(asked): Query<HashMap<String, String>>) -> Response {
    let Some(name) = asked.get("name").cloned() else { return refuse(StatusCode::BAD_REQUEST, "bad_request", "name: the wildcard's name") };
    let prompts = state.prompts.clone();
    answered(move || prompts.wildcards.get(&name)).await
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PutWildcard {
    name: String,
    values: Vec<String>,
}

/// Creates a wildcard or replaces the values of the one that is there.
pub(super) async fn wildcard_put(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let put: PutWildcard = match body_of(body) {
        Ok(put) => put,
        Err(fail) => return fail.into_response(),
    };
    let prompts = state.prompts.clone();
    let saved = tokio::task::spawn_blocking(move || prompts.wildcards.put(&put.name, &put.values)).await;
    match joined(saved) {
        Ok(Ok(saved)) => {
            publish(json!({ "changed": "wildcards", "name": saved.name }));
            Json(saved).into_response()
        }
        Ok(Err(error)) => refused(&error),
        Err(response) => response,
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DeleteWildcards {
    names: Vec<String>,
}

pub(super) async fn wildcards_delete(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let asked: DeleteWildcards = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    let prompts = state.prompts.clone();
    match joined(tokio::task::spawn_blocking(move || prompts.wildcards.delete(&asked.names)).await) {
        Ok(Ok(deleted)) => {
            publish(json!({ "changed": "wildcards", "deleted": deleted.deleted }));
            Json(deleted).into_response()
        }
        Ok(Err(error)) => refused(&error),
        Err(response) => response,
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ImportWildcards {
    #[serde(default)]
    path: Option<PathBuf>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    conflict: Conflict,
}

fn check_online(state: &AppState) -> Result<(), Fail> {
    if crate::netpolicy::offline(&state.models_root) {
        return Err(Fail::of(refuse(StatusCode::SERVICE_UNAVAILABLE, "offline", "network access is disabled in offline mode")));
    }
    Ok(())
}

fn http_client() -> Result<reqwest::Client, Fail> {
    dub_llm::net::async_builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|error| Fail::of(refuse(StatusCode::INTERNAL_SERVER_ERROR, "http_client", error.to_string())))
}

/// Normalizes GitHub / Hugging Face web URLs to direct raw/zip download URLs.
pub(crate) fn rewrite_pack_url(raw: &str) -> Result<Vec<String>, Fail> {
    let trimmed = raw.trim();
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|error| Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_url", error.to_string())))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_url", "only http/https URLs are supported")));
    }
    let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    let segs: Vec<&str> = parsed.path_segments().map(|s| s.filter(|p| !p.is_empty()).collect()).unwrap_or_default();
    if host == "github.com" || host == "www.github.com" {
        if segs.len() >= 4 && segs[2] == "blob" {
            let branch = segs[3];
            let rest = segs[4..].join("/");
            return Ok(vec![format!("https://raw.githubusercontent.com/{}/{}/{branch}/{rest}", segs[0], segs[1])]);
        }
        if segs.len() >= 4 && segs[2] == "tree" {
            let branch = segs[3];
            return Ok(vec![format!("https://github.com/{}/{}/archive/refs/heads/{branch}.zip", segs[0], segs[1])]);
        }
        if segs.len() == 2 {
            let repo = segs[1].strip_suffix(".git").unwrap_or(segs[1]);
            return Ok(vec![
                format!("https://github.com/{}/{repo}/archive/refs/heads/main.zip", segs[0]),
                format!("https://github.com/{}/{repo}/archive/refs/heads/master.zip", segs[0]),
            ]);
        }
    }
    if (host == "huggingface.co" || host == "www.huggingface.co") && segs.len() >= 5 && segs[2] == "blob" {
        return Ok(vec![trimmed.replacen("/blob/", "/resolve/", 1)]);
    }
    Ok(vec![trimmed.to_string()])
}

fn filename_ext_from_url_or_bytes(url: &str, content_disposition: Option<&str>, bytes: &[u8]) -> &'static str {
    if bytes.starts_with(b"PK\x03\x04") {
        return "zip";
    }
    let check_name = |name: &str| -> Option<&'static str> {
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".zip") { Some("zip") }
        else if lower.ends_with(".yaml") { Some("yaml") }
        else if lower.ends_with(".yml") { Some("yml") }
        else if lower.ends_with(".json") { Some("json") }
        else if lower.ends_with(".csv") { Some("csv") }
        else if lower.ends_with(".txt") { Some("txt") }
        else { None }
    };
    if let Some(cd) = content_disposition {
        for part in cd.split(';') {
            let p = part.trim();
            if let Some(val) = p.strip_prefix("filename=").or_else(|| p.strip_prefix("filename*=")) {
                let clean = val.trim_matches('"').trim_matches('\'');
                if let Some(ext) = check_name(clean) {
                    return ext;
                }
            }
        }
    }
    if let Ok(parsed) = reqwest::Url::parse(url) {
        if let Some(last) = parsed.path_segments().and_then(|mut s| s.next_back()) {
            if let Some(ext) = check_name(last) {
                return ext;
            }
        }
    }
    let trimmed = bytes.iter().copied().find(|b| !b.is_ascii_whitespace());
    if matches!(trimmed, Some(b'{') | Some(b'[')) { "json" } else { "txt" }
}

async fn resolve_civitai_download(client: &reqwest::Client, raw_url: &str, token: Option<&str>) -> Result<String, Fail> {
    let Ok(parsed) = reqwest::Url::parse(raw_url) else { return Ok(raw_url.to_string()) };
    let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    if host != "civitai.com" && host != "www.civitai.com" && host != "civitai.red" {
        return Ok(raw_url.to_string());
    }
    let segs: Vec<&str> = parsed.path_segments().map(|s| s.filter(|p| !p.is_empty()).collect()).unwrap_or_default();
    if segs.len() >= 2 && segs[0] == "models" {
        let id = segs[1];
        let api_url = format!("https://civitai.com/api/v1/models/{id}");
        let mut req = client.get(&api_url);
        if let Some(key) = token {
            req = req.bearer_auth(key);
        }
        let resp = req.send().await.map_err(|e| Fail::of(refuse(StatusCode::BAD_GATEWAY, "download_failed", dub_llm::net::why(&e))))?;
        if !resp.status().is_success() {
            return Err(Fail::of(refuse(StatusCode::BAD_GATEWAY, "download_failed", format!("Civitai returned HTTP {}", resp.status().as_u16()))));
        }
        let meta: Value = resp.json().await.map_err(|e| Fail::of(refuse(StatusCode::BAD_GATEWAY, "bad_response", e.to_string())))?;
        if let Some(dl) = meta.get("modelVersions").and_then(Value::as_array).and_then(|v| v.first()).and_then(|v| v.get("downloadUrl")).and_then(Value::as_str) {
            return Ok(dl.to_string());
        }
    }
    Ok(raw_url.to_string())
}

async fn download_pack_to_temp(state: &AppState, raw_url: &str, max_bytes: usize) -> Result<(tempfile::TempDir, PathBuf), Fail> {
    check_online(state)?;
    let client = http_client()?;
    let civitai_key = std::env::var("CIVITAI_API_KEY").ok().filter(|s| !s.trim().is_empty());
    let resolved = resolve_civitai_download(&client, raw_url.trim(), civitai_key.as_deref()).await?;
    let candidates = rewrite_pack_url(&resolved)?;
    let mut last_err = None;
    let mut fetched: Option<(String, Option<String>, Vec<u8>)> = None;
    for candidate in candidates {
        let mut req = client.get(&candidate);
        if candidate.contains("civitai.com/") {
            if let Some(key) = civitai_key.as_deref() {
                req = req.bearer_auth(key);
            }
        }
        match req.send().await {
            Ok(resp) if resp.status().is_success() => {
                if let Some(len) = resp.content_length() {
                    if len as usize > max_bytes {
                        return Err(Fail::of(refuse(StatusCode::PAYLOAD_TOO_LARGE, "too_large", format!("file exceeds {} MB limit", max_bytes / (1024 * 1024)))));
                    }
                }
                let cd = resp.headers().get(reqwest::header::CONTENT_DISPOSITION).and_then(|v| v.to_str().ok()).map(str::to_string);
                let final_url = resp.url().to_string();
                let bytes = resp.bytes().await.map_err(|e| Fail::of(refuse(StatusCode::BAD_GATEWAY, "download_failed", dub_llm::net::why(&e))))?;
                if bytes.len() > max_bytes {
                    return Err(Fail::of(refuse(StatusCode::PAYLOAD_TOO_LARGE, "too_large", format!("file exceeds {} MB limit", max_bytes / (1024 * 1024)))));
                }
                fetched = Some((final_url, cd, bytes.to_vec()));
                break;
            }
            Ok(resp) => {
                last_err = Some(format!("HTTP {}", resp.status().as_u16()));
            }
            Err(err) => {
                last_err = Some(dub_llm::net::why(&err));
            }
        }
    }
    let Some((final_url, cd, bytes)) = fetched else {
        return Err(Fail::of(refuse(StatusCode::BAD_GATEWAY, "download_failed", last_err.unwrap_or_else(|| "download failed".into()))));
    };
    let ext = filename_ext_from_url_or_bytes(&final_url, cd.as_deref(), &bytes);
    let dir = tempfile::tempdir().map_err(|e| Fail::of(refuse(StatusCode::INTERNAL_SERVER_ERROR, "io", e.to_string())))?;
    let file_path = dir.path().join(format!("pack.{ext}"));
    std::fs::write(&file_path, &bytes).map_err(|e| Fail::of(refuse(StatusCode::INTERNAL_SERVER_ERROR, "io", e.to_string())))?;
    Ok((dir, file_path))
}

pub(super) async fn wildcards_import(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let asked: ImportWildcards = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    let path_opt = asked.path.filter(|p| !p.as_os_str().is_empty());
    let (_temp_guard, source_path) = if let Some(path) = path_opt {
        (None, path)
    } else if let Some(url) = asked.url.filter(|u| !u.trim().is_empty()) {
        match download_pack_to_temp(&state, &url, 50 * 1024 * 1024).await {
            Ok((dir, path)) => (Some(dir), path),
            Err(fail) => return fail.into_response(),
        }
    } else {
        return refuse(StatusCode::BAD_REQUEST, "bad_request", "path or url is required");
    };
    let prompts = state.prompts.clone();
    match joined(tokio::task::spawn_blocking(move || prompts.wildcards.import(&source_path, asked.conflict)).await) {
        Ok(Ok(report)) => {
            publish(json!({ "changed": "wildcards", "imported": report.created.len() + report.replaced.len() }));
            Json(report).into_response()
        }
        Ok(Err(error)) => refused(&error),
        Err(response) => response,
    }
}

pub(super) async fn wildcards_civitai_search(State(state): State<AppState>, Query(asked): Query<HashMap<String, String>>) -> Response {
    if let Err(fail) = check_online(&state) {
        return fail.into_response();
    }
    let client = match http_client() {
        Ok(c) => c,
        Err(fail) => return fail.into_response(),
    };
    let mut url = reqwest::Url::parse("https://civitai.com/api/v1/models").expect("valid url");
    {
        let mut qp = url.query_pairs_mut();
        qp.append_pair("types", "Wildcards");
        qp.append_pair("limit", "12");
        qp.append_pair("sort", "Most Downloaded");
        qp.append_pair("nsfw", "false");
        if let Some(q) = asked.get("query").map(String::as_str).filter(|s| !s.trim().is_empty()) {
            qp.append_pair("query", q.trim());
        }
        if let Some(page) = asked.get("page").map(String::as_str).filter(|s| !s.trim().is_empty()) {
            qp.append_pair("page", page.trim());
        }
    }
    let mut req = client.get(url);
    if let Ok(key) = std::env::var("CIVITAI_API_KEY") {
        if !key.trim().is_empty() {
            req = req.bearer_auth(key.trim());
        }
    }
    let resp = match req.send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => return refuse(StatusCode::BAD_GATEWAY, "civitai_failed", format!("Civitai HTTP {}", r.status().as_u16())),
        Err(e) => return refuse(StatusCode::BAD_GATEWAY, "civitai_unreachable", dub_llm::net::why(&e)),
    };
    let payload: Value = match resp.json().await {
        Ok(v) => v,
        Err(e) => return refuse(StatusCode::BAD_GATEWAY, "bad_response", e.to_string()),
    };
    let items: Vec<Value> = payload
        .get("items")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = item.get("id")?.as_u64()?;
                    let name = item.get("name")?.as_str()?.to_string();
                    let creator = item.get("creator").and_then(|c| c.get("username")).and_then(Value::as_str).unwrap_or_default().to_string();
                    let downloads = item.get("stats").and_then(|s| s.get("downloadCount")).and_then(Value::as_u64).unwrap_or(0);
                    let ver = item.get("modelVersions").and_then(Value::as_array).and_then(|v| v.first())?;
                    let version_id = ver.get("id")?.as_u64()?;
                    let version_name = ver.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
                    let file = ver.get("files").and_then(Value::as_array).and_then(|f| f.first());
                    let file_name = file.and_then(|f| f.get("name")).and_then(Value::as_str).unwrap_or_default().to_string();
                    let size_kb = file.and_then(|f| f.get("sizeKB")).and_then(Value::as_f64).unwrap_or(0.0);
                    let download_url = ver.get("downloadUrl").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| format!("https://civitai.com/api/v1/download/models/{version_id}"));
                    let preview_url = ver.get("images").and_then(Value::as_array).and_then(|imgs| imgs.first()).and_then(|img| img.get("url")).and_then(Value::as_str).map(str::to_string);
                    Some(json!({
                        "id": id,
                        "name": name,
                        "creator": creator,
                        "downloads": downloads,
                        "version_id": version_id,
                        "version_name": version_name,
                        "file_name": file_name,
                        "size_kb": size_kb,
                        "download_url": download_url,
                        "page_url": format!("https://civitai.com/models/{id}"),
                        "preview_url": preview_url,
                    }))
                })
                .collect()
        })
        .unwrap_or_default();
    Json(json!({ "items": items })).into_response()
}

// ---------------------------------------------------------------- styles

pub(super) async fn styles_list(State(state): State<AppState>, Query(asked): Query<HashMap<String, String>>) -> Response {
    let (prompts, text) = (state.prompts.clone(), asked.get("text").cloned());
    let favorites = asked.get("favorites").is_some_and(|on| on == "1" || on == "true");
    answered(move || prompts.styles.list(text.as_deref(), favorites).map(|styles| json!({ "styles": styles }))).await
}

pub(super) async fn style_get(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    let prompts = state.prompts.clone();
    answered(move || prompts.styles.get(&id)).await
}

/// What a style takes from a work: its text as it ran, its negative part and the settings it was made with.
fn style_of_work(state: &AppState, id: &str, body: &mut Map<String, Value>) -> Result<(), Fail> {
    let work = state.library.get(id).map_err(|error| Fail::of(super::create_api::refused(&create::CreateError::Library(error))))?;
    let recipe = &work.work.recipe;
    if !body.contains_key("prompt") {
        body.insert("prompt".into(), json!(work.work.prompt));
    }
    if !body.contains_key("negative") {
        if let Some(negative) = recipe.get("negative").filter(|negative| negative.is_string()) {
            body.insert("negative".into(), negative.clone());
        }
    }
    let mut params = body.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
    for key in ["width", "height", "steps", "guidance", "sampler", "scheduler"] {
        if let (false, Some(value)) = (params.contains_key(key), recipe.get(key)) {
            params.insert(key.into(), value.clone());
        }
    }
    body.insert("params".into(), Value::Object(params));
    Ok(())
}

/// Makes a style; `from_work` takes its text and settings from a work of the library, what the body says wins.
pub(super) async fn style_create(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let Value::Object(mut body) = body else { return refuse(StatusCode::BAD_REQUEST, "bad_request", "a JSON object") };
    if let Some(from) = body.remove("from_work") {
        let Some(id) = from.as_str() else { return refuse(StatusCode::BAD_REQUEST, "bad_request", "from_work: a work id") };
        let library_state = state.clone();
        let id = id.to_string();
        let filled = tokio::task::spawn_blocking(move || {
            let mut body = body;
            style_of_work(&library_state, &id, &mut body).map(|()| body)
        })
        .await;
        body = match joined(filled) {
            Ok(Ok(body)) => body,
            Ok(Err(fail)) => return fail.into_response(),
            Err(response) => return response,
        };
    }
    let new: NewStyle = match body_of(Value::Object(body)) {
        Ok(new) => new,
        Err(fail) => return fail.into_response(),
    };
    let prompts = state.prompts.clone();
    match joined(tokio::task::spawn_blocking(move || prompts.styles.create(new)).await) {
        Ok(Ok(shown)) => {
            publish(json!({ "changed": "styles", "style": shown.style.id }));
            (StatusCode::OK, Json(shown)).into_response()
        }
        Ok(Err(error)) => refused(&error),
        Err(response) => response,
    }
}

/// Changes the fields of a style that are given; a style shipped with the program takes only `favorite`.
pub(super) async fn style_update(State(state): State<AppState>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> Response {
    let patch: StylePatch = match body_of(body) {
        Ok(patch) => patch,
        Err(fail) => return fail.into_response(),
    };
    let (prompts, changed) = (state.prompts.clone(), id.clone());
    match joined(tokio::task::spawn_blocking(move || prompts.styles.update(&changed, patch)).await) {
        Ok(Ok((shown, composition))) => {
            publish(json!({ "changed": "styles", "style": id, "composition": composition }));
            Json(shown).into_response()
        }
        Ok(Err(error)) => refused(&error),
        Err(response) => response,
    }
}

pub(super) async fn style_delete(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    let (prompts, gone) = (state.prompts.clone(), id.clone());
    match joined(tokio::task::spawn_blocking(move || prompts.styles.delete(&gone)).await) {
        Ok(Ok(())) => {
            publish(json!({ "changed": "styles", "style": id, "deleted": true }));
            Json(json!({ "deleted": id })).into_response()
        }
        Ok(Err(error)) => refused(&error),
        Err(response) => response,
    }
}

pub(super) async fn style_cover(State(state): State<AppState>, AxPath(id): AxPath<String>, request: Request<Body>) -> Response {
    let prompts = state.prompts.clone();
    let found = tokio::task::spawn_blocking(move || prompts.styles.get(&id).map(|shown| prompts.styles.cover_path(&shown.style.id).ok_or(shown.style.id))).await;
    match joined(found) {
        Ok(Ok(Ok(path))) => serve_file_range(&path, request, None).await,
        Ok(Ok(Err(id))) => refuse(StatusCode::NOT_FOUND, "no_cover", id),
        Ok(Err(error)) => refused(&error),
        Err(response) => response,
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewAsk {
    model: String,
    #[serde(default)]
    subject: Option<String>,
    #[serde(default)]
    seed: Option<u64>,
    #[serde(default)]
    width: Option<u32>,
    #[serde(default)]
    height: Option<u32>,
    #[serde(default)]
    steps: Option<u32>,
}

/// Queues one picture of the style on a common subject with the model asked for; when it is done it becomes the
/// style's cover. A cover is waited for by the running service: a restart in between loses it.
pub(super) async fn style_preview(State(state): State<AppState>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> Response {
    let asked: PreviewAsk = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    let prompts = state.prompts.clone();
    let known = id.clone();
    match joined(tokio::task::spawn_blocking(move || prompts.styles.get(&known)).await) {
        Ok(Ok(_)) => {}
        Ok(Err(error)) => return refused(&error),
        Err(response) => return response,
    }
    let subject = asked.subject.unwrap_or_else(|| crate::prompts::preview_subject().to_string());
    let note = CoverNote { model: asked.model.clone(), subject: subject.clone() };
    let mut recipe = json!({ "model": asked.model, "prompt": subject, "styles": [id] });
    for (key, value) in [("seed", asked.seed.map(Value::from)), ("width", asked.width.map(Value::from)), ("height", asked.height.map(Value::from)), ("steps", asked.steps.map(Value::from))] {
        if let Some(value) = value {
            recipe[key] = value;
        }
    }
    let recipe: Recipe = match body_of(recipe) {
        Ok(recipe) => recipe,
        Err(fail) => return fail.into_response(),
    };
    let deps = super::create_api::deps(&state);
    let task = match create::submit_for(&deps, recipe, Some(create::STYLE_PREVIEW)).await {
        Ok(task) => task,
        Err(error) => return super::create_api::refused(&error),
    };
    let job = task.units[0].job_id.clone();
    state.prompts.styles.start_preview(&id, &job);
    publish(json!({ "changed": "styles", "style": id, "preview": "started", "job": job }));
    tokio::spawn(keep_cover(state.clone(), id.clone(), job, note));
    Json(json!({ "style": id, "task": task })).into_response()
}

fn failure_of(job: &str, error: &PromptError) -> PreviewFailure {
    PreviewFailure { job: job.to_string(), code: error.code().to_string(), detail: error.localize() }
}

/// The work a preview job made, or how the job ended without one.
async fn preview_work(state: &AppState, job: &str) -> Result<String, PreviewFailure> {
    loop {
        let Some(snapshot) = state.jobs.wait(job, 30).await else { return Err(failure_of(job, &PromptError::PreviewLost)) };
        match snapshot["status"].as_str() {
            Some("done") => {
                return snapshot["result"]["work"].as_str().map(str::to_string).ok_or_else(|| failure_of(job, &PromptError::Io(format!("job {job} finished without a picture"))));
            }
            Some("cancelled") => return Err(failure_of(job, &PromptError::PreviewCancelled)),
            Some("error") => {
                return Err(match snapshot["error"].as_str() {
                    Some(detail) => PreviewFailure {
                        job: job.to_string(),
                        code: snapshot["error_details"]["code"].as_str().unwrap_or("style_preview_failed").to_string(),
                        detail: detail.to_string(),
                    },
                    None => failure_of(job, &PromptError::Io(format!("job {job} ended in error"))),
                });
            }
            _ => continue,
        }
    }
}

async fn keep_cover(state: AppState, id: String, job: String, note: CoverNote) {
    let ended = match preview_work(&state, &job).await {
        Ok(work) => {
            let (library, prompts, style, preview) = (state.library.clone(), state.prompts.clone(), id.clone(), job.clone());
            let stored = tokio::task::spawn_blocking(move || {
                let picture = library.image(&work).map_err(|error| PromptError::Io(error.to_string()))?;
                prompts.styles.finish_preview_with_cover(&style, &preview, &picture, &note)
            })
            .await;
            match stored {
                Ok(Ok(current)) => Ok(current),
                Ok(Err(error)) => Err(failure_of(&job, &error)),
                Err(error) => Err(failure_of(&job, &PromptError::Io(error.to_string()))),
            }
        }
        Err(failure) => Err(failure),
    };
    let (current, failure) = match ended {
        Ok(current) => (current, None),
        Err(failure) => {
            tracing::error!("[ERROR] the cover of style {id}: {} {}", failure.code, failure.detail);
            (state.prompts.styles.end_preview(&id, &job, Some(failure.clone())), Some(failure))
        }
    };
    let mut event = json!({ "changed": "styles", "style": id, "job": job, "preview": if failure.is_some() { "failed" } else { "done" }, "current": current });
    if let Some(failure) = failure {
        event["code"] = json!(failure.code);
        event["detail"] = json!(failure.detail);
    }
    publish(event);
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ImportStyles {
    #[serde(default)]
    path: Option<PathBuf>,
    #[serde(default)]
    url: Option<String>,
}

pub(super) async fn styles_import(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let asked: ImportStyles = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    let path_opt = asked.path.filter(|p| !p.as_os_str().is_empty());
    let (_temp_guard, source_path) = if let Some(path) = path_opt {
        (None, path)
    } else if let Some(url) = asked.url.filter(|u| !u.trim().is_empty()) {
        match download_pack_to_temp(&state, &url, 20 * 1024 * 1024).await {
            Ok((dir, path)) => (Some(dir), path),
            Err(fail) => return fail.into_response(),
        }
    } else {
        return refuse(StatusCode::BAD_REQUEST, "bad_request", "path or url is required");
    };
    let prompts = state.prompts.clone();
    match joined(tokio::task::spawn_blocking(move || prompts.styles.import(&source_path)).await) {
        Ok(Ok(report)) => {
            publish(json!({ "changed": "styles", "imported": report.created.len() }));
            Json(report).into_response()
        }
        Ok(Err(error)) => refused(&error),
        Err(response) => response,
    }
}

pub(super) async fn styles_export(State(state): State<AppState>, Query(asked): Query<HashMap<String, String>>) -> Response {
    let format = match asked.get("format").map(String::as_str) {
        None | Some("csv") => ExportFormat::Csv,
        Some("json") => ExportFormat::Json,
        Some(_) => return refuse(StatusCode::BAD_REQUEST, "bad_request", "format: csv or json"),
    };
    let prompts = state.prompts.clone();
    answered(move || prompts.styles.export(format).map(|(text, count)| json!({ "format": if format == ExportFormat::Csv { "csv" } else { "json" }, "count": count, "text": text }))).await
}

// ---------------------------------------------------------------- the text of a task

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Written {
    #[serde(default)]
    prompt: String,
    #[serde(default)]
    negative: Option<String>,
    #[serde(default)]
    styles: Vec<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    guidance: Option<f32>,
    #[serde(default)]
    seed: Option<u64>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    first: Option<u32>,
    #[serde(default)]
    count: Option<u32>,
}

fn new_seed() -> u64 {
    (uuid::Uuid::new_v4().as_u128() as u64) % (1 << 53)
}

impl Written {
    fn family(&self, state: &AppState) -> Result<Option<art_engine_api::Family>, Fail> {
        let Some(model) = &self.model else { return Ok(None) };
        crate::models::resolve(&state.engines, model)
            .map(|resolved| Some(resolved.family))
            .ok_or_else(|| Fail::of(super::create_api::refused(&create::CreateError::UnknownModel(model.clone()))))
    }

    fn ask<'a>(&'a self, family: Option<&'a art_engine_api::Family>) -> Ask<'a> {
        Ask { prompt: &self.prompt, negative: self.negative.as_deref(), styles: &self.styles, family, guidance: self.guidance }
    }
}

/// The final text of a prompt for a seed, with its styles put around it and nothing queued: what the "eye" shows.
pub(super) async fn prompt_compose(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let asked: Written = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    let seed = asked.seed.unwrap_or_else(new_seed);
    let family = match asked.family(&state) {
        Ok(family) => family,
        Err(fail) => return fail.into_response(),
    };
    let prompts = state.prompts.clone();
    answered(move || {
        let (launch, style_ranges) = prompts.compose_preview(&asked.ask(family.as_ref()), seed)?;
        let mut answer = json!({
            "seed": seed,
            "prompt": launch.prompt,
            "negative": launch.negative,
            "template": launch.template,
            "style_ranges": style_ranges,
        });
        if !launch.negative_dropped.is_empty() {
            answer["negative_dropped"] = json!(launch.negative_dropped);
        }
        Ok(answer)
    })
    .await
}

/// How many texts a prompt makes, and a numbered list of them: the first ones in order (`mode` all, the default) or
/// drawn at random from the seeds that follow `seed`.
pub(super) async fn prompt_variants(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let asked: Written = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    let random = match asked.mode.as_deref() {
        None | Some("all") => false,
        Some("random") => true,
        Some(_) => return refuse(StatusCode::BAD_REQUEST, "bad_request", "mode: all or random"),
    };
    let family = match asked.family(&state) {
        Ok(family) => family,
        Err(fail) => return fail.into_response(),
    };
    let prompts = state.prompts.clone();
    answered(move || {
        let ask = asked.ask(family.as_ref());
        if random {
            prompts.variants_random(&ask, asked.count.unwrap_or(8).min(VARIANTS_LISTED), asked.seed.unwrap_or_else(new_seed))
        } else {
            prompts.variants_all(&ask, asked.first.unwrap_or(20).min(VARIANTS_LISTED))
        }
    })
    .await
}

/// Ready prompts to start from, and prompts that show the syntax, in a language (the window's by default).
pub(super) async fn prompt_random(State(state): State<AppState>, Query(asked): Query<HashMap<String, String>>) -> Response {
    let count = match number(&asked, "count") {
        Ok(count) => count.map_or(1, |count| (count as usize).clamp(1, 8)),
        Err(fail) => return fail.into_response(),
    };
    let language = asked.get("lang").cloned().unwrap_or_else(|| crate::i18n::language().language.as_str().to_string());
    if !crate::i18n::LANGUAGES.contains(&language.as_str()) {
        return refuse(StatusCode::BAD_REQUEST, "bad_request", format!("lang: one of {}", crate::i18n::LANGUAGES.join(", ")));
    }
    Json(json!({ "language": language, "prompts": state.prompts.random_prompts(&language, count), "syntax": state.prompts.syntax_examples(&language) })).into_response()
}
