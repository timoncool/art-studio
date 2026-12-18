use super::*;
use crate::documents::{self, CompositeOp, Ora, OraLayer, OraNode};
use crate::library::tests::new_work;
use crate::projects::Projects;
use axum::body::{to_bytes, Body};
use axum::http::{HeaderMap, Method};
use axum::routing::{get as read, post};
use axum::Router;
use serde_json::Value;
use tower::ServiceExt;

fn routes(state: AppState) -> Router {
    Router::new()
        .route("/documents", post(open))
        .route("/projects/{pid}/documents/{id}", read(get).put(save))
        .route("/projects/{pid}/documents/{id}/checkout", post(checkout))
        .route("/projects/{pid}/documents/{id}/media/{hash}", read(media))
        .route("/projects/{pid}/documents/{id}/export", post(export))
        .route("/projects/{pid}", read(projects_api::get).patch(projects_api::patch))
        .layer(axum::middleware::from_fn(super::super::tools::track))
        .with_state(state)
}

async fn call(
    router: &Router, method: Method, path: &str, actor: &str, revision: Option<u64>, json: Value,
) -> (StatusCode, HeaderMap, Value) {
    let mut request = Request::builder()
        .method(method).uri(path).header(header::HOST, "127.0.0.1:8798")
        .header("x-art-window", actor).header(header::CONTENT_TYPE, "application/json");
    if let Some(revision) = revision {
        request = request.header(REV, revision);
    }
    let response = router.clone().oneshot(request.body(Body::from(json.to_string())).unwrap()).await.unwrap();
    let (parts, body) = response.into_parts();
    let bytes = to_bytes(body, 1 << 20).await.unwrap();
    let json = serde_json::from_slice(&bytes).unwrap_or_else(|_| panic!("{path}: {:?}", String::from_utf8_lossy(&bytes)));
    (parts.status, parts.headers, json)
}

fn png(width: u32, height: u32, value: u8) -> Vec<u8> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.write_header().unwrap().write_image_data(&vec![value; (width * height * 4) as usize]).unwrap();
    }
    bytes
}

fn layered() -> Ora {
    let layer = |name: &str, shade, op| OraLayer {
        name: name.into(), x: -3, y: 4, opacity: 0.375, visible: false, op, png: png(2, 1, shade),
    };
    let group = documents::masked(
        "group",
        OraNode::Layer(layer("opaque blend", 20, CompositeOp::Other("vendor:a".into()))),
        layer("mask", 90, CompositeOp::SrcOver),
    );
    Ora {
        width: 3, height: 2, resolution: Some((300, 301)),
        stack: vec![OraNode::Stack(group), OraNode::Layer(layer("bottom", 240, CompositeOp::Multiply))],
        merged_png: png(3, 2, 170),
    }
}

async fn open_fixture(router: &Router) -> (String, Value) {
    let body = json!({"ora_base64": STANDARD.encode(documents::write(&layered()).unwrap())});
    let (status, headers, value) = call(router, Method::POST, "/documents", "a", None, body).await;
    assert_eq!(status, StatusCode::OK, "{value}");
    assert_eq!(headers[REV], "1");
    (format!("/projects/{}/documents/{}", value["pid"].as_str().unwrap(), value["id"].as_str().unwrap()), value)
}

#[tokio::test]
async fn loose_work_read_has_no_project_and_first_edits_share_one_project() {
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let work = state.library.add(new_work("loose", 70)).unwrap();
    assert!(state.library.get(&work.id).unwrap().work.project.is_none());
    assert!(!root.path().join("data/projects").exists() || std::fs::read_dir(root.path().join("data/projects")).unwrap().count() == 0);
    let router = routes(state.clone());
    let body = json!({"work_id": work.id});
    let (a, b) = tokio::join!(
        call(&router, Method::POST, "/documents", "a", None, body.clone()),
        call(&router, Method::POST, "/documents", "b", None, body.clone()),
    );
    assert_eq!(a.0, StatusCode::OK, "{:?}", a.2);
    assert_eq!(a.2, b.2);
    assert_eq!(std::fs::read_dir(root.path().join("data/projects")).unwrap().count(), 1);
    assert!(state.library.get(&work.id).unwrap().work.project.is_none());
    let uses = state.projects.canvas_work_uses(&work.id).unwrap();
    assert_eq!(uses.len(), 1);
    assert_eq!(uses[0].document, a.2["id"].as_str().unwrap());
    let parent = state.projects.create(Some("Existing")).unwrap();
    let mut made_in_project = new_work("stamped", 71);
    made_in_project.project = Some(parent.id.clone());
    let stamped = state.library.add(made_in_project).unwrap();
    let args = json!({"work_id": stamped.id});
    let (status, _, outdated) = call(&router, Method::POST, "/documents", "a", Some(0), args.clone()).await;
    assert_eq!((status, outdated["error"].as_str()), (StatusCode::CONFLICT, Some("project_changed")));
    assert!(state.projects.get(&parent.id).unwrap().project.canvas.is_empty());
    let (status, _, opened) = call(&router, Method::POST, "/documents", "a", Some(1), args).await;
    assert_eq!(status, StatusCode::OK, "{opened}");
    assert_eq!(opened["pid"], parent.id);
}

