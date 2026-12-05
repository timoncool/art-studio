use std::{fs, path::Path};

use art_server::{build_router, AppState};
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    response::Response,
    Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

async fn send(api: &Router, method: Method, path: &str, body: Body) -> (StatusCode, Value) {
    let request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "127.0.0.1:8798")
        .header(header::CONTENT_TYPE, "application/json")
        .body(body)
        .unwrap();
    let response: Response = api.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 4 * 1024 * 1024)
        .await
        .unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

async fn json_request(
    api: &Router,
    method: Method,
    path: &str,
    body: Value,
) -> (StatusCode, Value) {
    send(api, method, path, Body::from(body.to_string())).await
}

async fn get(api: &Router, path: &str) -> (StatusCode, Value) {
    send(api, Method::GET, path, Body::empty()).await
}

fn definition(name: &str) -> Value {
    json!({
        "name": name,
        "steps": [
            { "id": "draft", "label": "Draft", "kind": "recipe",
              "recipe": { "model": "offline", "prompt": "Paper cranes", "seed": 17 } },
            { "id": "refine", "label": "Refine", "kind": "recipe",
              "recipe": { "model": "offline", "operation": "refine", "source": { "previous": true } } }
        ],
        "pins": [{ "id": "words", "label": "Text", "step": "draft", "field": "prompt" }],
    })
}

fn definitions(root: &Path) -> std::path::PathBuf {
    root.join("data").join("pipelines").join("definitions")
}

