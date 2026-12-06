use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use serde_json::{json, Value};
use tower::ServiceExt;

use crate::engines::builds::{self, Settings};
use crate::families::Store;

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

fn sdcpp(answer: &Value) -> &Value {
    answer["engines"].as_array().unwrap().iter().find(|engine| engine["id"] == "sdcpp").expect("the engine of the program")
}

const TEST_BACKEND_ID: &str = if cfg!(target_os = "macos") { "metal" } else { "vulkan" };
const TEST_COMPONENT_ID: &str = if cfg!(target_os = "macos") { "sd-engine-metal" } else { "sd-engine-vulkan" };

fn vulkan(answer: &Value) -> &Value {
    sdcpp(answer)["backends"].as_array().unwrap().iter().find(|backend| backend["id"] == TEST_BACKEND_ID).expect("the engine build")
}

fn library_name() -> &'static str {
    if cfg!(windows) {
        "stable-diffusion.dll"
    } else if cfg!(target_os = "macos") {
        "libstable-diffusion.dylib"
    } else {
        "libstable-diffusion.so"
    }
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn the_screen_names_the_engine_its_builds_their_checksums_and_how_this_computer_supports_them() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let (status, answer) = call(&app, local("GET", "/engines/components", None)).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    let engine = sdcpp(&answer);
    assert_eq!((engine["about"]["author"].as_str(), engine["about"]["license"].as_str()), (Some("leejet"), Some("MIT")));
    assert!(engine["pin"].as_str().is_some());
    if !Store::shipped().current().builds.is_empty() {
        let build = vulkan(&answer);
        if cfg!(windows) {
            let component = &build["component"];
            assert_eq!(component["id"], "sd-engine-vulkan");
            assert_eq!(component["sha256"].as_str().map(str::len), Some(64), "{component}");
            assert_eq!((component["installed"].as_bool(), component["held"].as_bool()), (Some(false), Some(false)));
            assert!(component["listed_commit"].as_str().is_some());
        }
        assert_eq!(build["supported"], false, "nothing is on this disk");
        assert!(build["reason"]["text"].as_str().is_some_and(|words| words.contains("Engines")), "the reason is in words: {build}");
    }
    assert_eq!(answer["compat"].as_array().unwrap().len(), crate::engines::compat::accepted().len());
    assert_eq!(answer["cpu"]["required"], json!(["avx2", "fma", "f16c", "bmi2"]));
    assert_eq!(answer["program"], crate::app::service::app_version());
}