#[tokio::test]
async fn work_can_start_a_separate_project_without_replacing_its_canvas() {
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let parent = state.projects.create(Some("Existing")).unwrap();
    let mut source = new_work("stamped", 71);
    source.project = Some(parent.id.clone());
    let work = state.library.add(source).unwrap();
    let image = state.library.image(&work.id).unwrap();
    let original_png = crate::library::Library::png_for_archive(&image,&work.id).unwrap();
    let router = routes(state.clone());

    let args = json!({"work_id": work.id});
    let (status, _, original) = call(&router, Method::POST, "/documents", "a", None, args.clone()).await;
    assert_eq!(status, StatusCode::OK, "{original}");
    assert_eq!(original["pid"], parent.id);

    let forced = json!({"work_id": work.id, "new_project": true});
    let (status, _, separate) = call(&router, Method::POST, "/documents", "a", None, forced.clone()).await;
    assert_eq!(status, StatusCode::OK, "{separate}");
    assert_ne!(separate["pid"], original["pid"]);
    let pid = separate["pid"].as_str().unwrap();
    let id = separate["id"].as_str().unwrap();
    let canvas = documents::read(&state.projects.canvas_ora(pid, id, None).unwrap()).unwrap();
    assert_eq!(canvas.merged_png, original_png);
    let [OraNode::Layer(layer)] = canvas.stack.as_slice() else {
        panic!("expected one source layer");
    };
    assert_eq!(layer.png, original_png);

    let (status, _, reopened) = call(&router, Method::POST, "/documents", "a", None, args).await;
    assert_eq!(status, StatusCode::OK, "{reopened}");
    assert_eq!(reopened, original);
    assert_eq!(state.library.get(&work.id).unwrap().work.project.as_deref(), Some(parent.id.as_str()));

    let projects = root.path().join("data/projects");
    assert_eq!(std::fs::read_dir(&projects).unwrap().count(), 2);
    for invalid in [
        json!({"work_id": work.id, "pid": parent.id, "new_project": true}),
        json!({"ora_base64": "unused", "new_project": true}),
        json!({"new_project": true}),
    ] {
        let (status, _, reply) = call(&router, Method::POST, "/documents", "a", None, invalid).await;
        assert_eq!((status, reply["error"].as_str()), (StatusCode::BAD_REQUEST, Some("document_invalid")));
        assert_eq!(std::fs::read_dir(&projects).unwrap().count(), 2);
    }

    std::fs::write(&image, b"broken").unwrap();
    let (status, _, reply) = call(&router, Method::POST, "/documents", "a", None, forced).await;
    assert_eq!((status, reply["error"].as_str()), (StatusCode::INTERNAL_SERVER_ERROR, Some("document_storage")));
    assert_eq!(std::fs::read_dir(&projects).unwrap().count(), 2);
}

#[cfg(windows)]
#[tokio::test]
async fn opening_project_work_persists_canvas_media_beyond_windows_max_path() {
    use std::os::windows::ffi::OsStrExt;

    const CHILD_ROOT: &str = "ART_TEST_DOCUMENT_LONG_PATH_ROOT";
    let Some(dir) = std::env::var_os(CHILD_ROOT) else {
        // AppState::new replaces the process-wide family catalogue.
        let dir = tempfile::tempdir().unwrap();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "app::documents_api::tests::opening_project_work_persists_canvas_media_beyond_windows_max_path",
                "--color",
                "never",
                "--nocapture",
            ])
            .env(CHILD_ROOT, dir.path())
            .env("ART_STUDIO_MODELS_ROOT", dir.path().join("models"))
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(
            output.status.success() && stdout.lines().any(|line| {
                line.starts_with("test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; ")
            }),
            "expected one passing route test ({}):\n{stdout}\n{stderr}",
            output.status,
        );
        return;
    };

    let dir = Path::new(&dir);
    let units = |path: &Path| path.as_os_str().encode_wide().count();
    let unpadded = dir.join(r"x\data\projects\0000000000\canvas\media");
    let padding = 197usize.checked_sub(units(&unpadded)).expect("short temporary root");
    let root = dir.join("x".repeat(padding + 1));
    let state = AppState::new(&root);
    let project = state.projects.create(Some("Project1")).unwrap();
    let pid = &project.id;
    let mut source = new_work("canvas source", 71);
    source.project = Some(pid.clone());
    let work = state.library.add(source).unwrap();
    let source_png = crate::library::Library::png_for_archive(&state.library.image(&work.id).unwrap(),&work.id).unwrap();
    let source_hash = documents::digest(&source_png);
    let project_dir = root.join("data").join("projects").join(pid);
    let media_dir = project_dir.join("canvas").join("media");
    let media_file = media_dir.join(format!("{source_hash}.png"));
    assert!(!media_file.as_os_str().as_encoded_bytes().starts_with(br"\\?\"));
    assert_eq!(units(&media_dir), 197);
    assert_eq!(units(&media_file), 266);

    let router = crate::build_router(state);
    let (status, headers, opened) = call(
        &router, Method::POST, "/documents", "a", None, json!({"pid": pid, "work_id": work.id}),
    ).await;
    assert_eq!(status, StatusCode::OK, "{opened}");
    assert_eq!(headers[REV], "2");
    assert_eq!(opened["pid"].as_str(), Some(pid.as_str()));
    assert_eq!(std::fs::read(media_file).unwrap(), source_png);

    let id = opened["id"].as_str().unwrap();
    let stored: Value = serde_json::from_slice(&std::fs::read(project_dir.join("project.json")).unwrap()).unwrap();
    let history = &stored["canvas"][id];
    assert_eq!(history["source_work"], work.id);
    assert_eq!(history["head"], opened["head"]);
    let steps = history["steps"].as_array().unwrap();
    assert_eq!(steps.len(), 1);
    assert_eq!(steps[0]["id"], opened["head"]);
    assert_eq!(steps[0]["document"]["merged"], source_hash);

    let path = format!("/projects/{pid}/documents/{id}");
    let (status, _, view) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{view}");
    assert_eq!(view["active"], opened["head"]);
    assert_eq!(view["document"]["merged"]["hash"], source_hash);
    assert_eq!(view["document"]["stack"][0]["png"]["hash"], source_hash);
    let preview = view["steps"][0]["preview"].as_str().unwrap();
    assert_eq!(steps[0]["preview"], preview);
    let request = Request::builder()
        .uri(format!("{path}/media/{preview}"))
        .header(header::HOST, "127.0.0.1:8798")
        .body(Body::empty())
        .unwrap();
    let response = router.oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "image/png");
    let bytes = to_bytes(response.into_body(), 1 << 20).await.unwrap();
    assert_eq!(documents::digest(&bytes), preview);
    assert_eq!(documents::png_dimensions(&bytes).unwrap(), (16, 8));
}

#[tokio::test]
async fn opening_oversized_or_corrupt_work_does_not_create_a_project() {
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let work = state.library.add(new_work("invalid media", 70)).unwrap();
    let image = state.library.image(&work.id).unwrap();
    let router = routes(state);
    let projects = root.path().join("data/projects");

    let mut oversized = Vec::new();
    let mut encoder = png::Encoder::new(&mut oversized, 8192, 8192);
    encoder.set_color(png::ColorType::Rgba);
    // The decoded size limit is checked before any pixel data is read.
    drop(encoder.write_header().unwrap());

    for (bytes, expected_status, expected_code) in [
        (oversized.as_slice(), StatusCode::PAYLOAD_TOO_LARGE, "document_limit"),
        (b"broken".as_slice(), StatusCode::INTERNAL_SERVER_ERROR, "document_storage"),
    ] {
        std::fs::write(&image, bytes).unwrap();
        let (status, _, reply) = call(
            &router, Method::POST, "/documents", "a", None, json!({"work_id": work.id}),
        ).await;
        assert_eq!((status, reply["error"].as_str()), (expected_status, Some(expected_code)), "{reply}");
        assert!(!projects.try_exists().unwrap() || std::fs::read_dir(&projects).unwrap().next().is_none());
    }
}

