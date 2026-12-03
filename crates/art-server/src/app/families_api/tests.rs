use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use serde_json::{json, Value};
use tower::ServiceExt;

use crate::engines::selection::set_selection;
use crate::setup::testserver;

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
async fn the_catalogue_is_answered_with_what_is_on_disk_and_an_install_is_refused_honestly() {
    let root = tempfile::tempdir().unwrap();
    let state = crate::AppState::new(root.path());
    let (models_root, downloads) = (state.models_root.clone(), state.downloads.clone());
    let app = crate::build_router(state);

    let (status, catalogue) = call(&app, local("GET", "/families", None)).await;
    assert_eq!(status, StatusCode::OK, "{catalogue}");
    assert_eq!((catalogue["schema_version"].as_u64(), catalogue["offline"].as_bool(), catalogue["url"].as_str()), (Some(1), Some(false), Some(crate::families::DEFAULT_URL)));
    let family = |id: &str| catalogue["families"].as_array().unwrap().iter().find(|family| family["id"] == id).unwrap_or_else(|| panic!("no {id}")).clone();
    // what works is what the engines of this build offer, not what the document lists
    assert_eq!(family("flux3-klein")["compat"]["state"], "works");
    assert_eq!((family("ideogram4")["compat"]["state"].as_str(), family("ideogram4")["compat"]["reason"].as_str()), (Some("installs_wont_run"), Some("family_not_enabled")));
    assert_eq!(family("krea2-raw")["compat"]["reason"], "no_set");
    let klein = family("flux3-klein");
    assert_eq!((klein["files_on_disk"].as_u64(), klein["files_total"].as_u64(), klein["complete"].as_bool()), (Some(0), Some(5), Some(false)));
    assert_eq!(klein["blocking"].as_array().unwrap().len(), 3, "the model, its encoder and a decoder: {}", klein["blocking"]);
    assert!(klein["pick"]["text"].as_str().is_some_and(|words| !words.is_empty() && !words.starts_with("families-")));
    assert_eq!(catalogue["sets"].as_array().unwrap().len(), 6);
    // whatever the card of this computer, the set recommended is one whose models run in this build
    assert_eq!(catalogue["recommended_set"], "flux3-klein");
    let set = |id: &str| catalogue["sets"].as_array().unwrap().iter().find(|set| set["id"] == id).unwrap_or_else(|| panic!("no {id}")).clone();
    assert_eq!((set("flux3-klein")["recommended"].as_bool(), set("flux3-klein")["compat"]["state"].as_str()), (Some(true), Some("works")));
    let main = set("qwen-image-21");
    assert_eq!((main["recommended"].as_bool(), main["compat"]["state"].as_str(), main["compat"]["reason"].as_str()), (Some(false), Some("installs_wont_run"), Some("family_not_enabled")), "{main}");
    assert_eq!(main["wont_run"], json!(["qwen-image-21-turbo", "qwen-image-21"]));
    // "at least N GB" and the marks of the quantizations say the same about this card
    let (least, card) = (klein["memory_min_bytes"].as_u64().unwrap(), catalogue["vram_bytes"].as_u64().unwrap());
    let fits = klein["variants"].as_array().unwrap().iter().any(|variant| matches!(variant["fit"].as_str(), Some("fits" | "fits_with_swap" | "fits_with_offload")));
    assert_eq!(fits, card >= least, "least {least}, card {card}: {}", klein["variants"]);
    assert!(catalogue["formats"].as_array().unwrap().iter().all(|format| format["text"].as_str().is_some_and(|words| !words.starts_with("families-"))));

    let install = |body: Value| local("POST", "/families/install", Some(body));
    let (status, refused) = call(&app, install(json!({ "family": "no-such" }))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("unknown_family")), "{refused}");
    let (status, refused) = call(&app, install(json!({ "set": "no-such" }))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("unknown_family")), "{refused}");
    let (status, refused) = call(&app, install(json!({}))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("unknown_family")), "{refused}");
    let (status, refused) = call(&app, install(json!({ "family": "flux3-klein", "quant": "Q2_K" }))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("unknown_quant")), "{refused}");
    let (status, refused) = call(&app, install(json!({ "family": "flux3-klein", "only": ["image-no-such-file"] }))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("unknown_file")), "{refused}");
    assert_eq!(refused["code"], "unknown_file", "an error names its code both ways: {refused}");
    // `only` that is not a list of ids is refused: it is never read as "the whole model"
    for wrong in [json!({ "family": "flux3-klein", "only": "image-tae-flux2" }), json!({ "family": "flux3-klein", "only": ["image-tae-flux2", 7] }), json!({ "family": "flux3-klein", "update": "yes" })] {
        let (status, refused) = call(&app, install(wrong.clone())).await;
        assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_request")), "{wrong}: {refused}");
    }
    // an empty `only` asks for nothing: it is refused, never answered "installed"
    for nothing in [json!({ "family": "flux3-klein", "only": [] }), json!({ "set": "qwen-image-21", "only": [] })] {
        let (status, refused) = call(&app, install(nothing.clone())).await;
        assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_request")), "{nothing}: {refused}");
        assert!(refused.get("installed").is_none(), "{refused}");
    }
    // an install of models that will not run says so. Each call names one part that is already in the data
    // folder, so no download can start: the part is first seen as installed
    let there = |id: &str| {
        let file = crate::families::doc().file(id).unwrap_or_else(|| panic!("no {id}"));
        let path = root.path().join(&file.dest);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::File::create(&path).unwrap().set_len(file.bytes).unwrap();
    };
    there("image-tae-qwen-image-21");
    there("image-tae-flux2");
    let (_, catalogue) = call(&app, local("GET", "/families", None)).await;
    let presence = |family: &str, id: &str| {
        let family = catalogue["families"].as_array().unwrap().iter().find(|one| one["id"] == family).unwrap().clone();
        family["files"].as_array().unwrap().iter().find(|file| file["id"] == id).unwrap_or_else(|| panic!("{id} is not among the files of {family}"))["presence"].clone()
    };
    assert_eq!(presence("qwen-image-21-turbo", "image-tae-qwen-image-21"), "installed");
    assert_eq!(presence("qwen-image-21", "image-tae-qwen-image-21"), "installed");
    assert_eq!(presence("flux3-klein", "image-tae-flux2"), "installed");
    let (status, nothing) = call(&app, install(json!({ "set": "qwen-image-21", "only": ["image-tae-qwen-image-21"] }))).await;
    assert_eq!((status, nothing["installed"].as_bool()), (StatusCode::OK, Some(true)), "{nothing}");
    assert!(nothing.get("download").is_none(), "{nothing}");
    let wont_run: Vec<(&str, &str)> = nothing["wont_run"].as_array().unwrap().iter().map(|model| (model["family"].as_str().unwrap(), model["reason"].as_str().unwrap())).collect();
    assert_eq!(wont_run, [("qwen-image-21-turbo", "family_not_enabled"), ("qwen-image-21", "family_not_enabled")]);
    assert!(nothing["wont_run"][0]["text"].as_str().is_some_and(|words| words.contains("Qwen-Image 2.1")));
    let (status, nothing) = call(&app, install(json!({ "family": "flux3-klein", "only": ["image-tae-flux2"] }))).await;
    assert_eq!((status, nothing["installed"].as_bool(), &nothing["wont_run"]), (StatusCode::OK, Some(true), &json!([])), "{nothing}");
    assert!(downloads.active().is_none(), "nothing started");
    let (status, refused) = call(&app, install(json!({ "family": "krea2-raw" }))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::CONFLICT, Some("nothing_listed")), "{refused}");
    let (status, refused) = call(&app, install(json!({ "set": "qwen-image-21", "quant": "Q8_0" }))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("unknown_quant")), "a set has no quantization of its own: {refused}");

    // without the network nothing is downloaded and nothing is asked
    set_selection(&models_root, "offline", "on").unwrap();
    let served = testserver::serve_signed(b"{}".to_vec());
    set_selection(&models_root, "families_url", &served.url).unwrap();
    let (status, refused) = call(&app, install(json!({ "family": "flux3-klein" }))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::CONFLICT, Some("offline")), "{refused}");
    let (status, refused) = call(&app, local("POST", "/families/refresh", None)).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::CONFLICT, Some("offline")), "{refused}");
    let (status, refused) = call(&app, local("POST", "/setup/download", Some(json!({ "ids": ["image-tae-flux2"] })))).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::CONFLICT, Some("offline")), "a file of the catalogue by its id: {refused}");
    assert!(served.heads().is_empty(), "the server saw {:?}", served.heads());
    assert!(downloads.active().is_none(), "nothing started");

    // with it, a document that does not pass the checks is refused with its code and the catalogue stays
    set_selection(&models_root, "offline", "off").unwrap();
    let (status, refused) = call(&app, local("POST", "/families/refresh", None)).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("schema_version")), "{refused}");
    assert_eq!(served.heads().len(), 2, "the document and its signature");
    let unsigned = testserver::serve(serde_json::to_vec(crate::families::doc()).unwrap(), false);
    set_selection(&models_root, "families_url", &unsigned.url).unwrap();
    let (status, refused) = call(&app, local("POST", "/families/refresh", None)).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("unsigned")), "a document without the program's signature: {refused}");
    let same = testserver::serve_signed(serde_json::to_vec(crate::families::doc()).unwrap());
    set_selection(&models_root, "families_url", &same.url).unwrap();
    let (status, taken) = call(&app, local("POST", "/families/refresh", None)).await;
    assert_eq!((status, taken["taken"].as_str(), taken["revision"].as_u64()), (StatusCode::OK, Some("same"), Some(crate::families::doc().revision)), "{taken}");
    let (_, catalogue) = call(&app, local("GET", "/families", None)).await;
    assert_eq!(catalogue["url"].as_str(), Some(same.url.as_str()));
}


