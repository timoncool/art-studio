use art_server::{build_router, AppState};
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    response::Response,
    Router,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use tower::ServiceExt;

const ANIMATION: &str = include_str!("../../art-plugin-animation/plugin.json");

fn signed(key: &minisign::KeyPair, index: &Value, revision: u64) -> Value {
    let mut index = index.clone();
    index["revision"] = json!(revision);
    let index = index.to_string();
    let signature = minisign::sign(Some(&key.pk), &key.sk, index.as_bytes(), None, None).unwrap();
    json!({"index": index, "signature": STANDARD.encode(signature.into_string())})
}

async fn send(
    api: &Router,
    method: Method,
    path: &str,
    body: Body,
    origin: Option<&str>,
) -> Response {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "127.0.0.1")
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(origin) = origin {
        request = request.header(header::ORIGIN, origin);
    }
    api.clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap()
}

async fn post(api: &Router, path: &str, value: Value) -> Response {
    send(api, Method::POST, path, Body::from(value.to_string()), None).await
}

async fn payload(response: Response, expected: StatusCode) -> Value {
    assert_eq!(response.status(), expected);
    let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    serde_json::from_slice(&body).unwrap()
}

fn local_index(manifest: &Value) -> Value {
    let releases = manifest["platforms"].as_array().unwrap().iter().enumerate().map(|(i, platform)| json!({
        "platform": platform, "size": 3, "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        "asset_id": format!("animation-{i}"),
    })).collect::<Vec<_>>();
    json!({"schema_version": 1, "blocked_ids": [], "entries": [{
        "manifest": manifest, "description": "Animation fixture", "stars": 0,
        "updated_at": "fixture", "tier": "community", "releases": releases,
    }]})
}