#[tokio::test]
async fn layered_ora_reopens_exactly_and_export_never_overwrites() {
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let router = routes(state.clone());
    let (status, _, invalid) = call(&router, Method::POST, "/documents", "a", None, json!({"ora_base64": STANDARD.encode(b"not ora")})).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(invalid["error"], "ora_not_ora");

    let broken_path = root.path().join("broken.ora");
    let mut broken = zip::ZipWriter::new(std::fs::File::create(&broken_path).unwrap());
    broken.start_file("mimetype", zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored)).unwrap();
    broken.write_all(b"image/openraster").unwrap();
    broken.finish().unwrap();
    let broken_bytes = std::fs::read(&broken_path).unwrap();
    let (status, _, invalid) = call(&router, Method::POST, "/documents", "a", None,
        json!({"ora_base64": STANDARD.encode(&broken_bytes)})).await;
    assert_eq!((status, invalid["error"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("ora_broken")));
    assert_eq!(std::fs::read(broken_path).unwrap(), broken_bytes);
    assert!(!root.path().join("data/projects").exists() || std::fs::read_dir(root.path().join("data/projects")).unwrap().count() == 0);
    let query = crate::library::Query { limit: 1, ..Default::default() };
    assert!(state.library.list(&query).unwrap().works.is_empty());

    let mut mask_png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut mask_png, 2, 1);
        encoder.set_color(png::ColorType::Rgba);
        encoder.write_header().unwrap().write_image_data(&[255, 255, 255, 0, 255, 255, 255, 128]).unwrap();
    }
    let mut fixture = layered();
    for (index, op) in [
        CompositeOp::SrcOver, CompositeOp::Screen, CompositeOp::Overlay, CompositeOp::Darken,
        CompositeOp::Lighten, CompositeOp::HardLight, CompositeOp::SoftLight, CompositeOp::Difference,
    ].into_iter().enumerate() {
        let layer = OraNode::Layer(OraLayer {
            name: format!("paint {index}"), x: index as i32, y: 1,
            opacity: 0.75, visible: index % 2 == 0, op, png: png(2, 1, 100 + index as u8),
        });
        let node = if index == 0 {
            OraNode::Stack(documents::masked("masked paint", layer, OraLayer {
                name: "alpha mask".into(), x: 0, y: 1, opacity: 1.0, visible: true,
                op: CompositeOp::SrcOver, png: mask_png.clone(),
            }))
        } else {
            layer
        };
        fixture.stack.push(node);
    }
    let source = root.path().join("source.ora");
    let source_bytes = documents::write(&fixture).unwrap();
    std::fs::write(&source, &source_bytes).unwrap();
    let (status, headers, opened) = call(&router, Method::POST, "/documents", "a", None,
        json!({"ora_base64": STANDARD.encode(std::fs::read(&source).unwrap())})).await;
    assert_eq!(status, StatusCode::OK, "{opened}");
    assert_eq!(headers[REV], "1");
    let pid = opened["pid"].as_str().unwrap();
    let id = opened["id"].as_str().unwrap();
    let path = format!("/projects/{pid}/documents/{id}");
    let project_file = root.path().join("data/projects").join(pid).join("project.json");
    let on_disk: Value = serde_json::from_slice(&std::fs::read(project_file).unwrap()).unwrap();
    assert_eq!(on_disk["version"], 2);
    assert!(on_disk["canvas"][id]["steps"].is_array());
    let (status, _, shown) = call(&router, Method::GET, &format!("/projects/{pid}"), "a", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{shown}");
    assert_eq!(shown["canvas"][id], opened["head"]);
    assert!(shown["settings"].is_object());
    let (_, _, view) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(view["document"]["stack"][0]["children"][0]["op"], "svg:dst-in");
    assert_eq!(view["document"]["stack"][0]["children"][1]["op"], "vendor:a");
    let mut document = view["document"].clone();
    document["edit_metadata"] = json!({"text":[{"value":"title"}],"recipe":{"seed":9},"opaque_latent":{"descriptor":"not-generated"}});
    let (status, _, save) = call(&router, Method::PUT, &path, "a", Some(1), json!({
        "base_step": opened["head"], "document": document, "reason":"edit",
    })).await;
    assert_eq!(status, StatusCode::OK, "{save}");
    drop(router);
    drop(state);
    let reopened = routes(AppState::new(root.path()));
    let (status, headers, view) = call(&reopened, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{view}");
    assert_eq!(headers[REV], "2");
    assert_eq!(view["document"], document);
    for (index, expected_png) in [(0, png(2, 1, 90)), (2, mask_png)] {
        assert_eq!(view["document"]["stack"][index]["children"][0]["op"], "svg:dst-in");
        let hash = documents::digest(&expected_png);
        let request = Request::builder().uri(format!("{path}/media/{hash}")).body(Body::empty()).unwrap();
        let response = reopened.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK, "mask in stack {index}");
        assert_eq!(&to_bytes(response.into_body(), 1024).await.unwrap()[..], expected_png.as_slice());
    }
    let target = root.path().join("preserved.ora");
    let export_path = format!("{path}/export");
    let args = json!({"path":target});
    assert_eq!(call(&reopened, Method::POST, &export_path, "a", None, args.clone()).await.0, StatusCode::OK);
    let contents = std::fs::read(&target).unwrap();
    assert_eq!(documents::read(&contents).unwrap(), fixture);
    assert_eq!(call(&reopened, Method::POST, &export_path, "a", None, args).await.0, StatusCode::CONFLICT);
    assert_eq!(std::fs::read(target).unwrap(), contents);
    assert_eq!(std::fs::read(source).unwrap(), source_bytes);
}

