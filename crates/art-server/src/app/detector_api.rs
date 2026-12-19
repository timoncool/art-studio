//! Library detector worker: runs the in-process `art-engine-detector` on every newly
//! saved work, off the generation path, and stores its report in the companion JSON.
//! There is no moderation here: only detection signals and labels.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::library::Library;

pub(super) fn watch_detector(library: &Arc<Library>, models_root: &Path) {
    let config = models_root.join("detector.json");
    let models = models_root.join("detector");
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
            let Some(settings) = enabled_settings(&config_for_loop) else { continue; };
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
fn enabled_settings(path: &PathBuf) -> Option<art_engine_detector::Preset> {
    let text = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    if value["enabled"].as_bool() != Some(true) {
        return None;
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
