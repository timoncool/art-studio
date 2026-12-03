use axum::body::{to_bytes, Body, Bytes};
use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, value::RawValue};

use crate::plugins::manifest::{validate_manifest, PermissionScopes, Platform, PluginManifest};
use crate::plugins::marketplace::MAX_INDEX_BYTES;
use crate::plugins::{PluginError, PluginService};
use crate::AppState;

use super::guard;
use super::http::refuse;

mod openapi;

const SMALL_BODY: usize = 512 * 1024;
const MAX_ARCHIVE_BYTES: usize = 16 * 1024 * 1024;
const MAX_BASE64_BYTES: usize = MAX_ARCHIVE_BYTES.div_ceil(3) * 4;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ManifestBody {
    manifest: PluginManifest,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InstallBody {
    id: String,
    version: String,
    platform: Platform,
    archive_base64: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReplaceBody {
    id: String,
    version: String,
    platform: Platform,
    archive_base64: String,
    expected_sha256: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RollbackBody {
    id: String,
    expected_sha256: String,
    expected_snapshot_id: String,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case")]
enum InstallOperation {
    Install(InstallBody),
    Replace(ReplaceBody),
    Rollback(RollbackBody),
}

#[derive(Deserialize)]
#[serde(untagged)]
enum InstallRequest {
    Explicit(InstallOperation),
    Install(InstallBody),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EnableBody {
    approved_permissions: PermissionScopes,
    #[serde(default, deserialize_with = "present_digest")]
    expected_sha256: Option<String>,
}

fn present_digest<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EmptyBody {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RefreshBody<'a> {
    #[serde(borrow)]
    index: Option<&'a RawValue>,
}

fn failed(error: PluginError) -> Response {
    let (status, code, message) = match error {
        PluginError::InvalidManifest(_) | PluginError::InvalidIndex(_) => (
            StatusCode::BAD_REQUEST,
            "plugins_invalid",
            t!("plugins-invalid"),
        ),
        PluginError::NotFound | PluginError::IndexedReleaseNotFound => (
            StatusCode::NOT_FOUND,
            "plugins_not_found",
            t!("plugins-not-found"),
        ),
        PluginError::Conflict => (
            StatusCode::CONFLICT,
            "plugins_conflict",
            t!("plugins-conflict"),
        ),
        PluginError::Changed => (
            StatusCode::CONFLICT,
            "plugins_changed",
            t!("plugins-changed"),
        ),
        PluginError::Scope => (StatusCode::FORBIDDEN, "plugins_scope", t!("plugins-scope")),
        PluginError::Integrity => (
            StatusCode::BAD_REQUEST,
            "plugins_integrity",
            t!("plugins-integrity"),
        ),
        PluginError::Blocked => (
            StatusCode::FORBIDDEN,
            "plugins_blocked",
            t!("plugins-blocked"),
        ),
        PluginError::Storage(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            "plugins_storage",
            t!("plugins-storage"),
        ),
        PluginError::MarketplaceUnavailable => (
            StatusCode::SERVICE_UNAVAILABLE,
            "plugins_marketplace_unavailable",
            t!("plugins-marketplace-unavailable"),
        ),
    };
    refuse(status, code, message)
}

fn oversized() -> Response {
    refuse(
        StatusCode::PAYLOAD_TOO_LARGE,
        "plugins_invalid",
        t!("plugins-invalid"),
    )
}

fn invalid_body() -> Response {
    failed(PluginError::InvalidManifest("body"))
}

async fn bounded_body(body: Body, limit: usize) -> Result<Bytes, Response> {
    to_bytes(body, limit).await.map_err(|_| oversized())
}

async fn json_body<T: DeserializeOwned>(body: Body, limit: usize) -> Result<T, Response> {
    let bytes = bounded_body(body, limit).await?;
    serde_json::from_slice(&bytes).map_err(|_| invalid_body())
}

/// Keep the original index JSON so duplicate keys reach the typed index decoder.
fn index_body(body: &[u8]) -> Result<Option<&[u8]>, Response> {
    let RefreshBody { index } = serde_json::from_slice(body).map_err(|_| invalid_body())?;
    let Some(index) = index else {
        return Ok(None);
    };
    let bytes = index.get().as_bytes();
    if bytes.len() > MAX_INDEX_BYTES {
        return Err(oversized());
    }
    if bytes.first() != Some(&b'{') {
        return Err(invalid_body());
    }
    Ok(Some(bytes))
}

fn archive_bytes(encoded: &str) -> Result<Vec<u8>, Response> {
    if encoded.len() > MAX_BASE64_BYTES {
        return Err(oversized());
    }
    // Standard padded base64 has four characters per three bytes.
    let unpadded = encoded.trim_end_matches('=').len();
    if unpadded.saturating_mul(6) / 8 > MAX_ARCHIVE_BYTES {
        return Err(oversized());
    }
    STANDARD
        .decode(encoded)
        .map_err(|_| failed(PluginError::Integrity))
}

async fn run<T: Send + 'static>(
    state: AppState,
    work: impl FnOnce(&PluginService) -> Result<T, PluginError> + Send + 'static,
) -> Result<T, Response> {
    tokio::task::spawn_blocking(move || work(&state.plugins))
        .await
        .map_err(|error| failed(PluginError::Storage(error.to_string())))?
        .map_err(failed)
}

fn answer<T: Serialize>(result: Result<T, Response>) -> Response {
    match result {
        Ok(value) => Json(value).into_response(),
        Err(response) => response,
    }
}

pub(super) async fn openapi(request: Request) -> Response {
    if !guard::local_origin(request.headers()) {
        return guard::foreign_origin();
    }
    answer(openapi::document().map_err(|error| failed(PluginError::Storage(error))))
}

pub(super) async fn list(State(state): State<AppState>, request: Request) -> Response {
    if !guard::local_origin(request.headers()) {
        return guard::foreign_origin();
    }
    answer(run(state, PluginService::list).await)
}

pub(super) async fn get(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if !guard::local_origin(request.headers()) {
        return guard::foreign_origin();
    }
    answer(run(state, move |service| service.get(&id)).await)
}

pub(super) async fn validate(request: Request) -> Response {
    if !guard::local_origin(request.headers()) {
        return guard::foreign_origin();
    }
    let body: ManifestBody = match json_body(request.into_body(), SMALL_BODY).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(
        validate_manifest(&body.manifest)
            .map(|()| json!({"valid": true}))
            .map_err(failed),
    )
}

pub(super) async fn marketplace(State(state): State<AppState>, request: Request) -> Response {
    if !guard::local_origin(request.headers()) {
        return guard::foreign_origin();
    }
    answer(run(state, PluginService::cached_index).await)
}

pub(super) async fn refresh(State(state): State<AppState>, request: Request) -> Response {
    if !guard::local_origin(request.headers()) {
        return guard::foreign_origin();
    }
    let body = match bounded_body(request.into_body(), MAX_INDEX_BYTES + 128).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let bytes = match index_body(&body) {
        Ok(Some(index)) => body.slice_ref(index),
        Ok(None) => return failed(PluginError::MarketplaceUnavailable),
        Err(response) => return response,
    };
    answer(run(state, move |service| service.refresh_index(&bytes)).await)
}

pub(super) async fn install(State(state): State<AppState>, request: Request) -> Response {
    if !guard::local_origin(request.headers()) {
        return guard::foreign_origin();
    }
    let request: InstallRequest = match json_body(request.into_body(), MAX_BASE64_BYTES + 4096).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let operation = match request {
        InstallRequest::Explicit(operation) => operation,
        InstallRequest::Install(body) => InstallOperation::Install(body),
    };
    let result = match operation {
        InstallOperation::Install(body) => {
            let Some(encoded) = body.archive_base64 else {
                return failed(PluginError::MarketplaceUnavailable);
            };
            let bytes = match archive_bytes(&encoded) {
                Ok(bytes) => bytes,
                Err(response) => return response,
            };
            run(state, move |service| {
                service.install_indexed(&body.id, &body.version, body.platform, bytes)
            })
            .await
        }
        InstallOperation::Replace(body) => {
            let bytes = match archive_bytes(&body.archive_base64) {
                Ok(bytes) => bytes,
                Err(response) => return response,
            };
            run(state, move |service| {
                service.replace_indexed(
                    &body.id,
                    &body.version,
                    body.platform,
                    bytes,
                    &body.expected_sha256,
                )
            })
            .await
        }
        InstallOperation::Rollback(body) => {
            run(state, move |service| {
                service.rollback(&body.id, &body.expected_sha256, &body.expected_snapshot_id)
            })
            .await
        }
    };
    answer(result)
}

pub(super) async fn enable(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if !guard::local_origin(request.headers()) {
        return guard::foreign_origin();
    }
    let body: EnableBody = match json_body(request.into_body(), SMALL_BODY).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(
        run(state, move |service| {
            service.enable(
                &id,
                &body.approved_permissions,
                body.expected_sha256.as_deref(),
            )
        })
        .await,
    )
}

pub(super) async fn disable(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if !guard::local_origin(request.headers()) {
        return guard::foreign_origin();
    }
    if let Err(response) = json_body::<EmptyBody>(request.into_body(), SMALL_BODY).await {
        return response;
    }
    answer(run(state, move |service| service.disable(&id)).await)
}

pub(super) async fn uninstall(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if !guard::local_origin(request.headers()) {
        return guard::foreign_origin();
    }
    match bounded_body(request.into_body(), SMALL_BODY).await {
        Ok(body) if body.is_empty() || serde_json::from_slice::<EmptyBody>(&body).is_ok() => {}
        Ok(_) => return invalid_body(),
        Err(response) => return response,
    }
    match run(state, move |service| service.uninstall(&id)).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(response) => response,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn approval_pin_is_optional_but_rejects_null_and_duplicates() {
        const REQUIRED: &str =
            r#""approved_permissions":{"network":[],"folders":[],"processes":false}"#;
        let legacy: EnableBody = serde_json::from_str(&format!("{{{REQUIRED}}}")).unwrap();
        assert!(legacy.expected_sha256.is_none());
        let pin = "a".repeat(64);
        let pinned: EnableBody =
            serde_json::from_str(&format!("{{{REQUIRED},\"expected_sha256\":\"{pin}\"}}")).unwrap();
        assert_eq!(pinned.expected_sha256.as_deref(), Some(pin.as_str()));
        for malformed in [
            format!("{{{REQUIRED},\"expected_sha256\":null}}"),
            format!("{{{REQUIRED},\"expected_sha256\":\"{pin}\",\"expected_sha256\":\"{pin}\"}}"),
            r#"{"approved_permissions":{"network":["loopback","loopback"],"folders":[],"processes":false}}"#.into(),
        ] {
            assert!(serde_json::from_str::<EnableBody>(&malformed).is_err());
        }
        let response = failed(PluginError::Changed);
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let bytes = to_bytes(response.into_body(), SMALL_BODY).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()["error"],
            "plugins_changed"
        );
    }

    #[test]
    fn preserves_index_bytes_and_bounds_before_decoding() {
        let raw =
            br#"{"index":{"schema_version":1,"schema_version":2,"entries":[],"blocked_ids":[]}}"#;
        let index = index_body(raw).unwrap().unwrap();
        assert!(crate::plugins::marketplace::parse_index(index).is_err());
        assert!(index_body(br#"{"url":"https://example.org"}"#).is_err());
        assert!(index_body(b"{}").unwrap().is_none());
        let over = format!(
            "{{\"index\":{{\"field\":\"{}\"}}}}",
            "x".repeat(MAX_INDEX_BYTES)
        );
        assert_eq!(
            index_body(over.as_bytes()).unwrap_err().status(),
            StatusCode::PAYLOAD_TOO_LARGE
        );
        let encoded = "A".repeat(MAX_BASE64_BYTES);
        assert_eq!(
            archive_bytes(&encoded).unwrap_err().status(),
            StatusCode::PAYLOAD_TOO_LARGE
        );
    }
}
