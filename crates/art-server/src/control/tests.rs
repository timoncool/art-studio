use std::{path::Path, sync::{Arc, atomic::{AtomicBool, Ordering}}, time::Duration};

use art_engine_api::{
    validate, CancelFlag, Engine, EngineError, EngineManifest, Fit, Loaded, MemoryBudget, ModelFile, ModelSet,
    Operation, Output, Pixels, Plan, Request, Sink,
};
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, StatusCode},
    response::Response,
    Extension, Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

use super::*;
use crate::{engines::{Engines, Entry}, library, AppState};

const SIDE: u32 = 64;
const PIXELS: usize = (SIDE * SIDE) as usize;

struct Fixture;

impl Preprocessor for Fixture {
    fn map(&self, kind: Kind, source: &Pixels) -> Result<Map, ControlError> {
        let (width, height) = (source.width, source.height);
        let count = (width * height) as usize;
        match kind {
            Kind::Pose => Ok(Map::Image(Pixels::filled(width, height, 3, 71))),
            Kind::Face => Ok(Map::Image(Pixels::filled(width, height, 3, 83))),
            Kind::SoftEdges => Ok(Map::Image(Pixels::filled(width, height, 1, 96))),
            Kind::Depth => {
                let z = |index: usize| {
                    if source.data[0] == 1 {
                        f32::NAN
                    } else if index == 0 {
                        1.0
                    } else {
                        3.0
                    }
                };
                DepthMap::new(width, height, (0..count).map(z).collect()).map(Map::Depth)
            }
            Kind::Canny => {
                let mut edges = Pixels::filled(width, height, 1, 0);
                if source.data[0] != 0 {
                    for row in edges.data.chunks_exact_mut(width as usize) {
                        row[13] = 1;
                    }
                }
                Ok(Map::Image(edges))
            }
            Kind::Lines | Kind::Color => panic!("{kind:?} must be computed by prepare_map"),
        }
    }
}

#[test]
fn quantizes_rgb_and_draws_lines_using_nonzero_canny_votes() {
    let rgb = Pixels::new(2, 1, 3, vec![31, 32, 255, 127, 128, 63]).unwrap();
    assert_eq!(prepare_map(&Fixture, Kind::Color, &rgb).unwrap().data, [0, 32, 224, 96, 128, 32]);
    assert_eq!(prepare_map(&Fixture, Kind::Color, &Pixels::filled(2, 2, 4, 0)), Err(ControlError::Invalid("source (RGB8)")));
    let mut source = Pixels::filled(SIDE, SIDE, 3, 0);
    assert_eq!(prepare_map(&Fixture, Kind::Lines, &source).unwrap(), Pixels::filled(SIDE, SIDE, 1, 0));
    source.data[0] = 255;
    let edges = prepare_map(&Fixture, Kind::Canny, &source).unwrap();
    let lines = prepare_map(&Fixture, Kind::Lines, &source).unwrap();
    assert!((0..SIDE).all(|y| edges.pixel(13, y) == [1] && lines.pixel(13, y) == [255]));
    assert!(lines.data.contains(&0));
    assert_eq!(prepare_map(&Fixture, Kind::Lines, &source).unwrap(), lines);
}

#[test]
fn depth_accepts_only_a_bounded_grid_of_positive_finite_meters() {
    for (width, height, meters) in [
        (0, 1, vec![]), (4_194_305, 1, vec![]), (u32::MAX, u32::MAX, vec![]), (2, 2, vec![1.0]),
        (1, 1, vec![f32::NAN]), (1, 1, vec![f32::INFINITY]), (1, 1, vec![0.0]), (1, 1, vec![-1.0]),
    ] {
        assert!(matches!(DepthMap::new(width, height, meters), Err(ControlError::Invalid(_))));
    }
    assert_eq!(pixel_count(2048, 2048), Some(4_194_304));

    struct FixedDepth;
    impl Preprocessor for FixedDepth {
        fn map(&self, _: Kind, _: &Pixels) -> Result<Map, ControlError> {
            DepthMap::new(2, 1, vec![1.5, 1.5]).map(Map::Depth)
        }
    }
    let source = Pixels::filled(2, 1, 3, 3);
    assert_eq!(prepare_map(&FixedDepth, Kind::Depth, &source).unwrap().data, [255, 255]);
    assert_eq!(prepare_map(&FixedDepth, Kind::Depth, &Pixels::filled(1, 2, 3, 3)), Err(ControlError::Failed("depth")));
}

