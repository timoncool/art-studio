//! Library detector worker: runs the in-process `art-engine-detector` on every newly
//! saved work, off the generation path, and stores its report in the companion JSON.
//! There is no moderation here: only detection signals and labels.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};

use axum::extract::{Path as AxPath, Query as UrlQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use crate::library::Library;

/// Free-text detector embedding shared by semantic search and custom labels.
pub(super) fn embed_text(models_root: &Path, text: &str) -> Result<Vec<f32>, String> {
    art_engine_detector::text_embedding(&models_root.join("detector"), text).map_err(|error| format!("{error:?}"))
}

/// GET /works/{id}/similar - nearest works by the detector vector (cosine).
pub(super) async fn similar(State(st): State<crate::AppState>, AxPath(id): AxPath<String>, UrlQuery(params): UrlQuery<HashMap<String, String>>) -> Response {
    let limit = params.get("limit").and_then(|v| v.parse::<usize>().ok()).unwrap_or(20).clamp(1, 200);
    let library = st.library.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<Value, crate::library::LibraryError> {
        let ranked = library.detector_similar(&id, limit)?;
        Ok(json!({"works": ranked.iter().map(|(id, score, level)| json!({"id": id, "score": score, "detector_level": level})).collect::<Vec<_>>()}))
    }).await;
    match result {
        Ok(Ok(value)) => Json(value).into_response(),
        Ok(Err(crate::library::LibraryError::NotFound(id))) => (StatusCode::NOT_FOUND, Json(json!({"error":"no_detector_vector","detail":id}))).into_response(),
        Ok(Err(error)) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"similar_failed","detail":error.detail()}))).into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"similar_failed","detail":error.to_string()}))).into_response(),
    }
}

fn presets_dir(st: &crate::AppState) -> PathBuf {
    st.models_root.join("presets")
}

fn preset_entries(st: &crate::AppState, active: &str) -> Vec<Value> {
    let dir = presets_dir(st);
    let store = art_engine_detector::PresetStore::new(&dir);
    let mut presets = vec![json!({
        "id": "library", "title": "Library", "builtin": true, "custom": false, "active": active == "library",
    })];
    for preset in art_engine_detector::builtins() {
        presets.push(json!({
            "id": preset.id, "title": preset.title, "version": preset.version,
            "builtin": true, "custom": false, "active": active == preset.id,
            "label_sets": serde_json::to_value(&preset.label_sets).unwrap_or(Value::Null),
        }));
    }
    if let Ok(text) = std::fs::read_to_string(dir.join("index.json")) {
        if let Ok(index) = serde_json::from_str::<Value>(&text) {
            if let Some(items) = index.get("presets").and_then(Value::as_array) {
                for item in items {
                    if let Some(id) = item.get("id").and_then(Value::as_str) {
                        let loaded = store.load(id).ok();
                        presets.push(json!({
                            "id": id, "builtin": false, "custom": false,
                            "title": loaded.as_ref().map(|preset| preset.title.clone()),
                            "version": loaded.as_ref().map(|preset| preset.version),
                            "active": active == id,
                            "file": item.get("file"), "sha256": item.get("sha256"),
                            "label_sets": loaded.as_ref().map(|preset| serde_json::to_value(&preset.label_sets).unwrap_or(Value::Null)),
                        }));
                    }
                }
            }
        }
    }
    for preset in store.custom_presets() {
        presets.push(json!({
            "id": preset.id, "title": preset.title, "version": preset.version,
            "builtin": false, "custom": true, "active": active == preset.id,
            "file": format!("{}.json", preset.id),
            "label_sets": serde_json::to_value(&preset.label_sets).unwrap_or(Value::Null),
        }));
    }
    presets
}

/// GET /detector/status - model files, labels version and installed presets for settings.
pub(super) async fn status(
    State(st): State<crate::AppState>,
    UrlQuery(params): UrlQuery<HashMap<String, String>>,
) -> Response {
    if params.get("scan").is_some_and(|value| value == "true") {
        return Json(json!({"scan": st.detector_pool.status()})).into_response();
    }
    match tokio::task::spawn_blocking(move || full_status(&st)).await {
        Ok(Ok(value)) => Json(value).into_response(),
        Ok(Err(detail)) => settings_error(detail),
        Err(error) => settings_error(error.to_string()),
    }
}

fn settings_error(detail: String) -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"detector_settings_failed", "detail":detail}))).into_response()
}

fn detector_file(path: &std::path::Path) -> Value {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_file() && meta.len() > 0 => json!({"present": true, "bytes": meta.len()}),
        _ => json!({"present": false}),
    }
}

fn full_status(st: &crate::AppState) -> Result<Value, String> {
    let models = st.models_root.join("detector");
    let file = |name: &str| detector_file(&models.join(name));
    let labels_version = std::fs::read_to_string(models.join("labels.json")).ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value.get("version").and_then(Value::as_str).map(str::to_owned));
    let config = config_at(&st.models_root.join("detector.json"))?;
    let active = config.get("preset").and_then(Value::as_str).unwrap_or("library");
    let effective = primary_preset(&config, &presets_dir(st));
    Ok(json!({
        "effective_checks": effective.as_ref().ok().map(|preset| &preset.checks),
        "effective_tag_threshold_scale": effective.as_ref().ok().map(|preset| preset.tag_threshold_scale),
        "effective_limits": effective.as_ref().ok().map(|preset| &preset.limits),
        "preset_error": effective.as_ref().err(),
        "enabled": config["enabled"] == true,
        "active_preset": active,
        "provider": "cpu",
        "models": {
            "mobileclip2_s2": file("mobileclip2_s2_vision.onnx"),
            "freepik_nsfw": file("freepik_nsfw_int8.onnx"),
            "nudenet": file("nudenet_640m.onnx"),
            "lumina": file("lumina_v2.int8.onnx"),
            "text": file("mobileclip2_s2_text.onnx"),
            "tokenizer": file("vocab.json"),
            "merges": file("merges.txt"),
        },
        "labels_version": labels_version,
        "presets": preset_entries(st, active),
        "extra_presets": extra_ids(&config),
        "rollback_available": art_engine_detector::PresetStore::new(presets_dir(st)).has_previous(),
        "scan": st.detector_pool.status(),
    }))
}

fn extra_ids(config: &Value) -> Vec<String> {
    config.get("extra_presets").and_then(Value::as_array).map(|items| {
        items.iter().filter_map(Value::as_str).map(str::to_owned).collect()
    }).unwrap_or_default()
}

/// GET /detector/presets - built-in, signed catalogue and user presets.
pub(super) async fn presets_get(State(st): State<crate::AppState>) -> Json<Value> {
    let config = read_config(&st.models_root.join("detector.json"));
    let active = config.get("preset").and_then(Value::as_str).unwrap_or("library");
    Json(json!({
        "presets": preset_entries(&st, active),
        "extra_presets": extra_ids(&config),
        "rollback_available": art_engine_detector::PresetStore::new(presets_dir(&st)).has_previous(),
    }))
}

const PRESET_PATCH_KEYS: &[&str] = &["id", "title", "base", "update", "checks", "limits", "tag_threshold_scale", "label_sets"];
const PRESET_CHECKS: &[&str] = &["levels", "categories", "tags", "signals", "embedding", "boxes", "quality"];

fn slug_preset_id(title: &str) -> String {
    let slug: String = title.trim().to_lowercase().chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else if c.is_whitespace() || c == '-' || c == '_' { '-' } else { '\0' })
        .filter(|c| *c != '\0')
        .collect::<String>()
        .split('-').filter(|part| !part.is_empty()).collect::<Vec<_>>().join("-");
    let slug = if slug.len() > 40 { slug[..40].trim_end_matches('-').to_string() } else { slug };
    format!("user-{}", if slug.is_empty() { "preset" } else { &slug })
}

