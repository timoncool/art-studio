//! Explicit, bounded maintenance of the duplicate index.

use std::num::NonZeroU16;

use axum::extract::{
    Json, Query, State,
    rejection::{JsonRejection, QueryRejection},
};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use super::create_api::{bad_works_parameter, lost};
use super::fail::Fail;
use super::http::joined;
use crate::{
    AppState,
    library::{LegacyFingerprintPage, LegacyFingerprintReadiness},
    platform::workspace::is_pid,
};

const MAX_LIMIT: u16 = 32;
const MAX_PROJECT_BYTES: usize = 256;
const MAX_CURSOR_BYTES: usize = 1024;
const CURSOR_VERSION: &str = "legacy-v1";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ReadinessRequest {
    project: Option<String>,
    #[serde(default = "default_limit")]
    limit: u16,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct BackfillRequest {
    project: Option<String>,
    #[serde(default = "default_limit")]
    limit: u16,
    after: Option<String>,
}

fn default_limit() -> u16 {
    MAX_LIMIT
}

fn validate(project: Option<&str>, limit: u16) -> Result<NonZeroU16, Fail> {
    if project.is_some_and(|project| {
        project.trim().is_empty() || project.contains('\0') || project.len() > MAX_PROJECT_BYTES
    }) {
        return Err(bad_works_parameter(
            "project",
            "a nonblank project, up to 256 UTF-8 bytes",
        ));
    }
    NonZeroU16::new(limit)
        .filter(|limit| limit.get() <= MAX_LIMIT)
        .ok_or_else(|| bad_works_parameter("limit", "an integer from 1 to 32"))
}

fn scope_key(project: Option<&str>) -> String {
    let mut digest = blake3::Hasher::new();
    if let Some(project) = project {
        digest.update(&[1]);
        digest.update(project.as_bytes());
    } else {
        digest.update(&[0]);
    }
    digest.finalize().to_hex().to_string()
}

fn encode_after(scope: &str, id: &str) -> String {
    format!("{CURSOR_VERSION}.{scope}.{id}")
}

fn decode_after<'a>(scope: &str, cursor: Option<&'a str>) -> Result<Option<&'a str>, Fail> {
    let Some(cursor) = cursor else {
        return Ok(None);
    };
    let invalid = || bad_works_parameter("after", "a backfill cursor for this project selection");
    if cursor.len() > MAX_CURSOR_BYTES {
        return Err(invalid());
    }
    let mut fields = cursor.split('.');
    match (fields.next(), fields.next(), fields.next(), fields.next()) {
        (Some(CURSOR_VERSION), Some(key), Some(id), None) if key == scope && is_pid(id) => {
            Ok(Some(id))
        }
        _ => Err(invalid()),
    }
}

