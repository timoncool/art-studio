use std::cmp::Reverse;

use art_server::{build_router, AppState};
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    Router,
};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tower::ServiceExt;

const WORK_IDS: [&str; 9] = ["oak", "birch", "érable", "pine", "cedar", "ash", "elm", "willow", "spruce"];
const RANDOM: &str = "/works?sort=random&random_seed=305419896&limit=2";

async fn request(router: &Router, method: Method, uri: &str, body: Option<Value>, expected: StatusCode) -> Value {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::HOST, "127.0.0.1:8798")
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.map_or_else(Body::empty, |body| Body::from(body.to_string())))
        .unwrap();
    let response = router.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    assert_eq!(status, expected, "{uri}: {}", String::from_utf8_lossy(&body));
    serde_json::from_slice(&body).unwrap()
}

async fn get(router: &Router, uri: &str, expected: StatusCode) -> Value {
    request(router, Method::GET, uri, None, expected).await
}

async fn mcp(router: &Router, arguments: Value) -> Value {
    request(router, Method::POST, "/mcp", Some(json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "works_list", "arguments": arguments },
    })), StatusCode::OK).await["result"].clone()
}

fn generation_seed(index: usize) -> i64 {
    if index % 3 == 0 { 17 } else { 42 }
}

async fn fixture() -> (tempfile::TempDir, Router, Connection) {
    let root = tempfile::tempdir().unwrap();
    let router = build_router(AppState::new(root.path()));
    get(&router, "/works", StatusCode::OK).await;
    let index = Connection::open(root.path().join("data/library.db")).unwrap();
    for (position, id) in WORK_IDS.into_iter().enumerate() {
        let model = if position % 2 == 0 { "mock" } else { "other" };
        index.execute(
            "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed)
             VALUES (?1, 1, 'fixture.png', 640, 480, 'tree', 'create', ?2, ?3)",
            params![id, model, generation_seed(position)],
        ).unwrap();
    }
    (root, router, index)
}

fn reference(random_seed: u32, seed: Option<i64>) -> Vec<&'static str> {
    let mut ranked: Vec<_> = WORK_IDS.into_iter().enumerate()
        .filter(|(index, _)| seed.is_none_or(|seed| generation_seed(*index) == seed))
        .map(|(index, id)| {
            let input = [random_seed.to_be_bytes().as_slice(), id.as_bytes()].concat();
            let hash = Sha256::digest(input);
            let rank: [u8; 8] = hash[..8].try_into().unwrap();
            (rank, Reverse(index), id)
        })
        .collect();
    ranked.sort_unstable();
    ranked.into_iter().map(|(_, _, id)| id).collect()
}

fn ids(page: &Value) -> impl Iterator<Item = &str> {
    page["works"].as_array().unwrap().iter().map(|work| work["id"].as_str().unwrap())
}

async fn pages(router: &Router, query: &str, mut page: Value) -> Vec<String> {
    let mut works = Vec::new();
    for _ in 0..=WORK_IDS.len() {
        assert_eq!(page.get("next"), Some(&Value::Null));
        works.extend(ids(&page).map(str::to_owned));
        match page.get("next_cursor").expect("random page cursor") {
            Value::Null => return works,
            Value::String(cursor) => {
                page = get(router, &format!("{query}&cursor={cursor}"), StatusCode::OK).await;
            }
            value => panic!("unexpected cursor {value}"),
        }
    }
    panic!("random pagination did not terminate")
}

#[tokio::test]
async fn seeded_pages_match_the_reference_and_survive_deleting_the_boundary() {
    let (_root, router, index) = fixture().await;
    let head = get(&router, RANDOM, StatusCode::OK).await;
    let expected = reference(0x1234_5678, None);
    assert_eq!(ids(&head).collect::<Vec<_>>(), expected[..2]);
    assert_eq!(pages(&router, RANDOM, head.clone()).await, expected);
    let repeated = get(&router, RANDOM, StatusCode::OK).await;
    assert_eq!(repeated, head);
    assert_eq!(pages(&router, RANDOM, repeated).await, expected);

    let other = "/works?sort=random&random_seed=4294967295&limit=2";
    let shuffled = pages(&router, other, get(&router, other, StatusCode::OK).await).await;
    assert_eq!(shuffled, reference(u32::MAX, None));
    assert_ne!(shuffled, expected);

    let filtered = format!("{RANDOM}&seed=42");
    let page = get(&router, &filtered, StatusCode::OK).await;
    assert_eq!(pages(&router, &filtered, page).await, reference(0x1234_5678, Some(42)));

    let cursor = head["next_cursor"].as_str().unwrap();
    assert_eq!(index.execute("DELETE FROM works WHERE id = ?", [expected[1]]).unwrap(), 1);
    let tail = get(&router, &format!("{RANDOM}&cursor={cursor}"), StatusCode::OK).await;
    assert_eq!(pages(&router, RANDOM, tail).await, expected[2..]);
    let refreshed = get(&router, RANDOM, StatusCode::OK).await;
    let expected: Vec<_> = expected.iter().enumerate()
        .filter_map(|(index, &id)| (index != 1).then_some(id))
        .collect();
    assert_eq!(pages(&router, RANDOM, refreshed).await, expected);
}

