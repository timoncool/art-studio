use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use serde_json::{json, Value};
use tower::ServiceExt;

use crate::engines::selection::set_selection;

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
async fn a_clean_folder_is_not_ready_and_waits_for_the_least_model() {
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let (status, first) = call(&app, local("GET", "/first-run", None)).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!((first["passed"].clone(), first["mode"].as_str()), (json!(false), Some("local")));
    let family = first["minimum"]["family"].as_str().expect("a model to start with").to_string();
    let wanted: Vec<String> = first["minimum"]["files"].as_array().unwrap().iter().map(|file| file["id"].as_str().unwrap().to_string()).collect();
    let (_, setup) = call(&app, local("GET", "/setup/status", None)).await;
    let cannot = first["verdict"] == "cannot";
    assert_eq!(setup["firstRun"]["waitsForExit"], cannot, "a computer that cannot run it shows the first run for its exits");
    if !cannot {
        assert_eq!(setup["ready"], false, "{family} is not on disk, so the first run is shown");
        for id in &wanted {
            let component = setup["components"].as_array().unwrap().iter().find(|component| component["id"] == *id).unwrap_or_else(|| panic!("no component {id}"));
            assert_eq!(component["requirement"], "required", "{id}");
        }
    }
    assert_eq!(setup["firstRun"]["passed"], false);
}

