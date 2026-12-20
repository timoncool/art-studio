use std::cmp::Reverse;
use std::path::Path;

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
use sha2::{Digest, Sha256};
use tower::ServiceExt;

const WORK_IDS: [&str; 9] = ["oak", "birch", "érable", "pine", "cedar", "ash", "elm", "willow", "spruce"];
const RANDOM: &str = "/works?sort=random&random_seed=305419896&limit=2";

async fn request(router: &Router, method: Method, uri: &str, body: Option<Value>, expected: StatusCode) -> Value {
    request_raw(router, method, uri, body.map(|value| value.to_string()), expected).await
}

async fn request_raw(router: &Router, method: Method, uri: &str, body: Option<String>, expected: StatusCode) -> Value {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::HOST, "127.0.0.1:8798")
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.map_or_else(Body::empty, Body::from))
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

#[tokio::test]
async fn raw_mcp_rejects_repeated_color_arguments_for_either_tool() {
    let (_root, router, _db) = fixture().await;
    for name in ["works_list", "works_duplicates_list"] {
        for (field, arguments) in [
            ("color", r##"{"color":false,"col\u006fr":"#FF0000"}"##),
            ("color_distance", r##"{"color":"#FF0000","color_distance":101,"color_distance":24}"##),
            ("color", r##"{"color":"#FF0000","color":"#FF0000"}"##),
        ] {
            let body = format!(r#"{{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{{"name":"{name}","arguments":{arguments}}}}}"#);
            let reply = request_raw(&router, Method::POST, "/mcp", Some(body), StatusCode::OK).await;
            assert_eq!(reply["result"]["isError"], true, "{reply}");
            let error: Value = serde_json::from_str(reply["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(error, json!({"error":"bad_works_parameter", "detail": format!("{field}: one value")}));
        }
    }
}

#[tokio::test]
async fn raw_mcp_batch_rejects_only_the_repeated_color_call_in_execution_order() {
    let (_root, router, _db) = fixture().await;
    for keep_going in [true, false] {
        let body = format!(r##"{{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{{
            "name":"studio_batch","arguments":{{"keep_going":{keep_going},"calls":[
                {{"name":"works_list","arguments":{{"model":"mock","limit":1}}}},
                {{"name":"works_list","arguments":{{"color":"#000000","color":"#FF0000"}}}},
                {{"name":"works_list","arguments":{{"model":"other","limit":1}}}}
            ]}}}}}}"##);
        let reply = request_raw(&router, Method::POST, "/mcp", Some(body), StatusCode::OK).await;
        assert_eq!(reply["result"]["isError"], false, "{reply}");
        let calls = reply["result"]["structuredContent"]["calls"].as_array().unwrap();
        assert_eq!(calls.len(), if keep_going { 3 } else { 2 });
        assert_eq!(ids(&calls[0]["result"]).collect::<Vec<_>>(), ["spruce"]);
        assert!(calls[1].get("result").is_none());
        let error: Value = serde_json::from_str(calls[1]["error"].as_str().unwrap()).unwrap();
        assert_eq!(error, json!({"error":"bad_works_parameter","detail":"color: one value"}));
        if keep_going {
            assert_eq!(ids(&calls[2]["result"]).collect::<Vec<_>>(), ["willow"]);
        }
    }
}

fn generation_seed(index: usize) -> i64 {
    if index.is_multiple_of(3) { 17 } else { 42 }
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

fn managed_png(id: &str, rgba: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, (rgba.len() / 4) as u32, 1);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.add_itxt_chunk("art-studio".into(), json!({ "id": id }).to_string()).unwrap();
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(rgba).unwrap();
        writer.finish().unwrap();
    }
    bytes
}

fn legacy_color_work(db: &Connection, dir: &Path, id: &str, project: &str, rgba: &[u8]) {
    let relative = format!("2026-12-01/{id}.png");
    std::fs::write(dir.join(&relative), managed_png(id, rgba)).unwrap();
    let n: i64 = db.query_row(
        "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, project)
         VALUES (?1, 1, ?2, ?3, 1, 'river', 'create', 'mock', 42, ?4) RETURNING n",
        params![id, relative, (rgba.len() / 4) as i64, project], |row| row.get(0),
    ).unwrap();
    db.execute("INSERT INTO works_text (rowid, prompt, negative) VALUES (?1, 'river', 'cloud')", [n]).unwrap();
}

fn tool_error(result: &Value) -> Value {
    assert_eq!(result["isError"], true, "{result}");
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[tokio::test]
async fn color_matches_visible_weighted_means_and_filters_pages_and_facets_in_both_transports() {
    let (root, router, db) = fixture().await;
    let dir = root.path().join("data/works");
    std::fs::create_dir_all(dir.join("2026-12-01")).unwrap();
    legacy_color_work(&db, &dir, "partial", "local", &[255, 0, 0, 96, 0, 0, 0, 0]);
    legacy_color_work(&db, &dir, "invisible", "local", &[255, 0, 0, 0, 0, 0, 0, 0]);
    legacy_color_work(&db, &dir, "solid", "local", &[255, 0, 0, 255]);
    legacy_color_work(&db, &dir, "mixed", "local", &[240, 0, 0, 240, 255, 0, 0, 16, 0, 0, 0, 0]);
    legacy_color_work(&db, &dir, "blue", "local", &[0, 0, 255, 255]);
    legacy_color_work(&db, &dir, "facet-only", "local", &[0, 255, 0, 96]);
    db.execute("UPDATE works SET model = 'alternate' WHERE id = 'facet-only'", []).unwrap();
    legacy_color_work(&db, &dir, "sixth", "local", &[
        255, 0, 0, 96, 255, 0, 0, 96, 255, 128, 0, 255, 0, 0, 255, 255,
        255, 255, 0, 255, 255, 0, 255, 255, 0, 255, 255, 255,
    ]);
    legacy_color_work(&db, &dir, "other-red", "other", &[255, 0, 0, 255]);

    let filter = "/works?project=local&facets=1&color=%23FF0000&color_distance=0&limit=1";
    let mut args = json!({ "project": "local", "facets": true, "color": "#FF0000", "color_distance": 0, "limit": 1 });
    let first = get(&router, filter, StatusCode::OK).await;
    assert_eq!(ids(&first).collect::<Vec<_>>(), ["solid"]);
    assert_eq!(first["facets"]["total"], 2);
    assert_eq!(first["facets"]["project"], json!([{ "value": "local", "count": 2 }]));
    assert_eq!(mcp(&router, args.clone()).await["structuredContent"], first);
    args["before"] = first["next"].clone();
    let second = get(&router, &format!("{filter}&before={}", args["before"]), StatusCode::OK).await;
    assert_eq!(ids(&second).collect::<Vec<_>>(), ["partial"]);
    assert_eq!(mcp(&router, args).await["structuredContent"], second);

    let facet_only = get(&router, "/works?project=local&q=cloud&model=mock&facets=1&color=%2300FF00&color_distance=0", StatusCode::OK).await;
    assert_eq!(facet_only["facets"]["total"], 0);
    assert_eq!(facet_only["facets"]["model"], json!([{ "value": "alternate", "count": 1 }]));
    assert_eq!(mcp(&router, json!({
        "project": "local", "q": "cloud", "model": "mock", "facets": true,
        "color": "#00FF00", "color_distance": 0,
    })).await["structuredContent"], facet_only);

    for (hex, distance, expected) in [("F10000", 1, &["mixed"][..]), ("000000", 0, &[][..])] {
        let page = get(&router, &format!("/works?project=local&color=%23{hex}&color_distance={distance}"), StatusCode::OK).await;
        assert_eq!(ids(&page).collect::<Vec<_>>(), expected);
        assert_eq!(mcp(&router, json!({ "project": "local", "color": format!("#{hex}"), "color_distance": distance })).await["structuredContent"], page);
    }
    let transparent: String = db.query_row("SELECT color_palette FROM works WHERE id = 'invisible'", [], |row| row.get(0)).unwrap();
    assert_eq!(transparent, "[]");

    for (suffix, args) in [
        ("color=%23f00", json!({ "color": "#f00" })),
        ("color_distance=24", json!({ "color_distance": 24 })),
        ("color=%23FF0000&color_distance=101", json!({ "color": "#FF0000", "color_distance": 101 })),
        ("color=%23FF0000&color_distance=24.5", json!({ "color": "#FF0000", "color_distance": 24.5 })),
    ] {
        let refusal = get(&router, &format!("/works?{suffix}"), StatusCode::BAD_REQUEST).await;
        assert_eq!(refusal["error"], "bad_works_parameter");
        assert_eq!(tool_error(&mcp(&router, args).await), refusal);
    }
    for suffix in ["color=%23FF0000&color=%23FF0000", "color=%23FF0000&color_distance=0&color_distance=0"] {
        assert_eq!(get(&router, &format!("/works?{suffix}"), StatusCode::BAD_REQUEST).await["error"], "bad_works_parameter");
    }
    for args in [json!({ "color": ["#FF0000", "#FF0000"] }), json!({ "color": "#FF0000", "color_distance": "24" })] {
        assert_eq!(tool_error(&mcp(&router, args).await)["error"], "bad_works_parameter");
    }

    let random = format!("{RANDOM}&project=local&color=%23FF0000");
    let head = get(&router, &random, StatusCode::OK).await;
    let cursor = head["next_cursor"].as_str().unwrap();
    let tail = get(&router, &format!("{random}&color_distance=48&cursor={cursor}"), StatusCode::OK).await;
    assert_eq!(mcp(&router, json!({ "project": "local", "sort": "random", "random_seed": 0x1234_5678u32,
        "limit": 2, "color": "#ff0000", "cursor": cursor })).await["structuredContent"], tail);
    let mismatch = get(&router, &format!("{random}&color_distance=47&cursor={cursor}"), StatusCode::CONFLICT).await;
    assert_eq!(mismatch["error"], "works_cursor_mismatch");
}

#[tokio::test]
async fn schema_six_seven_and_eight_preserve_the_old_cursor_and_durable_color_progress() {
    const FILTER: &str = "/works?project=local&q=cloud&color=%23FF0000&color_distance=0&facets=1&limit=1";
    let args = json!({ "project": "local", "q": "cloud", "color": "#FF0000", "color_distance": 0, "facets": true, "limit": 1 });
    let red = [255, 0, 0, 96];
    for (from, first_via_mcp) in [(6, false), (7, false), (8, false), (8, true)] {
        let root = tempfile::tempdir().unwrap();
        let db_file = root.path().join("data/library.db");
        let dir = root.path().join("data/works");
        let router = build_router(AppState::new(root.path()));
        get(&router, "/works", StatusCode::OK).await;
        drop(router);
        let db = Connection::open(&db_file).unwrap();
        db.execute_batch(
            "DROP TRIGGER color_work_insert; DROP TRIGGER color_work_delete;
             DROP TRIGGER color_work_selectors; DROP TRIGGER color_work_palette; DROP TRIGGER color_work_review;
             DROP TABLE color_changes; DROP TABLE color_scopes; DROP TABLE color_members;
             DROP INDEX works_uncolored; DROP INDEX works_uncolored_project;
             ALTER TABLE works DROP COLUMN color_palette;
             ALTER TABLE works DROP COLUMN color_error;",
        ).unwrap();
        if from < 8 {
            db.execute_batch(
                "DROP INDEX works_sort_rating; DROP INDEX works_sort_name; DROP INDEX works_sort_size;
                 DROP INDEX works_sort_last_viewed; ALTER TABLE works DROP COLUMN last_viewed_at;",
            ).unwrap();
        }
        if from < 7 {
            db.execute_batch("DROP INDEX works_pending_fingerprint_id; DROP INDEX works_pending_fingerprint_project_id;").unwrap();
        }
        db.pragma_update(None, "user_version", from).unwrap();

        let count: usize = if from == 8 { 161 } else { 33 };
        std::fs::create_dir_all(dir.join("2026-12-01")).unwrap();
        legacy_color_work(&db, &dir, "bad", "local", &red);
        for number in 1..count {
            legacy_color_work(&db, &dir, &format!("row{number:04}"), "local", &red);
        }
        legacy_color_work(&db, &dir, "unrelated", "other", &red);
        let bad_file = dir.join("2026-12-01/bad.png");
        std::fs::write(&bad_file, b"corrupt PNG").unwrap();
        std::fs::remove_file(dir.join("2026-12-01/unrelated.png")).unwrap();
        let digest = "a".repeat(64);
        db.execute("UPDATE works SET exact_pixel_digest = ?1 WHERE id IN ('bad', 'row0001')", [&digest]).unwrap();
        if from == 8 {
            db.execute("UPDATE works SET last_viewed_at = 123 WHERE id = 'bad'", []).unwrap();
        }

        let mut old_order = db.prepare("SELECT id, n FROM works WHERE project = 'local'").unwrap()
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))
            .unwrap().map(|row| {
                let (id, n) = row.unwrap();
                let input = [8u32.to_be_bytes().as_slice(), id.as_bytes()].concat();
                let hash = Sha256::digest(input);
                let rank: [u8; 8] = hash[..8].try_into().unwrap();
                (rank, Reverse(n), id)
            }).collect::<Vec<_>>();
        old_order.sort_unstable();
        let (rank, Reverse(boundary), _) = &old_order[0];
        let legacy_scope = Sha256::digest(
            br#"[8," WHERE purpose IS NULL AND n IN (SELECT rowid FROM works_text WHERE works_text MATCH ?) AND project = ?",["\"cloud\"*","local"]]"#,
        );
        let cursor = URL_SAFE_NO_PAD.encode([
            &[1], legacy_scope.as_slice(), rank.as_slice(), boundary.to_be_bytes().as_slice(),
        ].concat());
        drop(db);

        let router = build_router(AppState::new(root.path()));
        let random = "/works?project=local&q=cloud&sort=random&random_seed=8&limit=1";
        let head = get(&router, random, StatusCode::OK).await;
        assert_eq!(head["next_cursor"], cursor);
        assert_eq!(ids(&head).collect::<Vec<_>>(), [old_order[0].2.as_str()]);
        let first = if first_via_mcp {
            tool_error(&mcp(&router, args.clone()).await)
        } else {
            get(&router, FILTER, StatusCode::CONFLICT).await
        };
        let diagnostic = json!([{ "id": "bad", "code": "not_a_picture", "retryable": true }]);
        assert_eq!(first["error"], "color_index_pending");
        let discovered = count <= 128;
        assert_eq!(first["indexing"], json!({
            "scope_complete": discovered,
            "pending": discovered.then_some(count - 32), "failed": discovered.then_some(1),
            "complete": false, "examined": 32, "errors": diagnostic,
        }));
        for field in ["works", "facets", "next_cursor"] {
            assert!(first.get(field).is_none());
        }
        drop(router);

        let router = build_router(AppState::new(root.path()));
        let next = get(&router, &format!("{random}&cursor={cursor}"), StatusCode::OK).await;
        assert_eq!(ids(&next).collect::<Vec<_>>(), [old_order[1].2.as_str()]);
        assert_eq!(mcp(&router, json!({
            "project": "local", "q": "cloud", "sort": "random", "random_seed": 8, "limit": 1, "cursor": cursor
        })).await["structuredContent"], next);
        let db = Connection::open(&db_file).unwrap();
        let backup = Connection::open_with_flags(
            db_file.with_file_name(format!("library.db.schema-{from}.bak")),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        ).unwrap();
        assert_eq!(backup.pragma_query_value(None, "user_version", |row| row.get::<_, i32>(0)).unwrap(), from);
        assert_eq!(db.pragma_query_value(None, "user_version", |row| row.get::<_, i32>(0)).unwrap(), 15);
        assert_eq!(db.query_row("SELECT COUNT(color_palette) FROM works", [], |row| row.get::<_, i64>(0)).unwrap(), 31);
        let viewed: Option<i64> = db.query_row("SELECT last_viewed_at FROM works WHERE id = 'bad'", [], |row| row.get(0)).unwrap();
        assert_eq!(viewed, (from == 8).then_some(123));
        let readiness = get(&router, "/works/duplicates/readiness?project=local&limit=1", StatusCode::OK).await;
        assert_eq!(readiness, json!({ "remaining": 1, "has_more": true }));
        let exact = get(&router, "/works/duplicates?project=local", StatusCode::OK).await;
        assert_eq!(exact["groups"][0]["digest"], digest);
        assert_eq!(exact["groups"][0]["work_ids"], json!(["bad", "row0001"]));

        let mut untouched = count - 32;
        while untouched != 0 {
            let indexed = untouched.min(32);
            let retry = if indexed < 32 { 1 } else { 0 };
            untouched -= indexed;
            let reply = tool_error(&mcp(&router, args.clone()).await);
            assert_eq!(reply["error"], if untouched > 0 { "color_index_pending" } else { "color_index_failed" });
            assert_eq!(reply["indexing"], json!({
                "scope_complete": true, "pending": untouched, "failed": 1, "examined": indexed + retry,
                "complete": false, "errors": diagnostic,
            }));
        }
        let failure = get(&router, FILTER, StatusCode::CONFLICT).await;
        assert_eq!(failure["indexing"]["examined"], 1);
        assert_eq!(tool_error(&mcp(&router, args.clone()).await), failure);
        std::fs::write(&bad_file, managed_png("bad", &red)).unwrap();
        let complete = get(&router, FILTER, StatusCode::OK).await;
        assert_eq!(complete["facets"]["total"], count);
        assert_eq!(mcp(&router, args.clone()).await["structuredContent"], complete);
        assert_eq!(get(&router, "/works/duplicates?project=local&color=%23FF0000", StatusCode::OK).await, exact);
        let unrelated_untouched: bool = db.query_row(
            "SELECT color_error IS NULL AND color_palette IS NULL FROM works WHERE id = 'unrelated'", [], |row| row.get(0),
        ).unwrap();
        assert!(unrelated_untouched);
    }
}

#[tokio::test]
async fn color_retries_rotate_and_overlapping_scopes_reconcile_repairs_and_filter_changes() {
    let (root, router, db) = fixture().await;
    let dir = root.path().join("data/works");
    std::fs::create_dir_all(dir.join("2026-12-01")).unwrap();
    let red = [255, 0, 0, 96];
    for number in 0..65 {
        let id = format!("broken{number:02}");
        legacy_color_work(&db, &dir, &id, "local", &red);
        std::fs::remove_file(dir.join(format!("2026-12-01/{id}.png"))).unwrap();
    }
    let broad = "/works?project=local&color=%23FF0000";
    for (pending, failed) in [(33, 32), (1, 64), (0, 65)] {
        let reply = get(&router, broad, StatusCode::CONFLICT).await;
        assert_eq!(reply["indexing"]["scope_complete"], true);
        assert_eq!(reply["indexing"]["pending"], pending);
        assert_eq!(reply["indexing"]["failed"], failed);
        assert_eq!(reply["indexing"]["examined"], 32);
        assert_eq!(reply["indexing"]["errors"].as_array().unwrap().len(), 32);
    }

    db.execute("UPDATE works SET model = 'rare' WHERE id = 'broken64'", []).unwrap();
    let narrow = "/works?project=local&model=rare&color=%23FF0000";
    let refusal = get(&router, narrow, StatusCode::CONFLICT).await;
    assert_eq!(refusal["indexing"]["errors"], json!([
        { "id": "broken64", "code": "work_file_missing", "retryable": true },
    ]));

    for number in [63, 64] {
        let id = format!("broken{number:02}");
        std::fs::write(dir.join(format!("2026-12-01/{id}.png")), managed_png(&id, &red)).unwrap();
    }
    let still_failed = get(&router, broad, StatusCode::CONFLICT).await;
    assert_eq!(still_failed["indexing"]["failed"], 65);
    let after = get(&router, broad, StatusCode::CONFLICT).await;
    assert_eq!(after["indexing"]["failed"], 63);
    let repaired = get(&router, narrow, StatusCode::OK).await;
    assert_eq!(ids(&repaired).collect::<Vec<_>>(), ["broken64"]);

    db.execute("UPDATE works SET model = 'rare' WHERE id = 'broken00'", []).unwrap();
    let refusal = get(&router, narrow, StatusCode::CONFLICT).await;
    assert_eq!(refusal["indexing"]["scope_complete"], true);
    assert_eq!(refusal["indexing"]["failed"], 1);
    assert_eq!(refusal["indexing"]["errors"][0]["id"], "broken00");
}

#[tokio::test]
async fn combined_colors_match_one_work_before_paging_with_shared_tolerance() {
    let (root, router, db) = fixture().await;
    let dir = root.path().join("data/works");
    std::fs::create_dir_all(dir.join("2026-12-01")).unwrap();
    let both = [255, 0, 0, 255, 0, 0, 255, 255];
    legacy_color_work(&db, &dir, "pair-old", "local", &both);
    legacy_color_work(&db, &dir, "pair-new", "local", &both);
    legacy_color_work(&db, &dir, "red-only", "local", &both[..4]);
    legacy_color_work(&db, &dir, "blue-only", "local", &both[4..]);
    legacy_color_work(&db, &dir, "pair-elsewhere", "other", &both);
    let filter = "/works?project=local&color=%23FE0000,%230000FE&facets=1&limit=1";
    let first = get(&router, &format!("{filter}&color_distance=1"), StatusCode::OK).await;
    assert_eq!(ids(&first).collect::<Vec<_>>(), ["pair-new"]);
    assert_eq!(first["facets"]["total"], 2);
    assert_eq!(first["facets"]["model"], json!([{ "value": "mock", "count": 2 }]));
    assert_eq!(first["facets"]["project"], json!([{ "value": "local", "count": 2 }]));
    let second = get(&router, &format!("{filter}&color_distance=1&before={}", first["next"]), StatusCode::OK).await;
    assert_eq!(ids(&second).collect::<Vec<_>>(), ["pair-old"]);
    let strict = get(&router, &format!("{filter}&color_distance=0"), StatusCode::OK).await;
    assert_eq!(strict["facets"]["total"], 0);
    assert_eq!(first["facets"]["palette"], strict["facets"]["palette"]);
    let args = json!({ "project": "local", "color": "#0000fe,#FE0000", "color_distance": 1, "facets": true, "limit": 1 });
    assert_eq!(mcp(&router, args).await["structuredContent"], first);
    for invalid in ["%23FF0000,", "%23FF0000,%23BA", &["%23FF0000"; 17].join(",")] {
        get(&router, &format!("/works?color={invalid}"), StatusCode::BAD_REQUEST).await;
    }
}