#[tokio::test]
async fn random_cursors_accept_normalized_filters_but_reject_other_queries() {
    let (_root, router, _index) = fixture().await;
    let default = get(&router, "/works?limit=2", StatusCode::OK).await;
    assert!(default.get("next_cursor").is_none());
    let before = default["next"].as_i64().unwrap();
    let older = get(&router, &format!("/works?limit=2&before={before}"), StatusCode::OK).await;
    assert_eq!(ids(&default).collect::<Vec<_>>(), ["spruce", "willow"]);
    assert_eq!(ids(&older).collect::<Vec<_>>(), ["elm", "ash"]);

    let first = get(&router, &format!("{RANDOM}&model=mock,other&size=4:3"), StatusCode::OK).await;
    let cursor = first["next_cursor"].as_str().unwrap();
    let equivalent = format!("/works?model=other&model=mock,other&sort=random&random_seed=0305419896&size=8:6&limit=1&facets=1&cursor={cursor}");
    let continued = get(&router, &equivalent, StatusCode::OK).await;
    assert_eq!(ids(&continued).collect::<Vec<_>>(), reference(0x1234_5678, None)[2..3]);

    for query in [
        format!("{RANDOM}&model=mock&size=4:3"),
        format!("{RANDOM}&model=mock,other&size=4:3&seed=42"),
        "/works?sort=random&random_seed=1&model=mock,other&size=4:3".into(),
    ] {
        let answer = get(&router, &format!("{query}&cursor={cursor}"), StatusCode::CONFLICT).await;
        assert_eq!(answer["error"], "works_cursor_mismatch");
    }

    for query in [
        "/works?sort=random".into(),
        "/works?sort=unknown".into(),
        "/works?random_seed=1".into(),
        "/works?sort=random&random_seed=".into(),
        "/works?sort=random&random_seed=4294967296".into(),
        "/works?sort=random&random_seed=%2B1".into(),
        "/works?sort=random&random_seed=-1".into(),
        format!("{RANDOM}&random_seed=1"),
        format!("{RANDOM}&sort=random"),
        format!("{RANDOM}&before=4"),
        format!("{RANDOM}&cursor="),
        format!("{RANDOM}&cursor=bad%21cursor"),
        format!("{RANDOM}&cursor={cursor}&cursor={cursor}"),
        format!("/works?cursor={cursor}"),
    ] {
        let answer = get(&router, &query, StatusCode::BAD_REQUEST).await;
        assert_eq!(answer["error"], "bad_request");
    }
}

#[tokio::test]
async fn seeded_result_pages_match_through_rest_and_mcp() {
    let (_other_root, other_router, other_index) = fixture().await;
    other_index.execute("DELETE FROM works", []).unwrap();
    let (_root, router, _index) = fixture().await;
    let other = mcp(&other_router, json!({ "sort": "random", "random_seed": 0x1234_5678u32, "limit": 2 })).await;
    assert_eq!(other["isError"], false, "{other}");
    assert_eq!(other["structuredContent"]["works"], json!([]));
    let head = get(&router, RANDOM, StatusCode::OK).await;
    let first = mcp(&router, json!({ "sort": "random", "random_seed": 0x1234_5678u32, "limit": 2 })).await;
    assert_eq!(first["isError"], false, "{first}");
    assert_eq!(first["structuredContent"], head);

    let cursor = head["next_cursor"].as_str().unwrap();
    let encoded = utf8_percent_encode(cursor, NON_ALPHANUMERIC);
    let rest = get(&router, &format!("{RANDOM}&cursor={encoded}"), StatusCode::OK).await;
    let continuation = mcp(&router, json!({
        "sort": "random", "random_seed": 0x1234_5678u32, "limit": 2, "cursor": cursor,
    })).await;
    assert_eq!(continuation["isError"], false, "{continuation}");
    assert_eq!(continuation["structuredContent"], rest);

    let refusal = mcp(&router, json!({
        "sort": "random", "random_seed": 9, "limit": 2, "cursor": cursor,
    })).await;
    assert_eq!(refusal["isError"], true, "{refusal}");
}
