use std::collections::BTreeMap;
use std::io::ErrorKind;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Barrier};
use std::thread::JoinHandle;

use art_engine_api::{CancelKind, Lora, Source};
use chrono::{TimeZone, Utc};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::TlsAcceptor;

use super::*;
use crate::test_tls::{CA, CERT, HOSTS, KEY};

const KEY_VALUE: &str = "fixture-key";
const PROMPT: &str = "fixture-prompt";
const RUNWARE: &str = "cloud:runware:fixture:1@1";
const OPENROUTER: &str = "cloud:openrouter:fixture/paint";
const FAL: &str = "cloud:fal:fixture/paint";
const FAL_JOB: &str = "ee5bd434-ef46-4e6e-933c-f0e878eaac91";
const CDN: &str = "https://cdn.art-fixture.invalid/result.png";
const BUDGET: MemoryBudget = MemoryBudget { vram_bytes: None, ram_bytes: 0 };
const DEADLINE: Duration = Duration::from_secs(8);

#[derive(Debug)]
struct Seen {
    method: String,
    path: String,
    headers: BTreeMap<String, String>,
    body: Value,
}

impl Seen {
    fn host(&self) -> &str { &self.headers["host"] }
    fn auth(&self) -> Option<&str> { self.headers.get("authorization").map(String::as_str) }
    fn paid(&self) -> bool {
        self.method == "POST"
            && (self.host() != "api.runware.ai" || !matches!(self.body[0]["taskType"].as_str(), Some("accountManagement" | "getResponse")))
    }
}

struct Reply {
    status: &'static str,
    mime: &'static str,
    body: ReplyBody,
    cancel_after_flush: Option<CancelFlag>,
}

enum ReplyBody {
    Bytes(Vec<u8>),
    Chunked(Vec<u8>),
    Oversized(usize),
    RetryAfter(&'static str),
    Disconnect,
    AbandonInFlight(CancelFlag),
}

impl Reply {
    fn json(status: &'static str, body: Value) -> Self {
        Self {
            status,
            mime: "application/json",
            body: ReplyBody::Bytes(serde_json::to_vec(&body).unwrap()),
            cancel_after_flush: None,
        }
    }
}

#[derive(Debug)]
struct Loopback {
    address: SocketAddr,
    resolutions: Arc<AtomicUsize>,
}

impl Resolve for Loopback {
    fn resolve(&self, name: Name) -> Resolving {
        self.resolutions.fetch_add(1, Ordering::SeqCst);
        let accepted = HOSTS.contains(&name.as_str());
        let address = self.address;
        Box::pin(async move {
            if !accepted {
                return Err(std::io::Error::other("fixture DNS: host not allowed").into());
            }
            Ok(Box::new(std::iter::once(address)) as Addrs)
        })
    }
}

struct Fixture {
    http: Http,
    requests: Arc<Mutex<Vec<Seen>>>,
    resolutions: Arc<AtomicUsize>,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    worker: Option<JoinHandle<()>>,
}

impl Fixture {
    fn new(answer: impl Fn(&Seen) -> Reply + Send + 'static) -> Self {
        let cert = CertificateDer::from_pem_slice(CERT).unwrap();
        let key = PrivateKeyDer::from_pem_slice(KEY).unwrap();
        let tls = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions().unwrap().with_no_client_auth()
            .with_single_cert(vec![cert], key).unwrap();
        let acceptor = TlsAcceptor::from(Arc::new(tls));
        let (ready, address) = mpsc::sync_channel(1);
        let (stop, mut stopped) = tokio::sync::oneshot::channel();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let capture = Arc::clone(&requests);
        let worker = std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
                let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                ready.send(listener.local_addr().unwrap()).unwrap();
                loop {
                    let (socket, _) = tokio::select! {
                        _ = &mut stopped => break,
                        socket = listener.accept() => socket.unwrap(),
                    };
                    tokio::time::timeout(DEADLINE, respond(socket, &acceptor, &capture, &answer)).await.unwrap();
                }
            });
        });
        let resolutions = Arc::new(AtomicUsize::new(0));
        let resolver = Loopback { address: address.recv_timeout(DEADLINE).unwrap(), resolutions: resolutions.clone() };
        let client = reqwest::Client::builder().no_proxy().https_only(true).http1_only()
            .redirect(reqwest::redirect::Policy::none()).retry(reqwest::retry::never())
            .tls_certs_only([reqwest::Certificate::from_pem(CA).unwrap()])
            .dns_resolver(Arc::new(resolver)).timeout(DEADLINE).build().unwrap();
        Self { http: Http { client }, requests, resolutions, stop: Some(stop), worker: Some(worker) }
    }

    fn paid(&self) -> usize {
        self.requests.lock().unwrap().iter().filter(|request| request.paid()).count()
    }

    async fn refresh(
        &self, catalog: &CloudCatalog, provider: Provider, key: Option<&str>,
    ) -> Result<CloudCatalog, CloudError> {
        tokio::time::timeout(DEADLINE, catalog.refresh(provider, &self.http, key))
            .await
            .unwrap_or_else(|_| panic!("{provider:?} fixture catalogue timed out"))
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let stop = self.stop.take().unwrap().send(());
        let worker = self.worker.take().unwrap().join();
        if !std::thread::panicking() {
            worker.unwrap();
            stop.unwrap();
        }
    }
}

async fn respond(
    socket: TcpStream, acceptor: &TlsAcceptor, capture: &Mutex<Vec<Seen>>, answer: &impl Fn(&Seen) -> Reply,
) {
    let mut stream = acceptor.accept(socket).await.unwrap();
    let mut bytes = Vec::new();
    let mut buffer = [0; 4096];
    let header_end = loop {
        let got = stream.read(&mut buffer).await.unwrap();
        assert!(got > 0);
        bytes.extend_from_slice(&buffer[..got]);
        if let Some(at) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
            break at + 4;
        }
        assert!(bytes.len() < 32 * 1024);
    };
    let utf8 = std::str::from_utf8(&bytes[..header_end]).unwrap();
    let mut lines = utf8.split("\r\n");
    let mut line = lines.next().unwrap().split_whitespace();
    let method = line.next().unwrap().to_string();
    let path = line.next().unwrap().to_string();
    assert_eq!(line.next(), Some("HTTP/1.1"));
    let headers: BTreeMap<_, _> = lines.filter(|line| !line.is_empty()).map(|line| {
        let (key, value) = line.split_once(':').unwrap();
        (key.to_ascii_lowercase(), value.trim().to_string())
    }).collect();
    let length = headers.get("content-length").map(|header| header.parse::<usize>().unwrap()).unwrap_or(0);
    assert!(length <= 4 * 1024 * 1024);
    while bytes.len() < header_end + length {
        let got = stream.read(&mut buffer).await.unwrap();
        assert!(got > 0);
        bytes.extend_from_slice(&buffer[..got]);
    }
    let body = if length == 0 { Value::Null } else { serde_json::from_slice(&bytes[header_end..header_end + length]).unwrap() };
    let seen = Seen { method, path, headers, body };
    let reply = {
        let mut requests = capture.lock().unwrap();
        requests.push(seen);
        answer(requests.last().unwrap())
    };
    let (body, framing) = match &reply.body {
        ReplyBody::Bytes(bytes) => (bytes.as_slice(), format!("Content-Length: {}", bytes.len())),
        ReplyBody::Chunked(bytes) => (bytes.as_slice(), "Transfer-Encoding: chunked".into()),
        ReplyBody::Oversized(length) => (&[][..], format!("Content-Length: {length}")),
        ReplyBody::RetryAfter(value) => (&[][..], format!("Content-Length: 0\r\nRetry-After: {value}")),
        ReplyBody::Disconnect => return,
        ReplyBody::AbandonInFlight(cancel) => {
            cancel.request(CancelKind::Abandon);
            match stream.read(&mut buffer).await {
                Ok(0) => (),
                Err(error) if matches!(error.kind(), ErrorKind::UnexpectedEof | ErrorKind::ConnectionReset) => (),
                result => panic!("abandoned fixture connection did not close: {result:?}"),
            }
            return;
        }
    };
    let mut response = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\n{framing}\r\nConnection: close\r\n\r\n",
        reply.status, reply.mime
    ).into_bytes();
    let chunked = matches!(reply.body, ReplyBody::Chunked(_));
    if chunked {
        response.extend_from_slice(format!("{:x}\r\n", body.len()).as_bytes());
    }
    response.extend_from_slice(body);
    if chunked {
        response.extend_from_slice(b"\r\n0\r\n\r\n");
    }
    stream.write_all(&response).await.unwrap();
    stream.flush().await.unwrap();
    if let Some(cancel) = reply.cancel_after_flush {
        cancel.request(CancelKind::AfterCurrent);
    }
    // Once the framed response has been flushed, the peer may close before the TLS close-notify arrives.
    match stream.shutdown().await {
        Ok(()) => (),
        Err(error) if matches!(error.kind(), ErrorKind::ConnectionReset | ErrorKind::BrokenPipe | ErrorKind::NotConnected) => (),
        Err(error) => panic!("fixture TLS shutdown failed: {error}"),
    }
}

fn png(width: u32, height: u32) -> Vec<u8> {
    png_with_value(width, height, 128)
}

fn png_with_value(width: u32, height: u32, value: u8) -> Vec<u8> {
    let mut bytes = Vec::new();
    use image::ImageEncoder;
    image::codecs::png::PngEncoder::new(&mut bytes)
        .write_image(&vec![value; (width * height * 3) as usize], width, height, image::ExtendedColorType::Rgb8).unwrap();
    bytes
}

fn runware_schema() -> Value {
    json!({
        "info": {"description": "Runware fixture", "x-pricing": {"rates":[{"amount":0.02,"unit":"output"}]}},
        "components":{"schemas":{"RequestBody":{"type":"array","items":{
            "type":"object", "additionalProperties":false,
            "required":["taskType","taskUUID","model","positivePrompt","width","height","seed","numberResults"],
            "properties":{
                "taskType":{"const":"imageInference"},"taskUUID":{"type":"string","format":"uuid"},
                "model":{"const":"fixture:1@1"},"includeCost":{"type":"boolean"},"deliveryMethod":{"enum":["sync"]},
                "positivePrompt":{"type":"string","maxLength":40},"seed":{"type":"integer","minimum":0,"maximum":99},
                "width":{"type":"integer","minimum":64,"maximum":128,"multipleOf":64,"default":64},
                "height":{"type":"integer","minimum":64,"maximum":128,"multipleOf":64,"default":64},
                "numberResults":{"type":"integer","minimum":1,"maximum":1}
            }
        }}}}
    })
}

fn fal_schema() -> Value {
    json!({"models":[{"openapi":{"paths":{"/test":{"post":{"requestBody":{"content":{"application/json":{"schema":{
        "type":"object", "required":["prompt","seed","image_size"], "additionalProperties":false,
        "properties":{
            "prompt":{"type":"string","minLength":1,"maxLength":40},
            "seed":{"type":"integer","minimum":0,"maximum":99},
            "reference_image_urls":{"type":"array","minItems":1,"maxItems":2,"items":{"type":"string","format":"uri"}},
            "image_size":{"anyOf":[
                {"type":"string","enum":["square"]},
                {"type":"object","required":["width","height"],"properties":{
                    "width":{"type":"integer","minimum":64,"maximum":128,"multipleOf":64,"default":64},
                    "height":{"type":"integer","minimum":64,"maximum":128,"multipleOf":64,"default":64}
                }}
            ]}
        }
    }}}}}}}}}]})
}