pub(super) async fn readiness(
    State(state): State<AppState>,
    asked: Result<Query<ReadinessRequest>, QueryRejection>,
) -> Response {
    let Ok(Query(ReadinessRequest { project, limit })) = asked else {
        return bad_works_parameter("query", "project and limit").into_response();
    };
    let limit = match validate(project.as_deref(), limit) {
        Ok(limit) => limit,
        Err(error) => return error.into_response(),
    };
    let library = state.library.clone();
    match joined(
        tokio::task::spawn_blocking(move || {
            library.legacy_fingerprint_readiness(project.as_deref(), limit)
        })
        .await,
    ) {
        Ok(Ok(LegacyFingerprintReadiness {
            remaining,
            has_more,
        })) => Json(json!({ "remaining": remaining, "has_more": has_more })).into_response(),
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

pub(super) async fn backfill(
    State(state): State<AppState>,
    asked: Result<Json<BackfillRequest>, JsonRejection>,
) -> Response {
    let Ok(Json(BackfillRequest {
        project,
        limit,
        after,
    })) = asked
    else {
        return bad_works_parameter("body", "a JSON object with project, limit and after")
            .into_response();
    };
    let limit = match validate(project.as_deref(), limit) {
        Ok(limit) => limit,
        Err(error) => return error.into_response(),
    };
    let scope = scope_key(project.as_deref());
    let after = match decode_after(&scope, after.as_deref()) {
        Ok(after) => after.map(str::to_owned),
        Err(error) => return error.into_response(),
    };
    let library = state.library.clone();
    match joined(
        tokio::task::spawn_blocking(move || {
            library.backfill_legacy_fingerprints(project.as_deref(), limit, after.as_deref())
        })
        .await,
    ) {
        Ok(Ok(LegacyFingerprintPage {
            examined,
            updated,
            skipped,
            next,
        })) => {
            let next = next.as_deref().map(|id| encode_after(&scope, id));
            Json(json!({ "examined": examined, "updated": updated, "skipped": skipped, "next": next })).into_response()
        }
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_limits_and_projects() {
        assert!(validate(None, 0).is_err());
        assert!(validate(None, 33).is_err());
        assert!(validate(Some(" \t "), 1).is_err());
        assert!(validate(Some("a\0b"), 1).is_err());
        assert!(validate(Some(&"я".repeat(129)), 1).is_err());
        assert_eq!(
            validate(None, default_limit()).ok().map(NonZeroU16::get),
            Some(32)
        );
        assert!(serde_json::from_str::<BackfillRequest>(r#"{"limit":null}"#).is_err());
        assert!(serde_json::from_str::<BackfillRequest>(r#"{"start":true}"#).is_err());
    }

    #[test]
    fn cursor_resumes_only_with_its_original_project_scope() {
        let project = scope_key(Some("A"));
        let id = "53d09fbce24a46378e252a5b37d6da7b9";
        let cursor = encode_after(&project, id);
        assert!(
            matches!(decode_after(&project, Some(&cursor)), Ok(Some(received)) if received == id)
        );
        assert!(matches!(decode_after(&project, None), Ok(None)));
        assert!(decode_after(&scope_key(Some("a")), Some(&cursor)).is_err());
        assert!(decode_after(&scope_key(None), Some(&cursor)).is_err());
        assert!(decode_after(&project, Some("")).is_err());
        assert!(decode_after(&project, Some(&"x".repeat(1025))).is_err());
    }

    #[tokio::test]
    async fn explicit_pages_pause_resume_and_keep_the_project_scope() {
        use axum::{
            Router,
            body::Body,
            http::{Request, StatusCode},
            routing::{get, post},
        };
        use serde_json::Value;
        use tower::ServiceExt;

        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        for (project, purpose) in [
            ("a", None),
            ("a", None),
            ("b", None),
            ("a", Some("style_preview")),
        ] {
            let mut work = crate::library::tests::new_work("fixture", 1);
            work.project = Some(project.to_owned());
            work.purpose = purpose.map(str::to_owned);
            state.library.add(work).unwrap();
        }
        let db = rusqlite::Connection::open(root.path().join("data").join("library.db")).unwrap();
        db.execute("UPDATE works SET exact_pixel_digest = NULL", [])
            .unwrap();
        let app = Router::new()
            .route("/works/duplicates/readiness", get(readiness))
            .route("/works/duplicates/backfill", post(backfill))
            .with_state(state);
        let request = |method, path, body: Option<Value>| {
            let app = app.clone();
            let request = Request::builder()
                .method(method)
                .uri(path)
                .header("content-type", "application/json")
                .body(
                    body.map(|value| Body::from(value.to_string()))
                        .unwrap_or_else(Body::empty),
                )
                .unwrap();
            async move {
                let response = app.oneshot(request).await.unwrap();
                let status = response.status();
                let body = axum::body::to_bytes(response.into_body(), 4096)
                    .await
                    .unwrap();
                (status, serde_json::from_slice::<Value>(&body).unwrap())
            }
        };
        let ready = "/works/duplicates/readiness?project=a&limit=1";
        let fill = "/works/duplicates/backfill";
        assert_eq!(
            request("GET", ready, None).await,
            (StatusCode::OK, json!({"remaining":1,"has_more":true}))
        );
        assert_eq!(request("GET", ready, None).await.1["has_more"], true);
        assert_eq!(
            request("POST", fill, Some(json!({"project":"a","limit":33})))
                .await
                .0,
            StatusCode::BAD_REQUEST
        );
        let (status, first) = request("POST", fill, Some(json!({"project":"a","limit":1}))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(first["examined"], 1);
        assert_eq!(first["updated"], 1);
        assert_eq!(first["skipped"], 0);
        let after = first["next"].as_str().unwrap();
        assert_eq!(
            request("GET", ready, None).await.1,
            json!({"remaining":1,"has_more":false})
        );
        let remaining = || {
            db.query_row(
                "SELECT count(*) FROM works WHERE exact_pixel_digest IS NULL",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
        };
        assert_eq!(remaining(), 3);

        assert_eq!(
            request("POST", fill, Some(json!({"project":"b","after":after})))
                .await
                .0,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(remaining(), 3);
        assert_eq!(
            request("POST", fill, Some(json!({"project":"a","after":after}))).await,
            (
                StatusCode::OK,
                json!({"examined":1,"updated":1,"skipped":0,"next":null})
            ),
        );
        assert_eq!(remaining(), 2);
    }
}
