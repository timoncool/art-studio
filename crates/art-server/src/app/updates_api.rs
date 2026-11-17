//! The routes of updates: the program's own and the engines', what is postponed, and the news shown once.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use crate::{updates, AppState};

fn refused(status: StatusCode, code: &str, detail: String) -> Response {
    (status, Json(json!({ "error": code, "code": code, "detail": detail }))).into_response()
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// The components of the manifest the release replaces: id, name, reason and what is still to download.
fn engine_offers(root: &std::path::Path) -> Vec<(String, String, String, u64)> {
    let status = super::engine_setup::setup_status(root);
    let held = crate::engines::builds::Settings::load(root).map(|settings| settings.held).unwrap_or_else(|e| {
        tracing::error!("[ERROR] the engines' settings were not read, held builds show as updates: {e}");
        Default::default()
    });
    status
        .updates
        .iter()
        .filter(|update| !held.contains(&update.id))
        .map(|update| {
            let bytes = status.components.iter().find(|c| c.id == update.id).map_or(0, |c| c.size.saturating_sub(c.bytes_on_disk));
            (update.id.clone(), update.name.clone(), update.reason.clone(), bytes)
        })
        .collect()
}

/// GET /updates: the program's offer, the engines' offers, the news to show once and where an installation stands.
pub(super) async fn get(State(st): State<AppState>) -> Response {
    let root = st.repo_root.clone();
    let answer = tokio::task::spawn_blocking(move || {
        let stored = updates::Stored::load(&root)?;
        Ok::<_, String>(updates::view(super::service::app_version(), &stored, engine_offers(&root), now()))
    })
    .await;
    match answer {
        Ok(Ok(view)) => Json(view).into_response(),
        Ok(Err(e)) => super::setup_api::internal_error(e),
        Err(e) => super::setup_api::internal_error(e.to_string()),
    }
}

/// POST /updates/check: asks the updater of the shell now; the answer shows in GET /updates.
pub(super) async fn check() -> Response {
    if !updates::request_check() {
        return refused(StatusCode::NOT_IMPLEMENTED, "no_shell", t!("updates-no-shell"));
    }
    (StatusCode::ACCEPTED, Json(json!({ "checking": true }))).into_response()
}

/// POST /updates/install: installs the offered update of the program through the shell.
pub(super) async fn install() -> Response {
    if updates::current_offer().is_none() {
        return refused(StatusCode::NOT_FOUND, "no_update", t!("updates-nothing-offered"));
    }
    if !updates::request_install() {
        return refused(StatusCode::NOT_IMPLEMENTED, "no_shell", t!("updates-no-shell"));
    }
    (StatusCode::ACCEPTED, Json(json!({ "installing": true }))).into_response()
}

/// POST /updates/postpone {id}: puts an offer (`program` or an engine's component id) off for a week.
pub(super) async fn postpone(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let Some(id) = body.get("id").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()).map(str::to_string) else {
        return refused(StatusCode::BAD_REQUEST, "bad_request", t!("engine-bad-request", field = "id".to_string(), detail = "program or a component id".to_string()));
    };
    let root = st.repo_root.clone();
    let offered = {
        let (root, id) = (root.clone(), id.clone());
        tokio::task::spawn_blocking(move || id == updates::PROGRAM && updates::current_offer().is_some() || engine_offers(&root).iter().any(|offer| offer.0 == id)).await
    };
    match offered {
        Ok(true) => {}
        Ok(false) => return refused(StatusCode::NOT_FOUND, "no_update", t!("updates-unknown-offer", id = id)),
        Err(e) => return super::setup_api::internal_error(e.to_string()),
    }
    match updates::postpone(&root, &id, now()) {
        Ok(postponed) => Json(json!({ "postponed": postponed })).into_response(),
        Err(e) => super::setup_api::internal_error(e),
    }
}

/// POST /updates/seen: the person has seen the news of the running version.
pub(super) async fn seen(State(st): State<AppState>) -> Response {
    match updates::mark_seen(&st.repo_root, super::service::app_version()) {
        Ok(()) => Json(json!({ "seen": super::service::app_version() })).into_response(),
        Err(e) => super::setup_api::internal_error(e),
    }
}

#[cfg(test)]
mod tests;