fn usual(request: &Seen) -> Reply {
    let body = match (request.host(), request.method.as_str(), request.path.as_str()) {
        ("openrouter.ai", "GET", "/api/v1/images/models") => json!({"data":[
            {"id":"fixture/paint","description":"OpenRouter fixture","supported_parameters":{"seed":true,"size":{"values":["64x64","128x64"]}}},
            {"id":"fixture/no-seed","supported_parameters":{"size":{"values":["64x64"]}}}
        ]}),
        ("openrouter.ai", "GET", "/api/v1/images/models/fixture/paint/endpoints" | "/api/v1/images/models/fixture/no-seed/endpoints") =>
            json!({"endpoints":[{"pricing":[{"billable":"output_image","unit":"image","cost_usd":0.01}]}]}),
        ("openrouter.ai", "GET", "/api/v1/key") => {
            assert_eq!(request.auth(), Some("Bearer fixture-key"));
            json!({"data":{"limit_remaining":2.5,"usage":0.1}})
        }
        ("openrouter.ai", "POST", "/api/v1/images") => {
            assert_eq!(request.auth(), Some("Bearer fixture-key"));
            assert_eq!(request.body, json!({"model":"fixture/paint","prompt":PROMPT,"seed":17,"size":"64x64"}));
            let encoded = base64::engine::general_purpose::STANDARD.encode(png(64, 64));
            json!({"data":[{"b64_json":encoded,"media_type":"image/png"}],"usage":{"cost":0.01}})
        }
        ("runware.ai", "GET", "/docs/models/index.json") => json!([{"air":"fixture:1@1","id":"fixture","name":"Fixture",
            "status":"live","capabilities":["text-to-image"],"schema":"https://runware.ai/docs/models/fixture/schema.json"}]),
        ("runware.ai", "GET", "/docs/models/fixture/schema.json") => runware_schema(),
        ("api.runware.ai", "POST", "/v1") => {
            assert_eq!(request.auth(), Some("Bearer fixture-key"));
            assert_eq!(request.body.as_array().unwrap().len(), 1);
            let task = &request.body[0];
            let id = task["taskUUID"].as_str().unwrap();
            assert!(!Uuid::parse_str(id).unwrap().is_nil());
            if task["taskType"] == "accountManagement" {
                assert_eq!(task["operation"], "getDetails");
                json!({"data":[{"balance":4.5,"taskUUID":id}]})
            } else {
                assert_eq!(*task, json!({"taskType":"imageInference","taskUUID":id,"model":"fixture:1@1","positivePrompt":PROMPT,
                    "includeCost":true,"deliveryMethod":"sync","seed":17,"width":64,"height":64,"numberResults":1}));
                json!({"data":[{"imageURL":CDN,"taskType":"imageInference","taskUUID":id,"cost":0.02}]})
            }
        }
        ("api.fal.ai", "GET", "/v1/models?limit=12&status=active&category=text-to-image") =>
            json!({"models":[{"endpoint_id":"fixture/paint","metadata":{"category":"text-to-image","status":"active","description":"fal fixture"}}]}),
        ("api.fal.ai", "GET", "/v1/models?limit=12&status=active&category=image-to-image") => json!({"models":[]}),
        ("api.fal.ai", "GET", "/v1/models?endpoint_id=fixture/paint&expand=openapi-3.0") => fal_schema(),
        ("api.fal.ai", "GET", "/v1/models/pricing?endpoint_id=fixture/paint") => {
            assert_eq!(request.auth(), Some("Key fixture-key"));
            json!({"prices":[{"unit_price":0.03,"unit":"image"}]})
        }
        ("api.fal.ai", "GET", "/v1/account/billing?expand=credits") => {
            assert_eq!(request.auth(), Some("Key fixture-key"));
            json!({"credits":{"current_balance":6.5}})
        }
        ("queue.fal.run", "POST", "/fixture/paint") => {
            assert_eq!(request.auth(), Some("Key fixture-key"));
            assert_eq!(request.body, json!({"prompt":PROMPT,"seed":17,"image_size":{"width":64,"height":64}}));
            json!({"request_id":FAL_JOB,"status_url":"https://queue.fal.run/requests/job/status",
                "response_url":"https://queue.fal.run/requests/job","cancel_url":"https://queue.fal.run/requests/job/cancel"})
        }
        ("queue.fal.run", "GET", "/requests/job/status") => {
            assert_eq!(request.auth(), Some("Key fixture-key"));
            json!({"status":"COMPLETED"})
        }
        ("queue.fal.run", "GET", "/requests/job") => {
            assert_eq!(request.auth(), Some("Key fixture-key"));
            json!({"images":[{"url":CDN,"content_type":"image/png"}]})
        }
        ("cdn.art-fixture.invalid", "GET", "/result.png") => {
            assert_eq!(request.auth(), None);
            return Reply { status: "200 OK", mime: "image/png", body: ReplyBody::Bytes(png(64, 64)), cancel_after_flush: None };
        }
        _ => return Reply::json("404 Not Found", json!({"detail":"Unexpected fixture route"})),
    };
    if request.method == "GET" && !matches!(request.host(), "queue.fal.run")
        && !request.path.contains("/key") && !request.path.contains("/pricing") && !request.path.contains("/billing")
    {
        assert_eq!(request.auth(), None);
    }
    Reply::json("200 OK", body)
}

fn set(family: &str) -> ModelSet {
    ModelSet { id: family.into(), family: family.into(), parts: Vec::new() }
}

fn request(family: &str) -> Request {
    Request::new(family, Operation::Create, PROMPT, 64, 64, 1, 17)
}

fn authorized(catalog: CloudCatalog, fixture: &Fixture, ledger: Arc<SpendLedger>) -> CloudEngine {
    CloudEngine::with_authorization(catalog, fixture.http.clone(), ledger, |_| Some(KEY_VALUE.into()), |_, _| true)
}

fn fixture_time() -> chrono::DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 12, 2, 12, 0, 0).unwrap()
}

fn fixture_ledger(dir: &Path, limit: u64) -> Arc<SpendLedger> {
    Arc::new(SpendLedger::with_clock(dir, limit, fixture_time).unwrap())
}

#[derive(Default)]
struct Record(Vec<Progress>);

impl Sink for Record {
    fn progress(&mut self, progress: Progress) { self.0.push(progress); }
    fn preview(&mut self, _image: &Pixels) { panic!("remote previews are not supported"); }
}

fn check_code(error: EngineError, expected: &str) {
    let message = error.to_string();
    assert!(message.contains(expected), "{message}");
    for secret in [KEY_VALUE, PROMPT, "secret-signed-url", "C:\\local\\"] {
        assert!(!message.contains(secret), "{message}");
    }
}

#[tokio::test]
async fn refresh_quote_balance_run_and_rejection_through_all_three_real_provider_clients() {
    let status_calls = AtomicUsize::new(0);
    let submits: BTreeMap<_, _> = HOSTS.iter().map(|host| (*host, AtomicUsize::new(0))).collect();
    let fixture = Fixture::new(move |request| {
        if request.path == "/requests/job/status" && status_calls.fetch_add(1, Ordering::SeqCst) == 0 {
            return Reply::json("200 OK", json!({"status":"IN_QUEUE"}));
        }
        if request.paid() && submits[request.host()].fetch_add(1, Ordering::SeqCst) == 1 {
            if request.host() == "api.runware.ai" {
                return Reply::json("403 Forbidden", json!({"errors":[{"code":"accessDenied","message":KEY_VALUE}]}));
            }
            return Reply::json("403 Forbidden", json!({"detail":format!("{KEY_VALUE} {PROMPT} secret-signed-url C:\\local\\")}));
        }
        usual(request)
    });
    let mut catalog = CloudCatalog::default();
    for provider in Provider::ALL {
        catalog = fixture.refresh(&catalog, provider, Some(KEY_VALUE)).await.unwrap();
    }
    let catalog = CloudCatalog::from_snapshot(&catalog.to_snapshot().unwrap()).unwrap();
    assert!(catalog.form("cloud:openrouter:fixture/no-seed").unwrap().display_only_reason.is_some());
    let dir = tempfile::tempdir().unwrap();
    let ledger = fixture_ledger(dir.path(), 100_000);
    let engine = authorized(catalog.clone(), &fixture, ledger);
    assert_eq!(engine.describe().families.len(), 3);
    for (index, (provider, family, estimate, balance)) in [
        (Provider::Openrouter, OPENROUTER, 10_000, 2.5),
        (Provider::Runware, RUNWARE, 20_000, 4.5),
        (Provider::Fal, FAL, 30_000, 6.5),
    ].into_iter().enumerate() {
        let form = catalog.form(family).unwrap();
        assert!(form.description.contains("fixture"));
        if provider == Provider::Fal {
            assert!(form.fields.iter().any(|field| field.key == "image_size" && field.required));
            assert!(form.fields.iter().any(|field| matches!(field.kind, FieldKind::Media { min: 1, list: true, .. }) && !field.required));
        }
        let public = serde_json::to_string(&form).unwrap();
        for private in ["\"source\"", "\"schema\"", "https://", KEY_VALUE] {
            assert!(!public.contains(private), "{public}");
        }
        assert_eq!(engine.balance(provider).await.unwrap().remaining_usd, Some(balance));
        let request = request(family);
        let model = set(family);
        let before = fixture.requests.lock().unwrap().len();
        engine.load(&model, &BUDGET).unwrap();
        assert_eq!(engine.plan(&model, &request, &BUDGET).unwrap().strategy, "remote");
        assert_eq!(engine.estimate(&request).unwrap(), Quote { estimated_microusd: Some(estimate), exact: true });
        assert_eq!(fixture.requests.lock().unwrap().len(), before);
        let mut sink = Record::default();
        let output = engine.run(&request, &CancelFlag::new(), &mut sink).unwrap();
        assert_eq!((output.image.width, output.image.height, output.seed), (64, 64, 17));
        assert_eq!(sink.0.last().unwrap().fraction, 1.0);
        assert_eq!(fixture.paid(), 2 * index + 1);
        let rows = engine.spend_log(fixture_time().date_naive()).unwrap();
        let row = rows.last().unwrap();
        assert_eq!((row.model.as_str(), row.provider, row.estimated_microusd), (form.model.as_str(), provider, Some(estimate)));
        if provider == Provider::Fal {
            assert_eq!((row.status, row.actual_microusd), (SpendStatus::Pending, None));
            assert_eq!(row.provider_task_id, Some(Uuid::parse_str(FAL_JOB).unwrap()));
        } else {
            assert_eq!((row.status, row.actual_microusd), (SpendStatus::Settled, Some(estimate)));
            if provider == Provider::Runware {
                assert!(row.provider_task_id.is_some());
            }
        }
        check_code(engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap_err(), "cloud_provider_failed");
        assert_eq!(engine.spend_log(fixture_time().date_naive()).unwrap().last().unwrap().status, SpendStatus::Failed);
        engine.unload();
        assert!(engine.loaded().is_none());
    }
    let captured = fixture.requests.lock().unwrap();
    assert!(captured.iter().all(|request| !request.path.contains("/videos/") && !request.path.contains("output_modalities")
        && !request.path.contains("category=text-to-video")));
    assert_eq!(captured.iter().filter(|request| request.path == "/requests/job/status").count(), 2);
    assert_eq!(captured.iter().filter(|request| request.path == "/result.png").count(), 2);
}

#[tokio::test]
async fn openrouter_recorded_size_support_sends_exact_dimensions() {
    const EXACT: &str = "cloud:openrouter:tencent/hy-image-v3.5-preview";
    const ASPECT_ONLY: &str = "cloud:openrouter:bytedance-seed/seedream-5-0-lite";
    let fixture = Fixture::new(|seen| match seen.path.as_str() {
        "/api/v1/images/models" => Reply::json("200 OK", json!({"data":[
            {
                "id":"tencent/hy-image-v3.5-preview","name":"Tencent: Hy Image 3.5 Preview",
                "description":"Hy Image 3.5 Preview is a unified image generation and editing model from Tencent. It handles text-to-image, image-to-image, and multi-turn editing through one endpoint, taking up to 20 reference images...",
                "created":1791232017,"architecture":{"input_modalities":["text","image"],"output_modalities":["image"]},
                "supported_parameters":{
                    "resolution":{"type":"enum","values":["1K","1.5K","2K","4K"]},
                    "aspect_ratio":{"type":"enum","values":["1:1","1:2","1:4","2:1","2:3","3:2","3:4","4:1","4:3","4:5","5:4","9:16","16:9"]},
                    "n":{"type":"range","min":1,"max":1},"input_references":{"type":"range","min":0,"max":20},
                    "seed":{"type":"boolean"},"size":{"type":"boolean"}
                },
                "supports_streaming":false,"endpoints":"/api/v1/images/models/tencent/hy-image-v3.5-preview/endpoints"
            },
            {
                "id":"bytedance-seed/seedream-5-0-lite","name":"ByteDance Seed: Seedream 5.0 Lite",
                "description":"Seedream 5.0 Lite is an image generation model from ByteDance Seed. It is suited for professional visual creation that benefits from web-connected retrieval, complex-prompt comprehension, visual references, and broad knowledge...",
                "created":1786650094,"architecture":{"input_modalities":["text","image"],"output_modalities":["image"]},
                "supported_parameters":{
                    "resolution":{"type":"enum","values":["2K","4K"]},
                    "aspect_ratio":{"type":"enum","values":["1:1","1:2","2:1","2:3","3:2","3:4","4:3","4:5","5:4","9:16","16:9","9:19.5","19.5:9","9:20","20:9","9:21","21:9","auto"]},
                    "n":{"type":"range","min":1,"max":4},"input_references":{"type":"range","min":0,"max":14},
                    "seed":{"type":"boolean"}
                },
                "supports_streaming":false,"endpoints":"/api/v1/images/models/bytedance-seed/seedream-5-0-lite/endpoints"
            }
        ]})),
        "/api/v1/images/models/tencent/hy-image-v3.5-preview/endpoints"
        | "/api/v1/images/models/bytedance-seed/seedream-5-0-lite/endpoints" =>
            Reply::json("200 OK", json!({"endpoints":[{"pricing":[{"billable":"output_image","unit":"image","cost_usd":0.01}]}]})),
        "/api/v1/images" => {
            let encoded = base64::engine::general_purpose::STANDARD.encode(png(1280, 960));
            Reply::json("200 OK", json!({"data":[{"b64_json":encoded}],"usage":{"cost":0.01}}))
        }
        _ => usual(seen),
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Openrouter, None).await.unwrap();
    let catalog = CloudCatalog::from_snapshot(&catalog.to_snapshot().unwrap()).unwrap();
    assert!(catalog.form(ASPECT_ONLY).unwrap().display_only_reason.is_some());
    assert_eq!(catalog.form(EXACT).unwrap().operations, [Operation::Create, Operation::Edit]);
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 10_000));
    let manifest = engine.describe();
    assert!(manifest.family(EXACT).unwrap().caps.create);
    assert!(manifest.family(ASPECT_ONLY).is_none());
    let model_set = set(EXACT);
    let mut request = Request::new(EXACT, Operation::Create, PROMPT, 1280, 960, 1, 17);
    engine.load(&model_set, &BUDGET).unwrap();
    engine.plan(&model_set, &request, &BUDGET).unwrap();
    let output = engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap();
    assert_eq!((output.image.width, output.image.height), (1280, 960));
    request.width = MAX_SIDE + 1;
    assert!(matches!(engine.plan(&model_set, &request, &BUDGET), Err(EngineError::GeometryRefused { .. })));
    let captured = fixture.requests.lock().unwrap();
    let mut submissions = captured.iter().filter(|seen| seen.paid());
    let submitted = submissions.next().unwrap();
    assert_eq!(submitted.auth(), Some("Bearer fixture-key"));
    assert_eq!(submitted.body, json!({
        "model":"tencent/hy-image-v3.5-preview","prompt":PROMPT,"seed":17,"size":"1280x960"
    }));
    assert!(submissions.next().is_none());
}

