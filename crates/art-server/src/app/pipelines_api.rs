use axum::{
    body::{to_bytes, Body},
    extract::{rejection::PathRejection, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::json;

use super::{fail::Fail, http::refuse};
use crate::pipelines::{
    deserialize_present, Definition, Edge, FormItem, Pin, PipelineError, PipelineStore, Step,
    CREATE_BODY_LIMIT, UPDATE_BODY_LIMIT,
};
use crate::AppState;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    revision: u64,
    name: String,
    steps: Vec<Step>,
    #[serde(default)]
    pins: Vec<Pin>,
    #[serde(default)]
    layout: Option<Vec<FormItem>>,
    #[serde(default, deserialize_with = "deserialize_present")]
    edges: Option<Vec<Edge>>,
}

pub(super) async fn list(State(state): State<AppState>) -> Result<impl IntoResponse, Fail> {
    let pipelines = use_store(state, PipelineStore::list).await?;
    Ok(Json(json!({ "pipelines": pipelines })))
}

pub(super) async fn create(
    State(state): State<AppState>,
    body: Body,
) -> Result<impl IntoResponse, Fail> {
    let definition: Definition = read_json(body, CREATE_BODY_LIMIT).await?;
    let pipeline = use_store(state, move |store| store.create(definition)).await?;
    Ok((StatusCode::CREATED, Json(pipeline)))
}

pub(super) async fn get(
    State(state): State<AppState>,
    path: Result<Path<String>, PathRejection>,
) -> Result<impl IntoResponse, Fail> {
    let Path(id) = path.map_err(|_| failure(PipelineError::Invalid("id")))?;
    let pipeline = use_store(state, move |store| store.get(&id)).await?;
    Ok(Json(pipeline))
}

pub(super) async fn update(
    State(state): State<AppState>,
    path: Result<Path<String>, PathRejection>,
    body: Body,
) -> Result<impl IntoResponse, Fail> {
    let Path(id) = path.map_err(|_| failure(PipelineError::Invalid("id")))?;
    let Update {
        revision,
        name,
        steps,
        pins,
        layout,
        edges,
    } = read_json(body, UPDATE_BODY_LIMIT).await?;
    let definition = Definition {
        name,
        steps,
        pins,
        layout,
        edges,
    };
    let pipeline = use_store(state, move |store| store.update(&id, revision, definition)).await?;
    Ok(Json(pipeline))
}

async fn read_json<T: DeserializeOwned>(body: Body, limit: usize) -> Result<T, Fail> {
    let bytes = to_bytes(body, limit)
        .await
        .map_err(|_| failure(PipelineError::TooLarge))?;
    serde_json::from_slice(&bytes).map_err(|_| failure(PipelineError::Invalid("body")))
}

async fn use_store<T: Send + 'static>(
    state: AppState,
    operation: impl FnOnce(&PipelineStore) -> Result<T, PipelineError> + Send + 'static,
) -> Result<T, Fail> {
    let store = state.pipelines;
    tokio::task::spawn_blocking(move || operation(&store))
        .await
        .map_err(|error| failure(PipelineError::Storage(error.to_string())))?
        .map_err(failure)
}