#[tokio::test]
async fn the_cloud_and_mixed_leave_the_first_run_and_local_does_not() {
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let (status, _) = call(&app, local("POST", "/first-run/mode", Some(json!({ "mode": "turbo" })))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (_, local_mode) = call(&app, local("POST", "/first-run/mode", Some(json!({ "mode": "local" })))).await;
    assert_eq!(local_mode["passed"], false);
    let (status, cloud) = call(&app, local("POST", "/first-run/mode", Some(json!({ "mode": "cloud" })))).await;
    assert_eq!(status, StatusCode::OK, "{cloud}");
    assert_eq!((cloud["mode"].as_str(), cloud["passed"].clone(), cloud["how"].as_str()), (Some("cloud"), json!(true), Some("cloud")));
    let (_, setup) = call(&app, local("GET", "/setup/status", None)).await;
    let owed = setup["components"].as_array().unwrap().iter().filter(|component| component["requirement"] == "required" && !component["id"].as_str().unwrap().starts_with("test-")).count();
    assert_eq!(owed, 0, "in the cloud no model or engine build is waited for");
    assert_eq!(setup["firstRun"]["how"], "cloud");
}

#[tokio::test]
async fn looking_around_is_remembered_and_a_wrong_reason_is_refused() {
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let (status, _) = call(&app, local("POST", "/first-run/finish", Some(json!({ "how": "nonsense" })))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, refused) = call(&app, local("POST", "/first-run/finish", Some(json!({ "how": "installed" })))).await;
    assert_eq!(status, StatusCode::CONFLICT, "a refused precondition is not a fault of the server: {refused}");
    assert_eq!(refused["code"], "not_installed", "{refused}");
    let (_, kept) = call(&app, local("GET", "/first-run", None)).await;
    assert_eq!(kept["passed"], false, "nothing is on disk, so the run is not marked installed");
    let (status, left) = call(&app, local("POST", "/first-run/finish", Some(json!({ "how": "look_around" })))).await;
    assert_eq!((status, left["passed"].clone()), (StatusCode::OK, json!(true)));
    let (_, again) = call(&app, local("GET", "/first-run", None)).await;
    assert_eq!(again["how"], "look_around");
}

#[tokio::test]
async fn the_download_is_refused_in_the_mode_without_the_network() {
    let root = tempfile::tempdir().unwrap();
    let state = crate::AppState::new(root.path());
    set_selection(&state.models_root, "offline", "on").unwrap();
    let app = crate::build_router(state);
    let (status, answer) = call(&app, local("POST", "/first-run/start", None)).await;
    assert_eq!((status, answer["code"].as_str()), (StatusCode::CONFLICT, Some("offline")), "{answer}");
    let (status, answer) = call(&app, local("POST", "/first-run/recommended-set", None)).await;
    assert_eq!((status, answer["code"].as_str()), (StatusCode::CONFLICT, Some("offline")), "{answer}");
    let (status, privacy) = call(&app, local("GET", "/privacy", None)).await;
    assert_eq!((status, privacy["hub"]["code"].as_str()), (StatusCode::OK, Some("offline")), "the hub is closed for the mode first: {privacy}");
}

#[tokio::test]
async fn low_memory_is_kept_and_changes_what_the_report_names() {
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let (status, _) = call(&app, local("POST", "/first-run/low-memory", Some(json!({})))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (_, usual) = call(&app, local("GET", "/first-run", None)).await;
    let (_, low) = call(&app, local("POST", "/first-run/low-memory", Some(json!({ "on": true })))).await;
    assert_eq!(low["low_memory"], true);
    assert!(low["minimum"]["missing_bytes"].as_u64().unwrap() <= usual["minimum"]["missing_bytes"].as_u64().unwrap());
}

#[tokio::test]
async fn the_privacy_table_and_the_consents_can_be_read_and_changed() {
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let (status, privacy) = call(&app, local("GET", "/privacy", None)).await;
    assert_eq!(status, StatusCode::OK, "{privacy}");
    let rows = privacy["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 5);
    assert_eq!(rows.iter().find(|row| row["id"] == "statistics").unwrap()["on"], false, "nothing is counted before the box is ticked");
    assert_eq!(rows.iter().find(|row| row["id"] == "news").unwrap()["on"], false, "the notices are not asked for before the box is ticked");
    assert_eq!(privacy["hub"]["code"], "statistics_off", "{privacy}");
    assert!(privacy["hub"]["detail"].as_str().is_some_and(|detail| !detail.is_empty()), "{privacy}");
    let consent_states = |answer: &Value| {
        answer["consents"].as_array().unwrap().iter().map(|consent| {
            (consent["id"].as_str().unwrap().to_string(), consent["given"].as_bool().unwrap())
        }).collect::<Vec<_>>()
    };
    let expected = |download, memory| vec![("download".to_string(), download), ("memory_weights_to_ram".to_string(), memory)];
    assert_eq!(consent_states(&privacy), expected(false, false));
    assert_ne!(privacy["consents"][0]["text"], privacy["consents"][1]["text"]);
    let (status, memory) = call(&app, local("POST", "/consents/memory_weights_to_ram", Some(json!({ "given": true })))).await;
    assert_eq!(status, StatusCode::OK, "{memory}");
    assert_eq!(consent_states(&memory), expected(false, true));
    assert_eq!(memory["rows"], privacy["rows"]);
    let (status, given) = call(&app, local("POST", "/consents/download", Some(json!({ "given": true })))).await;
    assert_eq!(status, StatusCode::OK, "{given}");
    assert_eq!(consent_states(&given), expected(true, true));
    let (status, revoked) = call(&app, local("POST", "/consents/memory_weights_to_ram", Some(json!({ "given": false })))).await;
    assert_eq!(status, StatusCode::OK, "{revoked}");
    assert_eq!(consent_states(&revoked), expected(true, false));
    drop(app);
    let app = crate::build_router(crate::AppState::new(root.path()));
    let (status, reopened) = call(&app, local("GET", "/privacy", None)).await;
    assert_eq!(status, StatusCode::OK, "{reopened}");
    assert_eq!(consent_states(&reopened), expected(true, false));
    assert_eq!(reopened["rows"], privacy["rows"]);
    let (status, taken_back) = call(&app, local("POST", "/consents/download", Some(json!({ "given": false })))).await;
    assert_eq!(status, StatusCode::OK, "{taken_back}");
    assert_eq!(consent_states(&taken_back), expected(false, false));
    let (status, _) = call(&app, local("POST", "/consents/nothing", Some(json!({ "given": true })))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn an_unreadable_record_is_named_and_does_not_fail_what_already_succeeded() {
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    std::fs::write(root.path().join("first-run.json"), "{ not json").unwrap();
    let (status, first) = call(&app, local("GET", "/first-run", None)).await;
    assert_eq!((status, first["code"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("first_run_unreadable")), "{first}");
    let (status, setup) = call(&app, local("GET", "/setup/status", None)).await;
    assert_eq!(status, StatusCode::OK, "{setup}");
    assert_eq!((setup["ready"].clone(), setup["firstRun"]["error"]["code"].as_str()), (json!(false), Some("first_run_unreadable")), "{setup}");
    let folder = tempfile::tempdir().unwrap();
    let (status, imported) = call(&app, local("POST", "/setup/import", Some(json!({ "path": folder.path().to_string_lossy() })))).await;
    assert_eq!(status, StatusCode::OK, "the import answers although the record cannot be read: {imported}");
    assert_eq!(imported["status"]["firstRun"]["error"]["code"], "first_run_unreadable");
}