#[tokio::test]
async fn openrouter_count_ranges_survive_refresh_and_snapshot_without_offering_multi_image_models() {
    for (min, max) in [(1, 4), (2, 4), (2, 2), (0, 0)] {
        let fixture = Fixture::new(move |seen| {
            if seen.path == "/api/v1/images/models" {
                return Reply::json("200 OK", json!({"data":[{
                    "id":"fixture/paint","supported_parameters":{
                        "seed":true,"size":{"values":["64x64"]},"n":{"type":"range","min":min,"max":max}
                    }
                }]}));
            }
            usual(seen)
        });
        let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Openrouter, None).await.unwrap();
        let catalog = CloudCatalog::from_snapshot(&catalog.to_snapshot().unwrap()).unwrap();
        let form = catalog.form(OPENROUTER).unwrap();
        let count = form.fields.iter().find(|field| field.key == "n").unwrap();
        assert!(matches!(count.kind, FieldKind::Integer { min: Some(lower), max: Some(upper) }
            if (lower, upper) == (f64::from(min), f64::from(max))));
        let dir = tempfile::tempdir().unwrap();
        let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 10_000));
        if min == 1 {
            assert_eq!(form.operations, [Operation::Create]);
            assert_eq!(engine.estimate(&request(OPENROUTER)).unwrap().estimated_microusd, Some(10_000));
        } else {
            assert!(form.operations.is_empty());
            assert_eq!(form.display_only_reason, Some("This model cannot be requested to return exactly one image."));
            assert!(engine.describe().family(OPENROUTER).is_none());
            assert_eq!(engine.estimate(&request(OPENROUTER)), Err(CloudError::Invalid));
        }
        assert_eq!(fixture.paid(), 0);
    }
}

#[test]
fn openrouter_size_alternative_is_only_offered_for_otherwise_valid_values() {
    let fixture = Fixture::new(usual);
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(exact_catalog(), &fixture, fixture_ledger(dir.path(), 0));
    let model = set(OPENROUTER);
    let mut request = request(OPENROUTER);
    request.width = 65;
    let Err(EngineError::GeometryRefused { alternative, .. }) = engine.plan(&model, &request, &BUDGET) else {
        panic!("OpenRouter returned no valid size alternative");
    };
    assert_eq!((alternative.width, alternative.height), (64, 64));
    request.seed = 101;
    check_code(engine.plan(&model, &request, &BUDGET).unwrap_err(), "cloud_invalid");
    assert!(fixture.requests.lock().unwrap().is_empty());
}

#[tokio::test]
async fn fal_capped_quotes_require_a_price_and_recognized_billing_unit() {
    for (prices, estimate, exact) in [
        (json!([{"unit_price":0.03}]), None, false),
        (json!([{"unit_price":0.03,"unit":42}]), None, false),
        (json!([{"unit_price":0.03,"unit":"output"}]), None, false),
        (json!([{"unit":"image"}]), None, false),
        (json!([{"unit_price":0.03,"unit":"image"}]), Some(30_000), true),
        (json!([{"unit_price":0.125,"unit":"megapixel"}]), Some(1024), false),
    ] {
        let fixture = Fixture::new(move |seen| {
            if seen.path == "/v1/models/pricing?endpoint_id=fixture/paint" {
                assert_eq!(seen.auth(), Some("Key fixture-key"));
                return Reply::json("200 OK", json!({"prices":prices}));
            }
            usual(seen)
        });
        let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Fal, Some(KEY_VALUE)).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        if estimate == Some(30_000) {
            let mut snapshot: Value = serde_json::from_slice(&catalog.to_snapshot().unwrap()).unwrap();
            snapshot["models"][0]["form"]["price"]["rates"][0]["label"] = Value::Null;
            let catalog = CloudCatalog::from_snapshot(&serde_json::to_vec(&snapshot).unwrap()).unwrap();
            let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 30_000));
            engine.load(&set(FAL), &BUDGET).unwrap();
            let request = request(FAL);
            assert!(!engine.estimate(&request).unwrap().exact);
            check_code(engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap_err(), "cloud_price_unknown");
        }
        let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 30_000));
        engine.load(&set(FAL), &BUDGET).unwrap();
        let mut request = request(FAL);
        request.width = 128;
        assert_eq!(engine.estimate(&request).unwrap(), Quote {
            estimated_microusd: estimate, exact,
        });
        if !exact {
            check_code(engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap_err(), "cloud_price_unknown");
        }
        assert_eq!(fixture.paid(), 0);
        assert!(engine.spend_log(fixture_time().date_naive()).unwrap().is_empty());
    }
}

#[tokio::test]
async fn runware_does_not_quote_partial_or_negative_schema_prices() {
    for invalid_rate in [
        json!({"unit":"inputImage"}),
        json!({"unit":"inputImage","amount":"0.05"}),
        json!({"unit":"inputImage","amount":-0.05}),
        json!({"amount":0.05}),
        json!({"unit":"image_input","amount":0.05}),
    ] {
        let fixture = Fixture::new(move |seen| {
            if seen.path == "/docs/models/fixture/schema.json" {
                let mut schema = runware_schema();
                schema["info"]["x-pricing"]["rates"].as_array_mut().unwrap().push(invalid_rate.clone());
                return Reply::json("200 OK", schema);
            }
            usual(seen)
        });
        let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
        let catalog = CloudCatalog::from_snapshot(&catalog.to_snapshot().unwrap()).unwrap();
        assert!(catalog.form(RUNWARE).unwrap().price.rates.is_empty());
        let dir = tempfile::tempdir().unwrap();
        let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 20_000));
        engine.load(&set(RUNWARE), &BUDGET).unwrap();
        let request = request(RUNWARE);
        assert_eq!(engine.estimate(&request).unwrap(), Quote { estimated_microusd: None, exact: false });
        check_code(engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap_err(), "cloud_price_unknown");
        assert_eq!(fixture.paid(), 0);
        assert!(engine.spend_log(fixture_time().date_naive()).unwrap().is_empty());
    }
}

#[tokio::test]
async fn schema_counts_are_explicitly_one_even_when_the_form_omits_them() {
    for count in [1, 2] {
        let fixture = Fixture::new(move |seen| match seen.path.as_str() {
            "/docs/models/fixture/schema.json" => {
                let mut schema = runware_schema();
                let task = &mut schema["components"]["schemas"]["RequestBody"]["items"];
                task["required"].as_array_mut().unwrap().retain(|name| name != "numberResults");
                task["properties"]["numberResults"] = json!({"const":count,"default":count});
                Reply::json("200 OK", schema)
            }
            "/v1/models?endpoint_id=fixture/paint&expand=openapi-3.0" => {
                let mut schema = fal_schema();
                let task = schema.pointer_mut("/models/0/openapi/paths/~1test/post/requestBody/content/application~1json/schema").unwrap();
                task["properties"]["num_images"] = json!({"const":count,"default":count});
                Reply::json("200 OK", schema)
            }
            "/fixture/paint" if seen.paid() => {
                assert_eq!(seen.body, json!({"prompt":PROMPT,"seed":17,
                    "image_size":{"width":64,"height":64},"num_images":1}));
                Reply::json("200 OK", json!({"request_id":FAL_JOB,"status_url":"https://queue.fal.run/requests/job/status",
                    "response_url":"https://queue.fal.run/requests/job","cancel_url":"https://queue.fal.run/requests/job/cancel"}))
            }
            _ => usual(seen),
        });
        let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
        let catalog = fixture.refresh(&catalog, Provider::Fal, Some(KEY_VALUE)).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let engine = authorized(catalog.clone(), &fixture, fixture_ledger(dir.path(), 50_000));
        for family in [RUNWARE, FAL] {
            let model = set(family);
            let request = request(family);
            if count == 1 {
                assert_eq!(catalog.form(family).unwrap().operations, [Operation::Create]);
                engine.load(&model, &BUDGET).unwrap();
                engine.plan(&model, &request, &BUDGET).unwrap();
                engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap();
            } else {
                assert!(catalog.form(family).unwrap().display_only_reason.is_some());
                assert!(engine.load(&model, &BUDGET).is_err());
                assert_eq!(engine.estimate(&request), Err(CloudError::Invalid));
            }
        }
        assert_eq!(fixture.paid(), if count == 1 { 2 } else { 0 });
        assert_eq!(engine.spend_log(fixture_time().date_naive()).unwrap().len(), fixture.paid());
    }
}

#[tokio::test]
async fn incomplete_runware_cost_components_keep_the_original_reservation() {
    for second_cost in [Value::Null, json!("0.002"), json!(-0.002)] {
        let fixture = Fixture::new(move |seen| {
            if seen.paid() {
                let task_id = &seen.body[0]["taskUUID"];
                let mut second = json!({"taskUUID":task_id});
                if !second_cost.is_null() {
                    second["cost"] = second_cost.clone();
                }
                return Reply::json("200 OK", json!({"data":[
                    {"taskUUID":task_id,"imageURL":CDN,"cost":0.005}, second
                ]}));
            }
            usual(seen)
        });
        let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 25_000));
        engine.load(&set(RUNWARE), &BUDGET).unwrap();
        let request = request(RUNWARE);
        check_code(engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap_err(), "cloud_cost_pending");
        let rows = engine.spend_log(fixture_time().date_naive()).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].status, rows[0].actual_microusd, rows[0].estimated_microusd),
            (SpendStatus::Pending, None, Some(20_000)));
        check_code(engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap_err(), "cloud_daily_cap");
        assert_eq!(fixture.paid(), 1);
    }
}

#[tokio::test]
async fn runware_releases_only_a_matching_unambiguous_task_rejection() {
    for (case, status) in [
        ("rejected", SpendStatus::Failed),
        ("missing-id", SpendStatus::Pending),
        ("foreign-id", SpendStatus::Pending),
        ("unexpected-code", SpendStatus::Pending),
        ("conflicting-acceptance", SpendStatus::Pending),
        ("malformed-data", SpendStatus::Pending),
    ] {
        let posts = AtomicUsize::new(0);
        let fixture = Fixture::new(move |seen| {
            if !seen.paid() || posts.fetch_add(1, Ordering::SeqCst) != 0 {
                return usual(seen);
            }
            let task_id = &seen.body[0]["taskUUID"];
            let rejected = json!({"code":"invalidWidth","taskUUID":task_id,"message":KEY_VALUE});
            let body = match case {
                "rejected" => json!({"errors":[rejected],"data":[]}),
                "missing-id" => json!({"errors":[{"code":"invalidWidth"}]}),
                "foreign-id" => json!({"errors":[{"code":"invalidWidth","taskUUID":FAL_JOB}]}),
                "unexpected-code" => json!({"errors":[{"code":"serviceUnavailable","taskUUID":task_id}]}),
                "conflicting-acceptance" => json!({"errors":[rejected],"data":[{"taskUUID":task_id,"cost":0.02,"imageURL":CDN}]}),
                "malformed-data" => json!({"errors":[rejected],"data":{}}),
                _ => unreachable!(),
            };
            Reply::json("200 OK", body)
        });
        let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 20_000));
        engine.load(&set(RUNWARE), &BUDGET).unwrap();
        let request = request(RUNWARE);
        check_code(engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap_err(), "cloud_provider_failed");
        assert_eq!(fixture.paid(), 1, "{case}");
        let reopened = fixture_ledger(dir.path(), 20_000);
        let rows = reopened.spend_log(fixture_time().date_naive()).unwrap();
        assert_eq!(rows.len(), 1, "{case}");
        assert_eq!((&rows[0].status, rows[0].actual_microusd), (&status, None), "{case}");
        let captured = fixture.requests.lock().unwrap();
        let submitted = captured.iter().find(|seen| seen.paid()).unwrap();
        assert_eq!(rows[0].provider_task_id, Some(Uuid::parse_str(submitted.body[0]["taskUUID"].as_str().unwrap()).unwrap()));
        drop(captured);
        let next = engine.run(&request, &CancelFlag::new(), &mut Record::default());
        if status == SpendStatus::Failed {
            next.unwrap();
            assert_eq!(fixture.paid(), 2, "{case}");
        } else {
            check_code(next.unwrap_err(), "cloud_daily_cap");
            assert_eq!(fixture.paid(), 1, "{case}");
        }
    }
}

fn openrouter_snapshot(rates: Value) -> CloudCatalog {
    let data = json!({"version":1,"models":[{
        "name":"fixture","description":"","operations":["create"],"openrouter_uniform_price":true,
        "form":{"provider":"openrouter","id":"fixture/paint","delivery":"sync","fields":[
            {"key":"prompt","label":"Prompt","type":"text","max_length":40,"required":true,"role":"prompt"},
            {"key":"size","label":"Size","type":"select","options":[{"label":"64x64","value":"64x64"}],"role":"aspect"},
            {"key":"seed","label":"Seed","type":"integer","min":0,"max":100,"role":"seed"}
        ],"price":{"rates":rates}}
    }]});
    CloudCatalog::from_snapshot(&serde_json::to_vec(&data).unwrap()).unwrap()
}

fn exact_catalog() -> CloudCatalog {
    openrouter_snapshot(json!([{"unit":"output","amount":0.01}]))
}

