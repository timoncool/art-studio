use std::sync::Mutex;
use std::time::Duration;

use axum::http::header;
use tower::ServiceExt;

use super::*;
use crate::app::downloads::DownloadStatus;
use crate::app::Downloads;
use crate::assets::tests::{png, tiny_safetensors, trained, FakeBin};
use crate::catalog::{Fake, Reply};
use crate::setup::testserver;

fn sha_of(bytes: &[u8]) -> String {
    <sha2::Sha256 as sha2::Digest>::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn answer(body: Vec<u8>) -> Result<Reply, String> {
    Ok(Reply { status: 200, retry_after: None, link: None, error_code: None, body })
}

/// A Civitai model of one version with two files: one the site stated a SHA-256 for, one it did not.
fn model(stated: (&str, &[u8]), unstated: (&str, &[u8])) -> Value {
    let size_kb = |bytes: &[u8]| bytes.len() as f64 / 1024.0;
    json!({
        "id": 9001, "name": "Ink Wash", "description": "<p>Ink strokes.</p>", "type": "LORA", "nsfwLevel": 1,
        "allowNoCredit": true, "allowCommercialUse": ["Image"], "allowDerivatives": true,
        "stats": { "downloadCount": 5, "thumbsUpCount": 2 }, "creator": { "username": "ann" },
        "modelVersions": [{
            "id": 9100, "name": "v1", "baseModel": "Krea 2 Turbo", "publishedAt": "2026-11-01T00:00:00.000Z", "availability": "Public",
            "trainedWords": ["inkwash style"],
            "files": [
                { "name": "ink_wash.safetensors", "sizeKB": size_kb(stated.1), "primary": true, "metadata": { "format": "SafeTensor" }, "hashes": { "SHA256": sha_of(stated.1).to_uppercase() }, "downloadUrl": stated.0 },
                { "name": "unstated.safetensors", "sizeKB": size_kb(unstated.1), "metadata": { "format": "SafeTensor" }, "hashes": {}, "downloadUrl": unstated.0 },
                { "name": "weights.gguf", "sizeKB": 1.0, "hashes": {}, "downloadUrl": unstated.0 },
            ],
            "images": [{ "url": "https://image.civitai.com/key/uuid-1/original=true/a.jpeg", "nsfwLevel": 1, "width": 800, "height": 400, "type": "image" }],
        }],
    })
}

fn local(method: &str, uri: &str, body: Option<Value>) -> Request<Body> {
    let builder = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:8798");
    match body {
        Some(body) => builder.header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    }
}

async fn raw(app: &axum::Router, request: Request<Body>) -> (StatusCode, Option<String>, Vec<u8>) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let kind = response.headers().get(header::CONTENT_TYPE).map(|value| value.to_str().unwrap().to_string());
    (status, kind, axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap().to_vec())
}

async fn call(app: &axum::Router, request: Request<Body>) -> (StatusCode, Value) {
    let (status, _, bytes) = raw(app, request).await;
    (status, serde_json::from_slice(&bytes).unwrap_or_else(|error| panic!("{error}: {}", String::from_utf8_lossy(&bytes))))
}