#[tokio::test]
async fn branch_and_clear_discard_recovery_survive_reopen_and_pruning() {
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let router = routes(state);
    let (path, opened) = open_fixture(&router).await;
    let (_, _, initial) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    let mut document = initial["document"].clone();
    let first = opened["head"].clone();
    let store = |base: Value, document: Value, reason: &'static str| call(
        &router, Method::PUT, &path, "a", None, json!({"base_step":base,"document":document,"reason":reason}),
    );
    let (_, _, old) = store(first.clone(), document.clone(), "edit").await;
    let checkout = format!("{path}/checkout");
    assert_eq!(call(&router, Method::POST, &checkout, "a", None, json!({"step":first})).await.0, StatusCode::OK);
    document["stack"] = json!([]);
    let (status, _, branch) = store(first.clone(), document.clone(), "clear").await;
    assert_eq!(status, StatusCode::OK, "{branch}");
    let (_, _, fork) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    let steps = fork["steps"].as_array().unwrap();
    assert_eq!(steps[1]["id"], old["head"]);
    assert_eq!(steps[1]["parent"], first);
    assert_eq!(steps[2]["parent"], first);
    let recovery = fork["points"][0]["id"].clone();
    drop(router);
    let router = routes(AppState::new(root.path()));
    let (_, _, view) = call(&router, Method::GET, &format!("{path}?step={}", recovery.as_str().unwrap()), "a", None, Value::Null).await;
    assert_eq!(view["document"], initial["document"]);
    let mut head = branch["head"].clone();
    for index in 0..68 {
        document["edit_metadata"] = json!({"index":index});
        let reason = if index < 6 { "discard" } else { "edit" };
        let (status, _, save) = call(&router, Method::PUT, &path, "a", None, json!({
            "base_step":head, "document":document, "reason":reason,
        })).await;
        assert_eq!(status, StatusCode::OK, "{save}");
        head = save["head"].clone();
    }
    let (_, _, view) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(view["head"], head);
    assert_eq!(view["steps"].as_array().unwrap().len(), 64);
    assert!(view["steps"][0]["parent"].is_null());
    assert_eq!(view["points"].as_array().unwrap().len(), 5);
    assert_eq!(view["points"][0]["name"], "discard");
    assert_eq!(view["points"][0]["parent"], Value::Null);
    let point = view["points"][0]["id"].clone();
    assert_eq!(call(&router, Method::POST, &checkout, "a", None, json!({"step":point})).await.0, StatusCode::OK);
    let (_, _, restored) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(restored["active"], point);
    assert_eq!(restored["steps"].as_array().unwrap().len(), 64);
}