#[test]
fn disabled_missing_key_bad_fields_and_pre_cancel_do_not_resolve_or_reserve() {
    let fixture = Fixture::new(usual);
    let dir = tempfile::tempdir().unwrap();
    let ledger = fixture_ledger(dir.path(), 1);
    let construction_calls = Arc::new(AtomicUsize::new(0));
    let supplied = construction_calls.clone();
    let disabled = CloudEngine::new(exact_catalog(), fixture.http.clone(), ledger.clone(), move |_| {
        supplied.fetch_add(1, Ordering::SeqCst);
        Some(KEY_VALUE.into())
    });
    let missing = CloudEngine::with_authorization(exact_catalog(), fixture.http.clone(), ledger.clone(), |_| None, |_, _| true);
    let ready = authorized(exact_catalog(), &fixture, ledger.clone());
    let valid = request(OPENROUTER);
    for engine in [&disabled, &missing, &ready] {
        engine.load(&set(OPENROUTER), &BUDGET).unwrap();
        assert_eq!(engine.describe().backends[0].id, BackendId::Remote);
        assert!(engine.probe(Path::new("C:\\local\\weights")).is_err());
        assert_eq!(engine.plan(&set(OPENROUTER), &valid, &BUDGET).unwrap().vram_bytes, 0);
    }
    let mut sink = Record::default();
    let cancel = CancelFlag::new();
    check_code(disabled.run(&valid, &cancel, &mut sink).unwrap_err(), "cloud_disabled");
    check_code(missing.run(&valid, &cancel, &mut sink).unwrap_err(), "cloud_missing_key");
    assert_eq!(construction_calls.load(Ordering::SeqCst), 0);
    let mut invalid = valid.clone();
    invalid.seed = 101;
    check_code(ready.run(&invalid, &cancel, &mut sink).unwrap_err(), "cloud_invalid");
    let mut invalid = valid.clone();
    invalid.raw.insert("image_url".into(), json!(CDN));
    check_code(ready.run(&invalid, &cancel, &mut sink).unwrap_err(), "cloud_invalid");
    let mut invalid = valid.clone();
    invalid.loras.push(Lora { path: "C:\\local\\weights".into(), weight: 1.0 });
    let unsupported = EngineError::Unsupported { family: OPENROUTER.into(), feature: "lora".into() };
    assert_eq!(ready.plan(&set(OPENROUTER), &invalid, &BUDGET).unwrap_err(), unsupported);
    assert_eq!(ready.run(&invalid, &cancel, &mut sink).unwrap_err(), unsupported);
    for width in [65, 4097] {
        let mut invalid = valid.clone();
        invalid.width = width;
        let EngineError::GeometryRefused { alternative, .. } = ready.run(&invalid, &cancel, &mut sink).unwrap_err() else {
            panic!("an unavailable OpenRouter size must be refused with an alternative");
        };
        assert_eq!((alternative.width, alternative.height), (64, 64));
        invalid.width = alternative.width;
        invalid.height = alternative.height;
        ready.plan(&set(OPENROUTER), &invalid, &BUDGET).unwrap();
    }
    check_code(ready.run(&valid, &cancel, &mut sink).unwrap_err(), "cloud_daily_cap");
    cancel.request(CancelKind::Abandon);
    assert_eq!(ready.run(&valid, &cancel, &mut sink).unwrap_err(), EngineError::Cancelled);
    let price = authorized(openrouter_snapshot(json!([])), &fixture, ledger);
    price.load(&set(OPENROUTER), &BUDGET).unwrap();
    assert_eq!(price.estimate(&valid).unwrap().estimated_microusd, None);
    check_code(price.run(&valid, &CancelFlag::new(), &mut sink).unwrap_err(), "cloud_price_unknown");
    assert!(fixture.requests.lock().unwrap().is_empty());
    assert_eq!(fixture.resolutions.load(Ordering::SeqCst), 0);
    assert!(ready.spend_log(fixture_time().date_naive()).unwrap().is_empty());
}

#[tokio::test]
async fn a_failed_refresh_keeps_the_snapshot_and_a_missing_balance_is_null() {
    let fixture = Fixture::new(|request| match request.path.as_str() {
        "/api/v1/images/models" => Reply::json("403 Forbidden", json!({"detail":KEY_VALUE})),
        "/api/v1/key" => Reply::json("200 OK", json!({"data":{"limit_remaining":null,"usage":0.1}})),
        _ => usual(request),
    });
    let catalog = exact_catalog();
    let before = catalog.to_snapshot().unwrap();
    let error = fixture.refresh(&catalog, Provider::Openrouter, None).await.err().unwrap();
    assert_eq!(error, CloudError::ProviderFailed(Provider::Openrouter, "authentication"));
    assert_eq!(catalog.to_snapshot().unwrap(), before);
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 10_000));
    let balance = engine.balance(Provider::Openrouter).await.unwrap();
    assert!(serde_json::to_value(balance).unwrap()["remaining_usd"].is_null());
    assert!(engine.spend_log(fixture_time().date_naive()).unwrap().is_empty());
}

#[tokio::test]
async fn refresh_bounds_catalogues_schemas_and_prices_before_parsing() {
    for (provider, path, chunked) in [
        (Provider::Runware, "/docs/models/index.json", false),
        (Provider::Runware, "/docs/models/fixture/schema.json", true),
        (Provider::Fal, "/v1/models?endpoint_id=fixture/paint&expand=openapi-3.0", false),
        (Provider::Fal, "/v1/models/pricing?endpoint_id=fixture/paint", false),
        (Provider::Openrouter, "/api/v1/images/models", false),
        (Provider::Openrouter, "/api/v1/images/models/fixture/paint/endpoints", false),
    ] {
        let fixture = Fixture::new(move |seen| {
            if seen.path != path {
                return usual(seen);
            }
            let length = MAX_CATALOG_JSON_BYTES + 1;
            let body = if chunked { ReplyBody::Chunked(vec![b' '; length]) } else { ReplyBody::Oversized(length) };
            Reply { status: "200 OK", mime: "application/json", body, cancel_after_flush: None }
        });
        let catalog = exact_catalog();
        assert_eq!(fixture.refresh(&catalog, provider, Some(KEY_VALUE)).await.err(),
            Some(CloudError::ProviderFailed(provider, "response too large")));
        assert_eq!(fixture.requests.lock().unwrap().iter().filter(|seen| seen.path == path).count(), 1);
        assert!(catalog.form(OPENROUTER).is_ok());
    }
}

#[tokio::test]
async fn openrouter_cannot_reserve_the_first_route_price_when_other_routes_charge_more() {
    let fixture = Fixture::new(|request| {
        if request.path != "/api/v1/images/models/fixture/paint/endpoints" {
            return usual(request);
        }
        Reply::json("200 OK", json!({"endpoints":[
            {"pricing":[{"billable":"output_image","unit":"image","cost_usd":0.01}]},
            {"pricing":[{"billable":"output_image","unit":"image","cost_usd":0.03}]}
        ]}))
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Openrouter, None).await.unwrap();
    let restored = CloudCatalog::from_snapshot(&catalog.to_snapshot().unwrap()).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(restored, &fixture, fixture_ledger(dir.path(), 20_000));
    engine.load(&set(OPENROUTER), &BUDGET).unwrap();
    let request = request(OPENROUTER);
    assert!(!engine.estimate(&request).unwrap().exact);
    check_code(engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap_err(), "cloud_price_unknown");
    assert_eq!(fixture.paid(), 0);
    assert!(engine.spend_log(fixture_time().date_naive()).unwrap().is_empty());
}

#[tokio::test]
async fn runware_input_area_cannot_use_output_area_for_a_capped_quote() {
    let fixture = Fixture::new(|request| match request.path.as_str() {
        "/docs/models/index.json" => Reply::json("200 OK", json!([{
            "air":"fixture:1@1","id":"fixture","name":"Fixture","status":"live","capabilities":["image-to-image"],
            "schema":"https://runware.ai/docs/models/fixture/schema.json"
        }])),
        "/docs/models/fixture/schema.json" => {
            let mut schema = runware_schema();
            schema["info"]["x-pricing"]["rates"][0]["unit"] = json!("inputMegapixel");
            let task = &mut schema["components"]["schemas"]["RequestBody"]["items"];
            task["properties"]["imageURL"] = json!({"type":"string","format":"uri"});
            task["x-constraints"] = json!([
                {"operation":"area","parameters":["width","height"],"maximum":10000},
                {"operation":"ratio","parameters":["width","height"],"minimum":0.75}
            ]);
            Reply::json("200 OK", schema)
        }
        _ => usual(request),
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 100));
    let set = set(RUNWARE);
    engine.load(&set, &BUDGET).unwrap();
    let mut request = request(RUNWARE);
    request.operation = Operation::Edit;
    request.source = Some(Source { image: Pixels::filled(128, 128, 3, 0), strength: 1.0 });
    engine.plan(&set, &request, &BUDGET).unwrap();
    assert_eq!(engine.estimate(&request).unwrap(), Quote { estimated_microusd: None, exact: false });
    check_code(engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap_err(), "cloud_price_unknown");
    request.height = 128;
    assert!(engine.plan(&set, &request, &BUDGET).is_err());
    request.width = 128;
    assert!(matches!(engine.plan(&set, &request, &BUDGET), Err(EngineError::GeometryRefused { .. })));
    assert_eq!(fixture.paid(), 0);
}

#[tokio::test]
async fn recursive_schema_is_rejected_before_the_form_reader() {
    let fixture = Fixture::new(|request| {
        if request.path != "/v1/models?endpoint_id=fixture/paint&expand=openapi-3.0" {
            return usual(request);
        }
        let mut page = fal_schema();
        let doc = &mut page["models"][0]["openapi"];
        doc["components"] = json!({"schemas":{"Settings":{"type":"object","properties":{
            "settings":{"$ref":"#/components/schemas/Settings"}
        }}}});
        let input = doc.pointer_mut("/paths/~1test/post/requestBody/content/application~1json/schema").unwrap();
        input["properties"]["settings"] = json!({"$ref":"#/components/schemas/Settings"});
        Reply::json("200 OK", page)
    });
    assert!(matches!(fixture.refresh(&CloudCatalog::default(), Provider::Fal, None).await, Err(CloudError::Invalid)));
    assert_eq!(fixture.paid(), 0);
}

#[tokio::test]
async fn shared_schema_branches_keep_their_constraints_but_cannot_expand_without_bound() {
    for depth in [3, 24] {
        let fixture = Fixture::new(move |seen| {
            if seen.path != "/docs/models/fixture/schema.json" {
                return usual(seen);
            }
            let mut schema = runware_schema();
            let definitions = &mut schema["components"]["schemas"];
            definitions["Shared0"] = json!({"allOf":[
                {"properties":{"width":{"const":128},"seed":{"maximum":90}}},
                {"not":{"properties":{"height":{"const":64}}}}
            ]});
            for level in 1..=depth {
                let name = format!("Shared{level}");
                let target = format!("#/components/schemas/Shared{}", level - 1);
                definitions[name] = json!({"allOf":[{"$ref":target},{"$ref":target}]});
            }
            definitions["RequestBody"]["items"]["allOf"] = json!([
                {"$ref":format!("#/components/schemas/Shared{depth}")}
            ]);
            Reply::json("200 OK", schema)
        });
        let refreshed = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await;
        if depth == 24 {
            assert!(matches!(refreshed, Err(CloudError::SchemaTooComplex)));
        } else {
            let catalog = refreshed.unwrap();
            let dir = tempfile::tempdir().unwrap();
            let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
            let model = set(RUNWARE);
            let mut request = request(RUNWARE);
            let Err(EngineError::GeometryRefused { alternative, .. }) = engine.plan(&model, &request, &BUDGET) else {
                panic!("Runware did not project the shared size constraints");
            };
            assert_eq!((alternative.width, alternative.height), (128, 128));
            (request.width, request.height) = (alternative.width, alternative.height);
            engine.plan(&model, &request, &BUDGET).unwrap();
            request.seed = 91;
            check_code(engine.plan(&model, &request, &BUDGET).unwrap_err(), "cloud_invalid");
        }
        assert_eq!(fixture.paid(), 0);
    }
}

#[tokio::test]
async fn a_paid_429_is_not_retried_and_an_oversized_inline_reply_stays_pending() {
    let calls = AtomicUsize::new(0);
    let fixture = Fixture::new(move |request| {
        if request.path == "/fixture-chunked" {
            return Reply {
                status: "200 OK", mime: "application/json",
                body: ReplyBody::Chunked(b"{\"fixture\":true}".to_vec()), cancel_after_flush: None,
            };
        }
        assert!(request.paid());
        match calls.fetch_add(1, Ordering::SeqCst) {
            0 => Reply::json("429 Too Many Requests", json!({"detail":KEY_VALUE})),
            1 => Reply {
                status: "200 OK", mime: "application/json",
                body: ReplyBody::Oversized(MAX_INLINE_RESPONSE_BYTES + 1), cancel_after_flush: None,
            },
            _ => panic!("unexpected retry of a paid request"),
        }
    });
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(exact_catalog(), &fixture, fixture_ledger(dir.path(), 10_000));
    engine.load(&set(OPENROUTER), &BUDGET).unwrap();
    let request = request(OPENROUTER);
    let mut sink = Record::default();
    check_code(engine.run(&request, &CancelFlag::new(), &mut sink).unwrap_err(), "busy");
    assert_eq!(fixture.paid(), 1);
    check_code(engine.run(&request, &CancelFlag::new(), &mut sink).unwrap_err(), "response too large");
    assert_eq!(fixture.paid(), 2);
    let rows = engine.spend_log(fixture_time().date_naive()).unwrap();
    assert_eq!((rows[0].status, rows[1].status), (SpendStatus::Failed, SpendStatus::Pending));
    let response = fixture.http.client.get("https://openrouter.ai/fixture-chunked").send().await.unwrap();
    assert_eq!(response.content_length(), None);
    assert!(matches!(bounded_body(response, 8).await, Err(SubmitError::TooLarge)));
}

#[test]
fn ambiguous_response_late_cancel_and_bad_pixels_keep_the_right_charge() {
    let cancel = CancelFlag::new();
    let late_cancel = cancel.clone();
    let calls = AtomicUsize::new(0);
    let fixture = Fixture::new(move |request| {
        if !request.paid() {
            return usual(request);
        }
        match calls.fetch_add(1, Ordering::SeqCst) {
            0 => Reply::json("200 OK", json!({"detail":format!("{KEY_VALUE} {PROMPT}")})),
            1 => Reply { status: "200 OK", mime: "application/json", body: ReplyBody::AbandonInFlight(late_cancel.clone()), cancel_after_flush: None },
            _ => Reply::json("200 OK", json!({"data":[{"b64_json":"not an image"}],"usage":{"cost":0.03}})),
        }
    });
    let dir = tempfile::tempdir().unwrap();
    let ledger = fixture_ledger(dir.path(), 50_000);
    let engine = authorized(exact_catalog(), &fixture, ledger);
    engine.load(&set(OPENROUTER), &BUDGET).unwrap();
    let request = request(OPENROUTER);
    let mut sink = Record::default();
    check_code(engine.run(&request, &CancelFlag::new(), &mut sink).unwrap_err(), "cloud_provider_failed");
    assert_eq!(engine.run(&request, &cancel, &mut sink).unwrap_err(), EngineError::Cancelled);
    check_code(engine.run(&request, &CancelFlag::new(), &mut sink).unwrap_err(), "cloud_output_invalid");
    check_code(engine.run(&request, &CancelFlag::new(), &mut sink).unwrap_err(), "cloud_daily_cap");
    assert_eq!(fixture.paid(), 3);
    let day = fixture_time().date_naive();
    let rows = engine.spend_log(day).unwrap();
    assert_eq!(rows.iter().map(|row| (row.status, row.actual_microusd)).collect::<Vec<_>>(), [
        (SpendStatus::Pending, None), (SpendStatus::Pending, None), (SpendStatus::Settled, Some(30_000))
    ]);
    let records = serde_json::to_string(&rows).unwrap();
    assert!(!records.contains(PROMPT) && !records.contains(KEY_VALUE) && !records.contains(CDN));
    assert!(sink.0.iter().all(|progress| progress.fraction < 1.0));
}

#[tokio::test]
async fn after_current_finishes_queued_work_and_unapproved_addresses_are_refused() {
    let cancel = CancelFlag::new();
    let late_cancel = cancel.clone();
    let queue_calls = AtomicUsize::new(0);
    let submit_calls = AtomicUsize::new(0);
    let fixture = Fixture::new(move |request| match request.path.as_str() {
        "/fixture/paint" if submit_calls.fetch_add(1, Ordering::SeqCst) == 2 => {
            Reply::json("200 OK", json!({"request_id":FAL_JOB,"status_url":"https://openrouter.ai/secret-signed-url",
                "response_url":"https://queue.fal.run/requests/job"}))
        }
        "/requests/job/status" if queue_calls.fetch_add(1, Ordering::SeqCst) == 0 => {
            let mut reply = Reply::json("200 OK", json!({"status":"IN_QUEUE"}));
            reply.cancel_after_flush = Some(late_cancel.clone());
            reply
        }
        "/requests/job" if submit_calls.load(Ordering::SeqCst) == 2 =>
            Reply::json("200 OK", json!({"images":[{"url":"https://openrouter.ai/secret-signed-url"}]})),
        _ => usual(request),
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Fal, Some(KEY_VALUE)).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
    engine.load(&set(FAL), &BUDGET).unwrap();
    let request = request(FAL);
    let mut sink = Record::default();
    let output = engine.run(&request, &cancel, &mut sink).unwrap();
    assert_eq!(cancel.requested(), Some(CancelKind::AfterCurrent));
    assert_eq!((output.image.width, output.image.height), (64, 64));
    check_code(engine.run(&request, &CancelFlag::new(), &mut sink).unwrap_err(), "cloud_output_invalid");
    check_code(engine.run(&request, &CancelFlag::new(), &mut sink).unwrap_err(), "cloud_provider_failed");
    assert_eq!(fixture.paid(), 3);
    assert!(fixture.requests.lock().unwrap().iter().all(|request| request.host() != "openrouter.ai"));
    let rows = engine.spend_log(fixture_time().date_naive()).unwrap();
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().all(|row| row.status == SpendStatus::Pending && row.provider_task_id.is_some()));
}

#[tokio::test]
async fn fal_acknowledgment_retains_its_id_when_either_queue_address_is_missing() {
    for missing in ["status_url", "response_url"] {
        let fixture = Fixture::new(move |seen| {
            if seen.paid() && seen.path == "/fixture/paint" {
                let mut handle = json!({"request_id":FAL_JOB,
                    "status_url":"https://queue.fal.run/requests/job/status","response_url":"https://queue.fal.run/requests/job"});
                handle.as_object_mut().unwrap().remove(missing);
                return Reply::json("200 OK", handle);
            }
            usual(seen)
        });
        let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Fal, Some(KEY_VALUE)).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let ledger = fixture_ledger(dir.path(), 30_000);
        let engine = authorized(catalog, &fixture, Arc::clone(&ledger));
        engine.load(&set(FAL), &BUDGET).unwrap();
        check_code(engine.run(&request(FAL), &CancelFlag::new(), &mut Record::default()).unwrap_err(), "invalid queue address");
        let day = fixture_time().date_naive();
        let rows = engine.spend_log(day).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].status, rows[0].actual_microusd), (SpendStatus::Pending, None));
        assert_eq!(rows[0].provider_task_id, Some(Uuid::parse_str(FAL_JOB).unwrap()));
        assert_eq!(fixture.paid(), 1);
        assert!(fixture.requests.lock().unwrap().iter().all(|seen| !seen.path.starts_with("/requests/")));
        ledger.reconcile(rows[0].id, Some(30_000)).unwrap();
        assert_eq!(engine.spend_log(day).unwrap()[0].status, SpendStatus::Settled);
    }
}

