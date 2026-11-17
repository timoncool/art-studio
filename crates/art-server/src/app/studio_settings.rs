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

/// GET /engine/settings — the settings without secrets, and the values each slot takes.
pub async fn engine_settings(State(st): State<AppState>) -> Json<Value> {
    Json(json!({
        "selection": crate::engines::selection::public_selection(&st.models_root),
        "choices": {
            "local_backend": ["auto", "gpu", "vulkan", "cpu"],
            "run_mode": ["local", "cloud", "mixed"],
            "offline": ["on", "off"],
        },
        "version": crate::app::service::app_version(),
    }))
}

/// GET /hw/snapshot — the card, its memory and load, and the computer's memory, for the resource monitor.
pub async fn hw_snapshot() -> Json<Value> {
    let snapshot = tokio::task::spawn_blocking(crate::engines::hw::snapshot).await;
    match snapshot {
        Ok(snapshot) => Json(serde_json::to_value(snapshot).unwrap_or(Value::Null)),
        Err(e) => Json(json!({ "message": e.to_string() })),
    }
}