#[test]
fn viewpoint_identity_and_translation_project_two_planes_with_occlusion() {
    let source = Pixels::new(6, 1, 3, vec![
        10, 0, 0, 20, 0, 0, 0, 30, 0, 0, 40, 0, 0, 0, 50, 0, 0, 60,
    ]).unwrap();
    let depth = DepthMap::new(6, 1, vec![4.0, 4.0, 2.0, 2.0, 4.0, 4.0]).unwrap();
    let calibration = CameraCalibration::new([1.0, 2.0], [2.5, 0.0]).unwrap();

    let neutral = CameraPose::new([0.0; 3], [0.0; 3]).unwrap();
    let identity: ViewpointProjection = project_viewpoint(&source, &depth, calibration, neutral).unwrap();
    assert_eq!(identity.rough, source);
    assert_eq!(identity.depth_meters, [4.0, 4.0, 2.0, 2.0, 4.0, 4.0]);
    assert_eq!(identity.disocclusions, Pixels::filled(6, 1, 1, 0));

    let right = CameraPose::new([4.0, 0.0, 0.0], [0.0; 3]).unwrap();
    let projected = project_viewpoint(&source, &depth, calibration, right).unwrap();
    assert_eq!(projected.rough.data, [
        0, 30, 0, 0, 40, 0, 0, 0, 0, 0, 0, 50, 0, 0, 60, 0, 0, 0,
    ]);
    assert_eq!(projected.depth_meters, [2.0, 2.0, 0.0, 4.0, 4.0, 0.0]);
    assert_eq!(projected.disocclusions.data, [0, 0, 255, 0, 0, 255]);

    let left = CameraPose::new([-4.0, 0.0, 0.0], [0.0; 3]).unwrap();
    let projected = project_viewpoint(&source, &depth, calibration, left).unwrap();
    assert_eq!(projected.rough.data, [
        0, 0, 0, 10, 0, 0, 20, 0, 0, 0, 0, 0, 0, 30, 0, 0, 40, 0,
    ]);
    assert_eq!(projected.depth_meters, [0.0, 4.0, 4.0, 0.0, 2.0, 2.0]);
    assert_eq!(projected.disocclusions.data, [255, 0, 0, 255, 0, 0]);
}