fn apply_preset_patch(base: &art_engine_detector::Preset, body: &Value) -> Result<art_engine_detector::Preset, String> {
    let object = body.as_object().ok_or("preset body must be an object")?;
    if let Some(key) = object.keys().find(|key| !PRESET_PATCH_KEYS.contains(&key.as_str())) {
        return Err(format!("unknown preset field: {key}"));
    }
    let mut preset = base.clone();
    if let Some(title) = object.get("title") {
        let title = title.as_str().map(str::trim).filter(|title| !title.is_empty() && title.len() <= 80)
            .ok_or("title must be a nonempty string up to 80 bytes")?;
        preset.title = title.to_string();
    }
    if let Some(checks) = object.get("checks") {
        let checks = checks.as_object().ok_or("checks must be an object")?;
        for (key, value) in checks {
            if !PRESET_CHECKS.contains(&key.as_str()) {
                return Err(format!("unknown check: {key}"));
            }
            let on = value.as_bool().ok_or_else(|| format!("check {key} must be boolean"))?;
            match key.as_str() {
                "levels" => preset.checks.levels = on,
                "categories" => preset.checks.categories = on,
                "tags" => preset.checks.tags = on,
                "signals" => preset.checks.signals = on,
                "embedding" => preset.checks.embedding = on,
                "boxes" => preset.checks.boxes = on,
                "quality" => preset.checks.quality = on,
                _ => unreachable!(),
            }
        }
    }
    if let Some(limits) = object.get("limits") {
        let limits = limits.as_object().ok_or("limits must be an object")?;
        if let Some(key) = limits.keys().find(|key| !matches!(key.as_str(), "max_tags" | "max_boxes")) {
            return Err(format!("unknown limits field: {key}"));
        }
        if let Some(value) = limits.get("max_tags") {
            preset.limits.max_tags = value.as_u64().filter(|value| *value <= 1000)
                .ok_or("max_tags must be an integer 0..1000")? as usize;
        }
        if let Some(value) = limits.get("max_boxes") {
            preset.limits.max_boxes = value.as_u64().filter(|value| *value <= 1000)
                .ok_or("max_boxes must be an integer 0..1000")? as usize;
        }
    }
    if let Some(scale) = object.get("tag_threshold_scale") {
        preset.tag_threshold_scale = scale.as_f64().filter(|scale| *scale > 0.0 && *scale <= 1.0)
            .ok_or("tag_threshold_scale must be in (0, 1]")? as f32;
    }
    if let Some(sets) = object.get("label_sets") {
        preset.label_sets = if sets.is_null() {
            Vec::new()
        } else {
            serde_json::from_value(sets.clone()).map_err(|error| format!("label_sets: {error}"))?
        };
    }
    Ok(preset)
}

/// POST /detector/presets {title, base?, id?, update?, checks?, limits?, tag_threshold_scale?, label_sets?}
/// copies a preset into a user preset (`user-...json`) and answers `{preset}`; with update=true and an
/// existing user id it saves the patched fields in place, keeping the previous file for rollback.
pub(super) async fn presets_create(State(st): State<crate::AppState>, Json(body): Json<Value>) -> Response {
    let _write = st.detector_pool.writes.write().unwrap_or_else(|error| error.into_inner());
    let dir = presets_dir(&st);
    let update = body.get("update").and_then(Value::as_bool).unwrap_or(false);
    let explicit = match body.get("id") {
        None | Some(Value::Null) => None,
        Some(Value::String(id)) if valid_preset_id(id) && id.starts_with("user-") => Some(id.as_str()),
        Some(_) => return (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_preset_invalid", "detail": "id must start with user- and use lowercase letters, digits, dots, dashes or underscores"}))).into_response(),
    };
    let existing = explicit.filter(|id| dir.join(format!("{id}.json")).exists());
    if existing.is_some() && !update {
        return (StatusCode::CONFLICT, Json(json!({"error": "detector_preset_exists", "detail": existing}))).into_response();
    }
    let base_id = if update { existing } else { None }.unwrap_or_else(|| body.get("base").and_then(Value::as_str).unwrap_or("library"));
    let base = match load_preset_for(&dir, base_id) {
        Ok(preset) => preset,
        Err(error) => return (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_preset_unknown", "detail": format!("{base_id}: {error}")}))).into_response(),
    };
    let prior_version = existing.map(|_| base.version);
    let mut preset = match apply_preset_patch(&base, &body) {
        Ok(preset) => preset,
        Err(detail) => return (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_preset_invalid", "detail": detail}))).into_response(),
    };
    let store = art_engine_detector::PresetStore::new(&dir);
    let id = if let Some(id) = explicit {
        id.to_string()
    } else {
        let stem = slug_preset_id(body.get("title").and_then(Value::as_str).unwrap_or(&base.title));
        let mut candidate = stem.clone();
        let mut suffix = 2;
        while dir.join(format!("{candidate}.json")).exists() {
            candidate = format!("{stem}-{suffix}");
            suffix += 1;
        }
        candidate
    };
    preset.id = id.clone();
    if preset.title.trim().is_empty() { preset.title = id.clone(); }
    preset.version = prior_version.map_or(1, |version| version.saturating_add(1));
    let parsed = match art_engine_detector::Preset::parse(&serde_json::to_string(&preset).unwrap_or_default()) {
        Ok(preset) => preset,
        Err(detail) => return (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_preset_invalid", "detail": detail}))).into_response(),
    };
    match store.save_custom(&id, &parsed) {
        Ok(()) => Json(json!({"preset": parsed})).into_response(),
        Err(detail) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "detector_preset_failed", "detail": detail}))).into_response(),
    }
}

/// POST /detector/presets/rollback — restores the previous signed presets and previous user preset versions.
pub(super) async fn presets_rollback(State(st): State<crate::AppState>) -> Response {
    let _write = st.detector_pool.writes.write().unwrap_or_else(|error| error.into_inner());
    let store = art_engine_detector::PresetStore::new(presets_dir(&st));
    match store.rollback_pack() {
        Ok(restored) => Json(json!({"restored": restored, "rollback_available": store.has_previous()})).into_response(),
        Err(detail) => (StatusCode::CONFLICT, Json(json!({"error": "detector_no_previous_preset", "detail": detail}))).into_response(),
    }
}

pub(super) async fn settings_get(State(st): State<crate::AppState>) -> Response {
    match config_at(&st.models_root.join("detector.json")) {
        Ok(value) => Json(value).into_response(),
        Err(detail) => settings_error(detail),
    }
}

