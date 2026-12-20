//! The mode without the network as the window and the agents see it: what is missing, and the one gate in front of
//! every route that opens a connection.

use axum::extract::{Request, State};
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

use crate::AppState;

/// Routes that ask an address on the network, by method and by path as it is written in the router.
const NETWORK_ROUTES: &[(&str, &str)] = &[
    ("GET", "/catalog/search"),
    ("GET", "/catalog/entry"),
    ("GET", "/catalog/peek"),
    ("POST", "/catalog/install"),
    ("PUT", "/catalog/keys/{source}"),
    ("GET", "/assets/{id}/updates"),
    ("POST", "/families/install"),
    ("POST", "/cloud/models/refresh"),
    ("GET", "/assistant/openrouter/models"),
    ("POST", "/engine/openrouter/verify"),
    ("PUT", "/engine/openrouter/settings"),
    ("POST", "/engine/proxy/test"),
    ("POST", "/updates/check"),
    ("POST", "/updates/install"),
    ("POST", "/engines/components/update"),
    ("POST", "/voice/install"),
];

fn matches_pattern(pattern: &str, path: &str) -> bool {
    let (wanted, given): (Vec<&str>, Vec<&str>) = (pattern.split('/').collect(), path.split('/').collect());
    wanted.len() == given.len() && wanted.iter().zip(&given).all(|(part, value)| part.starts_with('{') && !value.is_empty() || part == value)
}

/// Whether a request of this method and path opens a connection.
pub(crate) fn needs_network(method: &Method, path: &str) -> bool {
    NETWORK_ROUTES.iter().any(|(m, pattern)| *m == method.as_str() && matches_pattern(pattern, path))
}

/// Refuses a request that needs the network while the mode without it is on: 409, `offline` as `error` and `code`.
pub(crate) async fn offline_guard(State(st): State<AppState>, request: Request, next: Next) -> Response {
    if needs_network(request.method(), request.uri().path()) && crate::netpolicy::offline(&st.models_root) {
        return (StatusCode::CONFLICT, Json(json!({ "error": "offline", "code": "offline", "detail": t!("network-offline") }))).into_response();
    }
    next.run(request).await
}

/// GET /network: the mode, the speed limit and every file the program needs that is not on the disk.
pub(super) async fn get(State(st): State<AppState>) -> Response {
    let (root, models_root) = (st.repo_root.clone(), st.models_root.clone());
    let report = tokio::task::spawn_blocking(move || {
        let status = super::engine_setup::setup_status(&root);
        crate::netpolicy::report(crate::netpolicy::offline(&models_root), crate::netpolicy::limit_kbps(&models_root), &status.components)
    })
    .await;
    match report {
        Ok(report) => Json(report).into_response(),
        Err(e) => super::setup_api::internal_error(e.to_string()),
    }
}

#[cfg(test)]
mod tests;