#[tokio::test]
async fn a_held_build_is_not_updated_and_a_free_one_is_refused_offline_and_when_unknown() {
    let root = tempfile::tempdir().unwrap();
    let state = crate::AppState::new(root.path());
    let models_root = state.models_root.clone();
    let app = crate::build_router(state);
    let (status, refused) = call(&app, local("POST", "/engines/pin", Some(json!({ "id": "no-such-build", "held": true })))).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::NOT_FOUND, Some("unknown_build")), "{refused}");
    let Some(build) = builds::builds().first() else {
        return;
    };
    let id = build.component;
    let (status, refused) = call(&app, local("POST", "/engines/pin", Some(json!({ "id": id })))).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_request")), "{refused}");

    let (status, _) = call(&app, local("POST", "/engines/pin", Some(json!({ "id": id, "held": true })))).await;
    assert_eq!(status, StatusCode::OK);
    assert!(Settings::load(root.path()).unwrap().held.contains(id));
    let (_, answer) = call(&app, local("GET", "/engines/components", None)).await;
    let component = answer["engines"].as_array().unwrap().iter()
        .flat_map(|engine| engine["backends"].as_array().unwrap())
        .map(|backend| &backend["component"])
        .find(|component| component["id"] == id)
        .expect("the selected build is listed");
    assert_eq!(component["held"], true);
    let (status, refused) = call(&app, local("POST", "/engines/components/update", Some(json!({ "id": id })))).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::CONFLICT, Some("held")), "{refused}");

    call(&app, local("POST", "/engines/pin", Some(json!({ "id": id, "held": false })))).await;
    crate::engines::selection::set_selection(&models_root, "offline", "on").unwrap();
    let (status, refused) = call(&app, local("POST", "/engines/components/update", Some(json!({ "id": id })))).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::CONFLICT, Some("offline")), "{refused}");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn a_build_whose_library_is_loaded_is_not_updated_and_nothing_is_touched() {
    if Store::shipped().current().builds.is_empty() {
        return;
    }
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let mut state = crate::AppState::new(root.path());
    let engine = art_engine_mock::MockEngine::new(std::time::Duration::from_millis(1));
    art_engine_api::Engine::load(&engine, &art_engine_mock::MockEngine::set(), &art_engine_api::MemoryBudget { vram_bytes: None, ram_bytes: 1 << 30 }).unwrap();
    let entry = crate::engines::Entry { id: art_engine_sdcpp::ENGINE_ID.into(), engine: std::sync::Arc::new(engine), own_sets: Vec::new() };
    state.set_engines(std::sync::Arc::new(crate::engines::Engines::new(root.path()).with_replaced(entry)));
    let dir = root.path().join(builds::build_of(TEST_COMPONENT_ID).unwrap().dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("engine.txt"), "old").unwrap();
    let app = crate::build_router(state);
    let (status, refused) = call(&app, local("POST", "/engines/components/update", Some(json!({ "id": TEST_COMPONENT_ID })))).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::CONFLICT, Some("engine_in_use")), "{refused}");
    assert!(refused["detail"].as_str().unwrap().contains("Close the studio"));
    assert_eq!(std::fs::read_to_string(dir.join("engine.txt")).unwrap(), "old");
    assert!(!dir.with_extension("previous").exists());
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn the_downloads_bar_cannot_fetch_a_build_over_a_library_that_is_loaded() {
    if Store::shipped().current().builds.is_empty() {
        return;
    }
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let mut state = crate::AppState::new(root.path());
    let engine = art_engine_mock::MockEngine::new(std::time::Duration::from_millis(1));
    art_engine_api::Engine::load(&engine, &art_engine_mock::MockEngine::set(), &art_engine_api::MemoryBudget { vram_bytes: None, ram_bytes: 1 << 30 }).unwrap();
    let entry = crate::engines::Entry { id: art_engine_sdcpp::ENGINE_ID.into(), engine: std::sync::Arc::new(engine), own_sets: Vec::new() };
    state.set_engines(std::sync::Arc::new(crate::engines::Engines::new(root.path()).with_replaced(entry)));
    let app = crate::build_router(state);
    let (status, refused) = call(&app, local("POST", "/setup/download", Some(json!({ "ids": [TEST_COMPONENT_ID] })))).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::CONFLICT, Some("engine_in_use")), "{refused}");
    let detail = refused["detail"].as_str().unwrap();
    assert!(detail.contains("download this build before the first picture"), "no build is on the disk, so the words speak of adding it: {detail}");
    assert!(!detail.contains("update") && !detail.contains("replace"), "{detail}");
    let (_, status) = call(&app, local("GET", "/setup/status", None)).await;
    assert!(status["active"].is_null(), "no download was started: {status}");
}