pub(super) async fn settings_put(State(st): State<crate::AppState>, Json(patch): Json<Value>) -> Response {
    let _write = st.detector_pool.writes.write().unwrap_or_else(|error| error.into_inner());
    let path = st.models_root.join("detector.json");
    let invalid = |detail: &str| {
        (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_settings_invalid", "detail":detail}))).into_response()
    };
    let Some(fields) = patch.as_object() else { return invalid("expected settings object"); };
    for (key, value) in fields {
        match key.as_str() {
            "enabled" if value.is_boolean() || value.is_null() => {}
            "preset" if value.is_string() => {}
            "checks" if value.as_object().is_some_and(|checks| checks.iter().all(|(check, flag)| {
                matches!(check.as_str(), "levels" | "categories" | "tags" | "signals" | "embedding" | "boxes" | "quality")
                    && flag.is_boolean()
            })) => {}
            "tag_threshold_scale" | "extra_presets" | "limits" => {}
            _ => return invalid(&format!("invalid detector setting: {key}")),
        }
    }
    let mut current = match config_at(&path) {
        Ok(value) => value,
        Err(detail) => return (StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error":"detector_settings_failed", "detail":detail}))).into_response(),
    };
    for key in ["enabled", "tag_threshold_scale"] {
        if let Some(value) = patch.get(key) {
            if key == "tag_threshold_scale" && !value.is_null()
                && !(value.as_f64().is_some_and(|scale| scale > 0.0 && scale <= 1.0))
            {
                return (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_settings_invalid", "detail": "tag_threshold_scale must be in (0, 1]"}))).into_response();
            }
            if value.is_null() { current.as_object_mut().map(|o| o.remove(key)); } else { current[key] = value.clone(); }
        }
    }
    if let Some(checks) = patch.get("checks").and_then(Value::as_object) {
        let entry = current.as_object_mut().map(|o| o.entry("checks").or_insert_with(|| json!({})));
        if let Some(Value::Object(map)) = entry { for (k, v) in checks { map.insert(k.clone(), v.clone()); } }
    }
    if let Some(limits) = patch.get("limits") {
        if limits.is_null() {
            current.as_object_mut().map(|o| o.remove("limits"));
        } else {
            let Some(limits) = limits.as_object() else {
                return (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_settings_invalid", "detail": "limits must be an object"}))).into_response();
            };
            if let Some(key) = limits.keys().find(|key| !matches!(key.as_str(), "max_tags" | "max_boxes")) {
                return (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_settings_invalid", "detail": format!("unknown limits field: {key}")}))).into_response();
            }
            if let Some(key) = limits.iter().find(|(_, value)| !value.as_u64().is_some_and(|value| value <= 1000)).map(|(key, _)| key) {
                return (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_settings_invalid", "detail": format!("{key} must be an integer 0..1000")}))).into_response();
            }
            let entry = current.as_object_mut().map(|o| o.entry("limits").or_insert_with(|| json!({})));
            if let Some(Value::Object(map)) = entry { for (k, v) in limits { map.insert(k.clone(), v.clone()); } }
        }
    }
    if let Some(id) = patch.get("preset").and_then(Value::as_str) {
        if id != "library" && !(valid_preset_id(id) && load_preset_for(&presets_dir(&st), id).is_ok()) {
            return (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_preset_unknown", "detail": id}))).into_response();
        }
        if id != "library" {
            current["preset"] = json!(id);
            current.as_object_mut().map(|o| o.remove("preset_file"));
        } else if let Some(object) = current.as_object_mut() {
            object.remove("preset_file");
            object.remove("preset");
        }
    }
    if let Some(extras) = patch.get("extra_presets") {
        if extras.is_null() {
            current.as_object_mut().map(|o| o.remove("extra_presets"));
        } else {
            let Some(items) = extras.as_array() else {
                return (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_settings_invalid", "detail": "extra_presets must be an array of preset ids"}))).into_response();
            };
            let mut ids: Vec<String> = Vec::new();
            for item in items {
                let Some(id) = item.as_str().filter(|id| !id.trim().is_empty()) else {
                    return (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_settings_invalid", "detail": "extra_presets must be preset ids"}))).into_response();
                };
                if id != "library" && !(valid_preset_id(id) && load_preset_for(&presets_dir(&st), id).is_ok()) {
                    return (StatusCode::BAD_REQUEST, Json(json!({"error": "detector_preset_unknown", "detail": id}))).into_response();
                }
                if !ids.iter().any(|known| known == id) { ids.push(id.to_string()); }
            }
            if ids.is_empty() {
                current.as_object_mut().map(|o| o.remove("extra_presets"));
            } else {
                current["extra_presets"] = json!(ids);
            }
        }
    }
    let bytes = serde_json::to_vec_pretty(&current).unwrap_or_default();
    if let Err(error) = crate::platform::fs::write_atomic(&path, &bytes) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"detector_settings_failed","detail":format!("{error:?}")}))).into_response();
    }
    if current["enabled"] != true {
        st.detector_pool.invalidate_sessions();
    }
    Json(current).into_response()
}

fn config_at(path: &Path) -> Result<Value, String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(json!({"enabled": false})),
        Err(err) => return Err(err.to_string()),
    };
    let mut config: Value = serde_json::from_slice(&bytes).map_err(|err| err.to_string())?;
    // Migrate on read; the next settings save persists the new format. Never
    // rewrite a signed preset, or change a user's files just for opening Studio.
    config.as_object_mut().ok_or("invalid detector settings")?.remove("site");
    Ok(config)
}

fn read_config(path: &Path) -> Value {
    config_at(path).unwrap_or_else(|error| {
        tracing::warn!(%error, "[detector] cannot read settings");
        json!({"enabled": false, "error":"detector_settings_failed", "detail":error})
    })
}

/// Queues one work for the detector worker. 409 when the detector is off, 503 when the queue is full.
pub(super) async fn work_detect(State(st): State<crate::AppState>, AxPath(id): AxPath<String>) -> Response {
    if let Err(response) = require_detector(&st) { return response; }
    if st.library.get(&id).is_err() {
        return (StatusCode::NOT_FOUND, Json(json!({"error":"work_not_found","detail":id}))).into_response();
    }
    let (added, _skipped) = st.detector_pool.enqueue([id.clone()], false);
    Json(json!({"queued": id, "added": added})).into_response()
}

/// Queues library works for detection. Body `{"all": true}` rescans every work; otherwise works missing at least one active report.
/// Answers `{queued, total, skipped, remaining, workers}`; the worker pool processes the queue in parallel.
pub(super) async fn library_detect(State(st): State<crate::AppState>, Json(body): Json<Value>) -> Response {
    let active = match require_detector(&st) {
        Ok(active) => active,
        Err(response) => return response,
    };
    let rescan_all = body.get("all").and_then(Value::as_bool).unwrap_or(false);
    let library = st.library.clone();
    let ids = match tokio::task::spawn_blocking(move || {
        if rescan_all { return library.all_ids(); }
        let ids: Vec<_> = active.iter().map(|preset| preset.id.as_str()).collect();
        library.undetected_ids(&ids)
    }).await {
        Ok(Ok(ids)) => ids,
        Ok(Err(error)) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"detector_scan_failed","detail":error.detail()}))).into_response(),
        Err(error) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"detector_scan_failed","detail":error.to_string()}))).into_response(),
    };
    let total = ids.len();
    let (queued, skipped) = st.detector_pool.enqueue(ids, false);
    Json(json!({"queued": queued, "total": total, "skipped": skipped, "remaining": 0, "workers": st.detector_pool.workers()})).into_response()
}

fn require_detector(st: &crate::AppState) -> Result<Vec<art_engine_detector::Preset>, Response> {
    match enabled_presets(&st.models_root.join("detector.json"), &presets_dir(st)) {
        Ok(Some(active)) => Ok(active),
        Ok(None) => Err((StatusCode::CONFLICT, Json(json!({"error":"detector_disabled","detail":"enable the detector in Settings"}))).into_response()),
        Err(detail) => Err(settings_error(detail)),
    }
}

/// Queue and status of the library detector worker pool.
#[derive(Default)]
struct PoolState {
    queue: VecDeque<String>,
    session_epoch: u64,
    model_files: Option<ModelFiles>,
    stopping: bool,
    pending: HashSet<String>,
    active: usize,
    done: usize,
    failed: usize,
}

type PoolShared = Arc<(Mutex<PoolState>, Condvar)>;

/// Shared queue and worker pool for the library detector. Every worker opens its own
/// detector sessions, so independent works are inferred concurrently on the CPU.
pub(super) struct DetectorPool {
    shared: PoolShared,
    writes: Arc<std::sync::RwLock<()>>,
    workers: usize,
}

impl Drop for DetectorPool {
    fn drop(&mut self) {
        let (lock, wake) = &*self.shared;
        lock.lock().unwrap_or_else(|error| error.into_inner()).stopping = true;
        wake.notify_all();
    }
}

impl DetectorPool {
    fn invalidate_sessions(&self) {
        let (lock, wake) = &*self.shared;
        let mut state = lock.lock().unwrap_or_else(|error| error.into_inner());
        state.model_files = None;
        state.session_epoch = state.session_epoch.wrapping_add(1);
        wake.notify_all();
    }

    fn new(workers: usize) -> Self {
        Self { writes: Arc::default(), shared: Arc::new((Mutex::new(PoolState::default()), Condvar::new())), workers }
    }

    fn workers(&self) -> usize { self.workers }

    /// Adds ids not already queued or running. Automatic additions stop at 1024 pending;
    /// an explicit scan takes the whole library. Counters restart when a new scan starts idle.
    fn enqueue(&self, ids: impl IntoIterator<Item = String>, auto: bool) -> (usize, usize) {
        let (lock, wake) = &*self.shared;
        let mut state = lock.lock().unwrap_or_else(|error| error.into_inner());
        if !auto && state.queue.is_empty() && state.active == 0 {
            state.done = 0;
            state.failed = 0;
        }
        let mut added = 0usize;
        let mut skipped = 0usize;
        for id in ids {
            if state.pending.contains(&id) || (auto && state.pending.len() >= 1024) || (!auto && state.pending.len() >= 100_000) {
                skipped += 1;
                if auto { tracing::warn!(work = id, "[detector] queue is full or unavailable"); }
                continue;
            }
            state.pending.insert(id.clone());
            state.queue.push_back(id);
            added += 1;
        }
        if added > 0 { wake.notify_all(); }
        (added, skipped)
    }