#[tokio::test]
async fn fal_abandon_cancels_the_validated_job_and_queue_replies_are_bounded() {
    let cancel = CancelFlag::new();
    let remote_stop = cancel.clone();
    let submissions = AtomicUsize::new(0);
    let fixture = Fixture::new(move |request| match (request.method.as_str(), request.path.as_str()) {
        ("POST", "/fixture/paint") => {
            submissions.fetch_add(1, Ordering::SeqCst);
            usual(request)
        }
        ("GET", "/requests/job/status") if submissions.load(Ordering::SeqCst) == 1 => Reply {
            status: "200 OK", mime: "application/json",
            body: ReplyBody::AbandonInFlight(remote_stop.clone()), cancel_after_flush: None,
        },
        ("PUT", "/requests/job/cancel") => {
            assert_eq!(request.host(), "queue.fal.run");
            assert_eq!(request.auth(), Some("Key fixture-key"));
            Reply::json("202 Accepted", json!({"status":"CANCELLATION_REQUESTED"}))
        }
        ("GET", "/requests/job/status") if submissions.load(Ordering::SeqCst) == 2 => Reply {
            status: "200 OK", mime: "application/json",
            body: ReplyBody::Oversized(MAX_SUBMISSION_JSON_BYTES + 1), cancel_after_flush: None,
        },
        ("GET", "/requests/job") => Reply {
            status: "200 OK", mime: "application/json",
            body: ReplyBody::Oversized(MAX_SUBMISSION_JSON_BYTES + 1), cancel_after_flush: None,
        },
        _ => usual(request),
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Fal, Some(KEY_VALUE)).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
    engine.load(&set(FAL), &BUDGET).unwrap();
    let request = request(FAL);
    let mut sink = Record::default();
    assert_eq!(engine.run(&request, &cancel, &mut sink).unwrap_err(), EngineError::Cancelled);
    for _ in 0..2 {
        check_code(engine.run(&request, &CancelFlag::new(), &mut sink).unwrap_err(), "response too large");
    }
    assert_eq!(fixture.paid(), 3);
    let requests = fixture.requests.lock().unwrap();
    assert_eq!(requests.iter().filter(|request| request.method == "PUT").count(), 1);
    assert_eq!(requests.iter().filter(|request| request.path == "/requests/job").count(), 1);
    let rows = engine.spend_log(fixture_time().date_naive()).unwrap();
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().all(|row| row.status == SpendStatus::Pending && row.actual_microusd.is_none()));
}

#[tokio::test]
async fn fal_abandon_without_a_cancel_url_reports_unconfirmed_cancellation() {
    let cancel = CancelFlag::new();
    let remote_stop = cancel.clone();
    let fixture = Fixture::new(move |seen| match (seen.method.as_str(), seen.path.as_str()) {
        ("POST", "/fixture/paint") => Reply::json("200 OK", json!({"request_id":FAL_JOB,
            "status_url":"https://queue.fal.run/requests/job/status","response_url":"https://queue.fal.run/requests/job"})),
        ("GET", "/requests/job/status") => Reply {
            status: "200 OK", mime: "application/json",
            body: ReplyBody::AbandonInFlight(remote_stop.clone()), cancel_after_flush: None,
        },
        _ => usual(seen),
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Fal, Some(KEY_VALUE)).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 30_000));
    engine.load(&set(FAL), &BUDGET).unwrap();
    check_code(engine.run(&request(FAL), &cancel, &mut Record::default()).unwrap_err(), "cancellation not confirmed");
    let rows = engine.spend_log(fixture_time().date_naive()).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0].status, rows[0].actual_microusd), (SpendStatus::Pending, None));
    assert_eq!(rows[0].provider_task_id, Some(Uuid::parse_str(FAL_JOB).unwrap()));
    assert_eq!(fixture.paid(), 1);
    assert!(fixture.requests.lock().unwrap().iter().all(|seen| seen.method != "PUT"));
}

#[test]
fn retry_after_accepts_delta_seconds_and_http_dates() {
    let now = fixture_time();
    assert_eq!(retry_after(" 120 ", now), Some(Duration::from_secs(120)));
    assert_eq!(retry_after("Wed, 02 Dec 2026 12:00:05 GMT", now), Some(Duration::from_secs(5)));
    assert_eq!(retry_after("Wed, 02 Dec 2026 11:59:00 GMT", now), Some(Duration::ZERO));
    assert_eq!(retry_after("invalid", now), None);
}

#[tokio::test]
async fn accepted_queue_jobs_retry_transient_reads_without_resubmitting() {
    let fal_throttled = Mutex::new(None::<Instant>);
    let fal_result = AtomicUsize::new(0);
    let runware_reads = AtomicUsize::new(0);
    let fixture = Fixture::new(move |seen| match seen.path.as_str() {
        "/docs/models/fixture/schema.json" => {
            let mut schema = runware_schema();
            schema["components"]["schemas"]["RequestBody"]["items"]["properties"]["deliveryMethod"] = json!({"enum":["async"]});
            Reply::json("200 OK", schema)
        }
        "/requests/job/status" => {
            let mut throttled = fal_throttled.lock().unwrap();
            if let Some(started) = *throttled {
                assert!(started.elapsed() >= Duration::from_secs(5));
                return usual(seen);
            }
            *throttled = Some(Instant::now());
            Reply {
                status: "429 Too Many Requests", mime: "application/json",
                body: ReplyBody::RetryAfter("5"), cancel_after_flush: None,
            }
        }
        "/requests/job" if fal_result.fetch_add(1, Ordering::SeqCst) == 0 =>
            Reply::json("503 Service Unavailable", json!({"detail":"Try again"})),
        "/v1" if seen.body[0]["taskType"] == "imageInference" => {
            let task = &seen.body[0];
            assert_eq!(task["deliveryMethod"], "async");
            Reply::json("200 OK", json!({"data":[{"taskUUID":task["taskUUID"],"status":"processing"}]}))
        }
        "/v1" if seen.body[0]["taskType"] == "getResponse" => {
            assert_eq!(seen.auth(), Some("Bearer fixture-key"));
            match runware_reads.fetch_add(1, Ordering::SeqCst) {
                0 => Reply {
                    status: "200 OK", mime: "application/json",
                    body: ReplyBody::Disconnect, cancel_after_flush: None,
                },
                attempt @ (1 | 2) => Reply::json("200 OK", json!({"errors":[{
                    "taskUUID":seen.body[0]["taskUUID"],
                    "code":if attempt == 1 {"rateLimitExceeded"} else {"serviceUnavailable"}
                }]})),
                _ => Reply::json("200 OK", json!({"data":[{
                    "taskUUID":seen.body[0]["taskUUID"],"status":"success","imageURL":CDN,"cost":0.02
                }]})),
            }
        }
        _ => usual(seen),
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
    let catalog = fixture.refresh(&catalog, Provider::Fal, Some(KEY_VALUE)).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 50_000));
    for family in [RUNWARE, FAL] {
        engine.load(&set(family), &BUDGET).unwrap();
        let output = engine.run(&request(family), &CancelFlag::new(), &mut Record::default()).unwrap();
        assert_eq!((output.image.width, output.image.height), (64, 64));
    }
    let rows = engine.spend_log(fixture_time().date_naive()).unwrap();
    assert_eq!(rows.iter().map(|row| (row.status, row.actual_microusd)).collect::<Vec<_>>(), [
        (SpendStatus::Settled, Some(20_000)), (SpendStatus::Pending, None),
    ]);
    assert_eq!(fixture.paid(), 2);
    let requests = fixture.requests.lock().unwrap();
    assert_eq!(requests.iter().filter(|seen| seen.path == "/requests/job/status").count(), 2);
    assert_eq!(requests.iter().filter(|seen| seen.path == "/requests/job").count(), 2);
    let task_id = &requests.iter().find(|seen| seen.path == "/v1" && seen.paid()).unwrap().body[0]["taskUUID"];
    let polls: Vec<_> = requests.iter().filter(|seen| seen.body[0]["taskType"] == "getResponse").collect();
    assert_eq!(polls.len(), 4);
    assert!(polls.iter().all(|seen| &seen.body[0]["taskUUID"] == task_id));
}