#[tokio::test]
async fn a_download_of_a_build_that_was_interrupted_does_not_keep_pictures_of_its_engine_waiting_after_a_restart() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("models")).unwrap();
    let job = json!({
        "active": {
            "id": "j", "ids": ["sd-engine-vulkan"], "status": "downloading", "phase": "download", "downloaded": 5, "total": 10,
            "speedBps": 1, "waitingS": 0, "parts": [], "errorCode": null, "error": null, "startedAt": 0, "updatedAt": 0
        }
    });
    std::fs::write(root.path().join("models/.setup-download.json"), job.to_string()).unwrap();
    let state = crate::AppState::new(root.path());
    let set = art_engine_mock::MockEngine::set();
    let model = crate::engines::Model::new(art_engine_sdcpp::ENGINE_ID.into(), set.clone());
    let request = art_engine_api::Request::new(set.family.clone(), art_engine_api::Operation::Create, "a red kite", 64, 64, 2, 7);
    assert_eq!(state.downloads.active().unwrap().status, crate::app::downloads::DownloadStatus::Interrupted);
    let planned = state.engines.plan(&model, &request);
    assert!(
        !matches!(&planned, Err(art_engine_api::EngineError::Unavailable { code, .. }) if code == "engine_updating"),
        "an interrupted download fetches nothing, so it must not block pictures: {planned:?}"
    );
    assert!(crate::engines::failures::explain_engine("engine_updating", "sd-engine-vulkan", crate::engines::failures::Distro::Other).unwrap().text.contains("downloaded"));
}

#[tokio::test]
async fn going_back_needs_a_kept_build_and_is_done_at_the_next_start() {
    if Store::shipped().current().builds.is_empty() {
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let (status, refused) = call(&app, local("POST", "/engines/rollback", Some(json!({ "id": TEST_COMPONENT_ID })))).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::CONFLICT, Some("no_earlier_build")), "{refused}");

    let dir = root.path().join(builds::build_of(TEST_COMPONENT_ID).unwrap().dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("engine.txt"), "new").unwrap();
    let commit = crate::engines::compat::accepted()[0];
    std::fs::write(dir.join(library_name()), b"new").unwrap();
    // an update keeps what it replaces
    assert!(builds::keep_previous(&dir, commit).unwrap());
    std::fs::write(dir.join("engine.txt"), "newer").unwrap();
    let (status, staged) = call(&app, local("POST", "/engines/rollback", Some(json!({ "id": TEST_COMPONENT_ID })))).await;
    assert_eq!((status, staged["restart_needed"].as_bool(), staged["commit"].as_str()), (StatusCode::OK, Some(true), Some(commit)), "{staged}");
    let (_, answer) = call(&app, local("GET", "/engines/components", None)).await;
    assert_eq!((answer["restart_needed"].as_bool(), vulkan(&answer)["rollback_staged"].as_bool(), vulkan(&answer)["previous_commit"].as_str()), (Some(true), Some(true), Some(commit)), "{answer}");
    assert_eq!(std::fs::read_to_string(dir.join("engine.txt")).unwrap(), "newer", "nothing moved while the library may be in use");

    let _next_start = crate::engines::Engines::new(root.path());
    assert_eq!(std::fs::read_to_string(dir.join("engine.txt")).unwrap(), "new");
    let settings = Settings::load(root.path()).unwrap();
    assert!(settings.rollback.is_empty() && settings.held.contains(TEST_COMPONENT_ID));
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn a_folder_of_the_persons_own_is_taken_only_when_it_holds_the_library_and_is_used_after_a_restart() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let own = tempfile::tempdir().unwrap();
    let ask = |folder: Value| local("PUT", "/engines/folder", Some(json!({ "engine": "sdcpp", "backend": "vulkan", "folder": folder })));
    let (status, refused) = call(&app, ask(json!("relative/path"))).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::BAD_REQUEST, Some("not_a_folder")), "{refused}");
    let (status, refused) = call(&app, ask(json!(own.path().display().to_string()))).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::CONFLICT, Some("engine_library_missing")), "an empty folder: {refused}");
    assert!(Settings::load(root.path()).unwrap().folders.is_empty());

    std::fs::write(own.path().join(library_name()), b"x").unwrap();
    let (status, taken) = call(&app, ask(json!(own.path().display().to_string()))).await;
    assert_eq!((status, taken["restart_needed"].as_bool()), (StatusCode::OK, Some(true)), "{taken}");
    let engines = crate::engines::Engines::new(root.path());
    let manifest = engines.entries().iter().find(|entry| entry.id == "sdcpp").unwrap().engine.describe();
    assert_eq!(manifest.backends[0].unavailable, None, "the first build to try is the person's own");

    let (status, _) = call(&app, local("PUT", "/engines/folder", Some(json!({ "engine": "sdcpp", "folder": null })))).await;
    assert_eq!(status, StatusCode::OK);
    assert!(Settings::load(root.path()).unwrap().folders.is_empty());
}