    fn status(&self) -> Value {
        let state = self.shared.0.lock().unwrap_or_else(|error| error.into_inner());
        json!({
            "queued": state.queue.len(),
            "active": state.active,
            "done": state.done,
            "failed": state.failed,
            "workers": self.workers,
        })
    }
}

/// One worker keeps one copy of the detector sessions: S2, Freepik, NudeNet and Lumina weights.
const WORKER_WEIGHT_BYTES: u64 = 768 * 1024 * 1024;

/// ONNX Runtime guidance: one active Run() per physical core with intra_op threads = 1 keeps the
/// total thread count at the physical core budget; hyper-threads add little for dense inference.
/// Each worker holds its own model sessions, so at most half of available memory is budgeted for them.
fn worker_count_for(physical_cores: usize, available_bytes: u64) -> usize {
    let physical = physical_cores.max(1);
    if available_bytes == 0 {
        return physical;
    }
    let by_memory = (available_bytes / 2 / WORKER_WEIGHT_BYTES) as usize;
    physical.min(by_memory.max(1)).max(1)
}

fn detector_workers() -> usize {
    let physical = sysinfo::System::physical_core_count().ok().filter(|count| *count > 0)
        .or_else(|| std::thread::available_parallelism().ok().map(|count| count.get()))
        .unwrap_or(2);
    let available = match sysinfo::System::new() {
        Ok(mut memory) => {
            memory.refresh_memory();
            memory.available_memory()
        }
        Err(_) => 0,
    };
    worker_count_for(physical, available)
}

/// Snapshot display names with the hit. A later preset rename must not change an old report.
fn annotate_label_hits(report: &mut Value, preset: &art_engine_detector::Preset) {
    let Some(hits) = report.get_mut("tags").and_then(Value::as_array_mut) else { return; };
    for hit in hits {
        let Some(set) = preset.label_sets.iter().find(|set| hit["facet"].as_str() == Some(set.id.as_str())) else { continue; };
        let Some(label) = set.labels.iter().find(|label| hit["tag"].as_str() == Some(label.id.as_str())) else { continue; };
        if let Some(title) = &set.title { hit["facet_title"] = json!(title); }
        if let Some(title) = &label.title { hit["tag_title"] = json!(title); }
    }
}

/// Each worker owns its ONNX sessions. Never hold a settings or queue lock during inference.
fn detect_one(
    library: &Library,
    models: &Path,
    presets: &[art_engine_detector::Preset],
    detector: &mut Option<art_engine_detector::Detector>,
    id: &str,
) -> Result<Vec<(String, Value)>, String> {
    if detector.is_none() {
        *detector = Some(art_engine_detector::Detector::open(models).map_err(|error| format!("{error:?}"))?);
    }
    let engine = detector.as_ref().expect("opened above");
    let png = library.preview_bytes(id, 512).map_err(|error| error.detail().to_owned())?;
    let img = image::load_from_memory(&png).map_err(|error| error.to_string())?.to_rgb8();
    let detections = engine.detect_with_presets(img.as_raw(), img.width(), img.height(), presets).map_err(|error| format!("{error:?}"))?;
    let mut reports = Vec::with_capacity(detections.len());
    for (preset, detection) in presets.iter().zip(detections) {
        let mut report = serde_json::to_value(&detection).map_err(|error| error.to_string())?;
        report["preset"] = json!(preset.id);
        report["preset_title"] = json!(preset.title);
        report["tag_vocabulary"] = json!("studio-1");
        annotate_label_hits(&mut report, preset);
        report["box_space"] = json!({"width": img.width(), "height": img.height()});
        reports.push((preset.id.clone(), report));
    }
    Ok(reports)
}

// Only files retained by Detector::open. Metadata avoids reading hundreds of MB per work.
const SESSION_FILES: [&str; 5] = [
    "labels.json", "mobileclip2_s2_vision.onnx", "freepik_nsfw_int8.onnx",
    "nudenet_640m.onnx", "lumina_v2.int8.onnx",
];
type FileStamps<const N: usize> = [Option<art_engine_detector::ModelStamp>; N];
type ModelFiles = FileStamps<{ SESSION_FILES.len() }>;