#[tokio::test]
async fn runware_async_poll_distinguishes_free_results_from_missing_cost_and_bounds_replies() {
    let submissions = AtomicUsize::new(0);
    let fixture = Fixture::new(move |request| match request.path.as_str() {
        "/docs/models/fixture/schema.json" => {
            let mut schema = runware_schema();
            schema["components"]["schemas"]["RequestBody"]["items"]["properties"]["deliveryMethod"] = json!({"enum":["async"]});
            Reply::json("200 OK", schema)
        }
        "/v1" => {
            assert_eq!(request.auth(), Some("Bearer fixture-key"));
            let task = &request.body[0];
            let id = &task["taskUUID"];
            if task["taskType"] == "imageInference" {
                assert_eq!(task["deliveryMethod"], "async");
                submissions.fetch_add(1, Ordering::SeqCst);
                return Reply::json("200 OK", json!({"data":[{"taskUUID":id,"status":"processing"}]}));
            }
            assert_eq!(task["taskType"], "getResponse");
            match submissions.load(Ordering::SeqCst) {
                1 => Reply::json("200 OK", json!({"data":[{"taskUUID":id,"status":"success","imageURL":CDN,"cost":0}]})),
                2 => Reply::json("200 OK", json!({"data":[{"taskUUID":id,"status":"success","imageURL":CDN}]})),
                3 => Reply {
                    status: "200 OK", mime: "application/json",
                    body: ReplyBody::Oversized(MAX_SUBMISSION_JSON_BYTES + 1), cancel_after_flush: None,
                },
                _ => panic!("poll did not correspond to a submission"),
            }
        }
        _ => usual(request),
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
    engine.load(&set(RUNWARE), &BUDGET).unwrap();
    let request = request(RUNWARE);
    let mut sink = Record::default();
    let output = engine.run(&request, &CancelFlag::new(), &mut sink).unwrap();
    assert_eq!((output.image.width, output.image.height), (64, 64));
    check_code(engine.run(&request, &CancelFlag::new(), &mut sink).unwrap_err(), "cloud_cost_pending");
    check_code(engine.run(&request, &CancelFlag::new(), &mut sink).unwrap_err(), "response too large");
    let rows = engine.spend_log(fixture_time().date_naive()).unwrap();
    assert_eq!(rows.iter().map(|row| (row.status, row.actual_microusd)).collect::<Vec<_>>(), [
        (SpendStatus::Settled, Some(0)), (SpendStatus::Pending, None), (SpendStatus::Pending, None),
    ]);
    let requests = fixture.requests.lock().unwrap();
    let submitted = requests.iter().filter(|request| request.paid());
    let polled = requests.iter().filter(|request| request.body[0]["taskType"] == "getResponse");
    assert!(submitted.zip(polled).all(|(submit, poll)| submit.body[0]["taskUUID"] == poll.body[0]["taskUUID"]));
    drop(requests);
    assert_eq!(fixture.paid(), 3);
}

#[test]
fn a_fractional_charge_consumes_a_microdollar_of_the_cap() {
    let fixture = Fixture::new(|request| {
        assert!(request.paid());
        let encoded = base64::engine::general_purpose::STANDARD.encode(png(64, 64));
        Reply::json("200 OK", json!({"data":[{"b64_json":encoded}],"usage":{"cost":0.0000002}}))
    });
    let catalog = openrouter_snapshot(json!([{"unit":"output","amount":0.0000002}]));
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 1));
    engine.load(&set(OPENROUTER), &BUDGET).unwrap();
    let request = request(OPENROUTER);
    assert_eq!(engine.estimate(&request).unwrap().estimated_microusd, Some(1));
    engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap();
    check_code(engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap_err(), "cloud_daily_cap");
    assert_eq!(fixture.paid(), 1);
    assert_eq!(engine.spend_log(fixture_time().date_naive()).unwrap()[0].actual_microusd, Some(1));
}

#[test]
fn two_matching_decimal_quotes_and_charges_fit_the_exact_cap() {
    let fixture = Fixture::new(|request| {
        assert!(request.paid());
        let encoded = base64::engine::general_purpose::STANDARD.encode(png(64, 64));
        Reply::json("200 OK", json!({"data":[{"b64_json":encoded}],"usage":{"cost":0.000123}}))
    });
    let catalog = openrouter_snapshot(json!([{"unit":"output","amount":0.000123}]));
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 246));
    engine.load(&set(OPENROUTER), &BUDGET).unwrap();
    let request = request(OPENROUTER);
    assert_eq!(engine.estimate(&request).unwrap().estimated_microusd, Some(123));
    for _ in 0..2 {
        engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap();
    }
    check_code(engine.run(&request, &CancelFlag::new(), &mut Record::default()).unwrap_err(), "cloud_daily_cap");
    assert_eq!(fixture.paid(), 2);
    for row in engine.spend_log(fixture_time().date_naive()).unwrap() {
        assert_eq!((row.estimated_microusd, row.actual_microusd), (Some(123), Some(123)));
    }
}