/// The record an earlier release left for the Vulkan build: another checksum, and the address of its revision.
#[cfg(windows)]
fn an_older_vulkan_build(root: &std::path::Path, commit: &str) -> std::path::PathBuf {
    let dir = root.join(builds::build_of("sd-engine-vulkan").unwrap().dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("stable-diffusion.dll"), b"older").unwrap();
    std::fs::write(dir.join("engine.txt"), "older").unwrap();
    let record = json!({
        "sha256": "0000000000000000000000000000000000000000000000000000000000000000",
        "url": format!("https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-{commit}/sd-{commit}-win-vulkan-x64.zip"),
        "files": [{ "path": "models/engine/sd-vulkan/stable-diffusion.dll", "size": 5 }],
    });
    std::fs::write(dir.join("_engine.zip.json"), record.to_string()).unwrap();
    dir
}

#[cfg(windows)]
#[tokio::test]
async fn an_older_build_on_the_disk_is_offered_as_an_update_is_held_back_on_request_and_can_be_gone_back_to() {
    let root = tempfile::tempdir().unwrap();
    let older = crate::engines::compat::accepted()[1];
    let dir = an_older_vulkan_build(root.path(), older);
    let app = crate::build_router(crate::AppState::new(root.path()));

    let (_, answer) = call(&app, local("GET", "/engines/components", None)).await;
    let build = vulkan(&answer);
    assert_eq!((build["component"]["update"].as_bool(), build["installed_commit"].as_str()), (Some(true), Some(older)), "{build}");
    let (_, updates) = call(&app, local("GET", "/updates", None)).await;
    let offered: Vec<&str> = updates["engines"].as_array().unwrap().iter().map(|offer| offer["id"].as_str().unwrap()).collect();
    assert_eq!(offered, ["sd-engine-vulkan"], "{updates}");
    assert!(updates["engines"][0]["bytes"].as_u64().unwrap() > 0 && updates["engines"][0]["reason"].as_str().is_some_and(|words| !words.is_empty()));

    let (status, _) = call(&app, local("POST", "/updates/postpone", Some(json!({ "id": "sd-engine-vulkan" })))).await;
    assert_eq!(status, StatusCode::OK);
    let (_, updates) = call(&app, local("GET", "/updates", None)).await;
    assert_eq!(updates["engines"][0]["postponed"], true, "{updates}");

    call(&app, local("POST", "/engines/pin", Some(json!({ "id": "sd-engine-vulkan", "held": true })))).await;
    let (_, updates) = call(&app, local("GET", "/updates", None)).await;
    assert_eq!(updates["engines"], json!([]), "a held build is not offered: {updates}");
    call(&app, local("POST", "/engines/pin", Some(json!({ "id": "sd-engine-vulkan", "held": false })))).await;

    // what the update route does before it starts the download: the build on the disk is kept under its own revision
    assert!(builds::keep_previous(&dir, older).unwrap());
    std::fs::write(dir.join("engine.txt"), "newer").unwrap();
    let (status, staged) = call(&app, local("POST", "/engines/rollback", Some(json!({ "id": "sd-engine-vulkan" })))).await;
    assert_eq!((status, staged["commit"].as_str()), (StatusCode::OK, Some(older)), "{staged}");
    let _next_start = crate::engines::Engines::new(root.path());
    assert_eq!(std::fs::read_to_string(dir.join("engine.txt")).unwrap(), "older");
    let settings = Settings::load(root.path()).unwrap();
    assert_eq!(settings.active.get("sd-engine-vulkan").map(String::as_str), Some(older));
}