async fn finished(downloads: &Downloads) -> crate::app::downloads::DownloadJob {
    for _ in 0..600 {
        let job = downloads.active().expect("a download");
        if job.status != DownloadStatus::Downloading {
            return job;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the download did not end");
}

#[tokio::test]
async fn a_file_of_the_catalogue_is_peeked_installed_shown_used_and_deleted() {
    let root = tempfile::tempdir().unwrap();
    let secrets = tempfile::tempdir().unwrap();
    let (first, second) = (tiny_safetensors(trained()), tiny_safetensors(json!({ "ss_network_module": "networks.lora" })));
    let (served, other) = (testserver::serve(first.clone(), true), testserver::serve(second.clone(), true));
    let page = model((&served.url, &first), (&other.url, &second));
    let fake = Fake::new(vec![
        ("/api/v1/models/9001", vec![Ok(Reply::ok(&page.to_string()))]),
        ("/api/v1/models?", vec![Ok(Reply::ok(&json!({ "items": [page], "metadata": {} }).to_string()))]),
        ("/api/v1/model-versions/mini/9100", vec![Ok(Reply::ok("{\"requireAuth\":false}"))]),
        ("/api/v1/images?modelVersionId=9100", vec![Ok(Reply::ok("{\"items\":[]}"))]),
        ("image.civitai.com", vec![answer(png(800, 400))]),
        (served.url.as_str(), vec![answer(first.clone())]),
    ]);
    let bin = Arc::new(FakeBin { dir: root.path().join("bin"), refuses: false, took: Mutex::new(Vec::new()) });
    let mut state = crate::AppState::new(root.path());
    state.set_catalog(Catalog::with_transport(fake.clone(), Some(secrets.path().to_path_buf())));
    state.set_assets(Assets::with_bin(root.path(), bin.clone()));
    let downloads = state.downloads.clone();
    let app = crate::build_router(state);
    let picked = "source=civitai&entry=9001&version=9100";

    // before the download: the header by one Range request of the download address
    let (status, seen) = call(&app, local("GET", &format!("/catalog/peek?{picked}&file=ink_wash.safetensors"), None)).await;
    assert_eq!(status, StatusCode::OK, "{seen}");
    assert_eq!((seen["base"].as_str(), seen["site_base"].as_str(), seen["family"].as_str(), seen["kind"].as_str()), (Some("krea2_turbo"), Some("Krea 2 Turbo"), Some("krea2-turbo"), Some("lora")));
    assert_eq!(seen["triggers"][0], json!({ "word": "inkwash style", "from": "site" }));
    assert_eq!(seen["triggers"][1], json!({ "word": "mountain", "from": "header" }));
    assert_eq!(seen["header"]["network"], "networks.lora");
    let spans: Vec<(u64, u64)> = fake.spans.lock().unwrap().iter().flatten().copied().collect();
    assert_eq!(spans, [(0, assets::MOST_HEADER + 7)], "one Range request, from the first byte");
    let (status, refused) = call(&app, local("GET", &format!("/catalog/peek?{picked}&file=weights.gguf"), None)).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("not_safetensors")));
    let (status, refused) = call(&app, local("GET", &format!("/catalog/peek?{picked}&file=nothing.safetensors"), None)).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("not_found")));
    let (status, refused) = call(&app, local("GET", "/catalog/peek?source=civitai&entry=9001", None)).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_query")));

    // a file the site stated no hash for is refused until the person confirms it
    let ask = |file: &str, accept: Option<bool>| {
        let mut body = json!({ "source": "civitai", "entry": "9001", "version": "9100", "file": file });
        if let Some(accept) = accept {
            body["accept_unverified"] = json!(accept);
        }
        local("POST", "/catalog/install", Some(body))
    };
    let (status, refused) = call(&app, ask("unstated.safetensors", None)).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::CONFLICT, Some("unverified_file")), "{refused}");
    assert_eq!(refused["details"]["missing"], json!(["sha256"]));
    assert!(refused["detail"].as_str().is_some_and(|words| words.contains("unstated.safetensors") && !words.contains("assets-")));
    assert!(downloads.active().is_none(), "nothing started");

    // the install is a job of the one downloader
    let (status, started) = call(&app, ask("ink_wash.safetensors", None)).await;
    assert_eq!(status, StatusCode::OK, "{started}");
    assert_eq!(started["file"], "models/lora/krea2-turbo/ink_wash.safetensors");
    assert_eq!((started["download"]["ids"][0].as_str(), started["download"]["label"].as_str()), (Some("catalog:civitai:9001:9100:ink_wash.safetensors"), Some("Ink Wash")));
    let job = finished(&downloads).await;
    assert_eq!((job.status, job.error.clone()), (DownloadStatus::Completed, None));
    let (_, status_page) = call(&app, local("GET", "/setup/status", None)).await;
    assert_eq!(status_page["active"]["label"], "Ink Wash", "the job shows where component downloads do");
    assert_eq!(std::fs::read(root.path().join("models/lora/krea2-turbo/ink_wash.safetensors")).unwrap(), first);

    let (status, listed) = call(&app, local("GET", "/assets?kind=lora&family=krea2-turbo&text=ink", None)).await;
    assert_eq!(status, StatusCode::OK, "{listed}");
    let asset = listed["assets"][0].clone();
    let id = asset["id"].as_str().unwrap().to_string();
    assert_eq!(id, sha_of(&first)[..32]);
    assert_eq!((asset["name"].as_str(), asset["sidecar"].as_str(), asset["verified"].as_bool(), asset["cover"].as_bool()), (Some("Ink Wash"), Some("art.json"), Some(true), Some(true)));
    assert_eq!(asset["origin"], json!({ "source": "civitai", "entry": "9001", "version": "9100", "file": "ink_wash.safetensors", "url": "https://civitai.com/models/9001" }));
    assert_eq!((asset["licence"]["commercial"].as_bool(), asset["description"].as_str(), asset["examples"].as_array().unwrap().len()), (Some(true), Some("Ink strokes."), 1));
    assert_eq!(asset["problems"], json!([]));
    assert_eq!(call(&app, local("GET", "/assets?kind=checkpoint", None)).await.1["assets"], json!([]));
    assert_eq!(call(&app, local("GET", "/assets?kind=lycoris", None)).await.0, StatusCode::BAD_REQUEST);
    let (status, one) = call(&app, local("GET", &format!("/assets/{id}"), None)).await;
    assert_eq!((status, one["sha256"].as_str()), (StatusCode::OK, Some(sha_of(&first).as_str())));

    // its pictures are served from this computer
    let (status, kind, thumb) = raw(&app, local("GET", &format!("/assets/{id}/cover"), None)).await;
    assert_eq!((status, kind.as_deref()), (StatusCode::OK, Some("image/webp")));
    assert_eq!(image::load_from_memory(&thumb).unwrap().width(), 384);
    let (status, kind, full) = raw(&app, local("GET", &format!("/assets/{id}/cover?size=full"), None)).await;
    assert_eq!((status, kind.as_deref(), full == png(800, 400)), (StatusCode::OK, Some("image/png"), true));
    assert_eq!(raw(&app, local("GET", &format!("/assets/{id}/examples/1?size=full"), None)).await.0, StatusCode::OK);
    let (status, refused) = call(&app, local("GET", &format!("/assets/{id}/examples/7"), None)).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("asset_no_picture")));
    assert_eq!(call(&app, local("GET", &format!("/assets/{id}/cover?size=huge"), None)).await.0, StatusCode::BAD_REQUEST);

    // the catalogue marks what is installed, by SHA-256
    let (_, entry) = call(&app, local("GET", "/catalog/entry?source=civitai&id=9001", None)).await;
    assert_eq!((entry["installed"].as_str(), entry["versions"][0]["installed"].as_str()), (Some(id.as_str()), Some(id.as_str())));
    assert_eq!((entry["versions"][0]["files"][0]["installed"].as_str(), entry["versions"][0]["files"][1]["installed"].as_str()), (Some(id.as_str()), None));
    let (_, found) = call(&app, local("GET", "/catalog/search?source=civitai&kind=lora", None)).await;
    assert_eq!(found["items"][0]["installed"], json!(id));
    assert!(found["items"][0].get("hashes").is_none());
    let (status, again) = call(&app, ask("ink_wash.safetensors", None)).await;
    assert_eq!((status, again), (StatusCode::OK, json!({ "installed": id })), "the same content is not downloaded twice");

    // confirmed: the size is checked, the hash is computed after the download and recorded
    let (status, started) = call(&app, ask("unstated.safetensors", Some(true))).await;
    assert_eq!(status, StatusCode::OK, "{started}");
    assert_eq!(finished(&downloads).await.status, DownloadStatus::Completed);
    let (_, listed) = call(&app, local("GET", "/assets?text=unstated", None)).await;
    let unstated = listed["assets"][0].clone();
    assert_eq!((unstated["sha256"].as_str(), unstated["verified"].as_bool()), (Some(sha_of(&second).as_str()), Some(false)));
    assert!(other.heads().iter().all(|head| !head.contains("authorization")), "no key is stored, none is sent");

    // a recipe names a LoRA by its id; the test engine takes none, a missing one is refused
    let plan = |loras: Value| local("POST", "/tasks/plan", Some(json!({ "model": "mock", "prompt": "a kite", "loras": loras })));
    let (status, refused) = call(&app, plan(json!([{ "asset": id }]))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("lora_unsupported")), "{refused}");
    let (status, refused) = call(&app, plan(json!([{ "asset": "0".repeat(32), "weight": 1.0 }]))).await;
    assert_eq!((status, refused["error"].as_str(), refused["asset"].as_str()), (StatusCode::NOT_FOUND, Some("lora_not_installed"), Some("0".repeat(32).as_str())));

    // deletion goes to the bin with the sidecar and the pictures
    let (status, scanned) = call(&app, local("POST", "/assets/scan", None)).await;
    assert_eq!((status, scanned["assets"].as_array().unwrap().len(), &scanned["pending"]), (StatusCode::OK, 2, &json!([])));
    let (status, deleted) = call(&app, local("DELETE", &format!("/assets/{id}"), None)).await;
    assert_eq!((status, deleted["freed_bytes"].as_u64()), (StatusCode::OK, Some(first.len() as u64)), "{deleted}");
    assert_eq!(bin.took.lock().unwrap().len(), 3);
    assert_eq!(call(&app, local("GET", &format!("/assets/{id}"), None)).await.1["error"], "asset_not_found");
    assert_eq!(call(&app, local("DELETE", &format!("/assets/{id}"), None)).await.0, StatusCode::NOT_FOUND);
    let (status, refused) = call(&app, plan(json!([{ "asset": id }]))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("lora_not_installed")), "a recipe with a deleted LoRA is refused, not run without it");
    let (_, entry) = call(&app, local("GET", "/catalog/entry?source=civitai&id=9001", None)).await;
    assert_eq!(entry["versions"][0]["files"][0]["installed"], Value::Null);
}


