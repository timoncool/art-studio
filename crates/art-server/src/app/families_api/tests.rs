use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tower::ServiceExt;

use crate::app::downloads::{DownloadJob, DownloadStatus};
use crate::engines::selection::set_selection;
use crate::setup::{self, testserver, DlError};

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
    assert_eq!(family("ideogram4")["compat"]["state"], "works");
    assert_eq!(family("krea2-raw")["variants"].as_array().unwrap().len(), 4);
    let klein = family("flux3-klein");
    assert_eq!((klein["files_on_disk"].as_u64(), klein["files_total"].as_u64(), klein["complete"].as_bool()), (Some(0), Some(4), Some(false)));
    assert_eq!(klein["blocking"].as_array().unwrap().len(), 3, "the model, its encoder and a decoder: {}", klein["blocking"]);
    assert!(klein["pick"]["text"].as_str().is_some_and(|words| !words.is_empty() && !words.starts_with("families-")));
    assert_eq!(catalogue["sets"].as_array().unwrap().len(), 13);
    // whatever the card of this computer, the set recommended is one whose models run in this build
    let rec = catalogue["recommended_set"].as_str().expect("a set is recommended");
    let set = |id: &str| catalogue["sets"].as_array().unwrap().iter().find(|set| set["id"] == id).unwrap_or_else(|| panic!("no {id}")).clone();
    assert_eq!((set(rec)["recommended"].as_bool(), set(rec)["compat"]["state"].as_str()), (Some(true), Some("works")));
    assert_eq!(set("flux3-klein")["compat"]["state"].as_str(), Some("works"));
    let main = set("qwen-image-21");
    assert_eq!(main["compat"]["state"].as_str(), Some("works"), "{main}");
    assert_eq!(main["wont_run"], json!([]));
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
    assert!(wont_run.is_empty(), "{nothing}");
    let (status, nothing) = call(&app, install(json!({ "family": "flux3-klein", "only": ["image-tae-flux2"] }))).await;
    assert_eq!((status, nothing["installed"].as_bool(), &nothing["wont_run"]), (StatusCode::OK, Some(true), &json!([])), "{nothing}");
    assert!(downloads.active().is_none(), "nothing started");
    // Exercise the actual selection without starting a remote download in the test suite.
    let mut doc = crate::families::doc().clone();
    let raw = super::Target::Family("krea2-raw");
    let files = super::wanted(&doc, raw, Some("Q8_0"), root.path(), 24 << 30, &|_| None).ok().unwrap();
    assert!(files.iter().any(|f| f.id == "image-krea2-raw-q8_0"));
    assert!(files.iter().any(|f| f.id == "image-vae-wan21"));
    assert!(files.iter().any(|f| f.id.starts_with("image-encoder-qwen3-vl-4b")));
    doc.families.iter_mut().find(|f| f.id == "krea2-raw").unwrap().variants.clear();
    assert!(matches!(super::wanted(&doc, raw, None, root.path(), 24 << 30, &|_| None),
        Err(super::Failure::Refused(StatusCode::CONFLICT, "nothing_listed", _))));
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


const PIN: &str = "image-flux3-klein";
const OLD_PIN: &[u8] = b"revision1";
const NEW_PIN: &[u8] = b"verified revision2";

