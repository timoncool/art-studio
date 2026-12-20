//! What the window reads about the studio itself: where its data is, the settings as they are, the hardware now.

use axum::extract::State;
use axum::Json;
use serde_json::{json, Value};

use crate::AppState;

/// GET /app/paths — where the studio keeps its data.
pub async fn app_paths(State(st): State<AppState>) -> Json<Value> {
    Json(json!({
        "data_dir": st.repo_root.display().to_string(),
        "projects_dir": st.workspace.display().to_string(),
        "models_dir": st.models_root.display().to_string(),
    }))
}

/// The stage policy is authoritative, not the obsolete run_mode in an installed hardware preset.
pub(super) fn visible_selection(st: &AppState) -> Value {
    let mut selection = crate::engines::selection::public_selection(&st.models_root);
    match super::cloud_policy::load(&st.repo_root) {
        Ok(policy) => selection["run_mode"] = json!(policy.mode()),
        Err(_) => {
            selection["run_mode"] = Value::Null;
            selection["run_mode_error"] = json!("cloud_policy_storage");
        }
    }
    selection
}

/// GET /engine/settings — the settings without secrets, and the values each slot takes.
pub async fn engine_settings(State(st): State<AppState>) -> Json<Value> {
    Json(json!({
        "selection": visible_selection(&st),
        "choices": {
            "local_backend": ["auto", "gpu", "vulkan", "cpu"],
            "run_mode": ["local", "cloud", "mixed"],
            "offline": ["on", "off"],
            "image_metrics": ["off", "on"],
            "save_preview_gif": ["off", "on"],
            "storage_format": ["jph","jxl","webp"],
            "preview_mode": ["auto", "proj", "tae", "vae", "off"],
            "preview_interval": ["auto", "1", "2", "4", "8"],
            "preview_source": ["denoised", "noisy"],
        },
        "version": crate::app::service::app_version(),
    }))
}

/// GET /launch — where the program was started from: `place` is normal, temp or archive, with the path.
pub async fn launch_place() -> axum::response::Response {
    use axum::response::IntoResponse;
    match crate::launch::verdict() {
        Ok(verdict) => Json(verdict).into_response(),
        Err(e) => (axum::http::StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "launch_unknown", "code": "launch_unknown", "detail": e }))).into_response(),
    }
}

/// GET /hw/snapshot — the card, its memory and load, and the computer's memory, for the resource monitor.
pub async fn hw_snapshot() -> Json<Value> {
    let snapshot = tokio::task::spawn_blocking(crate::engines::hw::snapshot).await;
    match snapshot {
        Ok(snapshot) => Json(serde_json::to_value(snapshot).unwrap_or(Value::Null)),
        Err(e) => Json(json!({ "message": e.to_string() })),
    }
}
