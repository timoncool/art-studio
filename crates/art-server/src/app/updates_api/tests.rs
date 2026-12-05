use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use serde_json::{json, Value};
use tower::ServiceExt;

use crate::{setup::testserver, updates};

fn local(method: &str, uri: &str, body: Option<Value>) -> Request<Body> {
    let builder = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:8798");
    match body {
        Some(body) => builder.header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    }
}

async fn call(app: &axum::Router, request: Request<Body>) -> (StatusCode, Value) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or_else(|error| panic!("{error}: {}", String::from_utf8_lossy(&bytes))))
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn an_offer_is_shown_postponed_installed_and_the_news_are_seen_once() {
    let _alone = updates::test_alone();
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let current = crate::app::service::app_version();

    let (status, view) = call(&app, local("GET", "/updates", None)).await;
    assert_eq!(status, StatusCode::OK, "{view}");
    assert_eq!((view["current"].as_str(), view["program"].is_null(), view["whats_new"].is_null()), (Some(current), true, true), "{view}");
    assert_eq!(view["progress"]["state"], "idle");

    let (status, refused) = call(&app, local("POST", "/updates/install", None)).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::NOT_FOUND, Some("no_update")), "{refused}");
    let (status, refused) = call(&app, local("POST", "/updates/check", None)).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::NOT_IMPLEMENTED, Some("no_shell")), "{refused}");

    updates::offer("999.0.0", Some("notes".into()), true);
    let (_, view) = call(&app, local("GET", "/updates", None)).await;
    assert_eq!((view["program"]["version"].as_str(), view["program"]["postponed"].as_bool(), view["program"]["in_place"].as_bool()), (Some("999.0.0"), Some(false), Some(true)), "{view}");

    let (status, refused) = call(&app, local("POST", "/updates/postpone", Some(json!({ "id": "no-such-engine" })))).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::NOT_FOUND, Some("no_update")), "{refused}");
    let (status, _) = call(&app, local("POST", "/updates/postpone", Some(json!({ "id": "program" })))).await;
    assert_eq!(status, StatusCode::OK);
    let (_, view) = call(&app, local("GET", "/updates", None)).await;
    assert_eq!(view["program"]["postponed"], true, "{view}");

    let installed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let flag = installed.clone();
    updates::set_hooks(|| {}, move || flag.store(true, std::sync::atomic::Ordering::SeqCst));
    let (status, _) = call(&app, local("POST", "/updates/install", None)).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert!(installed.load(std::sync::atomic::Ordering::SeqCst), "the shell was asked to install");

    // the news: a different version was seen last
    std::fs::write(root.path().join("updates.json"), r#"{"last_seen_version":"0.0.0-previous"}"#).unwrap();
    let (_, view) = call(&app, local("GET", "/updates", None)).await;
    assert_eq!(view["whats_new"].as_str(), Some(current), "{view}");
    let (status, _) = call(&app, local("POST", "/updates/seen", None)).await;
    assert_eq!(status, StatusCode::OK);
    let (_, view) = call(&app, local("GET", "/updates", None)).await;
    assert!(view["whats_new"].is_null(), "{view}");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn the_check_in_the_mode_without_the_network_asks_nobody() {
    let _alone = updates::test_alone();
    let root = tempfile::tempdir().unwrap();
    let state = crate::AppState::new(root.path());
    let models_root = state.models_root.clone();
    let app = crate::build_router(state);
    let served = testserver::serve(b"{}".to_vec(), false);
    let asked = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter = asked.clone();
    updates::set_hooks(move || { counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst); }, || {});
    crate::engines::selection::set_selection(&models_root, "offline", "on").unwrap();
    let (status, refused) = call(&app, local("POST", "/updates/check", None)).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::CONFLICT, Some("offline")), "{refused}");
    assert_eq!(asked.load(std::sync::atomic::Ordering::SeqCst), 0, "the shell's updater was not asked");
    assert!(served.heads().is_empty());
    crate::engines::selection::set_selection(&models_root, "offline", "off").unwrap();
    let (status, _) = call(&app, local("POST", "/updates/check", None)).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(asked.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn a_check_asked_by_the_window_is_shown_running_and_then_ended_with_its_round() {
    let _alone = updates::test_alone();
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    updates::set_hooks(|| {}, || {});

    let (status, asked) = call(&app, local("POST", "/updates/check", None)).await;
    assert_eq!((status, asked["round"].as_u64()), (StatusCode::ACCEPTED, Some(1)), "{asked}");
    let (_, view) = call(&app, local("GET", "/updates", None)).await;
    assert_eq!(view["check"], json!({ "round": 1, "state": "checking" }), "{view}");

    updates::none_found();
    let (_, view) = call(&app, local("GET", "/updates", None)).await;
    assert_eq!(view["check"], json!({ "round": 1, "state": "done" }), "{view}");
    assert!(view["program"].is_null(), "{view}");

    let (_, asked) = call(&app, local("POST", "/updates/check", None)).await;
    assert_eq!(asked["round"].as_u64(), Some(2), "a new ask is a new round: {asked}");
    let (_, view) = call(&app, local("GET", "/updates", None)).await;
    assert_eq!(view["check"]["state"], "checking", "{view}");
}