#[test]
fn viewpoint_projects_yaw_and_discards_nonpositive_target_depth() {
    let source = Pixels::new(3, 1, 3, vec![10, 0, 0, 20, 0, 0, 30, 0, 0]).unwrap();
    let depth = DepthMap::new(3, 1, vec![1.0; 3]).unwrap();
    let calibration = CameraCalibration::new([1.0; 2], [1.0, 0.0]).unwrap();
    let yawed = CameraPose::new([0.0; 3], [45.0, 0.0, 0.0]).unwrap();
    let projected = project_viewpoint(&source, &depth, calibration, yawed).unwrap();
    assert_eq!(projected.rough.data, [20, 0, 0, 30, 0, 0, 0, 0, 0]);
    assert!((projected.depth_meters[0] - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-12);
    assert!((projected.depth_meters[1] - std::f64::consts::SQRT_2).abs() < 1e-12);
    assert_eq!(projected.depth_meters[2], 0.0);
    assert_eq!(projected.disocclusions.data, [0, 0, 255]);

    let depth = DepthMap::new(3, 1, vec![1.0, 2.0, 3.0]).unwrap();
    let calibration = CameraCalibration::new([1.0; 2], [2.0, 0.0]).unwrap();
    let forward = CameraPose::new([0.0, 0.0, 2.0], [0.0; 3]).unwrap();
    let projected = project_viewpoint(&source, &depth, calibration, forward).unwrap();
    assert_eq!(projected.rough.data, [0, 0, 0, 0, 0, 0, 30, 0, 0]);
    assert_eq!(projected.depth_meters, [0.0, 0.0, 1.0]);
    assert_eq!(projected.disocclusions.data, [255, 255, 0]);
}

#[test]
fn viewpoint_rejects_invalid_rgb_depth_and_camera() {
    let source = Pixels::filled(2, 1, 3, 7);
    let calibration = CameraCalibration::new([1.0; 2], [0.0; 2]).unwrap();
    let camera = CameraPose::new([0.0; 3], [0.0; 3]).unwrap();
    let depth = DepthMap::new(2, 1, vec![1.0; 2]).unwrap();
    let grayscale = Pixels::filled(2, 1, 1, 7);
    let short_rgb = Pixels { data: vec![7; 5], ..source.clone() };
    for invalid in [&grayscale, &short_rgb] {
        assert_eq!(
            project_viewpoint(invalid, &depth, calibration, camera).unwrap_err(),
            ControlError::Invalid("source (RGB8)"),
        );
    }

    for invalid in [
        DepthMap::new(1, 2, vec![1.0; 2]).unwrap(),
        DepthMap { width: 2, height: 1, meters: vec![1.0] },
    ] {
        assert_eq!(
            project_viewpoint(&source, &invalid, calibration, camera).unwrap_err(),
            ControlError::Invalid("depth.width, depth.height, depth.meters"),
        );
    }
    for z in [0.0, -1.0, f32::NAN, f32::INFINITY] {
        let invalid = DepthMap { width: 2, height: 1, meters: vec![1.0, z] };
        assert_eq!(
            project_viewpoint(&source, &invalid, calibration, camera).unwrap_err(),
            ControlError::Invalid("depth.meters"),
        );
    }
    for (focal, principal) in [
        ([0.0, 1.0], [0.0; 2]),
        ([1.0, 4_194_305.0], [0.0; 2]),
        ([1.0; 2], [f64::NAN, 0.0]),
        ([1.0; 2], [0.0, -4_194_305.0]),
    ] {
        assert_eq!(CameraCalibration::new(focal, principal).unwrap_err(), ControlError::Invalid("camera calibration"));
    }
    for (position, angles) in [
        ([101.0, 0.0, 0.0], [0.0; 3]),
        ([0.0, f64::INFINITY, 0.0], [0.0; 3]),
        ([0.0; 3], [0.0, 0.0, -181.0]),
        ([0.0; 3], [f64::NAN, 0.0, 0.0]),
    ] {
        assert_eq!(CameraPose::new(position, angles).unwrap_err(), ControlError::Invalid("camera pose"));
    }
}

struct EditEngine(art_engine_mock::MockEngine, Arc<AtomicBool>);

impl Engine for EditEngine {
    fn describe(&self) -> EngineManifest {
        let mut manifest = self.0.describe();
        let family = &mut manifest.families[0];
        family.caps.edit_by_words = true;
        family.caps.references = 3;
        let mut other = family.clone();
        other.id = "other-edit".into();
        manifest.families.push(other);
        manifest
    }

    fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
        self.0.probe(path)
    }

    fn plan(&self, _set: &ModelSet, request: &Request, _budget: &MemoryBudget) -> Result<Plan, EngineError> {
        validate(&self.describe().families[0], request)?;
        let fit = if self.1.load(Ordering::Relaxed) { Fit::DoesNotFit } else { Fit::Fits };
        Ok(Plan { fit, vram_bytes: 0, ram_bytes: 0, seconds: None, strategy: "CPU".into() })
    }

    fn load(&self, set: &ModelSet, budget: &MemoryBudget) -> Result<(), EngineError> {
        self.0.load(set, budget)
    }

    fn unload(&self) {
        self.0.unload();
    }

    fn loaded(&self) -> Option<Loaded> {
        self.0.loaded()
    }

    fn run(&self, request: &Request, _cancel: &CancelFlag, _sink: &mut dyn Sink) -> Result<Output, EngineError> {
        validate(&self.describe().families[0], request)?;
        assert_eq!(request.operation, Operation::Edit);
        assert!(request.control.is_empty());
        assert_eq!(request.source.as_ref().unwrap().image.pixel(0, 0), [213, 97, 61]);
        assert_eq!(request.references.len(), 3);
        assert_eq!(request.references[0].image.pixel(0, 0), [15, 0, 0]);
        assert_eq!(request.references[1].image.pixel(0, 0), [14, 0, 0]);
        assert!(request.prompt.contains("last reference image as a guide for the color"), "{}", request.prompt);
        let image = request.references.last().unwrap().image.clone();
        assert_eq!(image.pixel(0, 0), [192, 96, 32]);
        Ok(Output {
            image,
            seed: request.seed,
            settings: request.raw.clone(),
            timings: Default::default(),
            peak_vram_bytes: None,
            peak_source: None,
        })
    }
}