async fn call_text(app: &axum::Router, request: Request<Body>) -> (StatusCode, String) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

#[tokio::test]
async fn an_address_of_the_catalogue_with_a_key_is_refused_and_one_kept_is_never_answered() {
    let root = tempfile::tempdir().unwrap();
    let state = crate::AppState::new(root.path());
    let models_root = state.models_root.clone();
    let app = crate::build_router(state);
    let clean = |text: &str| !["alice", "s3cretpass", "t0kenvalue"].iter().any(|secret| text.contains(secret));
    let keyed = |url: &str| format!("{}?token=t0kenvalue", url.replacen("http://", "http://alice:s3cretpass@", 1));

    // the setting does not take it, and the refusal does not repeat it
    for address in ["https://alice:s3cretpass@host.example/families.json", "https://host.example/families.json?token=t0kenvalue"] {
        let (status, refused) = call_text(&app, local("POST", "/engine/select", Some(json!({ "key": "families_url", "value": address })))).await;
        assert!(status == StatusCode::BAD_REQUEST && clean(&refused) && refused.contains("families_url"), "{status} {refused}");
    }
    let (status, settings) = call_text(&app, local("GET", "/engine/settings", None)).await;
    assert!(status == StatusCode::OK && !settings.contains("host.example"), "nothing was kept: {settings}");

    // an address kept before the rule or written by hand: asked as it is, answered bare
    let served = testserver::serve(b"{}".to_vec(), false);
    set_selection(&models_root, "families_url", &keyed(&served.url)).unwrap();
    let (status, refused) = call_text(&app, local("POST", "/families/refresh", None)).await;
    assert!(status == StatusCode::UNPROCESSABLE_ENTITY && clean(&refused), "{status} {refused}");
    assert!(served.heads().iter().any(|head| head.contains("token=t0kenvalue")), "the request went to the address as it was kept: {:?}", served.heads());
    let expiring = testserver::serve_expiring(b"{}".to_vec(), 0);
    set_selection(&models_root, "families_url", &keyed(&expiring.url.replace("/file.safetensors", "/signed/families.json"))).unwrap();
    let (status, refused) = call_text(&app, local("POST", "/families/refresh", None)).await;
    assert!(status == StatusCode::BAD_GATEWAY && clean(&refused) && refused.contains("/signed/families.json"), "{status} {refused}");
    let (status, catalogue) = call_text(&app, local("GET", "/families", None)).await;
    assert!(status == StatusCode::OK && clean(&catalogue), "the address and the last refusal of GET /families");
    let catalogue: Value = serde_json::from_str(&catalogue).unwrap();
    assert!(catalogue["url"].as_str().is_some_and(|url| url.ends_with("/signed/families.json")), "{}", catalogue["url"]);
    let (_, settings) = call_text(&app, local("GET", "/engine/settings", None)).await;
    assert!(clean(&settings) && settings.contains("/signed/families.json"), "{settings}");
    set_selection(&models_root, "offline", "on").unwrap();
    let (status, refused) = call_text(&app, local("POST", "/families/refresh", None)).await;
    assert!(status == StatusCode::CONFLICT && clean(&refused), "{status} {refused}");
}