fn failure(error: PipelineError) -> Fail {
    let response: Response = match error {
        PipelineError::Invalid(field) => refuse(
            StatusCode::BAD_REQUEST,
            "pipeline_invalid",
            t!("pipeline-invalid", detail = field),
        ),
        PipelineError::TooLarge => refuse(
            StatusCode::PAYLOAD_TOO_LARGE,
            "pipeline_invalid",
            t!("pipeline-invalid", detail = "body"),
        ),
        PipelineError::Missing => refuse(
            StatusCode::NOT_FOUND,
            "pipeline_missing",
            t!("pipeline-missing"),
        ),
        PipelineError::Conflict { current } => (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "pipeline_conflict",
                "detail": t!("pipeline-conflict", detail = current.to_string()),
                "revision": current,
            })),
        )
            .into_response(),
        PipelineError::Storage(error) => {
            tracing::error!("[ERROR] pipeline definitions: {error}");
            refuse(
                StatusCode::INTERNAL_SERVER_ERROR,
                "pipeline_failed",
                t!("pipeline-failed", detail = "definitions"),
            )
        }
    };
    Fail::of(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        http::{header, Method, Request},
        Router,
    };
    use serde_json::Value;
    use tower::ServiceExt;

    async fn send(api: &Router, method: Method, path: &str, body: Body) -> (StatusCode, Value) {
        let request = Request::builder()
            .method(method)
            .uri(path)
            .header(header::HOST, "127.0.0.1:8798")
            .header(header::CONTENT_TYPE, "application/json")
            .body(body)
            .unwrap();
        let response = api.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), 4 * 1024 * 1024).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    async fn mcp(api: &Router, name: &str, arguments: Value) -> Value {
        let request = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        });
        let (status, reply) = send(api, Method::POST, "/mcp", Body::from(request.to_string())).await;
        assert_eq!(status, StatusCode::OK);
        assert!(reply["result"].is_object(), "{reply}");
        reply["result"].clone()
    }

    fn update_body(saved: &Value) -> Value {
        let mut update = json!({
            "revision": saved["revision"], "name": saved["name"],
            "steps": saved["steps"], "pins": saved["pins"], "edges": saved["edges"],
        });
        if let Some(layout) = saved.get("layout") {
            update["layout"] = layout.clone();
        }
        update
    }

    fn in_router_child(test: &str) -> bool {
        const CHILD: &str = "ART_TEST_PIPELINE_API_CHILD";
        if std::env::var_os(CHILD).is_some() {
            return true;
        }
        let (_, module) = module_path!().split_once("::").unwrap();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("--exact")
            .arg(format!("{module}::{test}"))
            .arg("--nocapture")
            .env(CHILD, "1")
            .output()
            .unwrap();
        assert!(
            output.status.success() && String::from_utf8_lossy(&output.stdout).contains("1 passed"),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        false
    }

    #[tokio::test]
    async fn pipeline_definitions_size_boundary_allows_rest_and_mcp_echoes() {
        if !in_router_child("pipeline_definitions_size_boundary_allows_rest_and_mcp_echoes") {
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let router = crate::build_router(AppState::new(root.path()));
        let api = &router;
        let mut definition = json!({
            "name": "Graph",
            "steps": [
                {"id": "a", "label": "Draft", "kind": "recipe",
                 "recipe": {"model": "mock", "prompt": "", "seed": u64::MAX}},
                {"id": "b", "label": "Fill", "kind": "recipe",
                 "recipe": {"model": "mock", "operation": "fill",
                            "source": {"previous": true}, "mask": {"input": "upload"}}}
            ],
            "pins": [{"id": "words", "label": "Words", "step": "a", "field": "prompt"}],
            "edges": [
                {"from": {"step": "a", "port": "image"}, "to": {"step": "b", "port": "source"}}
            ],
            "layout": [{"kind": "pin", "pin": "words"}],
        });
        let padding = CREATE_BODY_LIMIT - definition.to_string().len();
        definition["steps"][0]["recipe"]["prompt"] = json!("x".repeat(padding));
        let post = definition.to_string();
        assert_eq!(post.len(), CREATE_BODY_LIMIT);
        let (status, saved) = send(api, Method::POST, "/pipelines", Body::from(post)).await;
        assert_eq!(status, StatusCode::CREATED);
        let id = saved["id"].as_str().unwrap();
        let path = format!("/pipelines/{id}");

        let (status, read) = send(api, Method::GET, &path, Body::empty()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(read, saved);
        assert_eq!(read["revision"], 1);
        for field in ["name", "steps", "pins", "edges", "layout"] {
            assert!(read[field] == definition[field], "{field} changed");
        }
        let mut echo = update_body(&read);
        let put = echo.to_string();
        assert!(put.len() > CREATE_BODY_LIMIT);
        let (status, echoed) = send(api, Method::PUT, &path, Body::from(put)).await;
        assert_eq!(status, StatusCode::OK);
        echo["revision"] = json!(2);
        assert!(update_body(&echoed) == echo, "REST echo changed the definition");
        assert_eq!(echoed["ports"], read["ports"]);

        let result = mcp(api, "pipeline_get", json!({"id": id})).await;
        assert_eq!(result["isError"], false);
        assert!(result["content"][0]["text"].as_str().unwrap().contains("(cut:"));
        let mcp_read = &result["structuredContent"];
        assert!(mcp_read == &echoed, "pipeline_get did not return the full definition");
        let mut echo = update_body(mcp_read);
        echo["id"] = mcp_read["id"].clone();
        let result = mcp(api, "pipeline_update", echo).await;
        assert_eq!(result["isError"], false);
        assert!(result["content"][0]["text"].as_str().unwrap().contains("(cut:"));
        let mut expected = echoed;
        expected["revision"] = json!(3);
        let updated = &result["structuredContent"];
        assert!(updated == &expected, "pipeline_update did not return the full new revision");

        let record_dir = root.path().join("data/pipelines/definitions");
        let file = record_dir.join(format!("{id}.json"));
        let before = std::fs::read(&file).unwrap();
        let oversized = Body::from(vec![b' '; UPDATE_BODY_LIMIT + 1]);
        let (status, error) = send(api, Method::PUT, &path, oversized).await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{error}");
        assert_eq!(error["error"], "pipeline_invalid");
        let mut oversized = update_body(updated);
        oversized["steps"][0]["recipe"]["prompt"] = json!("x".repeat(UPDATE_BODY_LIMIT));
        oversized["id"] = json!(id);
        let result = mcp(api, "pipeline_update", oversized).await;
        assert_eq!(result["isError"], true);
        assert!(result["content"][0]["text"].as_str().unwrap().contains("pipeline_invalid"));
        assert!(std::fs::read(&file).unwrap() == before, "oversized update wrote the record");
        let (status, read) = send(api, Method::GET, &path, Body::empty()).await;
        assert_eq!(status, StatusCode::OK);
        assert!(&read == updated, "oversized update changed the definition");

        let legacy_id = "00000000-0000-4000-8000-000000000001";
        let edges = definition.as_object_mut().unwrap().remove("edges").unwrap();
        definition["steps"][0]["recipe"]["prompt"] = json!("");
        definition["id"] = json!(legacy_id);
        definition["revision"] = json!(9);
        let mut record = json!({"version": 1, "pipeline": definition});
        let legacy_record_limit = CREATE_BODY_LIMIT + 1024;
        let padding = legacy_record_limit - record.to_string().len();
        record["pipeline"]["steps"][0]["recipe"]["prompt"] = json!("x".repeat(padding));
        let persisted = record.to_string();
        assert_eq!(persisted.len(), legacy_record_limit);
        let file = record_dir.join(format!("{legacy_id}.json"));
        std::fs::write(&file, &persisted).unwrap();

        let path = format!("/pipelines/{legacy_id}");
        let (status, read) = send(api, Method::GET, &path, Body::empty()).await;
        assert_eq!(status, StatusCode::OK);
        assert!(read["steps"] == record["pipeline"]["steps"], "legacy steps changed");
        assert_eq!(read["layout"], record["pipeline"]["layout"]);
        assert_eq!(read["edges"], edges);
        assert_eq!(read["edges_derived"], true);
        assert!(std::fs::read(&file).unwrap() == persisted.as_bytes(), "GET wrote the v1 record");
        let body = update_body(&read).to_string();
        assert!(body.len() > CREATE_BODY_LIMIT);
        let (status, saved) = send(api, Method::PUT, &path, Body::from(body)).await;
        assert_eq!(status, StatusCode::OK);
        let mut expected = read;
        expected["revision"] = json!(10);
        assert!(saved == expected, "legacy echo changed the definition");
        let (status, read) = send(api, Method::GET, &path, Body::empty()).await;
        assert_eq!(status, StatusCode::OK);
        assert!(read == saved, "legacy echo was not persisted");

        let result = mcp(api, "pipeline_get", json!({"id": legacy_id})).await;
        assert_eq!(result["isError"], false);
        assert_eq!(result["structuredContent"], read);
        let mut echo = update_body(&result["structuredContent"]);
        echo["id"] = json!(legacy_id);
        let result = mcp(api, "pipeline_update", echo).await;
        assert_eq!(result["isError"], false);
        expected["revision"] = json!(11);
        assert!(result["structuredContent"] == expected, "legacy MCP echo changed the definition");

        let mut cleared = update_body(&expected);
        cleared["edges"] = json!([]);
        let before = std::fs::read(&file).unwrap();
        let (status, reply) = send(api, Method::PUT, &path, Body::from(cleared.to_string())).await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{reply}");
        assert!(std::fs::read(&file).unwrap() == before, "clearing derived edges wrote the record");

        let mut unlinked = json!({
            "name": "Unlinked legacy",
            "steps": [{"id": "a", "label": "Draft", "kind": "recipe",
                       "recipe": {"model": "mock", "prompt": ""}}],
            "pins": [],
            "layout": [{"kind": "heading", "label": "Inputs"}],
        });
        let padding = CREATE_BODY_LIMIT - unlinked.to_string().len();
        unlinked["steps"][0]["recipe"]["prompt"] = json!("x".repeat(padding));
        let post = unlinked.to_string();
        assert_eq!(post.len(), CREATE_BODY_LIMIT);
        let (status, mut expected) = send(api, Method::POST, "/pipelines", Body::from(post)).await;
        assert_eq!(status, StatusCode::CREATED);
        assert_eq!(expected["revision"], 1);
        assert_eq!(expected["edges"], json!([]));
        assert_eq!(expected["edges_derived"], true);
        let id = expected["id"].as_str().unwrap().to_owned();
        let path = format!("/pipelines/{id}");
        let file = record_dir.join(format!("{id}.json"));
        let initial_record: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(initial_record["version"], 1);
        for (through_mcp, revision) in [(false, 2), (true, 3)] {
            let read = read_graph(api, &id, through_mcp).await;
            assert!(read == expected, "read changed the unlinked v1 definition");
            let echo = update_body(&read);
            assert!(echo.to_string().len() > CREATE_BODY_LIMIT);
            let echoed = update_graph(api, &id, echo, through_mcp).await.unwrap();
            expected["revision"] = json!(revision);
            assert!(echoed == expected, "echo changed more than the v1 revision");
            let before = std::fs::read(&file).unwrap();
            let envelope: Value = serde_json::from_slice(&before).unwrap();
            assert_eq!(envelope["version"], 1);
            assert_eq!(envelope["pipeline"]["revision"], revision);

            let mut grown = update_body(&echoed);
            grown["steps"][0]["recipe"]["prompt"] = json!("x".repeat(padding + 1));
            assert!(grown.to_string().len() < UPDATE_BODY_LIMIT);
            let reply = if through_mcp {
                grown["id"] = json!(id);
                let result = mcp(api, "pipeline_update", grown).await;
                assert_eq!(result["isError"], true);
                serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
            } else {
                let (status, reply) =
                    send(api, Method::PUT, &path, Body::from(grown.to_string())).await;
                assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{reply}");
                reply
            };
            assert_eq!(reply["error"], "pipeline_invalid");
            assert!(reply["detail"].as_str().unwrap().contains("body"), "{reply}");
            assert!(std::fs::read(&file).unwrap() == before, "growth rewrote the v1 record");
            assert!(read_graph(api, &id, through_mcp).await == expected, "growth changed the saved definition");
        }

        let mut portable = update_body(&expected);
        let explicit_edges_bytes = r#","edges":[]"#.len();
        portable["steps"][0]["recipe"]["prompt"] = json!("x".repeat(padding - explicit_edges_bytes));
        let converted = update_graph(api, &id, portable, false).await.unwrap();
        assert_eq!(converted["revision"], 4);
        assert_eq!(converted["edges"], json!([]));
        assert!(converted.get("edges_derived").is_none());
        let envelope: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(envelope["version"], 2);
    }

    async fn read_graph(api: &Router, id: &str, through_mcp: bool) -> Value {
        if through_mcp {
            let result = mcp(api, "pipeline_get", json!({"id": id})).await;
            assert_eq!(result["isError"], false, "{result}");
            return result["structuredContent"].clone();
        }
        let (status, read) = send(api, Method::GET, &format!("/pipelines/{id}"), Body::empty()).await;
        assert_eq!(status, StatusCode::OK, "{read}");
        read
    }

    async fn update_graph(
        api: &Router,
        id: &str,
        mut body: Value,
        through_mcp: bool,
    ) -> Result<Value, Value> {
        if through_mcp {
            body["id"] = json!(id);
            let result = mcp(api, "pipeline_update", body).await;
            return match result["isError"].as_bool() {
                Some(false) => Ok(result["structuredContent"].clone()),
                Some(true) => Err(serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()),
                None => panic!("missing MCP result status: {result}"),
            };
        }
        let path = format!("/pipelines/{id}");
        let (status, reply) = send(api, Method::PUT, &path, Body::from(body.to_string())).await;
        match status {
            StatusCode::OK => Ok(reply),
            StatusCode::BAD_REQUEST => Err(reply),
            _ => panic!("unexpected PUT status {status}: {reply}"),
        }
    }

    #[tokio::test]
    async fn pipeline_definitions_keep_explicit_bindings_through_rest_and_mcp() {
        if !in_router_child("pipeline_definitions_keep_explicit_bindings_through_rest_and_mcp") {
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let api = crate::build_router(AppState::new(root.path()));
        let body = json!({
            "name": "Fork",
            "steps": [
                {"id": "or_key", "label": "Draft", "kind": "recipe",
                 "recipe": {"model": "mock", "seed": u64::MAX}},
                {"id": "or_key_set", "label": "Edit", "kind": "recipe",
                 "recipe": {"model": "mock", "operation": "edit", "source": {"previous": true}}},
                {"id": "c", "label": "Other edit", "kind": "recipe",
                 "recipe": {"model": "mock", "operation": "edit"}}
            ],
            "pins": [{"id": "seed", "label": "Seed", "step": "or_key", "field": "seed"}],
            "layout": [{"kind": "pin", "pin": "seed"}],
            "edges": [
                {"from": {"step": "or_key", "port": "image"}, "to": {"step": "or_key_set", "port": "source"}},
                {"from": {"step": "or_key", "port": "image"}, "to": {"step": "c", "port": "source"}}
            ],
        });
        for through_mcp in [false, true] {
            let saved = if through_mcp {
                let result = mcp(&api, "pipeline_create", body.clone()).await;
                assert_eq!(result["isError"], false, "{result}");
                result["structuredContent"].clone()
            } else {
                let (status, made) =
                    send(&api, Method::POST, "/pipelines", Body::from(body.to_string())).await;
                assert_eq!(status, StatusCode::CREATED, "{made}");
                made
            };
            assert_eq!(saved["revision"], 1);
            for field in ["steps", "pins", "edges", "layout"] {
                assert_eq!(saved[field], body[field], "{field}");
            }
            let source_ports = json!({"inputs": {"source": "image"}, "outputs": {"image": "image"}});
            let ports = json!({
                "or_key": {"inputs": {}, "outputs": {"image": "image"}},
                "or_key_set": source_ports,
                "c": source_ports,
            });
            assert_eq!(saved["ports"], ports);
            assert!(saved.get("edges_derived").is_none());
            let id = saved["id"].as_str().unwrap();
            let read = read_graph(&api, id, through_mcp).await;
            assert_eq!(read, saved);
            assert_eq!(read_graph(&api, id, !through_mcp).await, saved);
            let listed = mcp(&api, "pipelines_list", json!({})).await;
            assert_eq!(listed["isError"], false, "{listed}");
            let listed = listed["structuredContent"]["pipelines"].as_array().unwrap();
            let row = listed.iter().find(|pipeline| pipeline["id"] == id).unwrap();
            assert_eq!(row["ports"], ports);

            let mut reorder = update_body(&read);
            reorder.as_object_mut().unwrap().remove("edges").unwrap();
            reorder["steps"].as_array_mut().unwrap().swap(1, 2);
            let mut expected = read;
            expected["steps"] = reorder["steps"].clone();
            expected["revision"] = json!(2);
            assert_eq!(update_graph(&api, id, reorder, through_mcp).await.unwrap(), expected);
            let read = read_graph(&api, id, through_mcp).await;
            assert_eq!(read, expected);
            let mut echo = update_body(&read);
            echo["name"] = json!("Retained fork");
            expected["name"] = echo["name"].clone();
            expected["revision"] = json!(3);
            assert_eq!(update_graph(&api, id, echo, through_mcp).await.unwrap(), expected);
            assert_eq!(read_graph(&api, id, through_mcp).await, expected);

            let file = root.path().join("data/pipelines/definitions").join(format!("{id}.json"));
            let before = std::fs::read(&file).unwrap();
            let valid = update_body(&expected);
            let mut without_edges = valid.clone();
            without_edges.as_object_mut().unwrap().remove("edges").unwrap();
            let mut new_marker = without_edges.clone();
            new_marker["steps"].as_array_mut().unwrap().swap(1, 2);
            new_marker["steps"][2]["recipe"]["source"] = json!({"previous": true});
            let mut direct_input = without_edges.clone();
            direct_input["steps"][2]["recipe"]["source"] = json!({"input": "upload"});
            let mut direct_work = without_edges.clone();
            direct_work["steps"][2]["recipe"]["source"] = json!({"work": "image"});
            let mut missing = without_edges.clone();
            missing["steps"].as_array_mut().unwrap().remove(0);
            let mut wrong_type = valid.clone();
            wrong_type["steps"][2]["recipe"]["operation"] = json!("fill");
            wrong_type["edges"].as_array_mut().unwrap().push(json!({
                "from": {"step": "or_key", "port": "image"}, "to": {"step": "or_key_set", "port": "mask"}
            }));
            let mut cycle = valid.clone();
            cycle["steps"][0]["recipe"]["operation"] = json!("edit");
            cycle["edges"].as_array_mut().unwrap().push(json!({
                "from": {"step": "or_key_set", "port": "image"}, "to": {"step": "or_key", "port": "source"}
            }));
            let mut duplicate = valid;
            duplicate["edges"].as_array_mut().unwrap().push(json!({
                "from": {"step": "or_key_set", "port": "image"}, "to": {"step": "c", "port": "source"}
            }));
            for (invalid, field) in [
                (new_marker, "steps.recipe.source"),
                (direct_input, "steps.recipe.source"),
                (direct_work, "steps.recipe.source"),
                (missing, "edges.from"),
                (wrong_type, "edges.type"),
                (cycle, "steps.dependencies"),
                (duplicate, "edges.to"),
            ] {
                let error = update_graph(&api, id, invalid, through_mcp).await.unwrap_err();
                assert_eq!(error["error"], "pipeline_invalid", "{error}");
                assert!(error["detail"].as_str().unwrap().contains(field), "expected {field}: {error}");
                assert_eq!(std::fs::read(&file).unwrap(), before);
                assert_eq!(read_graph(&api, id, through_mcp).await, expected);
            }

            without_edges["steps"].as_array_mut().unwrap().rotate_right(1);
            expected["steps"] = without_edges["steps"].clone();
            expected["revision"] = json!(4);
            assert_eq!(update_graph(&api, id, without_edges, through_mcp).await.unwrap(), expected);
            let mut rename = update_body(&read_graph(&api, id, through_mcp).await);
            rename.as_object_mut().unwrap().remove("edges").unwrap();
            rename["steps"][0]["label"] = json!("Retained previous");
            expected["steps"][0]["label"] = rename["steps"][0]["label"].clone();
            expected["revision"] = json!(5);
            assert_eq!(update_graph(&api, id, rename, through_mcp).await.unwrap(), expected);
        }
    }
}
