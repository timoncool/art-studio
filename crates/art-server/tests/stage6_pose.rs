use art_server::{build_router, AppState};
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    response::Response,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use tower::ServiceExt;

async fn response_json(response: Response, status: StatusCode) -> Value {
    assert_eq!(response.status(), status);
    let bytes = to_bytes(response.into_body(), 4 * 1024 * 1024).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn pose_rest_and_mcp_share_the_assembled_router() {
    let root = tempfile::tempdir().unwrap();
    let api = build_router(AppState::new(root.path()));
    let request = |method, path: &str, body: Body| {
        api.clone().oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header(header::HOST, "127.0.0.1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(body)
                .unwrap(),
        )
    };
    let post = |path: &str, body: Value| request(Method::POST, path, Body::from(body.to_string()));
    let rpc = |method: &str, params: Value| {
        post("/mcp", json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params }))
    };
    let presets = response_json(
        request(Method::GET, "/pose/presets", Body::empty()).await.unwrap(),
        StatusCode::OK,
    ).await;
    assert_eq!(presets[0], json!({ "id": "standing", "label": "Standing" }));
    let tool_presets = response_json(
        rpc("tools/call", json!({ "name": "pose_presets_list", "arguments": {} })).await.unwrap(),
        StatusCode::OK,
    ).await;
    assert_eq!(tool_presets["result"]["structuredContent"], json!({ "presets": presets }));
    let scene = response_json(
        request(Method::GET, "/pose/presets/standing", Body::empty()).await.unwrap(),
        StatusCode::OK,
    ).await;
    assert_eq!(scene["width"], 512);
    let missing = response_json(
        request(Method::GET, "/pose/presets/unknown", Body::empty()).await.unwrap(),
        StatusCode::NOT_FOUND,
    ).await;
    assert_eq!(missing["error"], "pose_missing");
    assert!(!missing["detail"].as_str().unwrap().is_empty());

    let exported = response_json(
        post("/pose/export", json!({ "format": "openpose", "scene": scene })).await.unwrap(),
        StatusCode::OK,
    ).await;
    let imported = response_json(
        post("/pose/import", json!({
            "format": "openpose", "width": 512, "height": 512, "document": exported["document"],
        })).await.unwrap(),
        StatusCode::OK,
    ).await;
    assert_eq!(imported["people"][0]["joints"]["nose"]["z"], 0.0);

    let oversized = request(
        Method::POST,
        "/pose/render",
        Body::from(vec![b' '; 1024 * 1024 + 1]),
    ).await.unwrap();
    assert_eq!(response_json(oversized, StatusCode::PAYLOAD_TOO_LARGE).await["error"], "pose_invalid");
    let bad_scene = post(
        "/pose/render",
        json!({ "scene": { "width": 2049, "height": 512, "people": imported["people"] } }),
    ).await.unwrap();
    assert_eq!(response_json(bad_scene, StatusCode::BAD_REQUEST).await["error"], "pose_invalid");

    let too_many = post("/pose/render", json!({
        "scene": { "width": 512, "height": 512, "people": vec![imported["people"][0].clone(); 5] },
    })).await.unwrap();
    let refusal = response_json(too_many, StatusCode::BAD_REQUEST).await;
    assert_eq!(refusal["error"], "pose_invalid");
    assert!(refusal["detail"].as_str().unwrap().contains("people"));

    let png = post("/pose/render", json!({ "scene": imported })).await.unwrap();
    assert_eq!(png.status(), StatusCode::OK);
    assert_eq!(png.headers()[header::CONTENT_TYPE], "image/png");
    let png = to_bytes(png.into_body(), 4 * 1024 * 1024).await.unwrap();
    let image = image::load_from_memory_with_format(&png, image::ImageFormat::Png).unwrap();
    assert_eq!((image.width(), image.height()), (512, 512));

    let catalogue = response_json(rpc("tools/list", json!({})).await.unwrap(), StatusCode::OK).await;
    let tools = catalogue["result"]["tools"].as_array().unwrap();
    for name in ["pose_presets_list", "pose_preset_get", "pose_import", "pose_export", "pose_render"] {
        let tool = tools.iter().find(|tool| tool["name"] == name).unwrap_or_else(|| panic!("{name}"));
        assert_eq!(tool["annotations"]["readOnlyHint"], true, "{name}");
        assert_eq!(tool["annotations"]["openWorldHint"], false, "{name}");
    }

    let legacy_vrm = response_json(
        post("/pose/import", json!({
            "format": "vrm", "width": 512, "height": 512,
            "document": {
                "asset": { "version": "2.0" },
                "extensions": { "VRM": { "specVersion": "0.0", "humanoid": { "humanBones": [] } } },
            },
        })).await.unwrap(),
        StatusCode::UNPROCESSABLE_ENTITY,
    ).await;
    assert_eq!(legacy_vrm["error"], "pose_unsupported");
    assert!(legacy_vrm["detail"].as_str().unwrap().contains("VRM 1.0"));

    let unsupported_scale = response_json(
        post("/pose/import", json!({
            "format": "vrm", "width": 512, "height": 512,
            "document": {
                "asset": { "version": "2.0" },
                "nodes": [{ "scale": [1, 2, 1], "children": [1] }, {}],
                "extensions": {
                    "VRMC_vrm": {
                        "specVersion": "1.0", "humanoid": { "humanBones": { "head": { "node": 1 } } },
                    },
                },
            },
        })).await.unwrap(),
        StatusCode::UNPROCESSABLE_ENTITY,
    ).await;
    assert_eq!(unsupported_scale["error"], "pose_unsupported");
    assert!(unsupported_scale["detail"].as_str().unwrap().contains("uniform scale"));

    let mut keypoints = vec![0.0; 54];
    keypoints[..3].copy_from_slice(&[1.0, 1.0, 1.0]);
    let mut hand_keypoints = vec![0.0; 63];
    hand_keypoints[..6].copy_from_slice(&[1.0, 1.0, 0.5, 0.1259765625, 0.251953125, 1.0]);
    let mut normalized = json!({
        "format": "openpose", "width": 512, "height": 256, "keypoint_scale": 3,
        "document": { "version": 1.3, "people": [{
            "pose_keypoints_2d": keypoints,
            "hand_left_keypoints_2d": hand_keypoints,
        }] },
    });
    let rest_normalized = response_json(
        post("/pose/import", normalized.clone()).await.unwrap(),
        StatusCode::OK,
    ).await;
    assert_eq!(
        rest_normalized["people"][0]["joints"]["nose"],
        json!({ "x": 1.0, "y": 1.0, "z": 0.0, "confidence": 1.0 })
    );
    normalized["keypoint_scale"] = json!(4);
    normalized["document"]["people"][0]["hand_left_keypoints_2d"][3] = json!(-0.748046875);
    normalized["document"]["people"][0]["hand_left_keypoints_2d"][4] = json!(-0.49609375);
    let tool_normalized = response_json(
        rpc("tools/call", json!({ "name": "pose_import", "arguments": normalized })).await.unwrap(),
        StatusCode::OK,
    ).await;
    assert_eq!(tool_normalized["result"]["structuredContent"], rest_normalized);
    let corner_png = post("/pose/render", json!({ "scene": rest_normalized })).await.unwrap();
    assert_eq!(corner_png.status(), StatusCode::OK);
    let bytes = to_bytes(corner_png.into_body(), 4 * 1024 * 1024).await.unwrap();
    let image = image::load_from_memory(&bytes).unwrap().to_rgb8();
    assert_ne!(image.get_pixel(511, 255).0, [0, 0, 0]);

    let arguments = json!({ "format": "openpose", "scene": rest_normalized });
    let corner_export = response_json(
        post("/pose/export", arguments.clone()).await.unwrap(),
        StatusCode::OK,
    ).await;
    let person = &corner_export["document"]["people"][0];
    let body = person["pose_keypoints_2d"].as_array().unwrap();
    assert_eq!(&body[..3], &[json!(511.0), json!(255.0), json!(1.0)]);
    let hand = person["hand_left_keypoints_2d"].as_array().unwrap();
    assert_eq!(&hand[..3], &[json!(511.0), json!(255.0), json!(0.5)]);
    assert_eq!(&hand[3..6], &[json!(64.5), json!(64.5), json!(1.0)]);
    let tool_export = response_json(
        rpc("tools/call", json!({ "name": "pose_export", "arguments": arguments })).await.unwrap(),
        StatusCode::OK,
    ).await;
    assert_eq!(tool_export["result"]["structuredContent"], corner_export);

    let midpoint = json!({ "x": 0.5, "y": 1.0, "z": 0.0, "confidence": 1.0 });
    let origin = json!({ "x": 0.0, "y": 0.0, "z": 0.0, "confidence": 1.0 });
    let invisible = json!({ "x": 1.0, "y": 0.5, "z": 0.0, "confidence": 0.0 });
    let mut hand = vec![Value::Null; 21];
    hand[0] = midpoint.clone();
    hand[1] = origin.clone();
    hand[2] = invisible.clone();
    let one_pixel = response_json(
        post("/pose/export", json!({
            "format": "openpose",
            "scene": { "width": 1, "height": 1, "people": [{
                "joints": { "nose": midpoint, "neck": origin, "right_shoulder": invisible },
                "left_hand": hand,
            }] },
        })).await.unwrap(),
        StatusCode::OK,
    ).await;
    let person = &one_pixel["document"]["people"][0];
    let expected = json!([0.5, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0]);
    for key in ["pose_keypoints_2d", "hand_left_keypoints_2d"] {
        assert_eq!(&person[key].as_array().unwrap()[..9], expected.as_array().unwrap().as_slice());
    }

    let mut unsupported_scale = normalized;
    unsupported_scale["keypoint_scale"] = json!(5);
    let refused_scale = response_json(
        post("/pose/import", unsupported_scale).await.unwrap(),
        StatusCode::UNPROCESSABLE_ENTITY,
    ).await;
    assert_eq!(refused_scale["error"], "pose_unsupported");

    let mut two_people = imported.clone();
    two_people["people"] = json!([imported["people"][0], imported["people"][0]]);
    let mut pelvis_only = imported.clone();
    pelvis_only["people"][0]["joints"] =
        json!({ "pelvis": imported["people"][0]["joints"]["pelvis"] });
    let mut sparse_finger = imported.clone();
    let mut hand = vec![Value::Null; 21];
    hand[3] = json!({ "x": 0.25, "y": 0.75, "z": 0.0, "confidence": 1.0 });
    sparse_finger["people"][0]["left_hand"] = json!(hand);
    for arguments in [
        json!({ "format": "vrm", "scene": two_people }),
        json!({ "format": "openpose", "scene": pelvis_only }),
        json!({ "format": "vrm", "scene": sparse_finger }),
    ] {
        let refusal = response_json(
            post("/pose/export", arguments.clone()).await.unwrap(),
            StatusCode::UNPROCESSABLE_ENTITY,
        ).await;
        assert_eq!(refusal["error"], "pose_unsupported");
        let refusal = response_json(
            rpc("tools/call", json!({ "name": "pose_export", "arguments": arguments })).await.unwrap(),
            StatusCode::OK,
        ).await;
        assert_eq!(refusal["result"]["isError"], true, "{refusal}");
        let problem: Value =
            serde_json::from_str(refusal["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(problem["error"], "pose_unsupported");
    }

    let rendered = response_json(
        rpc("tools/call", json!({ "name": "pose_render", "arguments": { "scene": imported } })).await.unwrap(),
        StatusCode::OK,
    ).await;
    assert_eq!(rendered["result"]["isError"], false, "{rendered}");
    let content = &rendered["result"]["content"][0];
    assert_eq!(content["type"], "image");
    assert_eq!(content["mimeType"], "image/png");
    let decoded = STANDARD.decode(content["data"].as_str().unwrap()).unwrap();
    assert_eq!(decoded.as_slice(), png.as_ref());

    let point = r#"{"x":0.5,"y":0.5,"z":0,"confidence":1}"#;
    let scene = format!(
        r#"{{"width":32,"height":32,"people":[{{"joints":{{"nose":{point},"\u006eose":{point}}}}}]}}"#
    );
    let valid_scene = format!(
        r#"{{"width":32,"height":32,"people":[{{"joints":{{"nose":{point}}}}}]}}"#
    );
    for (tool, route, arguments) in [
        ("pose_render", "/pose/render", format!(r#"{{"scene":{scene}}}"#)),
        ("pose_export", "/pose/export", format!(r#"{{"scene":{scene},"format":"openpose"}}"#)),
    ] {
        let refusal = response_json(
            request(Method::POST, route, Body::from(arguments.clone())).await.unwrap(),
            StatusCode::BAD_REQUEST,
        ).await;
        assert_eq!(refusal["error"], "pose_invalid");
        let raw_rpc = format!(
            r#"{{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{{"arguments":{arguments},"name":"{tool}"}}}}"#
        );
        let response = response_json(
            request(Method::POST, "/mcp", Body::from(raw_rpc)).await.unwrap(),
            StatusCode::OK,
        ).await;
        assert_eq!(response["id"], 8);
        assert_eq!(response["result"]["isError"], true, "{tool}");
        let detail: Value = serde_json::from_str(
            response["result"]["content"][0]["text"].as_str().unwrap(),
        ).unwrap();
        assert_eq!(detail, refusal);

        let raw_batch = format!(
            r#"{{
                "jsonrpc":"2.0","id":9,"method":"tools/call","params":{{
                    "name":"studio_batch","arguments":{{
                        "keep_going":true,"calls":[
                            {{"name":"{tool}","arguments":{arguments}}},
                            {{"name":"pose_export","arguments":{{"format":"openpose","scene":{valid_scene}}}}}
                        ]
                    }}
                }}
            }}"#
        );
        let response = response_json(
            request(Method::POST, "/mcp", Body::from(raw_batch)).await.unwrap(),
            StatusCode::OK,
        ).await;
        assert_eq!(response["id"], 9);
        assert_eq!(response["result"]["isError"], false);
        let calls = response["result"]["structuredContent"]["calls"].as_array().unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0]["name"], tool);
        let error: Value = serde_json::from_str(calls[0]["error"].as_str().unwrap()).unwrap();
        assert_eq!(error, refusal);
        assert_eq!(calls[1]["name"], "pose_export");
        let keypoints = calls[1]["result"]["document"]["people"][0]["pose_keypoints_2d"].as_array().unwrap();
        assert_eq!(&keypoints[..3], &[json!(16.0), json!(16.0), json!(1.0)]);
    }
}