#[tokio::test]
async fn a_download_by_ids_leaves_a_file_at_a_catalogue_place_as_it_is() {
    let root = tempfile::tempdir().unwrap();
    let state = crate::AppState::new(root.path());
    let downloads = state.downloads.clone();
    let app = crate::build_router(state);
    let place = root.path().join(&crate::families::doc().file("image-tae-flux2").expect("the preview decoder of FLUX.3").dest);
    std::fs::create_dir_all(place.parent().unwrap()).unwrap();
    std::fs::write(&place, b"the person's own file").unwrap();

    let download = |body: Value| local("POST", "/setup/download", Some(body));
    for body in [json!({ "ids": ["image-tae-flux2"] }), json!({ "ids": ["image-tae-flux2"], "update": true })] {
        let (status, refused) = call(&app, download(body)).await;
        assert_eq!((status, refused["code"].as_str()), (StatusCode::CONFLICT, Some("unrecognised_file")), "{refused}");
        assert_eq!(refused["details"]["unrecognised"].as_array().map(Vec::len), Some(1), "{refused}");
        assert!(refused["detail"].as_str().is_some_and(|words| words.contains("image") && !words.starts_with("families-")), "{refused}");
    }
    let (status, refused) = call(&app, download(json!({ "ids": ["image-tae-flux2"], "update": "yes" }))).await;
    assert_eq!((status, refused["code"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_request")), "{refused}");
    assert_eq!(std::fs::read(&place).unwrap(), b"the person's own file", "the file is the one that was there");
    assert!(downloads.active().is_none(), "nothing started");
    assert!(!place.with_extension("part").exists() && std::fs::read_dir(place.parent().unwrap()).unwrap().count() == 1, "nothing was written beside it");
}


#[test]
fn an_install_with_update_reads_a_file_before_it_replaces_it() {
    use std::sync::Mutex;
    let root = tempfile::tempdir().unwrap();
    let models_root = root.path().join("models");
    let downloads = crate::app::Downloads::open(root.path());
    let mut doc = crate::families::doc().clone();
    let tae = doc.files.iter_mut().find(|file| file.id == "image-tae-flux2").unwrap();
    let (dest, place) = (tae.dest.clone(), root.path().join(&tae.dest));
    std::fs::create_dir_all(place.parent().unwrap()).unwrap();
    std::fs::write(&place, b"revision1").unwrap();
    let earlier = crate::setup::sha256_file(&place, &|| false).unwrap().unwrap();
    tae.replaces.push(crate::families::Earlier { bytes: 9, sha256: earlier });
    let binned: Mutex<Vec<std::path::PathBuf>> = Mutex::default();
    let full_bin = |paths: &[std::path::PathBuf]| {
        binned.lock().unwrap().extend_from_slice(paths);
        Err("the bin is full".to_string())
    };
    let runs = super::EngineRuns { families: Vec::new() };
    let ask = |update: bool| {
        let body = json!({ "family": "flux3-klein", "only": ["image-tae-flux2"], "update": update });
        super::install_now(&doc, root.path(), &models_root, &downloads, &runs, 24 << 30, &body, &full_bin).map_err(|failure| match failure {
            super::Failure::Refused(_, code, detail) => (code, detail, None),
            super::Failure::Download(error) => (error.code, error.detail, error.details),
        })
    };

    // the person's own file of the earlier revision's length, never read: a look tells it by its length
    std::fs::write(&place, b"my own 9!").unwrap();
    let looked = ask(false).unwrap();
    assert_eq!((looked["installed"].as_bool(), &looked["outdated"]["files"]), (Some(true), &json!([dest])), "{looked}");
    assert!(!root.path().join(format!("{dest}.json")).exists(), "a look reads nothing");
    // consent to an update is not consent to replace it: the file is read first and is not that revision
    let (code, detail, details) = ask(true).unwrap_err();
    assert_eq!(code, "unrecognised_file", "{detail}");
    assert_eq!(details, Some(json!({ "outdated": [], "unrecognised": [dest] })));
    assert!(detail.contains(&dest) && !detail.starts_with("families-"), "{detail}");
    assert!(binned.lock().unwrap().is_empty(), "nothing went to the bin");
    assert_eq!(std::fs::read(&place).unwrap(), b"my own 9!");
    assert!(downloads.active().is_none(), "nothing started");
    // once read it is not called an earlier revision by a look either
    let (code, _, _) = ask(false).unwrap_err();
    assert_eq!(code, "unrecognised_file");

    // the earlier revision itself is replaced with consent, through the bin; a bin that refuses stops the download
    std::fs::write(&place, b"revision1").unwrap();
    std::fs::File::options().write(true).open(&place).unwrap().set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(90)).unwrap();
    let (code, detail, _) = ask(true).unwrap_err();
    assert_eq!(code, "bin_failed", "{detail}");
    assert_eq!(*binned.lock().unwrap(), std::slice::from_ref(&place));
    assert!(downloads.active().is_none(), "nothing started");
    assert_eq!(std::fs::read(&place).unwrap(), b"revision1");
}


/// Integrated graphics with the Vulkan build: the catalogue view and the install it starts judge the shared
/// card by one rule, so "Install" without a quantization downloads the one the view marks as picked.
#[test]
fn on_integrated_graphics_an_install_takes_the_quantization_the_catalogue_picks() {
    use crate::engines::testing::{self, FakeMachine, Heavy};
    const GIB: u64 = 1 << 30;
    let root = tempfile::tempdir().unwrap();
    let models_root = root.path().join("models");
    let mut card = FakeMachine::card(32 * GIB, 32 * GIB);
    card.shared = true;
    card.live = false;
    let machine = FakeMachine::new(vec![card], 40 * GIB);
    let rules_root = models_root.clone();
    let engines = crate::engines::Engines::on_machine(testing::heavy(std::sync::Arc::new(Heavy::new(machine.clone(), GIB))), machine, move || crate::engines::rules::load(&rules_root));
    let choice = engines.card_for_choice();
    assert_eq!((choice, engines.card_for_fit()), (32 * GIB, 32 * GIB), "the shared card counts the computer's free memory less 4 GiB");

    let doc = crate::families::doc();
    let disk = crate::families::Folder::new(root.path());
    let mut differs = 0;
    for family in doc.families.iter().filter(|family| family.variants.len() > 1) {
        let shown = crate::families::in_use(doc, family, choice, &disk, None).unwrap();
        let files = super::wanted(doc, super::Target::Family(&family.id), None, root.path(), choice, &|_| None).unwrap_or_else(|_| panic!("{}: nothing to install", family.id));
        for id in shown.chosen.variant.files.values() {
            assert!(files.iter().any(|file| &file.id == id), "{}: the install leaves out {id} of the picked {}", family.id, shown.chosen.variant.quant);
        }
        let without_card = crate::families::pick(doc, family, 0, &disk, None).unwrap();
        differs += usize::from(without_card.chosen.variant.quant != shown.chosen.variant.quant);
    }
    assert!(differs > 0, "a rule that drops the shared card picks another quantization for some model of the catalogue");
}

#[test]
fn exact_part_download_proof_keeps_the_family_quant_and_file_exact() {
    let root = tempfile::tempdir().unwrap();
    let models_root = root.path().join("models");
    let mut doc = crate::families::doc().clone();
    let id = "image-flux3-klein";
    let quant = "Q4_K_M";
    let family = "flux3-klein";
    let bytes = doc.file(id).unwrap().bytes;
    let proof = |doc: &crate::families::Doc, family: &str, quant: &str, file: &str| {
        super::exact_part_download_bytes(doc, root.path(), &models_root, 0, family, quant, file)
    };

    assert_eq!(proof(&doc, family, quant, id), Some(bytes));
    assert_eq!(proof(&doc, "flux3-klein-base", quant, id), None);
    assert_eq!(proof(&doc, family, "Q8_0", id), None);
    assert_eq!(proof(&doc, family, "auto", id), None);
    assert_eq!(proof(&doc, "unknown-family", quant, id), None);
    assert_eq!(proof(&doc, family, quant, "sd-engine"), None);
    assert_eq!(proof(&doc, family, quant, "local:models/image/encoder.safetensors"), None);
    assert_eq!(proof(&doc, family, quant, &format!("{id},{id}")), None);

    // The same catalogue ID may occur twice in the resolved set; it is still a single download.
    let flux = doc.families.iter_mut().find(|one| one.id == family).unwrap();
    flux.extras[0].file = id.to_string();
    assert_eq!(proof(&doc, family, quant, id), Some(bytes));
    let only = [id.to_string(), id.to_string()];
    let files = super::wanted_install_files(&doc, super::Target::Family(family), Some(quant), root.path(), 0, &|_| None, Some(&only))
        .unwrap_or_else(|_| panic!("the installer must continue to accept a repeated valid id"));
    let plan = crate::families::plan(&files, Some(&only), false);
    assert_eq!(plan.ids, vec![id.to_string()]);
    assert_eq!(plan.bytes, bytes);

    // A document entry by itself is insufficient if that file is not in the active download manifest.
    let mut unknown = doc.file(id).unwrap().clone();
    unknown.id = "unsupported-test-file".to_string();
    let flux = doc.families.iter_mut().find(|one| one.id == family).unwrap();
    let variant = flux.variants.iter_mut().find(|one| one.quant == quant).unwrap();
    variant.files.insert("diffusion_model".to_string(), unknown.id.clone());
    doc.files.push(unknown);
    assert_eq!(proof(&doc, family, quant, "unsupported-test-file"), None);
}

#[test]
fn exact_part_download_proof_requires_a_missing_destination_and_online_install() {
    let root = tempfile::tempdir().unwrap();
    let models_root = root.path().join("models");
    let mut doc = crate::families::doc().clone();
    let id = "image-flux3-klein";
    let entry = doc.files.iter_mut().find(|one| one.id == id).unwrap();
    let dest = root.path().join(&entry.dest);
    let original = b"current weights";
    let earlier = b"old";
    entry.bytes = original.len() as u64;
    entry.replaces.push(crate::families::Earlier { bytes: earlier.len() as u64, sha256: "1".repeat(64) });
    let proof = || super::exact_part_download_bytes(&doc, root.path(), &models_root, 0, "flux3-klein", "Q4_K_M", id);

    assert_eq!(proof(), Some(original.len() as u64));
    std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
    use crate::families::Presence;
    for (contents, presence) in [(original.as_slice(), Presence::Installed), (earlier.as_slice(), Presence::Outdated), (b"unknown file".as_slice(), Presence::Unrecognised)] {
        std::fs::write(&dest, contents).unwrap();
        assert_eq!(crate::families::presence(doc.file(id).unwrap(), &crate::families::Folder::new(root.path())), presence);
        assert_eq!(proof(), None);
        assert_eq!(std::fs::read(&dest).unwrap(), contents);
    }
    std::fs::remove_file(&dest).unwrap();
    std::fs::create_dir(&dest).unwrap();
    assert_eq!(proof(), None, "a directory at the download destination is occupied");
    std::fs::remove_dir(&dest).unwrap();

    set_selection(&models_root, "offline", "on").unwrap();
    assert_eq!(proof(), None);
    set_selection(&models_root, "offline", "off").unwrap();
    assert_eq!(proof(), Some(original.len() as u64));
    assert!(!dest.exists());
}
