use art_server::{build_router, AppState};
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    Router,
};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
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
    assert!(!cursor.is_empty());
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
