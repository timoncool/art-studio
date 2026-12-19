//! Library detector worker: runs the in-process `art-engine-detector` on every newly
//! saved work, off the generation path, and stores its report in the companion JSON.
//! There is no moderation here: only detection signals and labels.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use std::collections::HashMap;

use axum::extract::{Path as AxPath, Query as UrlQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use crate::library::Library;

fn vector(value: &Value) -> Option<Vec<f32>> {
    value.get("embedding")?.as_array()?.iter().map(|v| v.as_f64().map(|n| n as f32)).collect()
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() { return 0.0; }
    let (mut dot, mut na, mut nb) = (0.0f32, 0.0f32, 0.0f32);
    for (x, y) in a.iter().zip(b) { dot += x * y; na += x * x; nb += y * y; }
    if na > 0.0 && nb > 0.0 { dot / (na.sqrt() * nb.sqrt()) } else { 0.0 }
}

/// GET /works/{id}/similar — nearest works by the detector vector (cosine).
pub(super) async fn similar(State(st): State<crate::AppState>, AxPath(id): AxPath<String>, UrlQuery(params): UrlQuery<HashMap<String, String>>) -> Response {
    let limit = params.get("limit").and_then(|v| v.parse::<usize>().ok()).unwrap_or(20).clamp(1, 200);
    let library = st.library.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let shown = library.get(&id).map_err(|e| e.detail().to_owned())?;
        let target = shown.work.detector.as_ref().and_then(vector).ok_or_else(|| "no detector vector for this work".to_string())?;
        let mut query = crate::library::Query::default();
        query.limit = 500;
        let mut ranked: Vec<(String, f32)> = Vec::new();
        loop {
            let page = library.list(&query).map_err(|e| e.detail().to_owned())?;
            for item in &page.works {
                if item.id == id { continue; }
                if let Ok(other) = library.get(&item.id) {
                    if let Some(v) = other.work.detector.as_ref().and_then(vector) {
                        ranked.push((item.id.clone(), cosine(&target, &v)));
                    }
                }
            }
            match page.next { Some(next) => query.before = Some(next), None => break }
        }
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
        ranked.truncate(limit);
        Ok(json!({"works": ranked.iter().map(|(id, score)| json!({"id": id, "score": score})).collect::<Vec<_>>()}))
    }).await;
    match result {
        Ok(Ok(value)) => Json(value).into_response(),
        Ok(Err(detail)) => (StatusCode::NOT_FOUND, Json(json!({"error":"no_detector_vector","detail":detail}))).into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"similar_failed","detail":error.to_string()}))).into_response(),
    }
}

pub(super) async fn settings_get(State(st): State<crate::AppState>) -> Json<Value> {
    Json(read_config(&st.models_root.join("detector.json")))
}

pub(super) async fn settings_put(State(st): State<crate::AppState>, Json(patch): Json<Value>) -> Response {
    let path = st.models_root.join("detector.json");
    let mut current = read_config(&path);
    for key in ["enabled", "site", "preset_file", "tag_threshold_scale"] {
        if let Some(value) = patch.get(key) {
            if value.is_null() { current.as_object_mut().map(|o| o.remove(key)); } else { current[key] = value.clone(); }
        }
    }
    if let Some(checks) = patch.get("checks").and_then(Value::as_object) {
        let entry = current.as_object_mut().map(|o| o.entry("checks").or_insert_with(|| json!({})));
        if let Some(Value::Object(map)) = entry { for (k, v) in checks { map.insert(k.clone(), v.clone()); } }
    }
    if let Some(file) = patch.get("preset").and_then(Value::as_str) {
        if file != "library" { current["preset_file"] = json!(st.models_root.join("presets").join(format!("{file}.json"))); }
        else { current.as_object_mut().map(|o| o.remove("preset_file")); }
    }
    let bytes = serde_json::to_vec_pretty(&current).unwrap_or_default();
    if let Err(error) = crate::platform::fs::write_atomic(&path, &bytes) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"detector_settings_failed","detail":format!("{error:?}")}))).into_response();
    }
    Json(current).into_response()
}

fn read_config(path: &Path) -> Value {
    std::fs::read_to_string(path).ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or_else(|| json!({"enabled": false}))
}