async fn request(router: &Router, method: Method, uri: &str, body: Body) -> Response {
    let req = axum::http::Request::builder().method(method).uri(uri)
        .header(header::HOST, "127.0.0.1:8798")
        .header(header::CONTENT_TYPE, "application/json")
        .body(body).unwrap();
    router.clone().oneshot(req).await.unwrap()
}

async fn response_json(response: Response) -> (StatusCode, Value) {
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1 << 20).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or_else(|_| panic!("{status}: {}", String::from_utf8_lossy(&bytes))))
}

async fn post(router: &Router, path: &str, body: &Value) -> (StatusCode, Value) {
    response_json(request(router, Method::POST, path, Body::from(body.to_string())).await).await
}

async fn call(router: &Router, name: &str, args: &Value) -> Value {
    let (status, answer) = post(router, "/mcp", &json!({
        "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": name, "arguments": args}
    })).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["id"], 7);
    answer["result"].clone()
}

fn png_input(state: &AppState, picture: image::DynamicImage) -> String {
    let mut bytes = std::io::Cursor::new(Vec::new());
    picture.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
    state.library.add_input(bytes.get_ref()).unwrap().id
}

fn input_count(state: &AppState) -> usize {
    std::fs::read_dir(state.repo_root.join("data/inputs")).unwrap().count()
}

async fn preview(router: &Router, map: &Value) -> image::DynamicImage {
    let url = map["preview_url"].as_str().unwrap();
    assert_eq!(url, format!("/inputs/{}", map["input"]["id"].as_str().unwrap()));
    let response = request(router, Method::GET, url, Body::empty()).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "image/png");
    let png = to_bytes(response.into_body(), 1 << 20).await.unwrap();
    image::load_from_memory_with_format(&png, image::ImageFormat::Png).unwrap()
}