#[tokio::test]
async fn versions_are_marked_against_the_installed_file_and_several_files_install_as_one_job() {
    let root = tempfile::tempdir().unwrap();
    let secrets = tempfile::tempdir().unwrap();
    let lora = |n: u32| tiny_safetensors(json!({ "ss_network_module": "networks.lora", "n": n.to_string() }));
    let (one, two, alt, klein) = (lora(1), lora(2), lora(3), lora(4));
    let served: Vec<testserver::Served> = [&one, &two, &alt, &klein].into_iter().map(|bytes| testserver::serve(bytes.clone(), true)).collect();
    let file = |name: &str, at: usize, bytes: &[u8]| json!({ "name": name, "sizeKB": bytes.len() as f64 / 1024.0, "metadata": { "format": "SafeTensor" }, "hashes": { "SHA256": sha_of(bytes).to_uppercase() }, "downloadUrl": served[at].url });
    let version = |id: u32, name: &str, base: &str, files: Value| json!({ "id": id, "name": name, "baseModel": base, "publishedAt": "2026-11-01T00:00:00.000Z", "availability": "Public", "trainedWords": [], "files": files, "images": [] });
    // newest first: a version for another base, a newer one of the same base, and the one that gets installed
    let page = json!({
        "id": 9001, "name": "Ink Wash", "description": "<p>Ink strokes.</p>", "type": "LORA", "nsfwLevel": 1,
        "allowNoCredit": true, "allowCommercialUse": ["Image"], "allowDerivatives": true,
        "stats": { "downloadCount": 5, "thumbsUpCount": 2 }, "creator": { "username": "ann" },
        "modelVersions": [
            version(9300, "v3 for Klein", "Flux.3 Klein", json!([file("ink_klein.safetensors", 3, &klein)])),
            version(9200, "v2", "Krea 2 Turbo", json!([file("ink_v2.safetensors", 1, &two), file("ink_v2_alt.safetensors", 2, &alt)])),
            version(9100, "v1", "Krea 2 Turbo", json!([file("ink_v1.safetensors", 0, &one), { "name": "ink-00001-of-00002.gguf", "sizeKB": 1.0, "hashes": { "SHA256": "AB".repeat(32) }, "downloadUrl": served[0].url }])),
        ],
    });
    let fake = Fake::new(vec![
        ("/api/v1/models/9001", vec![Ok(Reply::ok(&page.to_string()))]),
        ("/api/v1/models?", vec![Ok(Reply::ok(&json!({ "items": [page], "metadata": {} }).to_string()))]),
        ("/api/v1/model-versions/mini/", vec![Ok(Reply::ok("{\"requireAuth\":false}"))]),
        ("/api/v1/images?modelVersionId=", vec![Ok(Reply::ok("{\"items\":[]}"))]),
    ]);
    let mut state = crate::AppState::new(root.path());
    state.set_catalog(Catalog::with_transport(fake, Some(secrets.path().to_path_buf())));
    state.set_assets(Assets::with_bin(root.path(), Arc::new(FakeBin { dir: root.path().join("bin"), refuses: false, took: Mutex::new(Vec::new()) })));
    let downloads = state.downloads.clone();
    let app = crate::build_router(state);
    // the card of a search carries the same mark as the model's page
    let card_mark = || async {
        let (status, found) = call(&app, local("GET", "/catalog/search?source=civitai&kind=lora", None)).await;
        assert_eq!(status, StatusCode::OK, "{found}");
        assert!(found["items"][0].get("versions").is_none(), "the versions of a card are not answered");
        found["items"][0]["mark"].clone()
    };
    assert_eq!(card_mark().await, Value::Null);
    let install = |version: &str, files: Value| {
        let mut body = json!({ "source": "civitai", "entry": "9001", "version": version });
        let field = if files.is_array() { "files" } else { "file" };
        body[field] = files;
        local("POST", "/catalog/install", Some(body))
    };
    let marks = |entry: &Value| entry["versions"].as_array().unwrap().iter().map(|version| version["mark"].as_str().map(str::to_string)).collect::<Vec<_>>();
    let word = |mark: &str| Some(mark.to_string());

    // nothing installed: no marks; a model cut into parts is not supported and its install is refused
    let (_, entry) = call(&app, local("GET", "/catalog/entry?source=civitai&id=9001", None)).await;
    assert_eq!((entry["mark"].clone(), entry["update"].clone(), marks(&entry)), (Value::Null, Value::Null, vec![None, None, None]), "{entry}");
    assert_eq!(entry["versions"][2]["files"][1]["compat"]["state"], "not_supported");
    assert_eq!(entry["versions"][2]["files"][1]["compat"]["reason"], "multipart_gguf");
    assert_eq!(entry["versions"][2]["files"][0]["compat"]["state"], "works", "the engine applies a LoRA to Krea 2 Turbo: {}", entry["versions"][2]["files"][0]["compat"]);
    assert!(entry["compat"]["text"].as_str().is_some_and(|words| !words.is_empty() && !words.starts_with("families-")));
    let (status, refused) = call(&app, install("9100", json!("ink-00001-of-00002.gguf"))).await;
    assert_eq!((status, refused["error"].as_str(), refused["details"]["reason"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("not_supported"), Some("multipart_gguf")), "{refused}");
    assert!(downloads.active().is_none(), "nothing started");

    // the oldest version is installed: a newer one of the same base is the update, the one for another base is not
    let (status, started) = call(&app, install("9100", json!("ink_v1.safetensors"))).await;
    assert_eq!(status, StatusCode::OK, "{started}");
    assert_eq!((started["bytes"].as_u64(), started["free_bytes"].is_u64(), started["unsized"].clone()), (Some(one.len() as u64), true, json!([])));
    assert_eq!(finished(&downloads).await.status, DownloadStatus::Completed);
    let (_, entry) = call(&app, local("GET", "/catalog/entry?source=civitai&id=9001", None)).await;
    assert_eq!((entry["mark"].as_str(), entry["update"].as_str()), (Some("outdated"), Some("9200")), "{entry}");
    assert_eq!(marks(&entry), [word("newer_other_base"), word("newer"), word("installed")]);
    assert_eq!(card_mark().await, json!("outdated"));
    let (_, listed) = call(&app, local("GET", "/assets", None)).await;
    let id = listed["assets"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(listed["assets"][0]["compat"]["reason"], "works");
    let (status, updates) = call(&app, local("GET", &format!("/assets/{id}/updates"), None)).await;
    assert_eq!(status, StatusCode::OK, "{updates}");
    assert_eq!((updates["mark"].as_str(), updates["update"].as_str(), marks(&updates)), (Some("outdated"), Some("9200"), vec![word("newer_other_base"), word("newer"), word("installed")]));

    // the two files of the newer version come as one job, with the sum of their bytes
    let (status, started) = call(&app, install("9200", json!(["ink_v2.safetensors", "ink_v2_alt.safetensors"]))).await;
    assert_eq!(status, StatusCode::OK, "{started}");
    assert_eq!(started["files"], json!(["models/lora/krea2-turbo/ink_v2.safetensors", "models/lora/krea2-turbo/ink_v2_alt.safetensors"]));
    assert_eq!((started["bytes"].as_u64(), started["download"]["ids"].as_array().unwrap().len()), (Some((two.len() + alt.len()) as u64), 2));
    assert_eq!(finished(&downloads).await.status, DownloadStatus::Completed);
    let (_, listed) = call(&app, local("GET", "/assets", None)).await;
    assert_eq!(listed["assets"].as_array().unwrap().len(), 3, "the old version stays beside the new one: nothing is replaced silently");
    let (_, updates) = call(&app, local("GET", &format!("/assets/{id}/updates"), None)).await;
    assert_eq!((updates["mark"].as_str(), updates["update"].clone()), (Some("newer_other_base"), Value::Null), "an update never jumps to another base: {updates}");
    assert_eq!(marks(&updates), [word("newer_other_base"), word("installed"), word("installed")]);
    let (status, entry) = call(&app, local("GET", "/catalog/entry?source=civitai&id=9001", None)).await;
    assert_eq!(status, StatusCode::OK, "{entry}");
    assert_eq!(entry["mark"], "newer_other_base");
    assert_eq!(entry["update"], Value::Null);
    assert_eq!(card_mark().await, json!("newer_other_base"));
    // a name said twice is one file; a list that is not names is refused, not read as "everything"
    let (status, again) = call(&app, install("9200", json!(["ink_v2.safetensors", "ink_v2_alt.safetensors", " ink_v2.safetensors "]))).await;
    assert_eq!((status, again["installed"].as_array().map(Vec::len)), (StatusCode::OK, Some(2)), "{again}");
    for wrong in [json!({ "files": "ink_v2.safetensors" }), json!({ "files": ["ink_v2.safetensors", 7] }), json!({ "files": [] })] {
        let mut body = json!({ "source": "civitai", "entry": "9001", "version": "9200" });
        body["files"] = wrong["files"].clone();
        let (status, refused) = call(&app, local("POST", "/catalog/install", Some(body))).await;
        assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_query")), "{wrong}: {refused}");
    }

    // a file put by hand came from no site
    let by_hand = lora(9);
    std::fs::write(root.path().join("models/lora/krea2-turbo/by_hand.safetensors"), &by_hand).unwrap();
    call(&app, local("POST", "/assets/scan", None)).await;
    call(&app, local("POST", "/assets/scan", None)).await;
    let (status, refused) = call(&app, local("GET", &format!("/assets/{}/updates", &sha_of(&by_hand)[..32]), None)).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::CONFLICT, Some("no_origin")), "{refused}");
}