#[tokio::test]
async fn autosave_replaces_a_waiter_and_only_acknowledges_durable_state() {
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let router = routes(state.clone());
    let (path, opened) = open_fixture(&router).await;
    let (_, _, before) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    let mut document = before["document"].clone();
    document["edit_metadata"] = json!({"sequence":1});
    let old_args = json!({"base_step":opened["head"],"document":document,"reason":"edit","autosave":true});
    let old = tokio::spawn({
        let (router, path) = (router.clone(), path.clone());
        async move { call(&router, Method::PUT, &path, "a", Some(1), old_args).await }
    });
    tokio::time::timeout(Duration::from_secs(2), async {
        while state.autosaves.0.lock().unwrap().keys.values().all(|slot| slot.latest_valid == 0) {
            tokio::task::yield_now().await;
        }
    }).await.unwrap();
    document["edit_metadata"] = json!({"sequence":2});
    let (status, headers, saved) = call(&router, Method::PUT, &path, "a", Some(1), json!({
        "base_step":opened["head"],"document":document,"reason":"edit","autosave":true,
    })).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(headers[REV], "2");
    let (status, _, error) = old.await.unwrap();
    assert_eq!((status, error["error"].as_str()), (StatusCode::CONFLICT, Some("document_superseded")));
    assert!(state.autosaves.0.lock().unwrap().keys.is_empty());
    let reopened = routes(AppState::new(root.path()));
    let (_, _, view) = call(&reopened, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(view["head"], saved["head"]);
    assert_eq!(view["document"], document);
}

#[tokio::test]
async fn recovery_point_saves_reject_autosave_without_disturbing_a_queued_edit() {
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let router = routes(state.clone());
    let (path, opened) = open_fixture(&router).await;
    let (status, _, before) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{before}");
    let mut edited = before["document"].clone();
    edited["edit_metadata"] = json!({"queued": true});
    let mut cleared = edited.clone();
    cleared["stack"] = json!([]);

    let mut pending = std::pin::pin!(call(
        &router, Method::PUT, &path, "a", Some(1), json!({
            "base_step": opened["head"], "document": edited, "reason": "edit", "autosave": true,
        }),
    ));
    assert!(futures_util::poll!(&mut pending).is_pending());
    let sequence = {
        let slots = state.autosaves.0.lock().unwrap();
        assert_eq!(slots.active, 1);
        slots.sequence
    };

    for (reason, document) in [("clear", &cleared), ("discard", &before["document"])] {
        let (status, _, error) = call(&router, Method::PUT, &path, "a", Some(1), json!({
            "base_step": opened["head"], "document": document, "reason": reason, "autosave": true,
        })).await;
        assert_eq!((status, error["error"].as_str()), (StatusCode::BAD_REQUEST, Some("document_invalid")), "{reason}: {error}");
    }
    assert_eq!(state.autosaves.0.lock().unwrap().sequence, sequence);
    let (status, _, unchanged) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{unchanged}");
    assert_eq!(unchanged, before);

    let (status, _, saved) = pending.await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(saved["revision"], 2);
    let (status, _, after_edit) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{after_edit}");
    assert_eq!(after_edit["head"], saved["head"]);
    assert_eq!(after_edit["document"], edited);
    assert_eq!(after_edit["points"], json!([]));

    let (status, _, clear) = call(&router, Method::PUT, &path, "a", Some(2), json!({
        "base_step": saved["head"], "document": cleared, "reason": "clear", "autosave": false,
    })).await;
    assert_eq!(status, StatusCode::OK, "{clear}");
    let (status, _, discard) = call(&router, Method::PUT, &path, "a", Some(3), json!({
        "base_step": clear["head"], "document": before["document"], "reason": "discard",
    })).await;
    assert_eq!(status, StatusCode::OK, "{discard}");

    let reopened = routes(AppState::new(root.path()));
    let (status, _, view) = call(&reopened, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{view}");
    assert_eq!(view["head"], discard["head"]);
    let points = view["points"].as_array().unwrap();
    assert_eq!(points.len(), 2);
    for (point, (reason, parent, document)) in points.iter().zip([
        ("clear", &saved["head"], &edited),
        ("discard", &clear["head"], &cleared),
    ]) {
        assert_eq!(point["name"], reason);
        assert_eq!(&point["parent"], parent);
        let point_path = format!("{path}?step={}", point["id"].as_str().unwrap());
        let (status, _, restored) = call(&reopened, Method::GET, &point_path, "a", None, Value::Null).await;
        assert_eq!(status, StatusCode::OK, "{restored}");
        assert_eq!(restored["active"], point["id"]);
        assert_eq!(&restored["document"], document);
    }
}

#[tokio::test]
async fn header_and_head_preconditions_are_independent() {
    let root = tempfile::tempdir().unwrap();
    let router = routes(AppState::new(root.path()));
    let (path, opened) = open_fixture(&router).await;
    let (_, _, initial) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    let before = json!({"base_step":opened["head"],"document":initial["document"],"reason":"edit"});
    let (status, _, changed) = call(&router, Method::PUT, &path, "a", Some(1), before.clone()).await;
    assert_eq!(status, StatusCode::OK, "{changed}");
    let (status, _, stale) = call(&router, Method::PUT, &path, "a", Some(1), before.clone()).await;
    assert_eq!((status, stale["error"].as_str()), (StatusCode::CONFLICT, Some("document_stale")));
    let (status, _, missing) = call(&router, Method::PUT, &path, "a", Some(2), json!({
        "base_step":"future", "document":initial["document"], "reason":"edit",
    })).await;
    assert_eq!((status, missing["error"].as_str()), (StatusCode::NOT_FOUND, Some("document_not_found")));
    let mut latest = before;
    latest["base_step"] = changed["head"].clone();
    let (status, _, cross_actor) = call(&router, Method::PUT, &path, "b", Some(1), latest.clone()).await;
    assert_eq!((status, cross_actor["error"].as_str()), (StatusCode::CONFLICT, Some("project_changed")));
    assert_eq!(cross_actor["revision"], 2);
    assert_eq!(call(&router, Method::PUT, &path, "a", Some(1), latest).await.0, StatusCode::OK);
}

#[tokio::test]
async fn checkout_invalidates_an_autosave_even_when_selecting_the_same_step() {
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let router = routes(state.clone());
    let (path, opened) = open_fixture(&router).await;
    let (_, _, before) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    let args = json!({"base_step":opened["head"],"document":before["document"],"reason":"edit","autosave":true});
    // Keep the actual PUT suspended between preparation and commit. A spawned PUT
    // can otherwise finish its 500 ms debounce while checkout waits on disk.
    let pending = call(&router, Method::PUT, &path, "a", Some(1), args);
    tokio::pin!(pending);
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            tokio::select! {
                biased;
                _ = &mut pending => panic!("autosave committed before checkout"),
                _ = tokio::task::yield_now() => {}
            }
            if state.autosaves.0.lock().unwrap().keys.values().any(|slot| slot.latest_valid != 0) {
                break;
            }
        }
    }).await.unwrap();
    let (status, _, checked_out) = call(
        &router, Method::POST, &format!("{path}/checkout"), "a", Some(1), json!({"step":opened["head"]}),
    ).await;
    assert_eq!(status, StatusCode::OK, "{checked_out}");
    let (status, _, error) = pending.await;
    assert_eq!((status, error["error"].as_str()), (StatusCode::CONFLICT, Some("document_stale")));
    let (_, _, after) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(after["revision"], 2);
    assert_eq!(after["head"], opened["head"]);
    assert_eq!(after["steps"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn invalid_missing_corrupt_or_unreachable_media_is_not_published() {
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let router = routes(state.clone());
    let (path, opened) = open_fixture(&router).await;
    let (_, _, initial) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    let reference = initial["document"]["merged"]["hash"].as_str().unwrap();
    let media_route = |hash: &str| format!("{path}/media/{hash}");
    let new_png = png(3, 2, 153);
    let input = state.library.add_input(&new_png).unwrap();
    let hash = documents::digest(&new_png);
    for (media, status, code) in [
        (json!({"hash":"../outside"}), StatusCode::BAD_REQUEST, "document_invalid"),
        (json!({"hash":hash}), StatusCode::NOT_FOUND, "document_not_found"),
    ] {
        let mut doc = initial["document"].clone();
        doc["merged"] = media;
        let (actual, _, error) = call(&router, Method::PUT, &path, "a", Some(1), json!({
            "base_step":opened["head"],"document":doc,"reason":"edit",
        })).await;
        assert_eq!((actual, error["error"].as_str()), (status, Some(code)));
    }
    let (_, _, stable) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(stable["head"], opened["head"]);
    let mut doc = initial["document"].clone();
    doc["merged"] = json!({"input_id":input.id});
    let body = json!({"base_step":opened["head"],"document":doc,"reason":"edit"});
    let (status, _, failure) = call(&router, Method::PUT, &path, "b", Some(0), body.clone()).await;
    assert_eq!((status, failure["error"].as_str()), (StatusCode::CONFLICT, Some("project_changed")));
    let (status, _, failure) = call(&router, Method::GET, &media_route(&hash), "a", None, Value::Null).await;
    assert_eq!((status, failure["error"].as_str()), (StatusCode::NOT_FOUND, Some("document_not_found")));
    let (status, _, failure) = call(&router, Method::GET, &media_route("%2e%2e%2foutside"), "a", None, Value::Null).await;
    assert_eq!((status, failure["error"].as_str()), (StatusCode::BAD_REQUEST, Some("document_invalid")));
    let (status, _, saved) = call(&router, Method::PUT, &path, "a", Some(1), body).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    let response = router.clone().oneshot(Request::builder().uri(media_route(&hash)).body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(&to_bytes(response.into_body(), 1024).await.unwrap()[..], new_png.as_slice());
    let dir = root.path().join("data/projects").join(opened["pid"].as_str().unwrap()).join("canvas/media");
    std::fs::write(dir.join(format!("{reference}.png")), b"broken").unwrap();
    let (status, _, error) = call(&router, Method::GET, &media_route(reference), "a", None, Value::Null).await;
    assert_eq!((status, error["error"].as_str()), (StatusCode::INTERNAL_SERVER_ERROR, Some("document_storage")));
    std::fs::remove_file(dir.join(format!("{hash}.png"))).unwrap();
    assert_eq!(call(&router, Method::GET, &path, "a", None, Value::Null).await.0, StatusCode::INTERNAL_SERVER_ERROR);
}

#[tokio::test]
async fn deeply_nested_metadata_is_refused_without_publishing() {
    let root = tempfile::tempdir().unwrap();
    let router = routes(AppState::new(root.path()));
    let (path, opened) = open_fixture(&router).await;
    let (_, _, before) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    let mut document = before["document"].clone();
    let mut nested = Value::Null;
    for _ in 0..122 {
        nested = Value::Array(vec![nested]);
    }
    document["edit_metadata"] = json!({"nested":nested});
    let (status, _, reply) = call(&router, Method::PUT, &path, "a", Some(1), json!({
        "base_step": opened["head"], "reason": "clear", "document": document,
    })).await;
    assert_eq!((status, reply["error"].as_str()), (StatusCode::PAYLOAD_TOO_LARGE, Some("document_limit")));
    let (status, _, after) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(after, before);
}

#[tokio::test]
async fn queued_save_waits_for_a_newer_slow_preparation() {
    let saves = Autosaves::default();
    let key = ("project".to_owned(), "canvas".to_owned(), "actor".to_owned());
    let mut old = saves.reserve(key.clone()).unwrap();
    old.deadline = Instant::now();
    let mut new = saves.reserve(key).unwrap();
    new.deadline = Instant::now();
    let mut waiting = std::pin::pin!(old.debounce(1));
    assert!(futures_util::poll!(&mut waiting).is_pending());
    assert!(new.debounce(1).await.is_ok());
    drop(new);
    assert!(matches!(waiting.await, Err(DocumentError::Superseded)));
}

#[tokio::test]
async fn stale_project_revision_does_not_replace_a_queued_save() {
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let router = routes(state.clone());
    let (path, opened) = open_fixture(&router).await;
    let (_, _, before) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    let project_path = format!("/projects/{}", opened["pid"].as_str().unwrap());
    assert_eq!(call(&router, Method::PATCH, &project_path, "b", None, json!({"name":"Updated"})).await.0, StatusCode::OK);
    let args = json!({"base_step":opened["head"], "document":before["document"], "reason":"edit", "autosave":true});
    let pending = tokio::spawn({
        let (router, path, args) = (router.clone(), path.clone(), args.clone());
        async move { call(&router, Method::PUT, &path, "a", Some(2), args).await }
    });
    tokio::time::timeout(Duration::from_secs(2), async {
        while state.autosaves.0.lock().unwrap().keys.values().all(|slot| slot.latest_valid == 0) {
            tokio::task::yield_now().await;
        }
    }).await.unwrap();
    let (status, _, error) = call(&router, Method::PUT, &path, "a", Some(1), args).await;
    assert_eq!((status, error["error"].as_str()), (StatusCode::CONFLICT, Some("project_changed")));
    let (status, _, reply) = pending.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{reply}");
    assert_eq!(reply["revision"], 3);
}

#[test]
fn project_exchange_copies_canvas_only_works_and_imports_a_pre_canvas_archive() {
    const CHILD: &str = "ART_TEST_ARCHIVE_WORKSPACE_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "app::documents_api::tests::project_exchange_copies_canvas_only_works_and_imports_a_pre_canvas_archive", "--nocapture"])
            .env(CHILD, "1").output().unwrap();
        assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        return;
    }
    let root = tempfile::tempdir().unwrap();
    tempfile::env::override_temp_dir(&root.path().join("unavailable")).unwrap();
    let data = root.path().join("data");
    let projects = Projects::new(&data);
    let library = crate::library::Library::new(data.clone());
    let work = library.add(new_work("not on any board", 71)).unwrap();
    let opened = projects.canvas_open_work(&library, None, &work.id).unwrap();
    let mut document = projects.canvas_get(&opened.pid, &opened.id, None).unwrap().document;
    document.work_ids.insert("missingwork".into());
    let prepared = projects.canvas_prepare(&library, &opened.pid, &opened.id, opened.head, SaveReason::Edit, document).unwrap();
    let opened = projects.canvas_commit(&opened.pid, &opened.id, prepared).unwrap();
    let source = documents::read(&projects.canvas_ora(&opened.pid, &opened.id, None).unwrap()).unwrap();
    let duplicate = projects.duplicate(&library, &opened.pid, None).unwrap();
    let archive = root.path().join("canvas.zip");
    let exported = projects.export(&library, &opened.pid, &archive).unwrap();
    assert_eq!((exported.works, exported.missing), (1, 1));
    let mut zip = zip::ZipArchive::new(std::fs::File::open(&archive).unwrap()).unwrap();
    let manifest: Value = serde_json::from_reader(zip.by_name("manifest.json").unwrap()).unwrap();
    assert_eq!(manifest["version"], 2);
    assert_eq!(manifest["canvas"]["version"], 1);
    drop(zip);
    assert_eq!(projects.export(&library, &opened.pid, &archive).unwrap_err().code(), "project_export_exists");
    let imported = projects.import(&library, &archive).unwrap();
    assert!(std::fs::read_dir(&data).unwrap().all(|entry| !entry.unwrap().file_name().to_string_lossy().starts_with(".canvas-import-")));
    for copy in [duplicate, imported] {
        assert_eq!((copy.works, copy.missing), (1, 1));
        let view = projects.canvas_get(&copy.project.id, &opened.id, None).unwrap();
        assert_eq!(view.version.head, opened.head);
        let ids = &view.document.work_ids;
        assert_eq!(ids.len(), 1);
        assert!(!ids.contains(&work.id));
        assert_eq!(library.get(ids.first().unwrap()).unwrap().work.project.as_deref(), Some(copy.project.id.as_str()));
        assert_eq!(documents::read(&projects.canvas_ora(&copy.project.id, &opened.id, None).unwrap()).unwrap(), source);
    }
    let legacy = root.path().join("legacy.zip");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&legacy).unwrap());
    zip.start_file("manifest.json", zip::write::SimpleFileOptions::default()).unwrap();
    zip.write_all(br#"{"format":"art-studio-project","version":1,"exported_at":1,"project":{"version":1,"name":"Legacy","created_at":1,"opened_at":1,"changed_at":1},"works":[]}"#).unwrap();
    zip.finish().unwrap();
    let legacy_data = root.path().join("legacy-data");
    let imported = Projects::new(&legacy_data).import(&crate::library::Library::new(legacy_data.clone()), &legacy).unwrap();
    assert_eq!(std::fs::read_dir(&legacy_data).unwrap().count(), 1);
    assert!(imported.project.project.canvas.is_empty());
    assert_eq!(imported.project.project.version, 1);
    let reopened = Projects::new(&data);
    let uses = reopened.canvas_work_uses(&work.id).unwrap();
    assert_eq!(uses.len(), 2);
    assert!(uses.windows(2).all(|pair| pair[0] < pair[1]));
}

#[test]
fn import_rejects_a_snapshot_over_budget_even_with_only_one_distinct_png() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    let projects = Projects::new(&data);
    let library = crate::library::Library::new(data.clone());
    let bytes = documents::write(&layered()).unwrap();
    let opened = projects.canvas_open_ora(None, &bytes).unwrap();
    let mut project = projects.get(&opened.pid).unwrap().project;
    let mut canvas = std::mem::take(&mut project.canvas);
    project.version = 1;

    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 3, 2);
        encoder.set_color(png::ColorType::Rgba);
        encoder.add_text_chunk("Comment".into(), "q".repeat(64 << 10)).unwrap();
        encoder.write_header().unwrap().write_image_data(&[255; 24]).unwrap();
    }
    let hash = documents::digest(&png);
    let step = &mut canvas.get_mut(&opened.id).unwrap().steps[0];
    step.info.preview = hash.clone();
    step.document.merged = hash.clone();
    let layer = json!({
        "kind":"layer", "name":"fixture", "x":0, "y":0, "opacity":1, "visible":true,
        "op":"svg:src-over", "png":hash,
    });
    step.document.stack = serde_json::from_value(json!(vec![layer; 1024])).unwrap();
    let manifest = json!({
        "format":"art-studio-project", "version":2, "exported_at":0, "project":project, "works":[],
        "canvas":{"version":1,"documents":canvas},
    });
    let file = root.path().join("large-snapshot.zip");
    let mut archive = zip::ZipWriter::new(std::fs::File::create(&file).unwrap());
    archive.start_file("manifest.json", zip::write::SimpleFileOptions::default()).unwrap();
    archive.write_all(&serde_json::to_vec(&manifest).unwrap()).unwrap();
    archive.start_file(format!("canvas/{hash}.png"), zip::write::SimpleFileOptions::default()).unwrap();
    archive.write_all(&png).unwrap();
    archive.finish().unwrap();
    let error = projects.import(&library, &file).unwrap_err();
    assert!(matches!(error, ProjectError::ArchiveInvalid(detail) if detail.ends_with(": media size")));
    assert_eq!(std::fs::read_dir(data.join("projects")).unwrap().count(), 1);
}