#[cfg(debug_assertions)]
#[tokio::test]
async fn http_and_mcp_share_maps_and_reference_edits() {
    const CHILD: &str = "ART_TEST_CONTROL_ROUTER_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "control::tests::http_and_mcp_share_maps_and_reference_edits", "--nocapture"])
            .env(CHILD, "1").output().unwrap();
        assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        return;
    }

    let root = tempfile::tempdir().unwrap();
    let mut state = AppState::new(root.path());
    let mock = art_engine_mock::MockEngine::set();
    let blocked = Arc::new(AtomicBool::new(false));
    let other = ModelSet { id: "other-edit".into(), family: "other-edit".into(), parts: Vec::new() };
    let entry = Entry {
        id: "mock".into(),
        engine: Arc::new(EditEngine(art_engine_mock::MockEngine::new(Duration::ZERO), blocked.clone())),
        own_sets: vec![mock, other],
    };
    state.set_engines(Arc::new(Engines::bare().with_replaced(entry)));
    let api = crate::build_router(state.clone());
    let binding: Arc<dyn Preprocessor> = Arc::new(Fixture);
    let injected = api.clone().layer(Extension(binding));

    let mut work = library::tests::new_work("source", 7);
    work.image = Pixels::new(SIDE, SIDE, 3, [213, 97, 61].repeat(PIXELS)).unwrap();
    let source = state.library.add(work).unwrap().id;
    let original = std::fs::read(state.library.image(&source).unwrap()).unwrap();
    let prior_work = state.library.add(library::tests::new_work("first reference", 15)).unwrap().id;
    let prior_input = png_input(&state, image::RgbImage::from_pixel(SIDE, SIDE, image::Rgb([14, 0, 0])).into());
    let invalid_depth_input = png_input(&state, image::RgbImage::from_pixel(SIDE, SIDE, image::Rgb([1, 0, 0])).into());
    let oversized = png_input(&state, image::GrayImage::new(2049, 2048).into());
    let before = input_count(&state);
    for kind in ["pose", "face", "depth", "soft_edges", "canny", "lines"] {
        let (status, answer) = post(&api, "/control/maps", &json!({"kind": kind, "source": {"work": source}})).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{answer}");
        assert_eq!(answer["error"], "control_unavailable", "{answer}");
    }
    for (asked, wanted_status, code) in [
        (json!({"kind":"color","source":{"input":"../source.png"}}), StatusCode::NOT_FOUND, "work_not_found"),
        (json!({"kind":"color","source":{"work":"../source.png"}}), StatusCode::NOT_FOUND, "work_not_found"),
        (json!({"kind":"color","source":{"work":source,"input":prior_input}}), StatusCode::BAD_REQUEST, "control_invalid"),
        (json!({"kind":"color","source":{"work":source,"input":null}}), StatusCode::BAD_REQUEST, "control_invalid"),
        (json!({"kind":"color","source":{"work":source,"path":"any"}}), StatusCode::BAD_REQUEST, "control_invalid"),
        (json!({"kind":"color","source":{"input":oversized}}), StatusCode::BAD_REQUEST, "control_invalid"),
        (json!({"kind":"depth","source":{"input":invalid_depth_input}}), StatusCode::BAD_REQUEST, "control_invalid"),
    ] {
        let (status, answer) = post(&injected, "/control/maps", &asked).await;
        assert_eq!(status, wanted_status, "{answer}");
        assert_eq!(answer["error"], code);
        assert!(!answer["detail"].as_str().unwrap().contains("source.png"));
    }
    let mut padded = " ".repeat(2 * 1024 * 1024);
    padded.push_str(&json!({"kind":"color","source":{"work":source}}).to_string());
    let (status, answer) = response_json(request(&api, Method::POST, "/control/maps", Body::from(padded)).await).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{answer}");
    assert_eq!(answer["error"], "control_invalid");
    assert_eq!(input_count(&state), before);

    for (kind, color, first) in [
        ("pose", image::ColorType::Rgb8, 71), ("face", image::ColorType::Rgb8, 83),
        ("soft_edges", image::ColorType::L8, 96), ("depth", image::ColorType::L8, 255),
    ] {
        let (status, map) = post(&injected, "/control/maps", &json!({"kind":kind,"source":{"work":source}})).await;
        assert_eq!(status, StatusCode::OK, "{map}");
        assert_eq!((map["input"]["width"].as_u64(), map["input"]["height"].as_u64()), (Some(64), Some(64)));
        let picture = preview(&api, &map).await;
        assert_eq!((picture.width(), picture.height(), picture.color()), (SIDE, SIDE, color));
        assert_eq!(picture.as_bytes()[0], first);
        if kind == "depth" {
            assert!(picture.as_bytes()[1..].iter().all(|&byte| byte == 0));
        }
    }

    let map_args = json!({"kind":"color","source":{"work":source}});
    let (status, map) = post(&api, "/control/maps", &map_args).await;
    assert_eq!(status, StatusCode::OK, "{map}");
    let via_mcp = call(&api, "control_map_create", &map_args).await;
    assert_eq!(via_mcp["isError"], false, "{via_mcp}");
    assert_eq!(via_mcp["structuredContent"], map);
    assert_eq!(&preview(&api, &map).await.as_bytes()[..3], &[192, 96, 32]);
    let (status, from_input) = post(&api, "/control/maps", &json!({"kind":"color","source":{"input":prior_input}})).await;
    assert_eq!(status, StatusCode::OK, "{from_input}");
    assert_eq!(preview(&api, &from_input).await.as_bytes(), &[0; PIXELS * 3]);

    let project = state.projects.create(Some("Control edits")).unwrap().id;
    let ask = json!({
        "kind": "color", "map_input": map["input"]["id"], "project": project,
        "recipe": {
            "model": "mock", "operation": "edit", "prompt": "Recolor the coat.", "source": {"work":source},
            "references": [{"work":prior_work},{"input":prior_input}], "steps": 1, "seed": 53, "raw": {"detail": 2}
        }
    });
    let mut truncated = std::fs::read(state.library.input(&prior_input).unwrap()).unwrap();
    let idat = truncated.windows(4).position(|bytes| bytes == b"IDAT").unwrap();
    truncated.truncate(idat + 5);
    let truncated = state.library.add_input(&truncated).unwrap();
    assert_eq!((truncated.width, truncated.height), (SIDE, SIDE));
    let before_plan = input_count(&state);
    for path in ["/control/plan", "/control/submit"] {
        for (field, value) in [
            ("mode", json!("native")), ("strength", json!(0)), ("strength", Value::Null),
            ("start", json!(0)), ("end", json!(1)), ("end", Value::Null),
        ] {
            let mut wrong = ask.clone();
            wrong[field] = value;
            let (status, error) = post(&api, path, &wrong).await;
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{error}");
            assert_eq!(error["error"], "control_unsupported");
        }
        for strength in [json!(0.75), Value::Null] {
            let mut wrong = ask.clone();
            wrong["recipe"]["source"]["strength"] = strength;
            let (status, error) = post(&api, path, &wrong).await;
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{error}");
            assert_eq!(error["error"], "control_unsupported");
        }
        let mut corrupt = ask.clone();
        corrupt["map_input"] = json!(truncated.id);
        let (status, error) = post(&api, path, &corrupt).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
        assert_eq!(error["error"], "control_invalid");
    }
    for (field, value, expected_status, code) in [
        ("project", json!(7), StatusCode::BAD_REQUEST, "control_invalid"),
        ("project", json!(""), StatusCode::BAD_REQUEST, "control_invalid"),
        ("project", json!(crate::platform::ids::new_id()), StatusCode::NOT_FOUND, "project_not_found"),
        ("map_input", json!("missing"), StatusCode::NOT_FOUND, "work_not_found"),
        ("unexpected", json!(true), StatusCode::BAD_REQUEST, "control_invalid"),
    ] {
        let mut wrong = ask.clone();
        wrong[field] = value;
        let (status, error) = post(&api, "/control/submit", &wrong).await;
        assert_eq!(status, expected_status, "{error}");
        assert_eq!(error["error"], code);
    }
    let mut wrong_family = ask.clone();
    wrong_family["recipe"]["model"] = json!("other-edit");
    let (status, error) = post(&api, "/control/plan", &wrong_family).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{error}");
    assert_eq!(error["error"], "control_unsupported");
    let mut full = ask.clone();
    full["recipe"]["references"].as_array_mut().unwrap().push(json!({"input":prior_input}));
    let via_mcp = call(&api, "control_edit_create", &full).await;
    assert_eq!(via_mcp["isError"], true, "{via_mcp}");
    assert!(via_mcp["content"][0]["text"].as_str().unwrap().contains("control_unsupported"), "{via_mcp}");

    let (status, plan) = post(&api, "/control/plan", &ask).await;
    assert_eq!(status, StatusCode::OK, "{plan}");
    let via_mcp = call(&api, "control_plan", &ask).await;
    assert_eq!(via_mcp["isError"], false, "{via_mcp}");
    let mut stable_rest_plan = plan.clone();
    let mut stable_mcp_plan = via_mcp["structuredContent"].clone();
    // Each request samples available system RAM independently.
    for (transport, payload) in [("REST", &mut stable_rest_plan), ("MCP", &mut stable_mcp_plan)] {
        assert!(
            payload["memory"]["ram_budget_bytes"].is_u64(),
            "{transport} plan must report an unsigned RAM budget: {payload}"
        );
        payload["memory"].as_object_mut().unwrap().remove("ram_budget_bytes");
    }
    assert_eq!(stable_mcp_plan, stable_rest_plan);
    assert_eq!(plan["mode"], "reference");
    assert_eq!(plan["disabled"], json!(["strength","start","end","native"]));
    assert_eq!(plan["recipe"]["references"], json!([{"work":prior_work},{"input":prior_input},{"input":map["input"]["id"]}]));
    assert_eq!(plan["recipe"]["source"], json!({"work": source, "strength": 0.6}));
    assert_eq!(plan["recipe"]["raw"], ask["recipe"]["raw"]);
    assert!(plan["recipe"]["prompt"].as_str().unwrap().starts_with("Recolor the coat.\n\n"));
    assert!(state.jobs.list(None).await.is_empty());
    assert_eq!(state.library.list(&library::Query { limit: 10, ..Default::default() }).unwrap().works.len(), 2);
    assert_eq!(input_count(&state), before_plan);
    assert!(state.engines.status().loaded.is_none());

    blocked.store(true, Ordering::Relaxed);
    let (status, stopped) = post(&api, "/control/plan", &ask).await;
    assert_eq!(status, StatusCode::OK, "{stopped}");
    let problem = &stopped["problems"][0];
    assert_eq!(problem["code"], "work_memory");
    assert_eq!(problem["blocks"], true);
    let (status, refused) = post(&api, "/control/submit", &ask).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    assert_eq!(refused["error"], problem["code"]);
    let via_mcp = call(&api, "control_edit_create", &ask).await;
    assert_eq!(via_mcp["isError"], true, "{via_mcp}");
    assert!(via_mcp["content"][0]["text"].as_str().unwrap().contains("work_memory"), "{via_mcp}");
    assert!(state.jobs.list(None).await.is_empty());
    blocked.store(false, Ordering::Relaxed);

    let (status, first) = post(&api, "/control/submit", &ask).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    let via_mcp = call(&api, "control_edit_create", &ask).await;
    assert_eq!(via_mcp["isError"], false, "{via_mcp}");
    assert_ne!(first["id"], via_mcp["structuredContent"]["id"]);
    for task in [&first, &via_mcp["structuredContent"]] {
        assert_eq!(task["recipe"], plan["recipe"]);
        let id = task["id"].as_str().unwrap();
        let job = task["units"][0]["job_id"].as_str().unwrap();
        let done = state.jobs.wait(job, 15).await.unwrap();
        assert_eq!(done["status"], "done", "{done}");
        let made = done["result"]["work"].as_str().unwrap();
        assert_ne!(source, made);
        let saved = state.library.get(made).unwrap().work;
        assert_eq!(saved.project.as_deref(), Some(project.as_str()));
        assert_eq!(saved.task.as_deref(), Some(id));
        assert_eq!(saved.recipe["references"], plan["recipe"]["references"]);
        let (status, polled) = response_json(request(&api, Method::GET, &format!("/tasks/{id}"), Body::empty()).await).await;
        assert_eq!(status, StatusCode::OK, "{polled}");
        assert!(polled.to_string().contains(made), "{polled}");
    }
    assert_eq!(std::fs::read(state.library.image(&source).unwrap()).unwrap(), original);
}