fn file_stamps<const N: usize>(models: &Path, names: [&str; N]) -> std::io::Result<FileStamps<N>> {
    let mut files = [None; N];
    for (slot, file) in files.iter_mut().zip(names) {
        match art_engine_detector::input_stamp(&models.join(file)) {
            Ok(stamp) => *slot = Some(stamp),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(files)
}

#[derive(PartialEq)]
struct ScanInputs {
    active: Vec<art_engine_detector::Preset>,
    models: ModelFiles,
    text: Option<FileStamps<{ art_engine_detector::TEXT_FILES.len() }>>,
}

fn scan_inputs(models: &Path, config: &Path, presets: &Path) -> Result<Option<ScanInputs>, String> {
    let Some(active) = enabled_presets(config, presets)? else { return Ok(None); };
    let files = file_stamps(models, SESSION_FILES).map_err(|error| format!("model metadata: {error}"))?;
    let text = active.iter().any(|preset| !preset.label_sets.is_empty())
        .then(|| file_stamps(models, art_engine_detector::TEXT_FILES))
        .transpose().map_err(|error| format!("text metadata: {error}"))?;
    Ok(Some(ScanInputs { active, models: files, text }))
}

// A late filesystem read must not undo a settings invalidation or a newer worker's snapshot.
fn publish_files(shared: &PoolShared, epoch: u64, files: Option<ModelFiles>) -> Option<u64> {
    let (lock, wake) = &**shared;
    let mut state = lock.lock().unwrap_or_else(|error| error.into_inner());
    if state.session_epoch != epoch { return None; }
    if state.model_files != files {
        state.model_files = files;
        state.session_epoch = epoch.wrapping_add(1);
        wake.notify_all();
    }
    Some(state.session_epoch)
}

fn next_work<T>(shared: &PoolShared, epoch: &mut u64, detector: &mut Option<T>) -> Option<String> {
    let (lock, wake) = &**shared;
    loop {
        let mut state = lock.lock().unwrap_or_else(|error| error.into_inner());
        while !state.stopping && *epoch == state.session_epoch && state.queue.is_empty() {
            state = wake.wait(state).unwrap_or_else(|error| error.into_inner());
        }
        if state.stopping { return None; }
        if *epoch != state.session_epoch {
            *epoch = state.session_epoch;
            drop(state);
            drop(detector.take());
        } else {
            let id = state.queue.pop_front()?;
            state.active += 1;
            return Some(id);
        }
    }
}

// Keep preset edits and rollback outside the final read + save, never outside
// the whole inference. Never hold the queue lock across filesystem work.
fn commit_if_current<T>(
    shared: &PoolShared, epoch: u64, writes: &std::sync::RwLock<()>, inputs: &ScanInputs,
    read: impl FnOnce() -> Result<Option<ScanInputs>, String>,
    save: impl FnOnce() -> T,
) -> Option<T> {
    let _read = writes.read().unwrap_or_else(|error| error.into_inner());
    if !matches!(read(), Ok(Some(current)) if &current == inputs)
        || shared.0.lock().unwrap_or_else(|error| error.into_inner()).session_epoch != epoch
    {
        return None;
    }
    Some(save())
}

fn detector_worker(
    library: Arc<Library>, models: PathBuf, config: PathBuf, presets: PathBuf,
    shared: PoolShared, writes: Arc<std::sync::RwLock<()>>,
) {
    let mut detector: Option<art_engine_detector::Detector> = None;
    let mut epoch = 0;
    while let Some(id) = next_work(&shared, &mut epoch, &mut detector) {
        let mut retries = 0;
        let outcome = loop {
            let snapshot = {
                let _read = writes.read().unwrap_or_else(|error| error.into_inner());
                scan_inputs(&models, &config, &presets)
            };
            let files = snapshot.as_ref().ok().and_then(|s| s.as_ref()).map(|s| s.models);
            let Some(updated) = publish_files(&shared, epoch, files) else {
                epoch = shared.0.lock().unwrap_or_else(|error| error.into_inner()).session_epoch;
                drop(detector.take());
                continue;
            };
            if updated != epoch {
                epoch = updated;
                drop(detector.take());
            }
            let inputs = match snapshot {
                Ok(Some(inputs)) => inputs,
                Ok(None) => break None,
                Err(error) => {
                    tracing::warn!(work = id, %error, "[detector] invalid configuration");
                    break Some(false);
                }
            };
            let result = detect_one(&library, &models, &inputs.active, &mut detector, &id);
            #[cfg(test)]
            tests::pause_before_save(&id);
            let Some(saved) = commit_if_current(
                &shared, epoch, &writes, &inputs,
                || scan_inputs(&models, &config, &presets),
                || result.and_then(|reports| library.save_detector_reports(&id, reports)
                    .map_err(|error| format!("{error:?}"))),
            ) else {
                drop(detector.take());
                retries += 1;
                if retries > 2 {
                    tracing::warn!(work = id, "[detector] inputs changed repeatedly during detection");
                    break Some(false);
                }
                continue;
            };
            break Some(match saved {
                Ok(()) => {
                    tracing::info!(work = id, "[detector] library work detected");
                    true
                }
                Err(error) => {
                    tracing::warn!(work = id, %error, "[detector] detection or save failed");
                    false
                }
            });
        };
        let mut state = shared.0.lock().unwrap_or_else(|error| error.into_inner());
        state.active = state.active.saturating_sub(1);
        state.pending.remove(&id);
        match outcome {
            Some(true) => state.done += 1,
            Some(false) => state.failed += 1,
            None => {}
        }
    }
}

pub(super) fn watch_detector(library: &Arc<Library>, models_root: &Path) -> Arc<DetectorPool> {
    let config = models_root.join("detector.json");
    let models = models_root.join("detector");
    let presets = models_root.join("presets");
    let workers = detector_workers();
    let pool = Arc::new(DetectorPool::new(workers));
    let added = Arc::downgrade(&pool);
    library.watch_added(move |id| {
        let Some(added) = added.upgrade() else { return; };
        let _ = added.enqueue([id.to_string()], true);
    });
    let backfill_library = library.clone();
    let worker_library = library.clone();
    let backfill_config = config.clone();
    let backfill_presets = presets.clone();
    let pool_for_start = pool.clone();
    let _ = std::thread::Builder::new().name("library-detector".into()).spawn(move || {
        if matches!(enabled_presets(&backfill_config, &backfill_presets), Ok(Some(_))) {
            match backfill_library.backfill_detector_vectors() {
                Ok(count) if count > 0 => tracing::info!(count, "[detector] vectors restored from reports"),
                Ok(_) => {}
                Err(error) => tracing::warn!(?error, "[detector] vector backfill failed"),
            }
        }
        for index in 0..workers {
            let library = worker_library.clone();
            let models = models.clone();
            let config = config.clone();
            let presets = presets.clone();
            let shared = pool_for_start.shared.clone();
            let writes = pool_for_start.writes.clone();
            let spawned = std::thread::Builder::new().name(format!("library-detector-{}", index + 1))
                .spawn(move || detector_worker(library, models, config, presets, shared, writes));
            if let Err(error) = spawned { tracing::warn!(%error, "[detector] worker did not start"); }
        }
        tracing::info!(workers, "[detector] worker pool started");
    });
    pool
}

fn valid_preset_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64
        && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
}

fn load_preset_for(presets_dir: &Path, id: &str) -> Result<art_engine_detector::Preset, String> {
    if id == "library" {
        return Ok(art_engine_detector::Preset::builtin_library());
    }
    if let Some(preset) = art_engine_detector::builtin(id) {
        return Ok(preset);
    }
    let store = art_engine_detector::PresetStore::new(presets_dir);
    if id.starts_with("user-") {
        return store.load_custom(id);
    }
    match store.load(id) {
        Ok(mut preset) => {
            preset.id = id.to_owned();
            Ok(preset)
        }
        Err(error) if error == "preset not found" => Err(error),
        Err(error) => {
            let mut preset = store.load_previous(id).map_err(|_| error.clone())?;
            tracing::warn!(preset = id, %error, "[detector] using previous verified signed preset");
            preset.id = id.to_owned();
            Ok(preset)
        }
    }
}

fn apply_config_overrides(mut preset: art_engine_detector::Preset, value: &Value) -> art_engine_detector::Preset {
    if let Some(checks) = value.get("checks").and_then(serde_json::Value::as_object) {
        if let Some(v) = checks.get("levels").and_then(serde_json::Value::as_bool) { preset.checks.levels = v; }
        if let Some(v) = checks.get("categories").and_then(serde_json::Value::as_bool) { preset.checks.categories = v; }
        if let Some(v) = checks.get("tags").and_then(serde_json::Value::as_bool) { preset.checks.tags = v; }
        if let Some(v) = checks.get("signals").and_then(serde_json::Value::as_bool) { preset.checks.signals = v; }
        if let Some(v) = checks.get("embedding").and_then(serde_json::Value::as_bool) { preset.checks.embedding = v; }
        if let Some(v) = checks.get("boxes").and_then(serde_json::Value::as_bool) { preset.checks.boxes = v; }
        if let Some(v) = checks.get("quality").and_then(serde_json::Value::as_bool) { preset.checks.quality = v; }
    }
    if let Some(limits) = value.get("limits").and_then(serde_json::Value::as_object) {
        if let Some(v) = limits.get("max_tags").and_then(serde_json::Value::as_u64).filter(|v| *v <= 1000) { preset.limits.max_tags = v as usize; }
        if let Some(v) = limits.get("max_boxes").and_then(serde_json::Value::as_u64).filter(|v| *v <= 1000) { preset.limits.max_boxes = v as usize; }
    }
    if let Some(scale) = value["tag_threshold_scale"].as_f64().filter(|scale| *scale > 0.0 && *scale <= 1.0) {
        preset.tag_threshold_scale = scale as f32;
    }
    preset
}

fn primary_preset(value: &Value, presets_dir: &Path) -> Result<art_engine_detector::Preset, String> {
    let primary = if let Some(id) = value["preset"].as_str().filter(|id| *id != "library") {
        load_preset_for(presets_dir, id)?
    } else if let Some(file) = value["preset_file"].as_str() {
        let text = std::fs::read_to_string(file).map_err(|err| err.to_string())?;
        art_engine_detector::Preset::parse(&text)?
    } else {
        art_engine_detector::Preset::builtin_library()
    };
    Ok(apply_config_overrides(primary, value))
}

/// Only the primary preset takes the settings overrides. Invalid presets fail the scan;
/// a different vocabulary must never be silently substituted into a saved work.
fn enabled_presets(path: &Path, presets_dir: &Path) -> Result<Option<Vec<art_engine_detector::Preset>>, String> {
    let value = config_at(path)?;
    if value["enabled"] != true {
        return Ok(None);
    }
    let mut presets = vec![primary_preset(&value, presets_dir)?];
    for id in extra_ids(&value) {
        if !presets.iter().any(|preset| preset.id == id) {
            presets.push(load_preset_for(presets_dir, &id)?);
        }
    }
    Ok(Some(presets))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Method, Request};
    use tower::ServiceExt;

    // Only this test's thread pauses between real CPU inference and the normal commit check.
    // No queue/settings locks are held here; the foreground thread can edit the same profile.
    std::thread_local! {
        pub(super) static BEFORE_SAVE: std::cell::RefCell<Option<Gate>> = const { std::cell::RefCell::new(None) };
    }

    pub(super) struct Gate {
        ready: std::sync::mpsc::Sender<String>,
        resume: std::sync::mpsc::Receiver<()>,
    }

    pub(super) fn pause_before_save(id: &str) {
        BEFORE_SAVE.with(|slot| {
            if let Some(gate) = slot.borrow().as_ref() {
                gate.ready.send(id.to_string()).unwrap();
                gate.resume.recv_timeout(std::time::Duration::from_secs(30)).unwrap();
            }
        });
    }

    const PACK: &str = "library-2026.12";

    fn install_shipped_presets(dir: &Path) {
        let catalogue = include_bytes!("../../../../docs/components/1/components.json");
        let signature = include_bytes!("../../../../docs/components/1/components.json.sig");
        crate::families::check_signature(catalogue, signature).unwrap();
        let signed: Value = serde_json::from_slice(catalogue).unwrap();
        let files = signed["files"].as_array().unwrap();
        std::fs::create_dir_all(dir).unwrap();
        let store = art_engine_detector::PresetStore::new(dir);
        for (name, bytes) in [
            ("library.json", include_bytes!("../../../../distribution/detector/presets/library.json").as_slice()),
            ("index.json", include_bytes!("../../../../distribution/detector/presets/index.json").as_slice()),
        ] {
            let dest = format!("models/presets/{name}");
            let entry = files.iter().find(|file| file["dest"] == dest).unwrap();
            let hash = entry["sha256"].as_str().unwrap();
            assert_eq!(entry["bytes"], bytes.len());
            store.install(name, bytes, hash).unwrap();
            let mut damaged = bytes.to_vec();
            damaged[0] ^= 1;
            assert_eq!(store.install(name, &damaged, hash).unwrap_err(), "preset sha256 mismatch");
            assert_eq!(std::fs::read(dir.join(name)).unwrap(), bytes);
            assert!(!store.has_previous(), "bad download must not consume rollback");
        }
        assert_eq!(store.load(PACK).unwrap().title, "Library");
    }

    #[test]
    fn shipped_detector_preset_fails_closed_on_corrupt_download() {
        let root = tempfile::tempdir().unwrap();
        install_shipped_presets(root.path());
    }

    #[tokio::test]
    #[ignore = "requires ART_DETECTOR_TEST_MODELS (read only) and a CPU ORT_DYLIB_PATH"]
    async fn cpu_detector_queue_retries_switch_and_signed_rollback_without_stale_reports() {
        use sha2::{Digest, Sha256};
        use std::time::{Duration, Instant};
        assert!(std::env::var_os("ART_STUDIO_MODELS_ROOT").is_none());
        let models = PathBuf::from(std::env::var_os("ART_DETECTOR_TEST_MODELS").unwrap());
        assert!(SESSION_FILES.iter().all(|name| models.join(name).is_file()));
        assert!(PathBuf::from(std::env::var_os("ORT_DYLIB_PATH").unwrap()).is_file());
        let root = tempfile::tempdir().unwrap();
        let mut st = crate::AppState::new(root.path());
        // A single manually driven worker; no automatic callbacks from the newly added works.
        st.detector_pool = Arc::new(DetectorPool::new(1));
        st.library = Arc::new(Library::new(root.path().join("fixture/data")));
        let ids: Vec<_> = (1..=8).map(|seed| {
            st.library.add(crate::library::tests::new_work("fixture", seed)).unwrap().id
        }).collect();
        let presets = presets_dir(&st);
        install_shipped_presets(&presets);
        // Put a different test revision over the trusted copy; the recovery target is signed.
        let store = art_engine_detector::PresetStore::new(&presets);
        let mut revision = store.load(PACK).unwrap();
        revision.title = "Temporary revision".into();
        let bytes = serde_json::to_vec(&revision).unwrap();
        let hash = |data: &[u8]| Sha256::digest(data).iter().map(|v| format!("{v:02x}")).collect::<String>();
        let digest = hash(&bytes);
        store.install("library.json", &bytes, &digest).unwrap();
        let index = serde_json::to_vec(&json!({"presets":[
            {"id":PACK, "file":"library.json", "sha256":digest}
        ]})).unwrap();
        store.install("index.json", &index, &hash(&index)).unwrap();
        assert_eq!(settings_put(State(st.clone()), Json(json!({"enabled":true,"preset":"library"}))).await.status(), StatusCode::OK);
        assert_eq!(library_detect(State(st.clone()), Json(json!({"all":true}))).await.status(), StatusCode::OK);
        let pool = &st.detector_pool;
        assert_eq!(pool.status()["queued"], ids.len());
        let library = st.library.clone();
        let config = st.models_root.join("detector.json");
        let shared = pool.shared.clone();
        let writes = pool.writes.clone();
        let (ready, waiting) = std::sync::mpsc::channel();
        let (release, resume) = std::sync::mpsc::channel();
        let start = Instant::now();
        println!("p10 pid={} workers=1 CPU-only", std::process::id());
        let worker = std::thread::spawn(move || {
            BEFORE_SAVE.with(|slot| slot.replace(Some(Gate { ready, resume })));
            detector_worker(library, models, config, presets, shared, writes);
        });
        let next = || {
            let id = waiting.recv_timeout(Duration::from_secs(60)).unwrap();
            assert!(st.library.get(&id).unwrap().work.detector.is_none(), "stale write before commit");
            assert_eq!(pool.status()["active"], 1);
            id
        };
        let first = next();
        assert_eq!(pool.status()["queued"], ids.len() - 1);
        assert_eq!(pool.enqueue([first.clone()], false), (0, 1));
        assert_eq!(settings_put(State(st.clone()), Json(json!({"preset":PACK}))).await.status(), StatusCode::OK);
        assert_eq!(store.load(PACK).unwrap().title, "Temporary revision");
        release.send(()).unwrap();
        assert_eq!(next(), first, "first attempt must be retried after preset switch");
        assert_eq!(presets_rollback(State(st.clone())).await.status(), StatusCode::OK);
        assert_eq!(store.load(PACK).unwrap().title, "Library");
        assert!(!store.has_previous());
        release.send(()).unwrap();
        assert_eq!(next(), first, "second attempt must be retried after pack rollback");
        for _ in 1..ids.len() {
            release.send(()).unwrap();
            next();
        }
        // Stop after the pending final commit. Joining guarantees no late work or retained session.
        pool.shared.0.lock().unwrap().stopping = true;
        release.send(()).unwrap();
        worker.join().unwrap();
        println!("p10 elapsed_ms={} status={}", start.elapsed().as_millis(), pool.status());
        assert_eq!(pool.status(), json!({"queued":0,"active":0,"done":ids.len(),"failed":0,"workers":1}));
        assert!(pool.shared.0.lock().unwrap().pending.is_empty());
        for id in ids {
            let work = st.library.get(&id).unwrap().work;
            let report = work.detector.unwrap();
            assert_eq!(report["preset"], PACK);
            assert_eq!(report["preset_title"], "Library");
            assert!(report["quality"].is_object());
            assert_eq!(work.detectors.unwrap().as_object().unwrap().len(), 1);
        }
    }

    #[test]
    fn detector_status_rejects_empty_files_and_directories() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("vocab.json");
        assert_eq!(detector_file(root.path())["present"], false);
        assert_eq!(detector_file(&path)["present"], false);
        std::fs::write(&path, []).unwrap();
        assert_eq!(detector_file(&path)["present"], false);
        std::fs::write(&path, b"{}").unwrap();
        assert_eq!(detector_file(&path), json!({"present": true, "bytes": 2}));
    }

    #[test]
    fn old_site_override_is_not_applied_or_advertised() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("detector.json");
        std::fs::write(&path, br#"{"enabled":true,"site":"other","limits":{"max_tags":8}}"#).unwrap();
        let config = config_at(&path).unwrap();
        assert_eq!(config, json!({"enabled":true,"limits":{"max_tags":8}}));
        let active = primary_preset(&config, root.path()).unwrap();
        assert_eq!(active.limits.max_tags, 8);
        assert!(apply_preset_patch(&active, &json!({"site":"other"})).is_err());
    }

    #[test]
    fn custom_tag_titles_are_scoped_to_their_set_and_preserve_the_index_key() {
        let mut preset = art_engine_detector::Preset::builtin_library();
        preset.label_sets = serde_json::from_value(json!([
            {"id":"material", "title":"Material", "labels":[{"id":"gold","title":"Metal","prompt":"a metal"}]},
            {"id":"color", "title":"Color", "labels":[{"id":"gold","title":"Golden","prompt":"yellow"}]}
        ])).unwrap();
        let mut report = json!({"tags":[{"facet":"material","tag":"gold"},{"facet":"color","tag":"gold"},{"facet":"other","tag":"gold"}]});
        annotate_label_hits(&mut report, &preset);
        assert_eq!(report["tags"][0]["tag_title"], "Metal");
        assert_eq!(report["tags"][1]["facet_title"], "Color");
        assert_eq!(report["tags"][1]["tag_title"], "Golden");
        assert_eq!(report["tags"][1]["tag"], "gold");
        assert_eq!(report["tags"][2], json!({"facet":"other","tag":"gold"}));
    }

    #[tokio::test]
    async fn preset_routes_create_select_validate_and_roll_back() {
        let root = tempfile::tempdir().unwrap();
        let state = crate::AppState::new(root.path());
        let presets = state.models_root.join("presets");
        let app = crate::build_router(state);
        let call = |method: Method, uri: &str, body: Option<Value>| {
            let app = app.clone();
            let uri = uri.to_string();
            async move {
                let request = Request::builder().method(method).uri(uri)
                    .header(header::HOST, "127.0.0.1:8798")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(body.map(|value| Body::from(value.to_string())).unwrap_or_else(Body::empty)).unwrap();
                let response = app.oneshot(request).await.unwrap();
                let status = response.status();
                let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                (status, serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null))
            }
        };

        let (status, created) = call(Method::POST, "/detector/presets", Some(json!({
            "title": "My Clean", "checks": { "tags": false }, "tag_threshold_scale": 0.5,
        }))).await;
        assert_eq!(status, StatusCode::OK, "{created}");
        let id = created["preset"]["id"].as_str().unwrap().to_string();
        assert!(id.starts_with("user-"), "{id}");
        assert_eq!(created["preset"]["title"], "My Clean");
        assert_eq!(created["preset"]["checks"]["tags"], false);
        assert_eq!(created["preset"]["tag_threshold_scale"], 0.5);
        let (_, second) = call(Method::POST, "/detector/presets", Some(json!({ "title": "My Clean" }))).await;
        assert_eq!(second["preset"]["id"], format!("{id}-2"));

        let (_, list) = call(Method::GET, "/detector/presets", None).await;
        assert!(list["presets"].as_array().unwrap().iter().any(|preset| preset["id"] == id && preset["custom"] == true));
        assert!(list["presets"].as_array().unwrap().iter().any(|preset| preset["id"] == "builtin-style" && preset["builtin"] == true
            && preset["label_sets"].as_array().is_some_and(|sets| !sets.is_empty())));
        assert_eq!(list["rollback_available"], false);

        let (status, _) = call(Method::POST, "/detector/settings", Some(json!({ "preset": id }))).await;
        assert_eq!(status, StatusCode::OK);
        let (_, detector_status) = call(Method::GET, "/detector/status", None).await;
        assert_eq!(detector_status["active_preset"], id);
        assert!(detector_status["effective_checks"]["levels"].is_boolean());
        let (status, scan) = call(Method::GET, "/detector/status?scan=true", None).await;
        assert_eq!(status, StatusCode::OK);
        assert!(scan["scan"]["done"].is_number());
        assert!(scan.get("presets").is_none());
        assert_eq!(detector_status["presets"][0]["id"], "library");

        assert_eq!(call(Method::POST, "/detector/presets", Some(json!({ "title": "Bad", "tag_threshold_scale": 2 }))).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(call(Method::POST, "/detector/presets", Some(json!({ "title": "Bad", "unknown": 1 }))).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(call(Method::POST, "/detector/settings", Some(json!({ "preset": "missing" }))).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(call(Method::POST, "/detector/settings", Some(json!({ "tag_threshold_scale": 0 }))).await.0, StatusCode::BAD_REQUEST);
        let (status, saved) = call(Method::POST, "/detector/settings", Some(json!({ "limits": { "max_tags": 12, "max_boxes": 4 } }))).await;
        assert_eq!(status, StatusCode::OK, "{saved}");
        assert_eq!(saved["limits"]["max_tags"], 12);
        assert_eq!(saved["limits"]["max_boxes"], 4);
        let overridden = apply_config_overrides(art_engine_detector::Preset::builtin_library(), &saved);
        assert_eq!(overridden.limits.max_tags, 12);
        assert_eq!(overridden.limits.max_boxes, 4);
        assert_eq!(call(Method::POST, "/detector/settings", Some(json!({ "limits": { "max_tags": 1001 } }))).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(call(Method::POST, "/detector/settings", Some(json!({ "limits": { "unknown": 1 } }))).await.0, StatusCode::BAD_REQUEST);
        let (status, labeled) = call(Method::POST, "/detector/presets", Some(json!({
            "title": "Animals", "label_sets": [{ "id": "animals", "labels": [{ "id": "sheep", "prompt": "a photo of a sheep" }] }],
        }))).await;
        assert_eq!(status, StatusCode::OK, "{labeled}");
        assert_eq!(labeled["preset"]["label_sets"][0]["id"], "animals");
        let labeled_id = labeled["preset"]["id"].as_str().unwrap().to_string();
        assert_eq!(call(Method::POST, "/detector/presets", Some(json!({
            "title": "Bad labels", "label_sets": [{ "id": "animals", "labels": [{ "id": "sheep", "prompt": "sheep", "threshold": 2 }] }],
        }))).await.0, StatusCode::BAD_REQUEST);
        let (status, saved) = call(Method::POST, "/detector/settings", Some(json!({ "extra_presets": [labeled_id] }))).await;
        assert_eq!(status, StatusCode::OK, "{saved}");
        assert_eq!(saved["extra_presets"][0], labeled_id);
        let (_, detector_status) = call(Method::GET, "/detector/status", None).await;
        assert_eq!(detector_status["extra_presets"][0], labeled_id);
        assert_eq!(call(Method::POST, "/detector/settings", Some(json!({ "extra_presets": ["missing-preset"] }))).await.0, StatusCode::BAD_REQUEST);
        for bad in [json!({"enabled":"yes"}), json!({"checks":{"levels":1}}),
                    json!({"checks":{"unknown":true}}), json!({"preset_file":"outside.json"})] {
            assert_eq!(call(Method::POST, "/detector/settings", Some(bad)).await.0, StatusCode::BAD_REQUEST);
        }
        let config_path = presets.parent().unwrap().join("detector.json");
        let settings: Value = serde_json::from_str(&std::fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(settings["extra_presets"][0], labeled_id);
        assert_eq!(call(Method::POST, "/library/detect", Some(json!({}))).await.0, StatusCode::CONFLICT);
        assert_eq!(call(Method::POST, "/library/detect", Some(json!({"all": true}))).await.0, StatusCode::CONFLICT);
        assert_eq!(call(Method::POST, "/works/missing/detect", Some(json!({}))).await.0, StatusCode::CONFLICT);
        assert_eq!(call(Method::POST, "/detector/presets/rollback", Some(json!({}))).await.0, StatusCode::CONFLICT);
        std::fs::write(&config_path, "[broken").unwrap();
        assert_eq!(call(Method::POST, "/detector/settings", Some(json!({"enabled":true}))).await.0, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(std::fs::read_to_string(&config_path).unwrap(), "[broken");
        std::fs::write(&config_path, serde_json::to_string(&json!({"enabled": true, "preset": "library", "extra_presets": [labeled_id]})).unwrap()).unwrap();
        let loaded = enabled_presets(&config_path, &presets).unwrap().unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[1].id, labeled_id);
        assert_eq!(loaded[1].label_sets[0].labels[0].prompt, "a photo of a sheep");

        std::fs::create_dir_all(&presets).unwrap();
        std::fs::write(presets.join("index.json"), "new pack").unwrap();
        std::fs::write(presets.join("index.json.previous"), "old pack").unwrap();
        assert!(load_preset_for(&presets, "unknown").is_err());
        assert_eq!(std::fs::read_to_string(presets.join("index.json")).unwrap(), "new pack");
        assert!(presets.join("index.json.previous").exists());
        let (status, rolled) = call(Method::POST, "/detector/presets/rollback", Some(json!({}))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(rolled["restored"], 1);
        assert_eq!(std::fs::read_to_string(presets.join("index.json")).unwrap(), "old pack");
        assert!(!presets.join("index.json.previous").exists());
    }

    #[test]
    fn model_changes_invalidate_all_sessions_without_reopening_unchanged_graphs() {
        let dir = tempfile::tempdir().unwrap();
        let pool = DetectorPool::new(2);
        let read = || Some(file_stamps(dir.path(), SESSION_FILES).unwrap());
        let baseline = read();
        let first = publish_files(&pool.shared, 0, baseline).unwrap();
        assert_eq!(publish_files(&pool.shared, first, read()), Some(first));
        let optional = dir.path().join("lumina_v2.int8.onnx");
        std::fs::write(&optional, b"stub").unwrap();
        let added = publish_files(&pool.shared, first, read()).unwrap();
        assert_ne!(first, added);
        assert_eq!(publish_files(&pool.shared, first, baseline), None);
        std::fs::write(&optional, b"replacement").unwrap();
        let replaced = publish_files(&pool.shared, added, read()).unwrap();
        assert_ne!(added, replaced);
        std::fs::remove_file(&optional).unwrap();
        let removed = publish_files(&pool.shared, replaced, read()).unwrap();
        assert_ne!(replaced, removed);
        pool.invalidate_sessions();
        assert_eq!(publish_files(&pool.shared, removed, baseline), None);
    }

    #[test]
    fn signed_pack_install_and_rollback_change_the_live_snapshot_without_reloading_onnx() {
        use sha2::{Digest, Sha256};
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let store = art_engine_detector::PresetStore::new(dir);
        let config = dir.join("detector.json");
        std::fs::write(&config, br#"{"enabled":true,"preset":"fixture-pack"}"#).unwrap();
        let hash = |data: &[u8]| Sha256::digest(data).iter().map(|v| format!("{v:02x}")).collect::<String>();
        let install = |title: &str| {
            let preset = serde_json::to_vec(&json!({"id":"fixture-pack", "title":title})).unwrap();
            let digest = hash(&preset);
            store.install("fixture.json", &preset, &digest).unwrap();
            let index = serde_json::to_vec(&json!({"presets":[
                {"id":"fixture-pack", "file":"fixture.json", "sha256":digest}
            ]})).unwrap();
            store.install("index.json", &index, &hash(&index)).unwrap();
        };
        let read = || scan_inputs(dir, &config, dir);
        let pool = DetectorPool::new(1);
        install("One");
        let old = read().unwrap().unwrap();
        let epoch = publish_files(&pool.shared, 0, Some(old.models)).unwrap();
        let commit = |inputs: &ScanInputs| commit_if_current(&pool.shared, epoch, &pool.writes, inputs, read, || ());
        install("Two");
        let new = read().unwrap().unwrap();
        assert!(commit(&old).is_none());
        assert_eq!(commit(&new), Some(()));
        assert_eq!(store.rollback_pack().unwrap(), 2);
        assert!(commit(&new).is_none());
        assert_eq!(commit(&old), Some(()));
        assert_eq!(publish_files(&pool.shared, epoch, Some(new.models)), Some(epoch));
    }

    #[test]
    fn late_worker_cannot_publish_across_preset_rollback_or_same_stamp_replacement() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let config = dir.join("detector.json");
        let presets = dir.join("presets");
        let store = art_engine_detector::PresetStore::new(&presets);
        let pool = DetectorPool::new(2);
        let mut preset = art_engine_detector::Preset::builtin_library();
        preset.id = "user-fit".into();
        preset.label_sets = serde_json::from_value(json!([
            {"id":"pets","labels":[{"id":"pet","prompt":"cat"}]}
        ])).unwrap();
        store.save_custom(&preset.id, &preset).unwrap();
        std::fs::write(&config, br#"{"enabled":true,"preset":"user-fit"}"#).unwrap();
        let read = || scan_inputs(dir, &config, &presets);
        let snapshot = || read().unwrap().unwrap();
        let original = snapshot();
        let epoch = publish_files(&pool.shared, 0, Some(original.models)).unwrap();
        let commit = |inputs: &ScanInputs, epoch| commit_if_current(
            &pool.shared, epoch, &pool.writes, inputs, read, || {
                assert!(pool.writes.try_write().is_err());
                assert!(pool.shared.0.try_lock().is_ok());
            },
        );
        assert_eq!(commit(&original, epoch), Some(()));
        // Simulate a worker doing inference while the user edits the same label.
        preset.label_sets[0].labels[0].prompt = "dog".into();
        store.save_custom(&preset.id, &preset).unwrap();
        let edited = snapshot();
        assert_eq!(commit(&original, epoch), None);
        assert_eq!(commit(&edited, epoch), Some(()));
        assert_eq!(store.rollback_pack().unwrap(), 1);
        assert_eq!(commit(&edited, epoch), None);
        assert_eq!(commit(&original, epoch), Some(()));
        for file in SESSION_FILES.into_iter().chain(art_engine_detector::TEXT_FILES) {
            let target = dir.join(file);
            std::fs::write(&target, b"orig").unwrap();
            let before = snapshot();
            let current = pool.shared.0.lock().unwrap().session_epoch;
            let token = publish_files(&pool.shared, current, Some(before.models)).unwrap();
            let time = target.metadata().unwrap().modified().unwrap();
            let next = dir.join("new.part");
            std::fs::write(&next, b"edit").unwrap();
            std::fs::File::options().write(true).open(&next).unwrap().set_modified(time).unwrap();
            std::fs::rename(next, &target).unwrap();
            assert_eq!(target.metadata().unwrap().modified().unwrap(), time);
            assert_eq!(commit(&before, token), None, "{file}");
            let after = snapshot();
            let token2 = publish_files(&pool.shared, token, Some(after.models)).unwrap();
            // Text snapshots are independent; only vision/quality changes retire ONNX workers.
            assert_eq!(token != token2, SESSION_FILES.contains(&file), "{file}");
            assert_eq!(commit(&after, token2), Some(()));
            pool.invalidate_sessions();
            assert_eq!(commit(&after, token2), None);
        }
    }

    #[test]
    fn disabling_wakes_every_idle_worker_without_another_work() {
        let pool = DetectorPool::new(3);
        let (tx, rx) = std::sync::mpsc::channel();
        let mut workers = Vec::new();
        struct Held(std::sync::mpsc::Sender<()>);
        impl Drop for Held {
            fn drop(&mut self) { let _ = self.0.send(()); }
        }
        for _ in 0..pool.workers() {
            let shared = pool.shared.clone();
            let mut session = Some(Held(tx.clone()));
            workers.push(std::thread::spawn(move || {
                let mut epoch = 0;
                assert_eq!(next_work(&shared, &mut epoch, &mut session), None);
            }));
        }
        pool.invalidate_sessions();
        for _ in 0..pool.workers() {
            rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
        }
        drop(pool);
        for worker in workers { worker.join().unwrap(); }
    }

    #[test]
    fn queued_work_releases_an_invalid_session_outside_the_queue_lock() {
        struct Held(PoolShared);
        impl Drop for Held {
            fn drop(&mut self) { assert!(self.0.0.try_lock().is_ok()); }
        }
        let pool = DetectorPool::new(1);
        let mut session = Some(Held(pool.shared.clone()));
        let mut epoch = 0;
        pool.enqueue(["before".into()], true);
        pool.invalidate_sessions();
        assert_eq!(next_work(&pool.shared, &mut epoch, &mut session).as_deref(), Some("before"));
        assert!(session.is_none());
        assert_eq!(pool.status()["active"], 1);
    }

    #[test]
    fn dropping_pool_signals_workers_to_release_library_and_sessions() {
        let pool = DetectorPool::new(1);
        let shared = pool.shared.clone();
        drop(pool);
        assert!(shared.0.lock().unwrap().stopping);
    }

    #[test]
    fn detector_worker_budget_uses_physical_cores_and_memory() {
        assert_eq!(worker_count_for(16, 64 * 1024 * 1024 * 1024), 16);
        assert_eq!(worker_count_for(4, 16 * 1024 * 1024 * 1024), 4);
        assert_eq!(worker_count_for(8, 4 * 1024 * 1024 * 1024), 2);
        assert_eq!(worker_count_for(16, 0), 16);
        assert_eq!(worker_count_for(0, 0), 1);
    }
}