#[tokio::test]
async fn definitions_survive_state_restart_and_list_in_order() {
    let root = tempfile::tempdir().unwrap();
    let api = build_router(AppState::new(root.path()));
    let body = definition("Zulu");
    let (status, made) = json_request(&api, Method::POST, "/pipelines", body.clone()).await;
    assert_eq!(status, StatusCode::CREATED, "{made}");
    assert_eq!(made["revision"], 1);
    assert_eq!(made["steps"], body["steps"]);
    assert_eq!(made["pins"], body["pins"]);
    assert!(made.get("layout").is_none());
    let id = made["id"].as_str().unwrap();
    assert_eq!(uuid::Uuid::parse_str(id).unwrap().to_string(), id);
    let envelope = fs::read(definitions(root.path()).join(format!("{id}.json"))).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&envelope).unwrap(),
        json!({"version": 1, "pipeline": made})
    );

    let mut alphas = Vec::new();
    for _ in 0..2 {
        let (status, added) = json_request(
            &api,
            Method::POST,
            "/pipelines",
            json!({"name": "Alpha", "steps": []}),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{added}");
        assert_eq!(added["pins"], json!([]));
        alphas.push(added["id"].as_str().unwrap().to_owned());
    }
    alphas.sort();
    drop(api);

    let reopened = build_router(AppState::new(root.path()));
    assert_eq!(
        get(&reopened, &format!("/pipelines/{id}")).await,
        (StatusCode::OK, made.clone())
    );
    let (status, listed) = get(&reopened, "/pipelines").await;
    assert_eq!(status, StatusCode::OK, "{listed}");
    let expected = [alphas[0].as_str(), alphas[1].as_str(), id];
    let listed: Vec<_> = listed["pipelines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|pipeline| pipeline["id"].as_str().unwrap())
        .collect();
    assert_eq!(listed, expected);
}

#[tokio::test]
async fn update_with_preserved_layout_must_still_fit_the_import_limit() {
    check_preserved_layout_import_limit(false).await;
}

#[tokio::test]
async fn explicit_update_with_preserved_layout_must_still_fit_the_import_limit() {
    check_preserved_layout_import_limit(true).await;
}

async fn check_preserved_layout_import_limit(explicit: bool) {
    const IMPORT_LIMIT: usize = 2 * 1024 * 1024;
    let root = tempfile::tempdir().unwrap();
    let api = build_router(AppState::new(root.path()));
    let mut body = definition("Portable form");
    body["pins"].as_array_mut().unwrap().push(json!({
        "id": "variation", "label": "Variation", "step": "refine", "field": "seed"
    }));
    let mut layout = vec![json!({ "kind": "heading", "label": "Inputs" })];
    layout.extend((0..9).map(|_| json!({ "kind": "heading", "label": "H".repeat(200) })));
    layout.extend([
        json!({ "kind": "pin", "pin": "variation" }),
        json!({ "kind": "divider" }),
        json!({ "kind": "pin", "pin": "words" }),
    ]);
    body["layout"] = json!(layout);
    let edges = json!([
        {"from": {"step": "draft", "port": "image"}, "to": {"step": "refine", "port": "source"}}
    ]);
    if explicit {
        body["edges"] = edges.clone();
    }
    let (status, made) = json_request(&api, Method::POST, "/pipelines", body.clone()).await;
    assert_eq!(status, StatusCode::CREATED, "{made}");
    let id = made["id"].as_str().unwrap();
    let path = format!("/pipelines/{id}");
    let record = definitions(root.path()).join(format!("{id}.json"));
    let before = fs::read(&record).unwrap();

    body["steps"][0]["recipe"]["prompt"] = json!("");
    let prompt_at_limit = IMPORT_LIMIT - body.to_string().len();
    body["steps"][0]["recipe"]["prompt"] = json!("x".repeat(prompt_at_limit + 128));
    assert_eq!(body.to_string().len(), IMPORT_LIMIT + 128);
    let mut update = body.clone();
    update.as_object_mut().unwrap().remove("layout").unwrap();
    update.as_object_mut().unwrap().remove("edges");
    update["revision"] = json!(1);
    assert!(update.to_string().len() < IMPORT_LIMIT);
    let mut oversized_pipeline = made.clone();
    oversized_pipeline["steps"] = body["steps"].clone();
    oversized_pipeline["revision"] = json!(2);
    let version = if explicit { 2 } else { 1 };
    let oversized_record = json!({ "version": version, "pipeline": oversized_pipeline });
    assert!(oversized_record.to_string().len() < IMPORT_LIMIT + 1024);

    let (status, answer) = json_request(&api, Method::PUT, &path, update.clone()).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(answer["error"], "pipeline_invalid");
    assert!(answer["detail"].as_str().unwrap().contains("body"));
    assert_eq!(fs::read(&record).unwrap(), before);
    assert_eq!(get(&api, &path).await, (StatusCode::OK, made));

    let allowed_prompt = json!("x".repeat(prompt_at_limit));
    body["steps"][0]["recipe"]["prompt"] = allowed_prompt.clone();
    update["steps"][0]["recipe"]["prompt"] = allowed_prompt;
    let (status, updated) = json_request(&api, Method::PUT, &path, update).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["revision"], 2);
    let (status, mut exported) = get(&api, &path).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(exported, updated);
    let exported_fields = exported.as_object_mut().unwrap();
    exported_fields.remove("id").unwrap();
    exported_fields.remove("revision").unwrap();
    let ports = exported_fields.remove("ports").unwrap();
    assert!(ports.is_object());
    if explicit {
        assert!(exported_fields.get("edges_derived").is_none());
        assert_eq!(exported_fields["edges"], edges);
    } else {
        assert_eq!(exported_fields.remove("edges_derived"), Some(json!(true)));
        assert_eq!(exported_fields.remove("edges"), Some(edges.clone()));
    }
    assert_eq!(exported, body);
    assert_eq!(exported.to_string().len(), IMPORT_LIMIT);

    let other_root = tempfile::tempdir().unwrap();
    let other = build_router(AppState::new(other_root.path()));
    let (status, imported) = json_request(&other, Method::POST, "/pipelines", exported).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(imported["revision"], 1);
    assert_eq!(imported["layout"], body["layout"]);
    assert_eq!(imported["pins"], body["pins"]);
    assert_eq!(imported["steps"], body["steps"]);
    assert_eq!(imported["edges"], edges);
    assert_eq!(imported["ports"], ports);
    let other_path = format!("/pipelines/{}", imported["id"].as_str().unwrap());
    drop(other);
    let reopened = build_router(AppState::new(other_root.path()));
    assert_eq!(get(&reopened, &other_path).await, (StatusCode::OK, imported));
}