fn sha(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

struct PinFixture {
    root: tempfile::TempDir,
    doc: crate::families::Doc,
    downloads: crate::app::Downloads,
    context: super::ReplacementContext,
    place: PathBuf,
    marker: PathBuf,
    discarded: Arc<AtomicUsize>,
}

impl PinFixture {
    fn new(served: &[u8]) -> Self {
        let root = tempfile::tempdir().unwrap();
        let catalogue = Arc::new(crate::families::Store::shipped());
        let mut doc = catalogue.current().doc.clone();
        doc.revision += 1;
        let pin = doc.files.iter_mut().find(|file| file.id == PIN).unwrap();
        let source = testserver::serve(served.to_vec(), true);
        pin.bytes = NEW_PIN.len() as u64;
        pin.sha256 = sha(NEW_PIN);
        pin.replaces = vec![crate::families::Earlier { bytes: OLD_PIN.len() as u64, sha256: sha(OLD_PIN) }];
        let place = root.path().join(&pin.dest);
        let marker = root.path().join(format!("{}.json", pin.dest));
        std::fs::create_dir_all(place.parent().unwrap()).unwrap();
        std::fs::write(&place, OLD_PIN).unwrap();
        setup::write_install_record(root.path(), &pin.dest, "fixture", &sha(OLD_PIN), std::slice::from_ref(&place), true).unwrap();
        let text = serde_json::to_string(&doc).unwrap();
        let signature = crate::families::test_signature(text.as_bytes());
        assert_eq!(catalogue.take(&text, signature.as_bytes()), Ok(crate::families::Taken::Newer));
        let discarded = Arc::new(AtomicUsize::new(0));
        let count = discarded.clone();
        let models_root = root.path().join("models");
        let repo = root.path().to_path_buf();
        let context = super::ReplacementContext {
            catalogue,
            admit: Arc::new(move |catalogue, replacement, publish| {
                super::publish_current_replacement(catalogue, replacement, |doc, family| {
                    super::selected_for_replacement(doc, family, replacement, &repo, &models_root)
                }, publish)
            }),
            discard: Arc::new(move |paths| {
                let [path] = paths else { panic!("one predecessor") };
                assert_eq!(std::fs::read(path).unwrap(), OLD_PIN);
                count.fetch_add(1, Ordering::SeqCst);
                std::fs::remove_file(path).map_err(|error| error.to_string())
            }),
            download_url: Some(source.url),
            after_stage: Arc::new(|_, _| ()),
            before_record: Arc::new(|| Ok(())),
        };
        let downloads = crate::app::Downloads::open(root.path());
        Self { root, doc, downloads, context, place, marker, discarded }
    }

    fn install(&self, update: bool) -> Result<Value, (&'static str, String)> {
        let runs = super::EngineRuns { families: Vec::new(), upscales: false };
        let body = json!({ "family": "flux3-klein", "quant": "Q4_K_M", "only": [PIN], "update": update });
        super::install_now(&self.doc, self.root.path(), &self.root.path().join("models"), &self.downloads, &runs, 24 << 30, &body, self.context.clone())
            .map_err(|failure| match failure {
                super::Failure::Refused(_, code, detail) => (code, detail),
                super::Failure::Download(error) => (error.code, error.detail),
            })
    }

    fn unchanged(&self, marker: &[u8]) {
        assert_eq!(setup::sha256_file(&self.place, &|| false).unwrap(), Some(sha(OLD_PIN)));
        assert_eq!(std::fs::read(&self.marker).unwrap(), marker);
        assert_eq!(self.discarded.load(Ordering::SeqCst), 0);
    }
}

fn replacement_ended(downloads: &crate::app::Downloads) -> DownloadJob {
    for _ in 0..500 {
        let job = downloads.active().unwrap();
        if job.status != DownloadStatus::Downloading && downloads.downloading_among(&[PIN]).is_none() {
            return job;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("replacement did not finish: {:?}", downloads.active());
}

fn add_second_set(doc: &mut crate::families::Doc) {
    let other_set = doc.sets.iter_mut().find(|set| set.id == "qwen-image-21").unwrap();
    other_set.families.push("flux3-klein".to_string());
}

fn refresh_catalogue(catalogue: &crate::families::Store, change: impl FnOnce(&mut crate::families::Doc)) {
    use crate::families::{test_signature, Taken, DEFAULT_URL};

    let mut next = catalogue.current().doc.clone();
    next.revision += 1;
    change(&mut next);
    let text = serde_json::to_string(&next).unwrap();
    let signature = test_signature(text.as_bytes());
    let fetch = |url: &str| match url {
        DEFAULT_URL => Ok(text.clone()),
        url if url.strip_suffix(".sig") == Some(DEFAULT_URL) => Ok(signature.clone()),
        _ => Err(format!("unexpected catalogue URL: {url}")),
    };
    assert_eq!(catalogue.refresh(&[DEFAULT_URL.to_string()], false, &fetch), Ok(Taken::Newer));
    assert_eq!(catalogue.current().doc.revision, next.revision);
}

#[test]
fn official_pin_replacement_needs_consent_ownership_and_an_independent_pin() {
    let mut fixture = PinFixture::new(NEW_PIN);
    let dest = fixture.doc.file(PIN).unwrap().dest.clone();
    let old_marker = std::fs::read(&fixture.marker).unwrap();
    assert_eq!(fixture.install(false).unwrap()["outdated"]["files"], json!([dest]));
    fixture.unchanged(&old_marker);
    let independent = fixture.doc.clone();
    let other = fixture.doc.families.iter_mut().find(|family| family.id == "flux3-klein-base").unwrap();
    other.slots[0].files.push(PIN.to_string());
    assert_eq!(fixture.install(true).unwrap_err().0, "replacement_shared");
    fixture.doc = independent.clone();
    add_second_set(&mut fixture.doc);
    assert_eq!(fixture.install(true).unwrap_err().0, "replacement_shared");
    assert!(fixture.downloads.active().is_none());
    fixture.unchanged(&old_marker);
    fixture.doc = independent;
    let root = fixture.root.path();
    setup::read_and_keep_sha256(root, &dest, "observed, not installed").unwrap();
    assert_eq!(fixture.install(true).unwrap_err().0, "replacement_changed");
    std::fs::write(&fixture.place, b"my own 9!").unwrap();
    assert_eq!(fixture.install(true).unwrap_err().0, "unrecognised_file");
    assert_eq!(std::fs::read(&fixture.place).unwrap(), b"my own 9!");
    assert!(fixture.downloads.active().is_none());
    assert_eq!(fixture.discarded.load(Ordering::SeqCst), 0);
}

#[test]
fn official_pin_replacement_refuses_a_second_set_added_after_staging() {
    let mut fixture = PinFixture::new(NEW_PIN);
    let marker = std::fs::read(&fixture.marker).unwrap();
    let catalogue = fixture.context.catalogue.clone();
    fixture.context.after_stage = Arc::new(move |_, _| refresh_catalogue(&catalogue, add_second_set));

    fixture.install(true).unwrap();
    let job = replacement_ended(&fixture.downloads);
    assert_eq!((job.status, job.error_code.as_deref()), (DownloadStatus::Failed, Some("replacement_shared")), "{job:?}");
    fixture.unchanged(&marker);
}

#[tokio::test]
async fn official_pin_replacement_reports_catalogue_refusals_before_a_busy_engine() {
    use crate::engines::LibraryHeld;
    use crate::families::Doc;

    #[allow(clippy::type_complexity)]
    let cases: [(fn(&mut Doc), &str); 2] = [
        (add_second_set, "replacement_shared"),
        (|doc| {
            let pin = doc.files.iter_mut().find(|file| file.id == PIN).unwrap();
            pin.sha256 = sha(b"third revision");
        }, "replacement_changed"),
    ];
    for (change, expected) in cases {
        let mut fixture = PinFixture::new(NEW_PIN);
        let state = crate::AppState::new(fixture.root.path());
        fixture.context.admit = super::replacement_context(&state).admit;
        let marker = std::fs::read(&fixture.marker).unwrap();
        let catalogue = fixture.context.catalogue.clone();
        fixture.context.after_stage = Arc::new(move |_, _| refresh_catalogue(&catalogue, change));

        // Holding the shared run lock reproduces another model's run without loading one.
        let job = state.engines.while_library_free("", || {
            assert_eq!(state.engines.while_library_free("", || ()), Err(LibraryHeld::RunGoing));
            fixture.install(true).unwrap();
            replacement_ended(&fixture.downloads)
        }).unwrap();
        assert_eq!((job.status, job.error_code.as_deref()), (DownloadStatus::Failed, Some(expected)), "{job:?}");
        fixture.unchanged(&marker);
    }
}

#[test]
fn official_pin_replacement_refuses_a_second_set_accepted_during_admission() {
    let mut fixture = PinFixture::new(NEW_PIN);
    let marker = std::fs::read(&fixture.marker).unwrap();
    let (entered, at_admit) = mpsc::sync_channel(0);
    let (refreshed, may_check) = mpsc::sync_channel(0);
    let may_check = Mutex::new(may_check);
    let admit = fixture.context.admit.clone();
    fixture.context.admit = Arc::new(move |catalogue, replacement, publish| {
        entered.send(()).unwrap();
        may_check.lock().unwrap().recv_timeout(Duration::from_secs(5)).unwrap();
        admit(catalogue, replacement, publish)
    });

    fixture.install(true).unwrap();
    at_admit.recv_timeout(Duration::from_secs(5)).unwrap();
    refresh_catalogue(&fixture.context.catalogue, add_second_set);
    refreshed.send(()).unwrap();
    let job = replacement_ended(&fixture.downloads);
    assert_eq!((job.status, job.error_code.as_deref()), (DownloadStatus::Failed, Some("replacement_shared")), "{job:?}");
    fixture.unchanged(&marker);
}

#[test]
fn official_pin_replacement_blocks_catalogue_acceptance_until_publication() {
    let mut fixture = PinFixture::new(NEW_PIN);
    let marker = std::fs::read(&fixture.marker).unwrap();
    let foreign = fixture.place.with_file_name("foreign.gguf");
    std::fs::write(&foreign, b"foreign").unwrap();
    let (checked, before_publish) = mpsc::sync_channel(0);
    let (release, may_publish) = mpsc::sync_channel(0);
    let may_publish = Mutex::new(may_publish);
    let admit = fixture.context.admit.clone();
    fixture.context.admit = Arc::new(move |catalogue, replacement, publish| {
        admit(catalogue, replacement, &mut || {
            checked.send(()).unwrap();
            may_publish.lock().unwrap().recv_timeout(Duration::from_secs(5)).unwrap();
            publish()
        })
    });

    fixture.install(true).unwrap();
    before_publish.recv_timeout(Duration::from_secs(5)).unwrap();
    fixture.context.catalogue.assert_refresh_blocked();
    fixture.unchanged(&marker);
    release.send(()).unwrap();

    let job = replacement_ended(&fixture.downloads);
    assert_eq!(job.status, DownloadStatus::Completed, "{job:?}");
    refresh_catalogue(&fixture.context.catalogue, add_second_set);
    let record: Value = serde_json::from_slice(&std::fs::read(&fixture.marker).unwrap()).unwrap();
    assert_eq!(record["sha256"], sha(NEW_PIN));
    assert_eq!(record["owned"], true);
    assert_eq!(fixture.discarded.load(Ordering::SeqCst), 1);
    assert_eq!(std::fs::read(&fixture.place).unwrap(), NEW_PIN);
    assert_eq!(std::fs::read(&foreign).unwrap(), b"foreign");
}

#[test]
fn official_pin_replacement_rejects_invalid_digest_and_rolls_back_a_failed_publication() {
    let corrupt = vec![b'x'; NEW_PIN.len()];
    let mut rollback = PinFixture::new(NEW_PIN);
    rollback.context.before_record = Arc::new(|| Err(DlError::new("io", "injected install record failure")));
    for (fixture, expected) in [(PinFixture::new(&corrupt), "hash_mismatch"), (rollback, "io")] {
        let marker = std::fs::read(&fixture.marker).unwrap();
        fixture.install(true).unwrap();
        let job = replacement_ended(&fixture.downloads);
        assert_eq!((job.status, job.error_code.as_deref()), (DownloadStatus::Failed, Some(expected)), "{job:?}");
        fixture.unchanged(&marker);
    }
}

#[test]
fn official_pin_replacement_cancel_and_reopened_resume_check_live_selection() {
    let mut fixture = PinFixture::new(NEW_PIN);
    let marker = std::fs::read(&fixture.marker).unwrap();
    let (staged, at_stage) = std::sync::mpsc::sync_channel(0);
    let (release, released) = std::sync::mpsc::sync_channel(0);
    let released = std::sync::Mutex::new(released);
    fixture.context.after_stage = Arc::new(move |_, _| {
        staged.send(()).unwrap();
        released.lock().unwrap().recv_timeout(Duration::from_secs(5)).unwrap();
    });
    fixture.install(true).unwrap();
    at_stage.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(fixture.downloads.pause(None));
    release.send(()).unwrap();
    let paused = replacement_ended(&fixture.downloads);
    assert_eq!(paused.status, DownloadStatus::Paused);
    fixture.unchanged(&marker);

    let reopened = crate::app::Downloads::open(fixture.root.path());
    assert_eq!(reopened.start(paused.ids.clone()).unwrap_err().code, "replacement_changed");
    fixture.context.after_stage = Arc::new(|root, _| {
        set_selection(&root.join("models"), "quant.flux3-klein", "Q4_K_M").unwrap();
    });
    reopened.set_replacement_context(fixture.context.clone());
    reopened.start(paused.ids).unwrap();
    let refused = replacement_ended(&reopened);
    assert_eq!((refused.status, refused.error_code.as_deref()), (DownloadStatus::Failed, Some("replacement_in_use")), "{refused:?}");
    fixture.unchanged(&marker);
}

#[test]
fn official_pin_replacement_promotes_and_discards_once_and_leaves_foreign_files_alone() {
    let mut fixture = PinFixture::new(NEW_PIN);
    let foreign = fixture.place.with_file_name("foreign.gguf");
    std::fs::write(&foreign, b"foreign").unwrap();
    let published = Arc::new(AtomicUsize::new(0));
    let count = published.clone();
    fixture.context.before_record = Arc::new(move || {
        count.fetch_add(1, Ordering::SeqCst);
        Ok(())
    });
    fixture.install(true).unwrap();
    let job = replacement_ended(&fixture.downloads);
    assert_eq!(job.status, DownloadStatus::Completed, "{job:?}");
    let marker = std::fs::read(&fixture.marker).unwrap();
    let record: Value = serde_json::from_slice(&marker).unwrap();
    assert_eq!(record["sha256"], sha(NEW_PIN));
    assert_eq!(record["owned"], true);
    let pin = fixture.doc.file(PIN).unwrap();
    assert_eq!(setup::kept_sha256(fixture.root.path(), &pin.dest), Some(sha(NEW_PIN)));
    assert_eq!(fixture.install(true).unwrap()["installed"], true);
    assert_eq!(fixture.downloads.active().unwrap().id, job.id);
    assert_eq!(published.load(Ordering::SeqCst), 1);
    assert_eq!(fixture.discarded.load(Ordering::SeqCst), 1);
    assert_eq!(std::fs::read(&fixture.marker).unwrap(), marker);
    assert_eq!(std::fs::read(&fixture.place).unwrap(), NEW_PIN);
    assert_eq!(std::fs::read(&foreign).unwrap(), b"foreign");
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

#[test]
fn only_explicit_same_family_installs_include_loras_and_reference_projectors() {
    use super::{wanted_install_files, Target};
    use crate::families::{self, PartRole};
    let root = tempfile::tempdir().unwrap();
    let doc = families::doc();
    let files = |id: &str, ids: Option<&[String]>| wanted_install_files(doc, Target::Family(id), None, root.path(), 24 << 30, &|_| None, ids);
    for family in doc.families.iter().filter(|family| !family.variants.is_empty()) {
        let base = files(&family.id, None).ok().unwrap();
        assert!(!base.iter().any(|file| file.role == PartRole::Lora), "{}", family.id);
        assert_eq!(base.iter().any(|file| file.role == PartRole::Projector), family.id == "fibo2-edit-turbo", "{}", family.id);
    }
    for (id, pin, bytes) in [
        ("krea2-turbo", "image-lora-krea2-identity-edit", 914_159_744),
        ("krea2-turbo", families::KREA_STYLE, 457_111_760),
        ("krea2-turbo", families::KREA_PROJECTOR, 836_180_576),
        ("flux3-klein", families::KREA_PROJECTOR, 836_180_576),
        ("fibo2-dev", families::KREA_PROJECTOR, 836_180_576),
        ("p-h3-image", families::KREA_PROJECTOR, 836_180_576),
        ("qwen-image-21", "image-projector-qwen3-vl-8b", 1_159_029_824),
        ("qwen-image-21-turbo", "image-projector-qwen3-vl-8b", 1_159_029_824),
        ("qwen-image-21-uncensored", "image-projector-qwen3-vl-8b-ablit", 1_159_030_272),
    ] {
        let only = [pin.to_string()];
        let explicit = files(id, Some(&only)).ok().unwrap();
        let plan = families::plan(&explicit, Some(&only), false);
        assert_eq!(plan.ids, only, "{id}");
        assert_eq!(plan.bytes, bytes, "{id}");
    }
    assert!(files("flux3-klein", Some(&["image-lora-krea2-identity-edit".into()])).is_err());
}

#[test]
fn optional_lora_is_downloaded_only_on_explicit_request_for_its_family() {
    use super::{wanted_install_files, Target};
    use crate::families;
    let root = tempfile::tempdir().unwrap();
    let mut doc = families::doc().clone();
    let mut extra = doc.files[0].clone();
    extra.id = "optional-lora".into();
    extra.dest = "models/lora/optional.safetensors".into();
    extra.role = families::PartRole::Lora;
    doc.files.push(extra);
    let row = doc.families.iter_mut().find(|row| !row.variants.is_empty()).unwrap();
    row.extras = serde_json::from_value(json!([{"file":"optional-lora","default":false}])).unwrap();
    let id = row.id.clone();
    let only = ["optional-lora".to_string()];
    let files = |ids: Option<&[String]>| wanted_install_files(&doc, Target::Family(&id), None, root.path(), 24 << 30, &|_| None, ids);
    let ordinary = files(None).ok().unwrap();
    assert!(!ordinary.iter().any(|file| file.id == only[0]));
    let explicit = files(Some(&only)).ok().unwrap();
    assert_eq!(families::plan(&explicit, Some(&only), false).ids, only);
    assert!(files(Some(&["foreign".into()])).is_err());
}
