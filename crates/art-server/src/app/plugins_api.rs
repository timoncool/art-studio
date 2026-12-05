#![allow(clippy::result_large_err)]

use axum::body::{to_bytes, Body, Bytes};
use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::plugins::manifest::{validate_manifest, PermissionScopes, Platform, PluginManifest};
use crate::plugins::marketplace::MAX_INDEX_BYTES;
use crate::plugins::{ContributionError, PluginError, PluginService, ProcessError};
use crate::AppState;

use super::guard;
use super::http::refuse;

mod openapi;

const SMALL_BODY: usize = 512 * 1024;
const MAX_ARCHIVE_BYTES: usize = 16 * 1024 * 1024;
const MAX_BASE64_BYTES: usize = MAX_ARCHIVE_BYTES.div_ceil(3) * 4;
const MAX_SIGNATURE_BYTES: usize = 16 * 1024;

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
struct RefreshBody {
    index: Option<String>,
    signature: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InvokeBody {
    expected_sha256: String,
    contribution: String,
    arguments: Map<String, Value>,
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
        PluginError::StaleIndex => (
            StatusCode::CONFLICT,
            "plugins_index_stale",
            t!("plugins-invalid"),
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

fn index_body(body: &[u8]) -> Result<Option<(String, String)>, Response> {
    let RefreshBody { index, signature } = serde_json::from_slice(body).map_err(|_| {
        if body.len() > MAX_INDEX_BYTES + 128 { oversized() } else { invalid_body() }
    })?;
    let (index, signature) = match (index, signature) {
        (Some(index), Some(signature)) => (index, signature),
        (None, None) => return Ok(None),
        _ => return Err(invalid_body()),
    };
    if index.len() > MAX_INDEX_BYTES || signature.len() > MAX_SIGNATURE_BYTES {
        return Err(oversized());
    }
    Ok(Some((index, signature)))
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
    let body = match bounded_body(request.into_body(), 6 * MAX_INDEX_BYTES + MAX_SIGNATURE_BYTES + 128).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let (index, signature) = match index_body(&body) {
        Ok(Some(snapshot)) => snapshot,
        Ok(None) => return failed(PluginError::MarketplaceUnavailable),
        Err(response) => return response,
    };
    let result = run(state, move |service| service.refresh_signed_index(index.as_bytes(), &signature)).await;
    answer_change(result)
}

pub(super) async fn invoke(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if !guard::local_origin(request.headers()) {
        return guard::foreign_origin();
    }
    let body: InvokeBody = match json_body(request.into_body(), MAX_INDEX_BYTES + 4096).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    match state.invoke_plugin(id, body.expected_sha256, body.contribution, body.arguments).await {
        Ok(value) => Json(value).into_response(),
        Err(error) => {
            let code = error.code();
            let (status, detail) = match error {
                ProcessError::Contribution(ContributionError::Disabled) =>
                    return refuse(StatusCode::FORBIDDEN, "plugins_disabled", t!("plugins-scope")),
                ProcessError::Contribution(ContributionError::ApprovalPinRequired) =>
                    return refuse(StatusCode::FORBIDDEN, "plugins_approval_pin", t!("plugins-scope")),
                ProcessError::Contribution(ContributionError::Plugin(PluginError::IndexedReleaseNotFound)) =>
                    return refuse(StatusCode::NOT_FOUND, "plugins_package_missing", t!("plugins-not-found")),
                ProcessError::UnsupportedPlatform => {
                    return (StatusCode::CONFLICT, Json(json!({
                        "error": code, "args": {"action": "use_supported_environment"},
                    }))).into_response();
                }
                ProcessError::CleanupUnsupported => {
                    return (StatusCode::CONFLICT, Json(json!({
                        "error": code, "args": {"action": "use_supported_environment_or_non_gpu_operation"},
                    }))).into_response();
                }
                ProcessError::Revoked => (StatusCode::FORBIDDEN, t!("plugins-blocked")),
                ProcessError::Contribution(ContributionError::UndeclaredContribution) =>
                    (StatusCode::NOT_FOUND, t!("plugins-not-found")),
                ProcessError::GpuNotApproved => (StatusCode::FORBIDDEN, t!("plugins-scope")),
                ProcessError::QueueBusy | ProcessError::EngineBusy | ProcessError::AlreadyLeased =>
                    (StatusCode::CONFLICT, t!("engines-busy")),
                ProcessError::NotOwner => (StatusCode::CONFLICT, t!("plugins-scope")),
                ProcessError::Timeout => (StatusCode::GATEWAY_TIMEOUT, t!("plugins-invalid")),
                ProcessError::Protocol => (StatusCode::BAD_GATEWAY, t!("plugins-invalid")),
                ProcessError::Child(detail) => {
                    return (StatusCode::BAD_GATEWAY, Json(json!({
                        "error": code, "detail": t!("plugins-invalid"), "args": {"child_error": detail},
                    }))).into_response();
                }
                ProcessError::Cleanup(detail) => {
                    return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({
                        "error": code, "detail": t!("plugins-storage"), "cleanup_error": detail,
                    }))).into_response();
                }
                ProcessError::CleanupUnproven(detail) => {
                    return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({
                        "error": code, "args": {"action": "stop_remaining_plugin_processes_then_restart_studio"},
                        "cleanup_error": detail,
                    }))).into_response();
                }
                ProcessError::Host(detail) => {
                    tracing::error!(%detail, "plugin host failed");
                    (StatusCode::INTERNAL_SERVER_ERROR, t!("plugins-storage"))
                }
                ProcessError::Contribution(ContributionError::Plugin(error)) => return failed(error),
            };
            refuse(status, code, detail)
        }
    }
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
    answer_change(result)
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
    answer_change(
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
    answer_change(run(state, move |service| service.disable(&id)).await)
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
        Ok(()) => {
            crate::app::publish(json!({"changed": "plugins"}));
            StatusCode::NO_CONTENT.into_response()
        }
        Err(response) => response,
    }
}

fn answer_change<T: Serialize>(result: Result<T, Response>) -> Response {
    if result.is_ok() {
        crate::app::publish(json!({"changed": "plugins"}));
    }
    answer(result)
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
        let index = r#"{"schema_version":1,"schema_version":2,"entries":[],"blocked_ids":[]}"#;
        let body = json!({"index": index, "signature": "fixture"}).to_string();
        let (decoded, signature) = index_body(body.as_bytes()).unwrap().unwrap();
        assert_eq!(decoded.as_bytes(), index.as_bytes());
        assert_eq!(signature, "fixture");
        assert!(crate::plugins::marketplace::parse_index(decoded.as_bytes()).is_err());
        assert!(index_body(br#"{"url":"https://example.org"}"#).is_err());
        assert!(index_body(b"{}").unwrap().is_none());
        let over = json!({"index": "x".repeat(MAX_INDEX_BYTES + 1), "signature": "fixture"}).to_string();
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