#[tokio::test]
async fn removing_a_pin_used_by_the_layout_does_not_change_the_revision() {
    let root = tempfile::tempdir().unwrap();
    let api = build_router(AppState::new(root.path()));
    let mut body = definition("Pinned");
    body["layout"] = json!([{ "kind": "pin", "pin": "words" }]);
    let (status, made) = json_request(&api, Method::POST, "/pipelines", body.clone()).await;
    assert_eq!(status, StatusCode::CREATED, "{made}");
    let path = format!("/pipelines/{}", made["id"].as_str().unwrap());

    let mut update = definition("Without pins");
    update["revision"] = json!(1);
    update["pins"] = json!([]);
    let mut explicit_layout = update.clone();
    explicit_layout["layout"] = body["layout"].clone();
    for candidate in [explicit_layout, update.clone()] {
        let (status, answer) = json_request(&api, Method::PUT, &path, candidate).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{answer}");
        assert_eq!(answer["error"], "pipeline_invalid");
        assert!(answer["detail"].as_str().unwrap().contains("layout.pin"));
        assert_eq!(get(&api, &path).await, (StatusCode::OK, made.clone()));
    }

    update["layout"] = json!([]);
    let (status, cleared) = json_request(&api, Method::PUT, &path, update).await;
    assert_eq!(status, StatusCode::OK, "{cleared}");
    assert_eq!(cleared["revision"], 2);
    assert_eq!(cleared["layout"], json!([]));
}

#[tokio::test]
async fn concurrent_replacements_accept_only_one_revision_even_across_state_handles() {
    let root = tempfile::tempdir().unwrap();
    let api = build_router(AppState::new(root.path()));
    let (status, made) =
        json_request(&api, Method::POST, "/pipelines", definition("Original")).await;
    assert_eq!(status, StatusCode::CREATED, "{made}");
    let second = build_router(AppState::new(root.path()));
    let path = format!("/pipelines/{}", made["id"].as_str().unwrap());
    let mut left = definition("Left");
    let mut right = definition("Right");
    left["revision"] = json!(1);
    right["revision"] = json!(1);
    let (left, right) = tokio::join!(
        json_request(&api, Method::PUT, &path, left),
        json_request(&second, Method::PUT, &path, right),
    );
    let (winner, loser) = if left.0 == StatusCode::OK {
        (left, right)
    } else {
        (right, left)
    };
    assert_eq!(winner.0, StatusCode::OK, "{}", winner.1);
    assert_eq!(winner.1["revision"], 2);
    assert_eq!(loser.0, StatusCode::CONFLICT, "{}", loser.1);
    assert_eq!(loser.1["error"], "pipeline_conflict");
    assert_eq!(loser.1["revision"], 2);
    assert_eq!(get(&api, &path).await.1, winner.1);
}

