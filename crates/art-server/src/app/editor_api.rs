//! HTTP adapters of the full-screen miniPaint editor component: whether its files are installed, the install on
//! demand, and the files served to its iframe.

use axum::extract::{Path as AxPath, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

use crate::editor::{self, EditorError};
use crate::AppState;

pub(super) fn failure(error: EditorError) -> Response {
    let status = match error.code {
        "offline" => StatusCode::CONFLICT,
        "download_failed" | "checksum_mismatch" => StatusCode::BAD_GATEWAY,
        "path_invalid" => StatusCode::BAD_REQUEST,
        "not_installed" | "file_missing" => StatusCode::NOT_FOUND,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    let code = error.code;
    (status, Json(json!({ "error": code, "code": code, "detail": error.detail }))).into_response()
}

/// GET /editor/status -> `{installed, version, bytes, missing}`.
pub(super) async fn status(State(st): State<AppState>) -> Response {
    let root = st.repo_root.clone();
    match tokio::task::spawn_blocking(move || editor::status(&root)).await {
        Ok(status) => Json(status).into_response(),
        Err(error) => super::setup_api::internal_error(error.to_string()),
    }
}

/// POST /editor/install -> installs the pinned editor files from a local cache or the network, checking size
/// and SHA-256; files already installed are kept. The offline mark is checked after the cache lookup, so an
/// installed or cached editor works in the mode without the network.
pub(super) async fn install(State(st): State<AppState>) -> Response {
    let root = st.repo_root.clone();
    let offline = crate::netpolicy::offline(&st.models_root);
    match tokio::task::spawn_blocking(move || editor::install(&root, offline)).await {
        Ok(Ok(installed)) => Json(installed).into_response(),
        Ok(Err(error)) => failure(error),
        Err(error) => super::setup_api::internal_error(error.to_string()),
    }
}

/// GET /editor/files/{*path} -> an installed editor file with its content type; only inside the editor's
/// installed folder, and 404 until the editor is installed.
pub(super) async fn files(State(st): State<AppState>, AxPath(path): AxPath<String>) -> Response {
    let root = st.repo_root.clone();
    let shown = path.clone();
    let resolved = tokio::task::spawn_blocking(move || editor::installed_file(&root, &path)).await;
    let file = match resolved {
        Ok(Ok(file)) => file,
        Ok(Err(error)) => return failure(error),
        Err(error) => return super::setup_api::internal_error(error.to_string()),
    };
    match tokio::fs::read(&file.path).await {
        Ok(bytes) => ([(header::CONTENT_TYPE, file.mime)], bytes).into_response(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            failure(EditorError::new("file_missing", t!("editor-file-missing", path = shown)))
        }
        Err(error) => failure(EditorError::new("io", error.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use axum::body::{to_bytes, Body};
    use axum::http::{header, Method, Request, StatusCode};
    use serde_json::Value;
    use tower::ServiceExt;

    use crate::editor::{self, PINS};

    fn request(method: Method, path: &str) -> Request<Body> {
        Request::builder()
            .method(method)
            .uri(path)
            .header(header::HOST, "127.0.0.1:8798")
            .body(Body::empty())
            .unwrap()
    }

    async fn json(response: axum::response::Response) -> Value {
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap()
    }

    #[tokio::test]
    async fn editor_routes_report_status_serve_files_and_refuse_traversal() {
        let root = tempfile::tempdir().unwrap();
        let app = crate::build_router(crate::AppState::new(root.path()));

        let response = app.clone().oneshot(request(Method::GET, "/editor/status")).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let status = json(response).await;
        assert_eq!(status["installed"], false);
        assert_eq!(status["version"], "4.16.0");
        assert_eq!(status["bytes"], 0);
        assert_eq!(status["missing"].as_array().unwrap().len(), PINS.len());

        let response = app.clone().oneshot(request(Method::GET, "/editor/files/index.html")).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(json(response).await["code"], "not_installed");

        let target = editor::dir(root.path());
        for pin in PINS {
            let mut path = target.clone();
            for part in pin.path.split('/') {
                path.push(part);
            }
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::File::create(&path).unwrap().set_len(pin.bytes).unwrap();
        }

        let response = app.clone().oneshot(request(Method::GET, "/editor/status")).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let status = json(response).await;
        assert_eq!(status["installed"], true);
        assert_eq!(status["missing"].as_array().unwrap().len(), 0);
        assert_eq!(status["bytes"], PINS.iter().map(|pin| pin.bytes).sum::<u64>());

        let response = app.clone().oneshot(request(Method::GET, "/editor/files/index.html?lang=ru")).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CONTENT_TYPE], "text/html; charset=utf-8");
        assert_eq!(to_bytes(response.into_body(), usize::MAX).await.unwrap().len(), PINS[0].bytes as usize);

        let response = app.clone().oneshot(request(Method::GET, "/editor/files/dist/bundle.js")).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CONTENT_TYPE], "text/javascript; charset=utf-8");

        for traversal in ["/editor/files/..%2F..%2Fout.log", "/editor/files/%2e%2e/%2e%2e/out.log", "/editor/files/..%5C..%5Cout.log"] {
            let response = app.clone().oneshot(request(Method::GET, traversal)).await.unwrap();
            assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{traversal}");
            assert_eq!(json(response).await["code"], "path_invalid", "{traversal}");
        }

        let response = app.clone().oneshot(request(Method::GET, "/editor/files/not-there.txt")).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn install_refuses_offline_when_no_cache_has_the_files() {
        let root = tempfile::tempdir().unwrap();
        let state = crate::AppState::new(root.path());
        crate::engines::selection::set_selection(&state.models_root, "offline", "on").unwrap();
        let app = crate::build_router(state);
        let request = Request::builder()
            .method(Method::POST)
            .uri("/editor/install")
            .header(header::HOST, "127.0.0.1:8798")
            .body(Body::empty())
            .unwrap();
        let response = app.oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let body = json(response).await;
        assert_eq!((body["error"].as_str(), body["code"].as_str()), (Some("offline"), Some("offline")));
        assert!(body["detail"].as_str().is_some_and(|detail| !detail.is_empty()));
    }
}
