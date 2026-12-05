use art_server::{build_router, AppState};
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use tower::ServiceExt;

async fn request(
    router: &Router,
    method: Method,
    path: &str,
    body: Option<Value>,
    expected: StatusCode,
) -> Value {
    let request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "127.0.0.1")
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.map_or_else(Body::empty, |body| Body::from(body.to_string())))
        .unwrap();
    let response = router.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    assert_eq!(
        status,
        expected,
        "{path}: {}",
        String::from_utf8_lossy(&bytes)
    );
    serde_json::from_slice(&bytes).unwrap()
}

async fn get(router: &Router, path: &str) -> Value {
    request(router, Method::GET, path, None, StatusCode::OK).await
}

async fn post(router: &Router, path: &str, body: Value) -> Value {
    request(router, Method::POST, path, Some(body), StatusCode::OK).await
}

async fn mcp(router: &Router, arguments: Value) -> Value {
    let response = post(
        router,
        "/mcp",
        json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": "works_duplicates_list", "arguments": arguments }
        }),
    )
    .await;
    assert!(response["result"].is_object(), "{response}");
    response["result"].clone()
}

async fn make_work(router: &Router, project: &str, seed: u32) -> String {
    let task = post(
        router,
        "/tasks",
        json!({
            "project": project, "model": "mock", "prompt": "river", "seed": seed,
            "width": 640, "height": 480, "steps": 2
        }),
    )
    .await;
    let job = task["units"][0]["job_id"].as_str().unwrap();
    let done = get(router, &format!("/jobs/{job}?wait=15")).await;
    assert_eq!(done["status"], "done", "{done}");
    done["result"]["work"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn duplicate_pages_match_mcp_and_keep_identical_works_in_their_project() {
    let root = tempfile::tempdir().unwrap();
    let router = build_router(AppState::new(root.path()));
    let left = post(&router, "/projects", json!({ "name": "Left" })).await;
    let right = post(&router, "/projects", json!({ "name": "Right" })).await;
    let left = left["id"].as_str().unwrap();
    let right = right["id"].as_str().unwrap();
    let left_ids = BTreeSet::from([
        make_work(&router, left, 31).await,
        make_work(&router, left, 31).await,
    ]);
    let right_ids = BTreeSet::from([
        make_work(&router, right, 31).await,
        make_work(&router, right, 31).await,
    ]);
    make_work(&router, left, 32).await;

    let first = get(&router, "/works/duplicates?limit=1&q=river").await;
    let cursor = first["next_cursor"].as_str().expect("next page cursor");
    let old_scope = blake3::hash(concat!(
        "Query { limit: 1, before: None, task: None, project: None, text: Some(\"river\"), ",
        "expression: None, prompt_exact: None, model: [], operation: [], favorite: None, disliked: None, ",
        "since: None, until: None, seed: None, size: None, steps: None, sampler: None, cfg: None, ",
        "min_width: None, min_height: None, parent: None, purpose: None, with_purposes: false }",
    ).as_bytes()).to_hex().to_string();
    let boundary = &first["groups"][0];
    let old_cursor = URL_SAFE_NO_PAD.encode(json!([1, old_scope, boundary["project"], boundary["digest"]]).to_string());
    assert_eq!(cursor, old_cursor);
    let cursor = old_cursor.as_str();
    let mcp_first = mcp(&router, json!({ "limit": 1, "q": "river" })).await;
    assert_eq!(mcp_first["isError"], false, "{mcp_first}");
    assert_eq!(mcp_first["structuredContent"], first);

    let encoded = utf8_percent_encode(cursor, NON_ALPHANUMERIC);
    for (query, args) in [
        (
            format!("limit=1&cursor={encoded}&q=forest"),
            json!({ "limit": 1, "cursor": cursor, "q": "forest" }),
        ),
        (
            format!("limit=1&cursor={encoded}&q=river&project={left}"),
            json!({ "limit": 1, "cursor": cursor, "q": "river", "project": left }),
        ),
    ] {
        request(
            &router,
            Method::GET,
            &format!("/works/duplicates?{query}"),
            None,
            StatusCode::BAD_REQUEST,
        )
        .await;
        let refusal = mcp(&router, args).await;
        assert_eq!(refusal["isError"], true, "{refusal}");
    }

    let second = get(
        &router,
        &format!("/works/duplicates?limit=1&q=river&cursor={encoded}"),
    )
    .await;
    assert!(second["next_cursor"].is_null(), "{second}");
    let mcp_second = mcp(
        &router,
        json!({ "limit": 1, "cursor": cursor, "q": "river" }),
    )
    .await;
    assert_eq!(mcp_second["isError"], false, "{mcp_second}");
    assert_eq!(mcp_second["structuredContent"], second);

    let scoped = get(&router, &format!("/works/duplicates?project={left}")).await;
    let groups = [first, second].map(|page| {
        let groups = page["groups"].as_array().unwrap();
        assert_eq!(groups.len(), 1, "{page}");
        groups[0].clone()
    });
    assert_ne!(groups[0]["project"], groups[1]["project"]);
    assert_eq!(groups[0]["digest"], groups[1]["digest"]);
    assert!(groups[0]["digest"]
        .as_str()
        .is_some_and(|digest| !digest.is_empty()));
    for group in groups {
        let ids: BTreeSet<_> = group["work_ids"]
            .as_array()
            .unwrap()
            .iter()
            .map(|id| id.as_str().unwrap().to_owned())
            .collect();
        match group["project"].as_str().unwrap() {
            project if project == left => {
                assert_eq!(ids, left_ids);
                assert_eq!(scoped["groups"], json!([group]));
                assert!(scoped["next_cursor"].is_null());
            }
            project if project == right => assert_eq!(ids, right_ids),
            project => panic!("unexpected project {project}"),
        }
    }

    for (query, args) in [
        ("cursor=bad%21cursor", json!({ "cursor": "bad!cursor" })),
        ("facets=1", json!({ "facets": true })),
    ] {
        request(
            &router,
            Method::GET,
            &format!("/works/duplicates?{query}"),
            None,
            StatusCode::BAD_REQUEST,
        )
        .await;
        let refusal = mcp(&router, args).await;
        assert_eq!(refusal["isError"], true, "{refusal}");
    }
}

#[tokio::test]
async fn duplicate_color_changes_eligibility_without_changing_group_order_and_binds_the_cursor() {
    let root = tempfile::tempdir().unwrap();
    let router = build_router(AppState::new(root.path()));
    get(&router, "/works").await;
    let index = Connection::open(root.path().join("data/library.db")).unwrap();
    let red = "[[255,0,0]]";
    let blue = "[[0,0,255]]";
    for (id, project, digit, palette) in [
        ("a", "left", '1', red), ("b", "left", '1', red),
        ("c", "right", '1', red), ("d", "right", '1', red),
        ("e", "left", '2', blue), ("f", "left", '2', blue),
        ("g", "right", '2', "[]"), ("h", "right", '2', "[]"),
    ] {
        index.execute(
            "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, project,
                                exact_pixel_digest, color_palette)
             VALUES (?1, 1, 'fixture.png', 1, 1, '', 'create', 'mock', 0, ?2, ?3, ?4)",
            params![id, project, digit.to_string().repeat(64), palette],
        ).unwrap();
    }
    assert_eq!(get(&router, "/works/duplicates").await["groups"].as_array().unwrap().len(), 4);
    let first = get(&router, "/works/duplicates?limit=1&color=%23ff0000").await;
    assert_eq!(first["groups"][0]["project"], "left");
    let first_tool = mcp(&router, json!({ "limit": 1, "color": "#FF0000", "color_distance": 48 })).await;
    assert_eq!(first_tool["isError"], false);
    assert_eq!(first_tool["structuredContent"], first);
    let cursor = first["next_cursor"].as_str().unwrap();
    let tail = get(&router, &format!("/works/duplicates?limit=1&color=%23FF0000&color_distance=048&cursor={cursor}")).await;
    assert_eq!(tail["groups"][0]["project"], "right");
    assert!(tail["next_cursor"].is_null());
    let tail_tool = mcp(&router, json!({ "limit": 1, "color": "#ff0000", "cursor": cursor })).await;
    assert_eq!(tail_tool["structuredContent"], tail);

    for (query, args) in [
        ("color=%23FF0100", json!({ "color": "#FF0100" })),
        ("color=%23FF0000&color_distance=49", json!({ "color": "#FF0000", "color_distance": 49 })),
        ("", json!({})),
    ] {
        let mut args = args;
        args["cursor"] = json!(cursor);
        args["limit"] = json!(1);
        let rest = request(&router, Method::GET, &format!("/works/duplicates?limit=1&cursor={cursor}&{query}"), None, StatusCode::BAD_REQUEST).await;
        let tool = mcp(&router, args).await;
        assert_eq!(tool["isError"], true);
        assert_eq!(serde_json::from_str::<Value>(tool["content"][0]["text"].as_str().unwrap()).unwrap(), rest);
    }

    art_server::i18n::set_language("ru").unwrap();
    index.execute("UPDATE works SET color_palette = NULL WHERE id = 'a'", []).unwrap();
    let rest = request(&router, Method::GET, "/works/duplicates?color=%23FF0000&project=left", None, StatusCode::CONFLICT).await;
    assert_eq!(rest["error"], "color_index_failed");
    assert!(rest["detail"].as_str().unwrap().contains("Восстановите оригиналы"));
    assert_eq!(rest["indexing"], json!({
        "complete": false, "scope_complete": true, "pending": 0, "failed": 1, "examined": 1,
        "errors": [{ "id": "a", "code": "work_file_missing", "retryable": true }],
    }));
    let refusal = mcp(&router, json!({ "color": "#FF0000", "project": "left" })).await;
    assert_eq!(refusal["isError"], true);
    assert_eq!(serde_json::from_str::<Value>(refusal["content"][0]["text"].as_str().unwrap()).unwrap(), rest);
    art_server::i18n::set_language("en").unwrap();
}