#[tokio::test]
async fn fal_refresh_reads_the_final_cursor_and_refuses_a_broken_chain() {
    let broken = Arc::new(AtomicUsize::new(0));
    let leave_more = broken.clone();
    let fixture = Fixture::new(move |request| {
        let prefix = "/v1/models?limit=12&status=active&category=text-to-image";
        if let Some(suffix) = request.path.strip_prefix(prefix) {
            let next = match suffix {
                "" => "page2",
                "&cursor=page2" => "page3",
                "&cursor=page3" => "page4",
                "&cursor=page4" if leave_more.load(Ordering::SeqCst) != 0 => "page4",
                "&cursor=page4" => {
                    return Reply::json("200 OK", json!({"has_more":false,"models":[{
                        "endpoint_id":"fixture/paint","metadata":{"category":"text-to-image","status":"active"}
                    }]}));
                }
                _ => panic!("unexpected cursor"),
            };
            return Reply::json("200 OK", json!({"models":[],"has_more":true,"next_cursor":next}));
        }
        usual(request)
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Fal, None).await.unwrap();
    assert!(catalog.form(FAL).is_ok());
    let before = catalog.to_snapshot().unwrap();
    broken.store(1, Ordering::SeqCst);
    assert_eq!(fixture.refresh(&catalog, Provider::Fal, None).await.err(),
        Some(CloudError::ProviderFailed(Provider::Fal, "repeated catalogue cursor")));
    assert_eq!(catalog.to_snapshot().unwrap(), before);
}

#[tokio::test]
async fn fal_balance_reports_invalid_credentials_but_allows_no_billing_access() {
    let calls = AtomicUsize::new(0);
    let fixture = Fixture::new(move |request| {
        assert_eq!(request.path, "/v1/account/billing?expand=credits");
        assert_eq!(request.auth(), Some("Key fixture-key"));
        let status = if calls.fetch_add(1, Ordering::SeqCst) == 0 { "401 Unauthorized" } else { "403 Forbidden" };
        Reply::json(status, json!({"detail":KEY_VALUE}))
    });
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(CloudCatalog::default(), &fixture, fixture_ledger(dir.path(), 0));
    assert_eq!(engine.balance(Provider::Fal).await.unwrap_err(), CloudError::ProviderFailed(Provider::Fal, "authentication"));
    assert_eq!(engine.balance(Provider::Fal).await.unwrap().remaining_usd, None);
}

#[tokio::test]
async fn runware_schema_defaults_and_shared_adapter_contract() {
    let fixture = Fixture::new(|request| match request.path.as_str() {
        "/docs/models/fixture/schema.json" => {
            let mut schema = runware_schema();
            let properties = &mut schema["components"]["schemas"]["RequestBody"]["items"]["properties"];
            for axis in ["width", "height"] {
                properties[axis] = json!({"type":"integer","minimum":96,"maximum":2048,"multipleOf":48});
            }
            properties["steps"] = json!({"type":"integer","minimum":1,"maximum":99,"default":4});
            Reply::json("200 OK", schema)
        }
        "/v1" => {
            assert_eq!(request.auth(), Some("Bearer fixture-key"));
            let task = &request.body[0];
            assert_eq!(task["width"], 96);
            assert_eq!(task["height"], 96);
            assert!(task["steps"].is_u64());
            let seed = task["seed"].as_u64().unwrap();
            Reply::json("200 OK", json!({"data":[{
                "taskUUID":task["taskUUID"],"imageURL":format!("{CDN}?seed={seed}"),"cost":0.02
            }]}))
        }
        "/result.png?seed=17" | "/result.png?seed=18" => {
            assert_eq!(request.auth(), None);
            let value = if request.path.ends_with("17") { 17 } else { 18 };
            Reply {
                status: "200 OK", mime: "image/png",
                body: ReplyBody::Bytes(png_with_value(96, 96, value)), cancel_after_flush: None,
            }
        }
        _ => usual(request),
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
    let model_set = set(RUNWARE);
    let manifest = engine.describe();
    let defaults = &manifest.family(RUNWARE).unwrap().defaults;
    assert_eq!((defaults.width, defaults.height), (1008, 1008));
    let default_request = Request::new(RUNWARE, Operation::Create, PROMPT, defaults.width, defaults.height, defaults.steps, 17);
    engine.plan(&model_set, &default_request, &BUDGET).unwrap();
    let request = Request::new(RUNWARE, Operation::Create, PROMPT, 96, 96, 4, 17);
    art_engine_testkit::check(&engine, &model_set, &request);
}

#[tokio::test]
async fn runware_finds_a_step_aligned_default_at_the_intersection_of_size_constraints() {
    const IMPOSSIBLE: &str = "cloud:runware:fixture:1@2";
    let fixture = Fixture::new(|seen| match seen.path.as_str() {
        "/docs/models/index.json" => Reply::json("200 OK", json!([
            {"air":"fixture:1@1","name":"Feasible","capabilities":["text-to-image"],
                "schema":"https://runware.ai/docs/models/fixture/schema.json"},
            {"air":"fixture:1@2","name":"Impossible","capabilities":["text-to-image"],
                "schema":"https://runware.ai/docs/models/impossible/schema.json"}
        ])),
        "/docs/models/fixture/schema.json" | "/docs/models/impossible/schema.json" => {
            let impossible = seen.path.contains("/impossible/");
            let mut schema = runware_schema();
            let task = &mut schema["components"]["schemas"]["RequestBody"]["items"];
            task["properties"]["width"] = json!({"type":"integer","minimum":64,"maximum":2048,"multipleOf":16,"default":1024});
            task["properties"]["height"] = json!({"type":"integer","minimum":64,
                "maximum":if impossible { 900 } else { 2048 },"multipleOf":16,"default":1024});
            if impossible {
                task["properties"]["model"]["const"] = json!("fixture:1@2");
            }
            task["x-constraints"] = json!([
                {"operation":"ratio","parameters":["width","height"],"minimum":1.30,"maximum":1.35},
                {"operation":"ratio","parameters":["height","width"],"minimum":0.74,"maximum":0.77},
                {"operation":"area","parameters":["width","height"],"minimum":1_200_000,"maximum":1_300_000}
            ]);
            Reply::json("200 OK", schema)
        }
        _ => usual(seen),
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
    assert!(catalog.form(IMPOSSIBLE).unwrap().display_only_reason.is_some());
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
    let manifest = engine.describe();
    assert!(manifest.family(IMPOSSIBLE).is_none());
    let defaults = &manifest.family(RUNWARE).unwrap().defaults;
    assert_eq!((defaults.width % 16, defaults.height % 16), (0, 0));
    assert!((1.30..=1.35).contains(&(f64::from(defaults.width) / f64::from(defaults.height))));
    assert!((1_200_000..=1_300_000).contains(&(defaults.width * defaults.height)));

    let model_set = set(RUNWARE);
    let mut request = Request::new(RUNWARE, Operation::Create, PROMPT, defaults.width, defaults.height, defaults.steps, 17);
    engine.plan(&model_set, &request, &BUDGET).unwrap();
    request.width = 1280;
    request.height = 960;
    engine.plan(&model_set, &request, &BUDGET).unwrap();
    request.width += 1;
    assert!(matches!(engine.plan(&model_set, &request, &BUDGET), Err(EngineError::GeometryRefused { .. })));
    assert_eq!(fixture.paid(), 0);
}

#[tokio::test]
async fn runware_defaults_and_alternatives_honor_task_composition() {
    for with_presets in [false, true] {
        let fixture = Fixture::new(move |seen| {
            if seen.path == "/docs/models/fixture/schema.json" {
                let mut schema = runware_schema();
                let task = &mut schema["components"]["schemas"]["RequestBody"]["items"];
                task["allOf"] = json!([
                    {"properties":{"width":{"const":128},"seed":{"maximum":90}}},
                    {"not":{"properties":{"width":{"const":128},"height":{"const":64}}}},
                    {"not":{"properties":{"width":{"const":128},"seed":{"const":18}}}}
                ]);
                if with_presets {
                    task["oneOf"] = json!([
                        {"properties":{"width":{"const":64},"height":{"const":128}}},
                        {"properties":{"width":{"const":128},"height":{"const":128}}}
                    ]);
                }
                return Reply::json("200 OK", schema);
            }
            usual(seen)
        });
        let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
        let manifest = engine.describe();
        let defaults = &manifest.family(RUNWARE).unwrap().defaults;
        assert_eq!((defaults.width, defaults.height), (128, 128));
        let model_set = set(RUNWARE);
        let mut request = request(RUNWARE);
        request.width = defaults.width;
        request.height = defaults.height;
        engine.plan(&model_set, &request, &BUDGET).unwrap();
        request.height = 64;
        let Err(EngineError::GeometryRefused { alternative, .. }) = engine.plan(&model_set, &request, &BUDGET) else {
            panic!("Runware returned no valid size alternative");
        };
        assert_eq!((alternative.width, alternative.height), (128, 128));
        request.seed = 18;
        check_code(engine.plan(&model_set, &request, &BUDGET).unwrap_err(), "cloud_invalid");
        assert_eq!(fixture.paid(), 0);
    }
}

#[tokio::test]
async fn runware_refresh_keeps_incompatible_models_display_only() {
    let fixture = Fixture::new(|seen| match seen.path.as_str() {
        "/docs/models/index.json" => Reply::json("200 OK", json!([
            {"air":"fixture:1@1","name":"Usable","capabilities":["text-to-image"],
                "schema":"https://runware.ai/docs/models/fixture/schema.json"},
            {"air":"fixture:1@2","name":"Oversized","capabilities":["text-to-image"],
                "schema":"https://runware.ai/docs/models/oversized/schema.json"},
            {"air":"fixture:1@3","name":"Incompatible","capabilities":["text-to-image"],
                "schema":"https://runware.ai/docs/models/incompatible/schema.json"},
            {"air":"fixture:1@4","name":"Nested count","capabilities":["text-to-image"],
                "schema":"https://runware.ai/docs/models/nested/schema.json"}
        ])),
        "/docs/models/oversized/schema.json" | "/docs/models/incompatible/schema.json"
        | "/docs/models/nested/schema.json" => {
            let mut schema = runware_schema();
            let task = &mut schema["components"]["schemas"]["RequestBody"]["items"];
            match seen.path.as_str() {
                "/docs/models/oversized/schema.json" => {
                    task["properties"]["model"]["const"] = json!("fixture:1@2");
                    task["x-constraints"] = json!([
                        {"operation":"area","parameters":["width","height"],"minimum":25_000_000}
                    ]);
                }
                "/docs/models/incompatible/schema.json" => {
                    task["properties"]["model"]["const"] = json!("fixture:1@3");
                    for axis in ["width", "height"] {
                        task["properties"][axis] = json!({"type":"integer","minimum":1,"maximum":4096});
                    }
                    task["not"] = json!({"properties":{"width":{"type":"integer"},"height":{"type":"integer"}}});
                }
                _ => {
                    task["properties"]["model"]["const"] = json!("fixture:1@4");
                    task["properties"]["settings"] = json!({"$ref":"#/components/schemas/Settings"});
                    schema["components"]["schemas"]["Settings"] = json!({
                        "type":"object","properties":{"num_images":{"type":"integer","default":2}}
                    });
                }
            }
            Reply::json("200 OK", schema)
        }
        _ => usual(seen),
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
    assert_eq!(catalog.form(RUNWARE).unwrap().operations, [Operation::Create]);
    for model in ["cloud:runware:fixture:1@2", "cloud:runware:fixture:1@3", "cloud:runware:fixture:1@4"] {
        let form = catalog.form(model).unwrap();
        assert!(form.operations.is_empty());
        assert!(form.display_only_reason.is_some());
    }
    assert_eq!(fixture.paid(), 0);
}

#[tokio::test]
async fn runware_chooses_dimensions_using_published_steps_and_guidance() {
    let fixture = Fixture::new(|seen| {
        if seen.path != "/docs/models/fixture/schema.json" { return usual(seen); }
        let mut schema = runware_schema();
        let task = &mut schema["components"]["schemas"]["RequestBody"]["items"];
        task["properties"]["steps"] = json!({"type":"integer","minimum":1,"maximum":10,"default":4});
        task["properties"]["CFGScale"] = json!({"type":"number","minimum":1,"maximum":10,"default":3.5});
        task["allOf"] = json!([
            {"if":{"properties":{"steps":{"const":4}}},"then":{"properties":{"width":{"const":128}}}},
            {"if":{"properties":{"CFGScale":{"const":3.5}}},"then":{"properties":{"height":{"const":128}}}}
        ]);
        Reply::json("200 OK", schema)
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
    let manifest = engine.describe();
    let defaults = &manifest.family(RUNWARE).unwrap().defaults;
    assert_eq!((defaults.width, defaults.height, defaults.steps, defaults.guidance), (128, 128, 4, Some(3.5)));
    let mut request = Request::new(RUNWARE, Operation::Create, PROMPT, defaults.width, defaults.height, defaults.steps, 17);
    request.guidance = defaults.guidance;
    engine.plan(&set(RUNWARE), &request, &BUDGET).unwrap();
    assert_eq!(fixture.paid(), 0);
}

#[tokio::test]
async fn fal_validates_custom_dimensions_against_all_size_branches() {
    let fixture = Fixture::new(|seen| {
        if !seen.path.contains("expand=openapi-3.0") { return usual(seen); }
        let mut schema = fal_schema();
        let size = schema.pointer_mut("/models/0/openapi/paths/~1test/post/requestBody/content/application~1json/schema/properties/image_size/anyOf")
            .unwrap().as_array_mut().unwrap();
        size.push(json!({"type":"object","required":["width","height"],"properties":{
            "width":{"type":"integer","minimum":256,"maximum":512,"multipleOf":64},
            "height":{"type":"integer","minimum":256,"maximum":512,"multipleOf":64}
        }}));
        Reply::json("200 OK", schema)
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Fal, None).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
    let model = set(FAL);
    let mut request = request(FAL);
    engine.plan(&model, &request, &BUDGET).unwrap();
    request.width = 256;
    request.height = 320;
    engine.plan(&model, &request, &BUDGET).unwrap();
    request.height = 128;
    assert!(matches!(engine.plan(&model, &request, &BUDGET), Err(EngineError::GeometryRefused { .. })));
    assert_eq!(fixture.paid(), 0);
}

#[tokio::test]
async fn openrouter_requires_the_combined_source_and_reference_minimum() {
    let fixture = Fixture::new(|seen| {
        if seen.path != "/api/v1/images/models" { return usual(seen); }
        Reply::json("200 OK", json!({"data":[{
            "id":"fixture/paint","supported_parameters":{
                "seed":true,"size":{"values":["64x64"]},
                "input_references":{"type":"range","min":2,"max":3}
            }
        }]}))
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Openrouter, None).await.unwrap();
    let catalog = CloudCatalog::from_snapshot(&catalog.to_snapshot().unwrap()).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
    let model = set(OPENROUTER);
    let mut request = request(OPENROUTER);
    check_code(engine.plan(&model, &request, &BUDGET).unwrap_err(), "cloud_invalid");
    request.operation = Operation::Edit;
    request.source = Some(art_engine_api::Source { image: Pixels::filled(8, 8, 3, 0), strength: 1.0 });
    check_code(engine.plan(&model, &request, &BUDGET).unwrap_err(), "cloud_invalid");
    request.references.push(art_engine_api::Reference { image: Pixels::filled(8, 8, 3, 0), weight: 1.0 });
    engine.plan(&model, &request, &BUDGET).unwrap();
    assert_eq!(fixture.paid(), 0);
}

#[tokio::test]
async fn runware_accepts_sizes_from_a_range_alternative_alongside_a_preset() {
    let fixture = Fixture::new(|seen| {
        if seen.path == "/docs/models/fixture/schema.json" {
            let mut schema = runware_schema();
            let task = &mut schema["components"]["schemas"]["RequestBody"]["items"];
            for axis in ["width", "height"] {
                task["properties"][axis] = json!({"type":"integer","minimum":64,"maximum":128,"default":64});
            }
            task["anyOf"] = json!([
                {"properties":{"width":{"const":64},"height":{"const":64}}},
                {"properties":{"width":{"minimum":96,"multipleOf":32},"height":{"minimum":96,"multipleOf":32}}}
            ]);
            return Reply::json("200 OK", schema);
        }
        usual(seen)
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
    let model_set = set(RUNWARE);
    let mut request = request(RUNWARE);
    engine.plan(&model_set, &request, &BUDGET).unwrap();
    request.width = 96;
    request.height = 128;
    engine.plan(&model_set, &request, &BUDGET).unwrap();
    request.width = 64;
    assert!(matches!(engine.plan(&model_set, &request, &BUDGET), Err(EngineError::GeometryRefused { .. })));
    assert_eq!(fixture.paid(), 0);
}

#[tokio::test]
async fn fal_size_alternatives_must_validate_with_the_same_seed() {
    let fixture = Fixture::new(|seen| {
        if seen.path.contains("expand=openapi-3.0") {
            let mut schema = fal_schema();
            let task = schema.pointer_mut("/models/0/openapi/paths/~1test/post/requestBody/content/application~1json/schema").unwrap();
            task["if"] = json!({"properties":{"seed":{"const":17}}});
            task["then"] = json!({"properties":{"image_size":{"properties":{"width":{"const":128}}}}});
            return Reply::json("200 OK", schema);
        }
        usual(seen)
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Fal, Some(KEY_VALUE)).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
    let model_set = set(FAL);
    let mut request = request(FAL);
    request.width = 96;
    check_code(engine.plan(&model_set, &request, &BUDGET).unwrap_err(), "cloud_invalid");
    request.seed = 18;
    let Err(EngineError::GeometryRefused { alternative, .. }) = engine.plan(&model_set, &request, &BUDGET) else {
        panic!("Fal returned no usable size alternative");
    };
    request.width = alternative.width;
    request.height = alternative.height;
    engine.plan(&model_set, &request, &BUDGET).unwrap();
    assert_eq!(fixture.paid(), 0);
}

#[tokio::test]
async fn runware_refresh_does_not_fetch_the_schema_for_a_video_only_upscaler() {
    const VIDEO: &str = "/docs/models/bfl-flux-video-upscale/schema.json";
    const IMAGE: &str = "/docs/models/real-esrgan/schema.json";
    let fixture = Fixture::new(|seen| match seen.path.as_str() {
        "/docs/models/index.json" => Reply::json("200 OK", json!([
            {"id":"bfl-flux-video-upscale","air":"bfl:flux@video-upscale","name":"FLUX Video Upscale",
                "status":"live","capabilities":["video-to-video","upscale","checkpoint"],"creator":"Black Forest Labs",
                "schema":format!("https://runware.ai{VIDEO}")},
            {"id":"real-esrgan","air":"runware:504@1","name":"Real-ESRGAN","status":"live",
                "capabilities":["image-to-image","upscale","checkpoint"],"schema":format!("https://runware.ai{IMAGE}")}
        ])),
        VIDEO => Reply::json("403 Forbidden", json!({"detail":"Video schema unavailable"})),
        IMAGE => {
            let mut schema = runware_schema();
            let task = &mut schema["components"]["schemas"]["RequestBody"]["items"];
            task["required"] = json!(["taskType","taskUUID","model","imageURL","upscaleFactor","width","height","seed"]);
            let properties = &mut task["properties"];
            properties["taskType"]["const"] = json!("imageUpscale");
            properties["model"]["const"] = json!("runware:504@1");
            properties["imageURL"] = json!({"type":"string","format":"uri"});
            properties["upscaleFactor"] = json!({"type":"integer","minimum":2,"maximum":4});
            Reply::json("200 OK", schema)
        }
        _ => usual(seen),
    });
    let catalog = fixture.refresh(&CloudCatalog::default(), Provider::Runware, None).await.unwrap();
    assert_eq!(catalog.form("cloud:runware:runware:504@1").unwrap().operations, [Operation::Upscale]);
    assert!(matches!(catalog.form("cloud:runware:bfl:flux@video-upscale"), Err(CloudError::Invalid)));
    let captured = fixture.requests.lock().unwrap();
    assert!(captured.iter().any(|seen| seen.path == IMAGE));
    assert!(captured.iter().all(|seen| seen.path != VIDEO));
}

#[test]
fn ledger_serializes_concurrent_reservation_reopen_rollover_and_reconciliation() {
    let dir = tempfile::tempdir().unwrap();
    let time = Arc::new(Mutex::new(Utc.with_ymd_and_hms(2026, 12, 2, 23, 59, 59).unwrap()));
    let day = time.lock().unwrap().date_naive();
    let next_day = day.succ_opt().unwrap();
    let open = || {
        let time = time.clone();
        SpendLedger::with_clock(dir.path(), 10, move || *time.lock().unwrap()).unwrap()
    };
    let quote = Quote { estimated_microusd: Some(10), exact: true };
    let reserve = |ledger: &SpendLedger| ledger.reserve(Provider::Runware, "fixture:1@1", quote, None);
    let barrier = Barrier::new(2);
    let (first, second) = std::thread::scope(|scope| {
        let launch = || {
            let ledger = open();
            barrier.wait();
            reserve(&ledger)
        };
        let first = scope.spawn(launch);
        let second = scope.spawn(launch);
        (first.join().unwrap(), second.join().unwrap())
    });
    assert!(matches!((&first, &second), (Ok(_), Err(CloudError::DailyCap)) | (Err(CloudError::DailyCap), Ok(_))));
    let id = first.or(second).unwrap();
    let reopened = open();
    assert_eq!(reserve(&reopened), Err(CloudError::DailyCap));
    assert_eq!(reopened.reserve(Provider::Runware, "fixture:1@1", Quote { exact: false, ..quote }, None), Err(CloudError::PriceUnknown));
    *time.lock().unwrap() = Utc.with_ymd_and_hms(2026, 12, 3, 0, 0, 0).unwrap();
    let other = reserve(&reopened).unwrap();
    reopened.record(id, SpendStatus::Pending, None, None).unwrap();
    reopened.reconcile(id, Some(13)).unwrap();
    assert_eq!(reopened.reconcile(id, Some(5)), Err(CloudError::LedgerFailed));
    assert_eq!(reopened.spend_log(day).unwrap()[0].actual_microusd, Some(13));
    assert_eq!(reopened.spend_log(next_day).unwrap()[0].id, other);
    reopened.reconcile(other, None).unwrap();
    let clock = time.clone();
    let uncapped = SpendLedger::with_clock(dir.path(), 0, move || *clock.lock().unwrap()).unwrap();
    uncapped.reserve(Provider::Runware, "fixture:1@1", Quote { exact: false, ..quote }, None).unwrap();
    assert_eq!(reserve(&reopened), Err(CloudError::CostPending));
    assert_eq!(spend::microusd(0.1), Some(1));
    assert_eq!(spend::microusd(f64::NAN), None);
    assert_eq!(spend::microusd(-0.1), None);
    std::fs::write(dir.path().join("cloud-spend.json"), b"corrupt").unwrap();
    assert_eq!(reserve(&reopened), Err(CloudError::LedgerFailed));
    assert!(matches!(SpendLedger::open(dir.path(), 0), Err(CloudError::LedgerFailed)));
}

#[test]
fn edit_maps_source_pixels_only_into_the_provider_media_field() {
    let mut snapshot: Value = serde_json::from_slice(&exact_catalog().to_snapshot().unwrap()).unwrap();
    snapshot["models"][0]["operations"] = json!(["edit"]);
    snapshot["models"][0]["form"]["fields"].as_array_mut().unwrap().push(json!({
        "key":"input_references","label":"Reference images","type":"media","media":"image","min":0,"max":1,"list":true,
        "role":"reference"
    }));
    let catalog = CloudCatalog::from_snapshot(&serde_json::to_vec(&snapshot).unwrap()).unwrap();
    let model = catalog.model(OPENROUTER).unwrap();
    let mut request = request(OPENROUTER);
    request.operation = Operation::Edit;
    request.source = Some(Source { image: Pixels::filled(64, 64, 3, 0), strength: 1.0 });
    let values = model.values(&request).unwrap();
    let body = Value::Object(openrouter::build(model.form(), &values));
    assert!(body.pointer("/input_references/0/image_url/url").unwrap().as_str().unwrap().starts_with("data:image/png;base64,"));
    request.source.as_mut().unwrap().strength = 0.5;
    assert_eq!(model.values(&request), Err(CloudError::Invalid));
}


#[test]
fn decimal_microdollars_round_once_and_reject_invalid_inputs() {
    use spend::Decimal;

    for (input, expected) in [
        ("0.000123", Some(123)),
        ("0.0001231", Some(124)),
        ("1.23E-4", Some(123)),
        ("123e-7", Some(13)),
        ("0e+12", Some(0)),
        ("18446744073709.551615", Some(u64::MAX)),
        ("18446744073709.5516151", None),
        ("-0.01", None),
        ("null", None),
        ("1e-999", None),
        ("12.", None),
        ("340282366920938463463374607431768211456", None),
    ] {
        assert_eq!(Decimal::parse(input).and_then(Decimal::microusd), expected, "{input}");
    }

    let base = Decimal::parse("0.000123").unwrap();
    let area_charge = Decimal::parse("0.0000002").unwrap().checked_mul(25, 1).unwrap();
    let offset = Decimal::parse("0.0000005").unwrap();
    assert_eq!(base.checked_add(area_charge).unwrap().checked_add(offset).unwrap().microusd(), Some(124));
}

#[test]
fn provider_response_keeps_wire_cost_and_sums_only_matching_rows() {
    let openrouter = parse_provider_response(
        br#"{"usage":{"cost":0.000123}}"#,
        Provider::Openrouter,
    ).unwrap();
    let cost = openrouter.pointer("/usage/cost").and_then(Value::as_str);
    assert_eq!(cost, Some("0.000123"));
    assert_eq!(cost.and_then(spend::Decimal::parse).and_then(spend::Decimal::microusd), Some(123));

    let runware = parse_provider_response(
        br#"{"data":[{"taskUUID":"fixture","cost":5e-7},{"taskUUID":"fixture","cost":0.0000005},{"taskUUID":"other","cost":30}]}"#,
        Provider::Runware,
    ).unwrap();
    assert_eq!(runware["data"][0]["cost"], "5e-7");
    let (_, amount) = runware_result(runware_items(&runware, &json!("fixture")));
    assert_eq!(amount.and_then(spend::Decimal::microusd), Some(1));

    for cost in ["null", "-0.01", "\"0.000123\"", "\"unknown\"", "1e-99", "18446744073709.5516151"] {
        let wire = format!(r#"{{"data":[{{"taskUUID":"fixture","cost":{cost}}}]}}"#);
        let runware = parse_provider_response(wire.as_bytes(), Provider::Runware).unwrap();
        let (_, amount) = runware_result(runware_items(&runware, &json!("fixture")));
        assert_eq!(amount.and_then(spend::Decimal::microusd), None);
    }
}

#[test]
fn openrouter_declared_defaults_only_and_verified_seedream_floor() {
    for (id, expected) in [
        ("bytedance-seed/seedream-4.5", vec!["2K", "4K"]),
        ("bytedance-seed/seedream-5-0-flash", vec!["1K", "2K", "4K"]),
    ] {
        let doc = serde_json::to_vec(&json!([{
            "id":id, "architecture":{"input_modalities":["text"],"output_modalities":["image"]},
            "default_parameters":{"temperature":null, "aspect_ratio":"4:3"},
            "supported_parameters":{
                "resolution":{"type":"enum","values":["1K","2K","4K"]},
                "aspect_ratio":{"type":"enum","values":["1:1","4:3"]},
                "output_format":{"type":"enum","values":["png","jpeg"],"default":"jpeg"},
                "quality":{"type":"enum","values":["normal"],"default":"invalid"}
            }
        }])).unwrap();
        let fresh = CloudCatalog::from_openrouter_lists(&doc, &doc).unwrap();
        let loaded = CloudCatalog::from_snapshot(&fresh.to_snapshot().unwrap()).unwrap();
        let fields = loaded.openrouter_forms().pop().unwrap().fields;
        let field = |k: &str| fields.iter().find(|f| f.key == k).unwrap();
        let FieldKind::Select { options } = &field("resolution").kind else { panic!() };
        assert_eq!(options.iter().map(|o| o.value.as_str().unwrap()).collect::<Vec<_>>(), expected);
        assert_eq!(field("resolution").default, None);
        assert_eq!(field("quality").default, None);
        assert_eq!(field("aspect_ratio").default, Some(json!("4:3")));
        assert_eq!(field("output_format").default, Some(json!("jpeg")));
    }
}

fn openrouter_joined_fixture() -> CloudCatalog {
    let general = json!({"data":[
        {"id":"fixture/paint", "architecture":{"input_modalities":["text","image"],"output_modalities":["text","image"]},
         "endpoints":["/api/v1/images","/api/v1/chat/completions"], "supported_parameters":["seed","temperature"],
         "pricing":{"image_output":"0.0000031","other":[42]}},
        {"id":"fixture/paint:batch","architecture":{"input_modalities":["text"],"output_modalities":["image"]},
         "endpoints":["/api/v1/batches"]},
        {"id":"fixture/chat","architecture":{"input_modalities":["text"],"output_modalities":["image","text"]},
         "endpoints":["/api/v1/chat/completions"]},
        {"id":"fixture/text","architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}},
        {"id":"fixture/missing","architecture":{"input_modalities":["text"],"output_modalities":["image"]},
         "endpoints":["/api/v1/images"]}
    ]});
    let specific = json!({"data":[
        {"id":"fixture/paint","architecture":{"input_modalities":["text","image"],"output_modalities":["image"]},
         "supported_parameters":{"aspect_ratio":{"type":"enum","values":["1:1","2:1"]},
         "resolution":{"type":"enum","values":["1K","2K"]},"n":{"type":"range","min":1,"max":3},
         "input_references":{"type":"range","min":0,"max":1}}},
        {"id":"fixture/chat","supported_parameters":{"seed":true}},
        {"id":"fixture/not-selected","architecture":{"input_modalities":["text"],"output_modalities":["image"]},
         "supported_parameters":{}}
    ]});
    CloudCatalog::from_openrouter_lists(&serde_json::to_vec(&general).unwrap(), &serde_json::to_vec(&specific).unwrap()).unwrap()
}

const OPENROUTER_RATES: &[u8] = br#"{"id":"fixture/paint","endpoints":[{"pricing":[
    {"billable":"output_image","unit":"image","cost_usd":"0.01"},
    {"billable":"input_reference","unit":"image","cost_usd":0.002}
]}]}"#;

#[test]
fn openrouter_join_retains_display_only_models_and_rejects_stale_tariffs() {
    let mut catalog = openrouter_joined_fixture();
    assert_eq!(catalog.openrouter_forms().len(), 4);
    assert_eq!(catalog.openrouter_price_ids(), vec!["fixture/paint"]);
    assert!(catalog.form(OPENROUTER).unwrap().display_only_reason.is_some());
    assert!(catalog.prepare_quote(&request(OPENROUTER)).is_err());
    catalog.set_openrouter_prices("fixture/paint", OPENROUTER_RATES).unwrap();
    let mut loaded = CloudCatalog::from_snapshot(&catalog.to_snapshot().unwrap()).unwrap();
    let view = loaded.form(OPENROUTER).unwrap();
    assert!(view.display_only_reason.is_none());
    assert_eq!(view.openrouter_modalities.unwrap(), vec!["text", "image"]);
    assert_eq!(view.operations, vec![Operation::Create, Operation::Edit]);
    assert!(!view.fields.iter().any(|field| matches!(field.key.as_str(), "size" | "seed" | "temperature")));
    assert_eq!(loaded.prepare_quote(&request(OPENROUTER)).unwrap().amount_microusd, 10_000);
    assert!(loaded.set_openrouter_prices("fixture/paint", br#"{"id":"other","endpoints":[{}]}"#).is_err());
    assert!(loaded.prepare_quote(&request(OPENROUTER)).is_err());
    loaded.replace_openrouter(CloudCatalog::default());
    assert!(loaded.openrouter_forms().is_empty());
}

#[test]
fn edit_uses_definitive_input_role_and_uniform_image_schedule() {
    let route = json!({
        "input_image_role":"edit", "input_modalities":[{"type":"text"},{"type":"image"}],
        "supported_parameters":{"input_references":{"min":0,"max":1}},
        "pricing":[{"billable":"output_image","unit":"image","cost_usd":0.01}]
    });
    let load = |endpoints: Value| {
        let mut catalog = openrouter_joined_fixture();
        let payload = json!({"id":"fixture/paint","endpoints":endpoints});
        catalog.set_openrouter_prices("fixture/paint", &serde_json::to_vec(&payload).unwrap()).unwrap();
        CloudCatalog::from_snapshot(&catalog.to_snapshot().unwrap()).unwrap()
    };
    let mut req = request(OPENROUTER);
    req.operation = Operation::Edit;
    req.source = Some(art_engine_api::Source { image: Pixels::filled(256, 256, 3, 0), strength: 1.0 });
    let catalog = load(json!([route]));
    assert_eq!(catalog.prepare_quote(&req).unwrap().amount_microusd, 10_000);
    for (key, value) in [
        ("input_image_role", json!("reference")), ("input_modalities", json!(["text"])),
        ("supported_parameters", json!({})), ("input_image_role", Value::Null),
    ] {
        let mut other = route.clone();
        other[key] = value;
        let catalog = load(json!([route, other]));
        assert_eq!(catalog.form(OPENROUTER).unwrap().operations, vec![Operation::Create]);
        assert!(catalog.prepare_quote(&req).is_err());
    }
    let mut mixed = route.clone();
    mixed["pricing"][0]["cost_usd"] = json!(0.04);
    assert!(load(json!([route, mixed])).prepare_quote(&req).is_err());
    req.references.push(art_engine_api::Reference { image: Pixels::filled(8, 8, 3, 0), weight: 1.0 });
    assert!(catalog.prepare_quote(&req).is_err());
}

#[test]
fn openrouter_does_not_offer_plain_generation_for_required_references_or_svg() {
    let catalog = CloudCatalog::from_openrouter_models(br#"{"data":[
        {"id":"fixture/edit","architecture":{"input_modalities":["text","image"],"output_modalities":["image"]},
         "supported_parameters":{"input_references":{"type":"range","min":1,"max":3}}},
        {"id":"fixture/vector","architecture":{"input_modalities":["text"],"output_modalities":["image"]},
         "supported_parameters":{"output_format":{"type":"enum","values":["svg"]}}},
        {"id":"fixture/only-text","architecture":{"input_modalities":["text"],"output_modalities":["image"]},
         "supported_parameters":{"input_references":{"type":"range","min":0,"max":3}}}
    ]}"#).unwrap();
    assert_eq!(catalog.form("cloud:openrouter:fixture/edit").unwrap().operations, vec![Operation::Edit]);
    assert!(catalog.form("cloud:openrouter:fixture/vector").unwrap().operations.is_empty());
    assert_eq!(catalog.form("cloud:openrouter:fixture/only-text").unwrap().operations, vec![Operation::Create]);
}

#[tokio::test]
async fn openrouter_mock_images_uses_only_advertised_fields_and_keeps_actual_pixels() {
    let fixture = Fixture::new(|seen| {
        assert_eq!(seen.host(), "openrouter.ai");
        assert_eq!(seen.method, "POST");
        assert_eq!(seen.path, "/api/v1/images");
        let mut body = seen.body.clone();
        let refs = body.as_object_mut().unwrap().remove("input_references").unwrap();
        assert_eq!(refs.as_array().unwrap().len(), 1);
        assert_eq!(refs[0]["type"], "image_url");
        assert!(refs[0]["image_url"]["url"].as_str().unwrap().starts_with("data:image/png;base64,"));
        assert_eq!(body, json!({"model":"fixture/paint", "prompt":PROMPT, "n":1, "aspect_ratio":"2:1", "resolution":"1K"}));
        let data = base64::engine::general_purpose::STANDARD.encode(png(128, 64));
        Reply::json("200 OK", json!({"data":[{"b64_json":data, "media_type":"image/png"}], "usage":{"cost":0.012}}))
    });
    let mut catalog = openrouter_joined_fixture();
    catalog.set_openrouter_prices("fixture/paint", OPENROUTER_RATES).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
    engine.load(&set(OPENROUTER), &BUDGET).unwrap();
    let mut req = request(OPENROUTER);
    req.references.push(art_engine_api::Reference { image: Pixels::filled(8, 8, 3, 0), weight: 1.0 });
    req.raw.insert("aspect_ratio".into(), json!("2:1"));
    req.raw.insert("resolution".into(), json!("1K"));
    assert_eq!(engine.prepare_quote(&req).unwrap().amount_microusd, 12_000);
    for (key, value) in [("n", json!(3)), ("seed", json!(1)), ("aspect_ratio", json!("4:5")), ("model", json!("other"))] {
        let mut invalid = req.clone();
        invalid.raw.insert(key.into(), value);
        assert!(engine.prepare_quote(&invalid).is_err());
    }
    assert_eq!(fixture.paid(), 0);
    let output = engine.run(&req, &CancelFlag::new(), &mut Record::default()).unwrap();
    assert_eq!((output.image.width, output.image.height), (128, 64));
    assert_eq!(output.settings["actual_microusd"], 12_000);
    assert_eq!(fixture.paid(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn keeps_images_even_without_reported_usage() {
    let fixture = Fixture::new(|_| {
        let data = base64::engine::general_purpose::STANDARD.encode(png(128, 64));
        Reply::json("200 OK", json!({"data":[{"b64_json":data, "media_type":"image/png"}]}))
    });
    let catalog = openrouter_joined_fixture();
    let mut req = request(OPENROUTER);
    req.raw.insert("aspect_ratio".into(), json!("2:1"));
    req.raw.insert("resolution".into(), json!("1K"));
    let dir = tempfile::tempdir().unwrap();
    let engine = authorized(catalog, &fixture, fixture_ledger(dir.path(), 0));
    engine.load(&set(OPENROUTER), &BUDGET).unwrap();
    let output = engine.run(&req, &CancelFlag::new(), &mut Record::default()).unwrap();
    assert!(!output.settings.contains_key("actual_microusd"));
    assert_eq!(fixture.paid(), 1);
}