pub(super) fn watch_detector(library: &Arc<Library>, models_root: &Path) {
    let config = models_root.join("detector.json");
    let models = models_root.join("detector");
    let presets_dir = models_root.join("presets");
    let config_for_loop = config.clone();
    let (tx, rx) = std::sync::mpsc::sync_channel::<String>(1024);
    let library = library.clone();
    library.watch_added(move |id| {
        if tx.try_send(id.to_string()).is_err() {
            tracing::warn!(work = id, "[detector] queue is full or unavailable");
        }
    });
    std::thread::Builder::new().name("library-detector".into()).spawn(move || {
        let mut detector: Option<art_engine_detector::Detector> = None;
        for id in rx {
            let Some(settings) = enabled_settings(&config_for_loop, &presets_dir) else { continue; };
            if detector.is_none() {
                let env = Path::new(&models);
                match art_engine_detector::Detector::open(env) {
                    Ok(opened) => detector = Some(opened),
                    Err(error) => {
                        tracing::warn!(work = id, ?error, "[detector] engine unavailable");
                        continue;
                    }
                }
            }
            let Some(engine) = detector.as_ref() else { continue; };
            let result = (|| -> Result<serde_json::Value, String> {
                let png = library.preview_bytes(&id, 512).map_err(|e| e.detail().to_owned())?;
                let img = image::load_from_memory(&png).map_err(|e| e.to_string())?.to_rgb8();
                let preset = settings;
                let detection = engine.detect_with_preset(img.as_raw(), img.width(), img.height(), &preset).map_err(|e| format!("{e:?}"))?;
                let mut report = serde_json::to_value(&detection).map_err(|e| e.to_string())?;
                report["preset"] = serde_json::json!(preset.id);
                Ok(report)
            })();
            match result {
                Ok(report) => match library.save_detector(&id, report) {
                    Ok(()) => tracing::info!(work = id, "[detector] library work detected"),
                    Err(error) => tracing::warn!(work = id, ?error, "[detector] report not saved"),
                },
                Err(error) => tracing::warn!(work = id, %error, "[detector] detection failed"),
            }
        }
    }).ok();
}

/// Reads `models/detector.json`: `{"enabled": true, "site": "sfw", ...}`; absent or
/// `enabled != true` disables detection. A preset file can be named with `preset_file`.
fn enabled_settings(path: &PathBuf, presets_dir: &Path) -> Option<art_engine_detector::Preset> {
    let text = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    if value["enabled"].as_bool() != Some(true) {
        return None;
    }
    if let Some(id) = value["preset"].as_str().filter(|id| *id != "library") {
        match art_engine_detector::PresetStore::new(presets_dir).load(id) {
            Ok(preset) => return Some(preset),
            Err(error) => tracing::warn!(preset = id, %error, "[detector] signed preset is invalid, using the built-in preset"),
        }
    }
    if let Some(preset_file) = value["preset_file"].as_str() {
        if let Ok(preset_text) = std::fs::read_to_string(preset_file) {
            if let Ok(preset) = art_engine_detector::Preset::parse(&preset_text) {
                return Some(preset);
            }
        }
        tracing::warn!(preset_file, "[detector] preset file is invalid, using the built-in preset");
    }
    let mut preset = art_engine_detector::Preset::builtin_library();
    if let Some(site) = value["site"].as_str() {
        preset.site = Some(site.to_string());
    }
    if let Some(checks) = value.get("checks").and_then(serde_json::Value::as_object) {
        if let Some(v) = checks.get("levels").and_then(serde_json::Value::as_bool) { preset.checks.levels = v; }
        if let Some(v) = checks.get("categories").and_then(serde_json::Value::as_bool) { preset.checks.categories = v; }
        if let Some(v) = checks.get("tags").and_then(serde_json::Value::as_bool) { preset.checks.tags = v; }
        if let Some(v) = checks.get("signals").and_then(serde_json::Value::as_bool) { preset.checks.signals = v; }
        if let Some(v) = checks.get("embedding").and_then(serde_json::Value::as_bool) { preset.checks.embedding = v; }
        if let Some(v) = checks.get("boxes").and_then(serde_json::Value::as_bool) { preset.checks.boxes = v; }
    }
    Some(preset)
}