#[test]
fn import_rejects_invalid_merged_pngs_before_publishing_project_or_works() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    let projects = Projects::new(&data);
    let library = crate::library::Library::new(data.clone());
    let work = library.add(new_work("archive work", 71)).unwrap();
    let work_png = std::fs::read(library.image(&work.id).unwrap()).unwrap();
    let opened = projects.canvas_open_ora(None, &documents::write(&layered()).unwrap()).unwrap();
    let mut project = projects.get(&opened.pid).unwrap().project;
    let mut canvas = std::mem::take(&mut project.canvas);
    project.version = 1;

    let grayscale = |width, height, depth, pixels: &[u8]| {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Grayscale);
        encoder.set_depth(depth);
        encoder.write_header().unwrap().write_image_data(pixels).unwrap();
        bytes
    };
    let mut incomplete = png(3, 2, 7);
    incomplete.truncate(incomplete.len() - 12);
    let cases = [
        ("16-bit", grayscale(3, 2, png::BitDepth::Sixteen, &[0; 12])),
        ("decoded-budget", grayscale(8192, 4097, png::BitDepth::Eight, &vec![0; 8192 * 4097])),
        ("incomplete", incomplete),
        ("wrong-dimensions", png(2, 3, 7)),
    ];
    for (name, bytes) in cases {
        let hash = documents::digest(&bytes);
        let step = &mut canvas.get_mut(&opened.id).unwrap().steps[0];
        step.info.preview = hash.clone();
        step.document.merged = hash.clone();
        step.document.stack.clear();
        let manifest = json!({
            "format":"art-studio-project", "version":2, "exported_at":0, "project":project, "works":[{"work":work}],
            "canvas":{"version":1,"documents":canvas},
        });
        let file = root.path().join(format!("{name}.zip"));
        let mut archive = zip::ZipWriter::new(std::fs::File::create(&file).unwrap());
        let entry = format!("canvas/{hash}.png");
        for (path, bytes) in [
            ("manifest.json", serde_json::to_vec(&manifest).unwrap().as_slice()),
            ("works/00000.png", work_png.as_slice()),
            (entry.as_str(), bytes.as_slice()),
        ] {
            archive.start_file(path, zip::write::SimpleFileOptions::default()).unwrap();
            archive.write_all(bytes).unwrap();
        }
        archive.finish().unwrap();
        let error = projects.import(&library, &file).unwrap_err();
        assert!(matches!(error, ProjectError::ArchiveInvalid(ref detail) if detail == &entry), "{name}: {error:?}");
        assert_eq!(std::fs::read_dir(data.join("projects")).unwrap().count(), 1, "{name}");
        let works = library.list(&crate::library::Query { limit: 10, ..Default::default() }).unwrap().works;
        assert_eq!(works.len(), 1, "{name}");
        assert_eq!(works[0].id, work.id, "{name}");
        assert!(std::fs::read_dir(&data).unwrap().all(|entry| !entry.unwrap().file_name().to_string_lossy().starts_with(".canvas-import-")), "{name}");
    }
}