#[tokio::test]
async fn updates_use_the_file_sha_and_recognize_base_aliases_from_foreign_sidecars() {
    let root = tempfile::tempdir().unwrap();
    let secrets = tempfile::tempdir().unwrap();
    let lora = |label: &str| tiny_safetensors(json!({ "ss_network_module": "networks.lora", "label": label }));
    let (krea, klein, newer) = (lora("krea"), lora("klein"), lora("newer"));
    let krea_without_base = lora("krea without base");
    let canonical_krea = lora("canonical krea");
    let krea_sha = sha_of(&krea);
    let klein_sha = sha_of(&klein);
    let without_base_sha = sha_of(&krea_without_base);
    let canonical_sha = sha_of(&canonical_krea);
    let krea_id = &krea_sha[..32];
    let klein_id = &klein_sha[..32];
    let without_base_id = &without_base_sha[..32];
    let canonical_id = &canonical_sha[..32];
    let krea_dir = root.path().join("models/lora/krea2-turbo");
    let klein_dir = root.path().join("models/lora/other");
    std::fs::create_dir_all(&krea_dir).unwrap();
    std::fs::create_dir_all(&klein_dir).unwrap();
    std::fs::write(klein_dir.join("ink_klein.safetensors"), &klein).unwrap();
    let krea_base = Some("Krea 2 Turbo");
    let krea_alias = Some("krea-2-turbo");
    for (stem, bytes, base, origin) in [
        ("ink_wash", &krea, krea_alias, 9100),
        ("folder_family", &krea_without_base, None, 9100),
        ("canonical", &canonical_krea, krea_base, 9000),
    ] {
        std::fs::write(krea_dir.join(format!("{stem}.safetensors")), bytes).unwrap();
        let mut sidecar = json!({ "civitai": { "modelId": 9001, "id": origin } });
        if let Some(base) = base {
            sidecar["base_model"] = json!(base);
        }
        std::fs::write(krea_dir.join(format!("{stem}.metadata.json")), sidecar.to_string()).unwrap();
    }

    let download = "https://civitai.com/api/download/models/9100";
    let page = model((download, &krea), (download, &newer));
    let version = |id: u32, base: Option<&str>, bytes: &[u8]| json!({
        "id": id, "name": id.to_string(), "baseModel": base, "availability": "Public",
        "files": [{
            "name": "ink_wash.safetensors", "sizeKB": bytes.len() as f64 / 1024.0,
            "hashes": { "SHA256": sha_of(bytes) }, "downloadUrl": download,
        }],
    });
    let page_with = |versions: Value| {
        let mut page = page.clone();
        page["modelVersions"] = versions;
        Ok(Reply::ok(&page.to_string()))
    };
    let klein_base = Some("Flux.3 Klein");
    let klein_alias = Some("flux3-klein");
    let krea_anchor = version(9100, krea_base, &krea);
    let newer_krea = version(9200, krea_base, &newer);
    let reissued_krea = version(9300, klein_base, &krea);
    let installed_klein = version(9350, klein_base, &klein);
    let newer_klein = version(9400, klein_base, &newer);
    let mut original_without_sha = krea_anchor.clone();
    original_without_sha["files"][0]["hashes"] = json!({});
    let fake = Fake::new(vec![
        ("/api/v1/models/9001", vec![
            page_with(json!([newer_klein, installed_klein, newer_krea, krea_anchor])),
            page_with(json!([newer_klein, reissued_krea, newer_krea, krea_anchor])),
            page_with(json!([newer_klein, reissued_krea, newer_krea, version(9050, krea_base, &krea)])),
            page_with(json!([newer_klein, installed_klein, reissued_krea, original_without_sha])),
            page_with(json!([newer_krea, original_without_sha])),
            page_with(json!([version(9200, None, &newer), version(9100, None, &krea)])),
            page_with(json!([version(9400, klein_alias, &newer), version(9100, klein_alias, &krea_without_base)])),
            page_with(json!([version(9200, krea_alias, &newer), version(9100, krea_base, &canonical_krea), version(9050, krea_alias, &canonical_krea)])),
        ]),
        ("/api/v1/model-versions/mini/", vec![Ok(Reply::ok("{\"requireAuth\":false}"))]),
        ("/api/v1/images?modelVersionId=", vec![Ok(Reply::ok("{\"items\":[]}"))]),
    ]);
    let mut state = crate::AppState::new(root.path());
    state.set_catalog(Catalog::with_transport(fake, Some(secrets.path().to_path_buf())));
    let app = crate::build_router(state);
    for _ in 0..2 {
        let (status, scan) = call(&app, local("POST", "/assets/scan", None)).await;
        assert_eq!(status, StatusCode::OK, "{scan}");
    }
    let (status, listed) = call(&app, local("GET", "/assets", None)).await;
    assert_eq!(status, StatusCode::OK, "{listed}");
    let assets = listed["assets"].as_array().unwrap();
    let asset = |id: &str| assets.iter().find(|asset| asset["id"] == id).unwrap();
    assert_eq!(asset(krea_id)["base"], "krea-2-turbo");
    assert_eq!(asset(krea_id)["family"], "krea2-turbo");
    assert_eq!(asset(krea_id)["sidecar"], "metadata.json");
    assert_eq!(asset(without_base_id)["base"], Value::Null);
    assert_eq!(asset(without_base_id)["family"], "krea2-turbo");
    assert_eq!(asset(without_base_id)["sidecar"], "metadata.json");
    assert_eq!(asset(canonical_id)["base"], "Krea 2 Turbo");

    let updates = |id: &str| local("GET", &format!("/assets/{id}/updates"), None);
    let (status, alias) = call(&app, updates(krea_id)).await;
    assert_eq!((status, alias["update"].as_str()), (StatusCode::OK, Some("9200")), "{alias}");

    let (status, repeated) = call(&app, updates(krea_id)).await;
    assert_eq!((status, repeated["update"].as_str()), (StatusCode::OK, Some("9200")), "{repeated}");
    assert_eq!(repeated["versions"][1]["installed"], krea_id);

    let (status, ambiguous) = call(&app, updates(krea_id)).await;
    assert_eq!((status, &ambiguous["update"]), (StatusCode::OK, &Value::Null), "{ambiguous}");
    assert_eq!(ambiguous["versions"][1]["mark"], "installed");
    assert_eq!(ambiguous["versions"][3]["mark"], "installed");

    let (status, reissued) = call(&app, updates(krea_id)).await;
    assert_eq!((status, &reissued["update"]), (StatusCode::OK, &Value::Null), "{reissued}");
    assert_eq!(reissued["versions"][0]["mark"], Value::Null);
    assert_eq!(reissued["versions"][1]["mark"], "installed");
    assert_eq!(reissued["versions"][1]["installed"], klein_id);
    assert_eq!(reissued["versions"][2]["mark"], "installed");
    assert_eq!(reissued["versions"][2]["installed"], krea_id);

    let (status, missing_sha) = call(&app, updates(krea_id)).await;
    assert_eq!((status, &missing_sha["update"]), (StatusCode::OK, &Value::Null), "{missing_sha}");
    assert_eq!(missing_sha["versions"][1]["id"], "9100");
    assert_eq!(missing_sha["versions"][1]["installed"], Value::Null);

    let (status, unknown_base) = call(&app, updates(krea_id)).await;
    assert_eq!((status, &unknown_base["update"]), (StatusCode::OK, &Value::Null), "{unknown_base}");
    assert_eq!(unknown_base["versions"][0]["base"], Value::Null);
    assert_eq!(unknown_base["versions"][1]["base"], Value::Null);
    assert_eq!(unknown_base["versions"][1]["installed"], krea_id);

    let (status, foreign_base) = call(&app, updates(without_base_id)).await;
    assert_eq!((status, &foreign_base["update"]), (StatusCode::OK, &Value::Null), "{foreign_base}");
    assert_eq!(foreign_base["versions"][1]["family"], Value::Null);
    assert_eq!(foreign_base["versions"][1]["mark"], "installed");
    assert_eq!(foreign_base["versions"][1]["installed"], without_base_id);

    let (status, remote_alias) = call(&app, updates(canonical_id)).await;
    assert_eq!((status, remote_alias["update"].as_str()), (StatusCode::OK, Some("9200")), "{remote_alias}");
    assert_eq!(remote_alias["versions"][0]["family"], Value::Null);
    assert_eq!(remote_alias["versions"][0]["mark"], "newer");
}