#[tokio::test]
async fn invalid_definitions_and_paths_leave_no_partial_write_and_corruption_is_visible() {
    let root = tempfile::tempdir().unwrap();
    let api = build_router(AppState::new(root.path()));
    for (field, candidate) in [
        ("pins.field", {
            let mut body = definition("Invalid");
            body["pins"][0]["field"] = json!("raw.path");
            body
        }),
        ("pins.field", {
            let mut body = definition("Invalid");
            let duplicate_target = json!({ "id": "duplicate", "label": "Other text", "step": "draft", "field": "prompt" });
            body["pins"].as_array_mut().unwrap().push(duplicate_target);
            body
        }),
        ("pins.step", {
            let mut body = definition("Invalid");
            body["pins"][0]["step"] = json!("missing");
            body
        }),
        ("layout.pin.duplicate", {
            let mut body = definition("Invalid");
            body["layout"] = json!([
                { "kind": "pin", "pin": "words" },
                { "kind": "divider" },
                { "kind": "pin", "pin": "words" }
            ]);
            body
        }),
        ("layout.label", {
            let mut body = definition("Invalid");
            body["layout"] = json!([{ "kind": "heading", "label": "  " }]);
            body
        }),
        ("steps.recipe.source", {
            let mut body = definition("Invalid");
            body["steps"][0]["recipe"]["source"] = json!({"previous": true});
            body
        }),
        ("steps.recipe.previous", {
            let mut body = definition("Invalid");
            body["steps"][1]["recipe"]["raw"] = json!({"nested": [{"previous": true}]});
            body
        }),
        ("steps.recipe.previous", {
            let mut body = definition("Invalid");
            body["steps"][1]["recipe"]["references"] = json!([{"previous": true}]);
            body
        }),
        ("steps.recipe.previous", {
            let mut body = definition("Invalid");
            body["steps"][1]["recipe"]["mask"] = json!({"previous": true});
            body
        }),
        ("steps.recipe.count", {
            let mut body = definition("Invalid");
            body["steps"][1]["recipe"]["count"] = json!(2);
            body
        }),
    ] {
        let (status, answer) = json_request(&api, Method::POST, "/pipelines", candidate).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{field}: {answer}");
        assert_eq!(answer["error"], "pipeline_invalid");
        assert!(
            answer["detail"].as_str().unwrap().contains(field),
            "{answer}"
        );
    }
    let (status, answer) = send(&api, Method::POST, "/pipelines", Body::from("{broken")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{answer}");
    assert_eq!(answer["error"], "pipeline_invalid");
    let (status, answer) = send(
        &api,
        Method::POST,
        "/pipelines",
        Body::from(vec![b' '; 2 * 1024 * 1024 + 1]),
    )
    .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{answer}");
    assert_eq!(answer["error"], "pipeline_invalid");
    assert_eq!(
        get(&api, "/pipelines").await,
        (StatusCode::OK, json!({"pipelines": []}))
    );
    assert!(!definitions(root.path()).exists());
    let (status, answer) = get(&api, "/pipelines/..%2Fforeign").await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{answer}");
    assert_eq!(answer["error"], "pipeline_invalid");
    let (status, answer) = get(&api, "/pipelines/00000000-0000-4000-8000-000000000001").await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{answer}");
    assert_eq!(answer["error"], "pipeline_missing");

    let (status, made) = json_request(&api, Method::POST, "/pipelines", definition("Stored")).await;
    assert_eq!(status, StatusCode::CREATED, "{made}");
    let id = made["id"].as_str().unwrap();
    let path = format!("/pipelines/{id}");
    let record = definitions(root.path()).join(format!("{id}.json"));
    let before = fs::read(&record).unwrap();
    let (status, answer) =
        json_request(&api, Method::PUT, &path, definition("Missing revision")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{answer}");
    assert_eq!(fs::read(&record).unwrap(), before);
    fs::write(record, b"broken definition").unwrap();
    for route in [path.as_str(), "/pipelines"] {
        let (status, answer) = get(&api, route).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{answer}");
        assert_eq!(answer["error"], "pipeline_failed");
        assert!(answer.get("pipelines").is_none());
    }
}

async fn rpc(api: &Router, name: &str, arguments: Value) -> Value {
    let (status, answer) = json_request(
        api,
        Method::POST,
        "/mcp",
        json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": name, "arguments": arguments },
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_ne!(answer["result"]["isError"], true, "{answer}");
    assert!(
        answer["result"]["structuredContent"].is_object(),
        "{answer}"
    );
    answer["result"]["structuredContent"].clone()
}

#[tokio::test]
async fn actual_mcp_calls_share_saved_rest_definitions() {
    const CHILD: &str = "ART_TEST_PIPELINE_DEFINITIONS_ROUTER_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "actual_mcp_calls_share_saved_rest_definitions",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let api = build_router(AppState::new(root.path()));
    let mut body = definition("MCP");
    body["layout"] = json!([{ "kind": "pin", "pin": "words" }]);
    let made = rpc(&api, "pipeline_create", body.clone()).await;
    assert_eq!(made["layout"], body["layout"]);
    let id = made["id"].as_str().unwrap();
    let path = format!("/pipelines/{id}");
    assert_eq!(get(&api, &path).await.1, made);
    assert_eq!(rpc(&api, "pipeline_get", json!({ "id": id })).await, made);
    let mut changed = definition("Changed by MCP");
    changed["id"] = json!(id);
    changed["revision"] = json!(1);
    changed["layout"] = json!([
        { "kind": "heading", "label": "Prompt" },
        { "kind": "pin", "pin": "words" }
    ]);
    let expected_layout = changed["layout"].clone();
    let updated = rpc(&api, "pipeline_update", changed).await;
    assert_eq!(updated["revision"], 2);
    assert_eq!(updated["layout"], expected_layout);
    assert_eq!(get(&api, &path).await.1, updated);
    assert_eq!(
        rpc(&api, "pipelines_list", json!({})).await,
        json!({ "pipelines": [updated] })
    );
}