#[tokio::test]
async fn route_and_real_mcp_tool_share_the_canvas_and_media() {
    const CHILD: &str = "ART_TEST_DOCUMENTS_MCP_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "app::documents_api::tests::route_and_real_mcp_tool_share_the_canvas_and_media", "--nocapture"])
            .env(CHILD, "1").output().unwrap();
        assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let work = state.library.add(new_work("mcp source", 71)).unwrap();
    let router = crate::build_router(state);
    let probe = || async {
        let (status, _, payload) = call(&router, Method::GET, "/mcp/status", "a", None, Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        payload
    };
    let first_probe = probe().await;
    assert_eq!(first_probe["agent_connected"], false);
    assert_eq!(first_probe["agent_last_call"], Value::Null);
    assert_eq!(first_probe["agent_calls"], 0);
    let mut names = first_probe["document_tools"].as_array().unwrap().iter()
        .map(|name| name.as_str().unwrap()).collect::<Vec<_>>();
    names.sort_unstable();
    assert_eq!(names, [
        "document_checkout", "document_export", "document_get",
        "document_media", "document_open", "document_save",
    ]);
    let (path, opened) = open_fixture(&router).await;
    let (status, _, direct) = call(&router, Method::GET, &path, "a", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let api = &router;
    let mcp = |name, args| async move {
        let (status, _, answer) = call(api, Method::POST, "/mcp", "a", None, json!({
            "jsonrpc":"2.0", "id":7, "method":"tools/call", "params":{"name":name,"arguments":args}
        })).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(answer["result"]["isError"], false, "{answer}");
        answer["result"].clone()
    };
    let args = json!({"pid":opened["pid"],"id":opened["id"]});
    let result = mcp("document_get", args.clone()).await;
    assert_eq!(result["structuredContent"]["document"], direct["document"]);
    let after_mcp = probe().await;
    assert_eq!(after_mcp["agent_connected"], true);
    assert_eq!(after_mcp["agent_last_call"], "document_get");
    assert_eq!(after_mcp["agent_calls"], 1);
    let next_probe = probe().await;
    for key in ["agent_connected", "agent_last_call", "agent_calls"] {
        assert_eq!(next_probe[key], after_mcp[key]);
    }
    let mut args = args;
    args["hash"] = direct["document"]["merged"]["hash"].clone();
    let result = mcp("document_media", args).await;
    assert_eq!(result["content"][0]["type"], "image");
    assert_eq!(STANDARD.decode(result["content"][0]["data"].as_str().unwrap()).unwrap(), layered().merged_png);

    let mut ora = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, bytes) in [
        ("mimetype", b"image/openraster".to_vec()),
        ("stack.xml", br#"<image w="3" h="2"><stack/></image>"#.to_vec()),
        ("mergedimage.png", layered().merged_png),
        ("padding", vec![0; 2 << 20]),
    ] {
        ora.start_file(name, options).unwrap();
        ora.write_all(&bytes).unwrap();
    }
    let encoded = STANDARD.encode(ora.finish().unwrap().into_inner());
    assert!(encoded.len() > 2 << 20);
    let imported = mcp("document_open", json!({"ora_base64": encoded})).await;
    assert!(imported["structuredContent"]["id"].is_string());

    let forced = json!({"work_id": work.id, "new_project": true});
    let first = mcp("document_open", forced.clone()).await;
    let second = mcp("document_open", forced).await;
    let first_pid = first["structuredContent"]["pid"].as_str().unwrap();
    let second_pid = second["structuredContent"]["pid"].as_str().unwrap();
    assert_ne!(first_pid, second_pid);

    let args = json!({"work_id": work.id});
    let ordinary = mcp("document_open", args.clone()).await;
    let ordinary_pid = ordinary["structuredContent"]["pid"].as_str().unwrap();
    assert_ne!(ordinary_pid, first_pid);
    assert_ne!(ordinary_pid, second_pid);
    let reopened = mcp("document_open", args).await;
    assert_eq!(reopened["structuredContent"], ordinary["structuredContent"]);

    let mut document = direct["document"].clone();
    document["edit_metadata"] = json!({"notes": "界".repeat(21_000)});
    let credentials = json!([{"or_key":"fixture-only-key","proxy_url":"http://agent:fixture-only-password@proxy.example:80"}]);
    let mut rejected = document.clone();
    rejected["edit_metadata"]["recipe"] = credentials.clone();
    let (status, _, reply) = call(&router, Method::PUT, &path, "a", None, json!({
        "base_step": opened["head"], "document": rejected, "reason":"edit",
    })).await;
    assert_eq!((status, reply["error"].as_str()), (StatusCode::BAD_REQUEST, Some("document_invalid")));
    assert!(!reply.to_string().contains("fixture-only"));

    let saved = mcp("document_save", json!({
        "pid": opened["pid"], "id": opened["id"], "base_step": opened["head"], "document": document, "reason":"edit"
    })).await;
    let args = json!({"pid": opened["pid"], "id": opened["id"], "step": saved["structuredContent"]["head"]});
    let pid = opened["pid"].as_str().unwrap();
    let id = opened["id"].as_str().unwrap();
    let project_file = root.path().join("data/projects").join(pid).join("project.json");
    let mut old_project: Value = serde_json::from_slice(&std::fs::read(&project_file).unwrap()).unwrap();
    old_project["canvas"][id]["steps"][1]["document"]["edit_metadata"]["recipe"] = credentials;
    std::fs::write(&project_file, serde_json::to_vec(&old_project).unwrap()).unwrap();
    document["edit_metadata"]["recipe"] = json!([{"or_key_set":true,"proxy_url":"http://agent@proxy.example:80"}]);
    let first = mcp("document_get", args.clone()).await;
    let first = &first["structuredContent"];
    assert_eq!(first["part"], 0);
    let count = first["parts"].as_u64().unwrap();
    assert!(count > 1);
    let merged = document["merged"]["hash"].as_str().unwrap();
    let blob = project_file.parent().unwrap().join("canvas/media").join(format!("{merged}.png"));
    std::fs::rename(&blob, root.path().join("missing.png")).unwrap();
    let mut whole = first["chunk"].as_str().unwrap().to_owned();
    for part in 1..count {
        let mut args = args.clone();
        args["part"] = json!(part);
        let page = mcp("document_get", args).await;
        let page = &page["structuredContent"];
        assert_eq!(page["part"], part);
        assert_eq!(page["digest"], first["digest"]);
        whole.push_str(page["chunk"].as_str().unwrap());
    }
    assert_eq!(documents::digest(whole.as_bytes()), first["digest"].as_str().unwrap());
    assert!(!whole.contains("fixture-only"));
    assert_eq!(serde_json::from_str::<Value>(&whole).unwrap()["document"], document);
}
