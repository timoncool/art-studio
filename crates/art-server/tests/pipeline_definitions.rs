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
    let made = rpc(&api, "pipeline_create", definition("MCP")).await;
    let id = made["id"].as_str().unwrap();
    let path = format!("/pipelines/{id}");
    assert_eq!(get(&api, &path).await.1, made);
    assert_eq!(rpc(&api, "pipeline_get", json!({ "id": id })).await, made);
    let mut changed = definition("Changed by MCP");
    changed["id"] = json!(id);
    changed["revision"] = json!(1);
    let updated = rpc(&api, "pipeline_update", changed).await;
    assert_eq!(updated["revision"], 2);
    assert_eq!(get(&api, &path).await.1, updated);
    assert_eq!(
        rpc(&api, "pipelines_list", json!({})).await,
        json!({ "pipelines": [updated] })
    );
}