#[tokio::test]
async fn plugin_rest_and_mcp_share_the_local_registry() {
    let root = tempfile::tempdir().unwrap();
    let key = minisign::KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).unwrap();
    let api = build_router(AppState::new(root.path()).with_marketplace_key(&key.pk.to_base64()).unwrap());
    let manifest: Value = serde_json::from_str(ANIMATION).unwrap();
    let index = local_index(&manifest);
    let snapshot = signed(&key, &index, 1);
    let evil = Some("https://foreign.example");

    for (method, path) in [
        (Method::GET, "/plugins"),
        (Method::GET, "/plugins/marketplace"),
        (Method::GET, "/plugins/animation"),
        (Method::POST, "/plugins/manifest/validate"),
        (Method::POST, "/plugins/marketplace/refresh"),
        (Method::POST, "/plugins/install"),
        (Method::POST, "/plugins/animation/enable"),
        (Method::POST, "/plugins/animation/disable"),
        (Method::POST, "/plugins/animation/invoke"),
        (Method::DELETE, "/plugins/animation"),
    ] {
        assert_eq!(
            send(&api, method, path, Body::from("{}"), evil)
                .await
                .status(),
            StatusCode::FORBIDDEN,
            "{path}"
        );
    }
    let refresh = json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
        "params":{"name":"plugin_marketplace_refresh","arguments":snapshot}});
    assert_eq!(
        send(
            &api,
            Method::POST,
            "/mcp",
            Body::from(refresh.to_string()),
            evil
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    let batch = json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{
        "name":"studio_batch","arguments":{"calls":[
            {"name":"studio_status","arguments":{}},
            {"name":"plugin_marketplace_refresh","arguments":snapshot}
        ]}
    }});
    assert_eq!(
        send(
            &api,
            Method::POST,
            "/mcp",
            Body::from(batch.to_string()),
            evil
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    let market = send(
        &api,
        Method::GET,
        "/plugins/marketplace",
        Body::empty(),
        None,
    )
    .await;
    assert_eq!(
        payload(market, StatusCode::SERVICE_UNAVAILABLE).await["error"],
        "plugins_marketplace_unavailable"
    );
    let absent = post(&api, "/plugins/marketplace/refresh", json!({})).await;
    assert_eq!(
        payload(absent, StatusCode::SERVICE_UNAVAILABLE).await["error"],
        "plugins_marketplace_unavailable"
    );
    assert_eq!(
        payload(
            post(
                &api,
                "/plugins/manifest/validate",
                json!({"manifest":manifest})
            )
            .await,
            StatusCode::OK
        )
        .await["valid"],
        true
    );
    let huge = send(
        &api,
        Method::POST,
        "/plugins/marketplace/refresh",
        Body::from(vec![b' '; 1024 * 1024 + 129]),
        None,
    )
    .await;
    assert_eq!(
        payload(huge, StatusCode::PAYLOAD_TOO_LARGE).await["error"],
        "plugins_invalid"
    );
    let huge_index = send(
        &api,
        Method::POST,
        "/plugins/marketplace/refresh",
        Body::from(json!({"index":" ".repeat(1024 * 1024 + 129),"signature":"fixture"}).to_string()),
        None,
    )
    .await;
    assert_eq!(
        payload(huge_index, StatusCode::PAYLOAD_TOO_LARGE).await["error"],
        "plugins_invalid"
    );

    let tools = payload(
        post(
            &api,
            "/mcp",
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let tools = tools["result"]["tools"].as_array().unwrap();
    for name in [
        "plugins_list",
        "plugin_manifest_validate",
        "plugin_marketplace_list",
        "plugin_marketplace_refresh",
        "plugin_install",
        "plugin_get",
        "plugin_uninstall",
        "plugin_enable",
        "plugin_disable",
        "plugin_invoke",
    ] {
        assert!(
            tools.iter().any(|tool| tool["name"] == name),
            "missing {name}"
        );
    }
    let response = payload(post(&api, "/mcp", refresh).await, StatusCode::OK).await;
    assert_ne!(response["result"]["isError"], true, "{response}");
    let install = |encoded| json!({"id":"animation","version":"0.1.0","platform":"linux-x86_64","archive_base64":encoded});
    let bad = post(&api, "/plugins/install", install("eHl6")).await;
    assert_eq!(
        payload(bad, StatusCode::BAD_REQUEST).await["error"],
        "plugins_integrity"
    );
    let none = send(&api, Method::GET, "/plugins", Body::empty(), None).await;
    assert_eq!(payload(none, StatusCode::OK).await, json!([]));
    let installed = payload(
        post(&api, "/plugins/install", install("YWJj")).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(installed["enabled"], false);
    assert_eq!(installed["size"], 3);
    assert!(installed.get("archive").is_none());
    assert!(installed.get("archive_base64").is_none());

    let denied = post(
        &api,
        "/plugins/animation/enable",
        json!({
            "approved_permissions":{"network":["loopback"],"folders":[],"processes":false}
        }),
    )
    .await;
    assert_eq!(
        payload(denied, StatusCode::FORBIDDEN).await["error"],
        "plugins_scope"
    );
    let enabled = post(
        &api,
        "/plugins/animation/enable",
        json!({"approved_permissions":manifest["permissions"]}),
    )
    .await;
    assert_eq!(payload(enabled, StatusCode::OK).await["enabled"], true);
    let extra = post(
        &api,
        "/plugins/animation/disable",
        json!({"unexpected": true}),
    )
    .await;
    assert_eq!(
        payload(extra, StatusCode::BAD_REQUEST).await["error"],
        "plugins_invalid"
    );
    assert_eq!(
        send(
            &api,
            Method::DELETE,
            "/plugins/animation",
            Body::empty(),
            None
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
}

#[tokio::test]
async fn an_explicit_replacement_and_rollback_preserve_the_pinned_package_on_failure() {
    const A: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    const B: &str = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
    const C: &str = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    const INSTALL: &str = "/plugins/install";
    const REFRESH: &str = "/plugins/marketplace/refresh";
    const PLUGIN: &str = "/plugins/animation";

    let root = tempfile::tempdir().unwrap();
    let key = minisign::KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).unwrap();
    let api = build_router(AppState::new(root.path()).with_marketplace_key(&key.pk.to_base64()).unwrap());
    let manifest: Value = serde_json::from_str(ANIMATION).unwrap();
    let original_index = local_index(&manifest);
    let replacement_permissions = json!({"network":["loopback"], "folders":[], "processes":false});
    let package_index = |version: &str, digest: &str, size: usize| {
        let mut index = original_index.clone();
        index["entries"][0]["manifest"]["version"] = json!(version);
        index["entries"][0]["manifest"]["permissions"] = replacement_permissions.clone();
        for release in index["entries"][0]["releases"].as_array_mut().unwrap() {
            release["size"] = json!(size);
            release["sha256"] = json!(digest);
        }
        index
    };
    let replacement_index = package_index("0.1.1", B, 5);
    let third_index = package_index("0.1.2", C, 4);
    let mut blocked_index = replacement_index.clone();
    blocked_index["blocked_ids"] = json!(["animation"]);
    let refresh = async |index: &Value, revision| {
        payload(post(&api, REFRESH, signed(&key, index, revision)).await, StatusCode::OK).await;
    };
    let replace = |version: &str, encoded: &str, current: &str| {
        json!({
            "operation":"replace", "id":"animation", "version":version, "platform":"linux-x86_64",
            "archive_base64":encoded, "expected_sha256":current
        })
    };
    let rollback = |current: &str, snapshot: &Value| {
        json!({"operation":"rollback", "id":"animation",
            "expected_sha256":current, "expected_snapshot_id":snapshot})
    };
    let enable = async |sha256: &str, permissions: &Value| {
        payload(
            post(&api, "/plugins/animation/enable", json!({
                "approved_permissions":permissions, "expected_sha256":sha256
            })).await,
            StatusCode::OK,
        )
        .await
    };
    let get_plugin = || async {
        payload(send(&api, Method::GET, PLUGIN, Body::empty(), None).await, StatusCode::OK).await
    };
    let mcp = async |name: &str, arguments: Value| {
        let response = payload(
            post(&api, "/mcp", json!({
                "jsonrpc":"2.0", "id":1, "method":"tools/call",
                "params":{"name":name, "arguments":arguments}
            }))
            .await,
            StatusCode::OK,
        )
        .await;
        assert_eq!(response["result"]["isError"], false, "{response}");
        response["result"]["structuredContent"].clone()
    };

    refresh(&original_index, 1).await;
    payload(
        post(&api, INSTALL, json!({
            "id":"animation", "version":"0.1.0", "platform":"linux-x86_64", "archive_base64":"YWJj"
        })).await,
        StatusCode::OK,
    ).await;
    let enabled = enable(A, &manifest["permissions"]).await;
    let replacement = replace("0.1.1", "aGVsbG8=", A);
    refresh(&replacement_index, 2).await;
    let conflict = payload(post(&api, INSTALL, replacement.clone()).await, StatusCode::CONFLICT).await;
    assert_eq!(conflict["error"], "plugins_conflict");
    assert_eq!(get_plugin().await, enabled);
    let original = payload(
        post(&api, "/plugins/animation/disable", json!({})).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(original["approved_permissions"], manifest["permissions"]);

    let database = rusqlite::Connection::open(root.path().join("data/plugins.sqlite3")).unwrap();
    let archive = || {
        database
            .query_row("SELECT archive FROM plugins WHERE id = ?1", ["animation"], |row| {
                row.get::<_, Vec<u8>>(0)
            })
            .unwrap()
    };
    let mut implicit = replacement.clone();
    implicit.as_object_mut().unwrap().remove("operation");
    for (request, status, error) in [
        (implicit, StatusCode::BAD_REQUEST, "plugins_invalid"),
        (replace("0.1.1", "aGVsbG8=", B), StatusCode::CONFLICT, "plugins_changed"),
        (replace("0.1.1", "YWJj", A), StatusCode::BAD_REQUEST, "plugins_integrity"),
    ] {
        assert_eq!(payload(post(&api, INSTALL, request).await, status).await["error"], error);
        assert_eq!(get_plugin().await, original);
        assert_eq!(archive().as_slice(), b"abc");
    }

    refresh(&blocked_index, 3).await;
    let blocked = get_plugin().await;
    let denied = payload(post(&api, INSTALL, replacement.clone()).await, StatusCode::FORBIDDEN).await;
    assert_eq!(denied["error"], "plugins_blocked");
    assert_eq!(get_plugin().await, blocked);
    assert_eq!(archive().as_slice(), b"abc");
    let stale = signed(&key, &replacement_index, 2);
    assert_eq!(
        payload(post(&api, REFRESH, stale).await, StatusCode::CONFLICT).await["error"],
        "plugins_index_stale"
    );
    let wrong_key = minisign::KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).unwrap();
    let forged = signed(&wrong_key, &replacement_index, 4);
    assert_eq!(
        payload(post(&api, REFRESH, forged).await, StatusCode::BAD_REQUEST).await["error"],
        "plugins_invalid"
    );
    let unblocked_same_revision = signed(&key, &replacement_index, 3);
    assert_eq!(
        payload(post(&api, REFRESH, unblocked_same_revision).await, StatusCode::CONFLICT).await["error"],
        "plugins_index_stale"
    );
    let restarted = build_router(AppState::new(root.path()).with_marketplace_key(&key.pk.to_base64()).unwrap());
    let reenable = json!({"approved_permissions":manifest["permissions"], "expected_sha256":A});
    assert_eq!(
        payload(post(&restarted, "/plugins/animation/enable", reenable).await, StatusCode::FORBIDDEN).await["error"],
        "plugins_blocked"
    );
    refresh(&replacement_index, 4).await;
    assert_eq!(get_plugin().await, original);

    let reject_write = "CREATE TRIGGER reject_write BEFORE UPDATE OF archive ON plugins
                        BEGIN SELECT RAISE(ABORT, 'fixture'); END;";
    database.execute_batch(reject_write).unwrap();
    let failed = payload(
        post(&api, INSTALL, replacement.clone()).await,
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    assert_eq!(failed["error"], "plugins_storage");
    database.execute_batch("DROP TRIGGER reject_write").unwrap();
    let absent = payload(
        post(&api, INSTALL, rollback(A, &json!("absent"))).await,
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_eq!(absent["error"], "plugins_not_found");
    assert_eq!(get_plugin().await, original);
    assert_eq!(archive().as_slice(), b"abc");

    let updated = mcp("plugin_install", replacement.clone()).await;
    assert_eq!(updated["sha256"], B);
    assert_eq!(updated["enabled"], false);
    assert_eq!(updated["approved_permissions"], Value::Null);
    assert_eq!(archive().as_slice(), b"hello");
    let reviewed = mcp("plugin_get", json!({"id":"animation"})).await;
    assert_eq!(reviewed, get_plugin().await);
    assert_eq!(reviewed, updated);
    let previous = &reviewed["previous_package"];
    assert_eq!(previous["sha256"], A);
    assert_eq!(previous["version"], "0.1.0");
    let snapshot = &previous["snapshot_id"];
    assert!(snapshot.is_string());
    let approved_rollback = rollback(B, snapshot);
    let denied = payload(post(&api, INSTALL, rollback(A, snapshot)).await, StatusCode::CONFLICT).await;
    assert_eq!(denied["error"], "plugins_changed");
    let missing_pin = json!({"operation":"rollback", "id":"animation", "expected_sha256":B});
    let denied = payload(post(&api, INSTALL, missing_pin).await, StatusCode::BAD_REQUEST).await;
    assert_eq!(denied["error"], "plugins_invalid");
    assert_eq!(get_plugin().await, updated);

    let enabled = enable(B, &replacement_permissions).await;
    let denied = payload(post(&api, INSTALL, approved_rollback.clone()).await, StatusCode::CONFLICT).await;
    assert_eq!(denied["error"], "plugins_conflict");
    assert_eq!(get_plugin().await, enabled);
    refresh(&blocked_index, 5).await;
    let blocked = get_plugin().await;
    assert_eq!(blocked["blocked"], true);
    let denied = payload(post(&api, INSTALL, approved_rollback.clone()).await, StatusCode::FORBIDDEN).await;
    assert_eq!(denied["error"], "plugins_blocked");
    assert_eq!(get_plugin().await, blocked);
    refresh(&replacement_index, 6).await;
    let before_rollback = get_plugin().await;
    assert_eq!(before_rollback["approved_permissions"], replacement_permissions);
    assert_eq!(before_rollback["enabled"], false);

    for (trigger, drop_trigger) in [
        (reject_write, "DROP TRIGGER reject_write"),
        ("CREATE TRIGGER reject_consume BEFORE DELETE ON previous_plugin_packages
          BEGIN SELECT RAISE(ABORT, 'fixture'); END;", "DROP TRIGGER reject_consume"),
    ] {
        database.execute_batch(trigger).unwrap();
        let failed = payload(
            post(&api, INSTALL, approved_rollback.clone()).await,
            StatusCode::INTERNAL_SERVER_ERROR,
        )
        .await;
        assert_eq!(failed["error"], "plugins_storage");
        assert_eq!(get_plugin().await, before_rollback);
        assert_eq!(archive().as_slice(), b"hello");
        database.execute_batch(drop_trigger).unwrap();
    }

    assert_eq!(mcp("plugin_install", approved_rollback).await, original);
    assert_eq!(get_plugin().await, original);
    assert_eq!(archive().as_slice(), b"abc");
    let consumed = payload(post(&api, INSTALL, rollback(A, snapshot)).await, StatusCode::NOT_FOUND).await;
    assert_eq!(consumed["error"], "plugins_not_found");

    payload(post(&api, INSTALL, replacement).await, StatusCode::OK).await;
    let reviewed = get_plugin().await;
    assert_eq!(reviewed["sha256"], B);
    assert_eq!(reviewed["previous_package"]["sha256"], A);
    let snapshot = &reviewed["previous_package"]["snapshot_id"];
    assert!(snapshot.is_string());
    let approved_rollback = rollback(B, snapshot);
    refresh(&third_index, 7).await;
    let replace_with_third = replace("0.1.2", "dGVzdA==", B);
    database.execute_batch(reject_write).unwrap();
    let failed = payload(
        post(&api, INSTALL, replace_with_third.clone()).await,
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    assert_eq!(failed["error"], "plugins_storage");
    assert_eq!(get_plugin().await, reviewed);
    assert_eq!(archive().as_slice(), b"hello");
    database.execute_batch("DROP TRIGGER reject_write").unwrap();
    payload(post(&api, INSTALL, replace_with_third).await, StatusCode::OK).await;
    refresh(&replacement_index, 8).await;
    let after_cycle = payload(
        post(&api, INSTALL, replace("0.1.1", "aGVsbG8=", C)).await,
        StatusCode::OK,
    ).await;
    assert_eq!(after_cycle["sha256"], B);
    assert_eq!(after_cycle["previous_package"]["sha256"], C);
    assert_ne!(&after_cycle["previous_package"]["snapshot_id"], snapshot);
    let stale = payload(post(&api, INSTALL, approved_rollback).await, StatusCode::CONFLICT).await;
    assert_eq!(stale["error"], "plugins_changed");
    assert_eq!(get_plugin().await, after_cycle);
    assert_eq!(archive().as_slice(), b"hello");

    let fresh = rollback(B, &after_cycle["previous_package"]["snapshot_id"]);
    let restored = payload(post(&api, INSTALL, fresh).await, StatusCode::OK).await;
    assert_eq!(restored["sha256"], C);
    assert_eq!(restored["enabled"], false);
    assert!(restored.get("previous_package").is_none());
    assert_eq!(archive().as_slice(), b"test");
}
