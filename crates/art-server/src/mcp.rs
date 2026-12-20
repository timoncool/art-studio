//! MCP protocol adapter over the application's shared tools.

use std::collections::BTreeMap;

use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json, Router};
use serde_json::value::RawValue;
use serde_json::{json, Value};

use crate::app::agent::{
    annotations, app_version, cut, guides, name_agent, resource, run_for_agent, seen, tools, validate_mcp_scene, Answer,
    with_api, PoseValidation, LIMIT, SKILL as skill, SKILL_URI,
};

const STUDIO: &str = "Art Studio";
const SERVER_NAME: &str = "art-studio";

/// The protocol revisions the studio speaks: the stateless one, where every
/// request carries its version, and the handshake ones older clients open
/// with `initialize`.
const MODERN: &[&str] = &["2026-07-28"];
const LEGACY: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26"];
const META_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
/// How long a client may keep the tool list, the prompts and the resources:
/// they change only with the studio, but an update should show within minutes.
const LIST_TTL_MS: u64 = 300_000;
const HEADER_MISMATCH: i64 = -32020;
const UNSUPPORTED_VERSION: i64 = -32022;

fn server_info() -> Value {
    json!({ "name": SERVER_NAME, "title": STUDIO, "version": app_version() })
}

fn supported_versions() -> Vec<&'static str> {
    MODERN.iter().chain(LEGACY).copied().collect()
}

/// A complete result, signed with the server's identity.
fn rpc(id: Value, mut result: Value) -> Response {
    if let Some(fields) = result.as_object_mut() {
        fields.entry("resultType").or_insert_with(|| "complete".into());
        let meta = fields.entry("_meta").or_insert_with(|| json!({}));
        meta["io.modelcontextprotocol/serverInfo"] = server_info();
    }
    Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })).into_response()
}

fn rpc_error(id: Value, code: i64, message: String) -> Response {
    rpc_failure(StatusCode::OK, id, code, message, None)
}

fn rpc_failure(status: StatusCode, id: Value, code: i64, message: String, data: Option<Value>) -> Response {
    let mut error = json!({ "code": code, "message": message });
    if let Some(data) = data {
        error["data"] = data;
    }
    (status, Json(json!({ "jsonrpc": "2.0", "id": id, "error": error }))).into_response()
}

/// A list or a read a client may cache: the same for everyone, fresh for five minutes.
fn cacheable(mut result: Value) -> Value {
    result["ttlMs"] = LIST_TTL_MS.into();
    result["cacheScope"] = "public".into();
    result
}

/// A header value, with the Base64 sentinel form decoded.
fn header_value(headers: &HeaderMap, name: &str) -> Option<String> {
    use base64::Engine;
    let raw = headers.get(name)?.to_str().ok()?;
    match raw.strip_prefix("=?base64?").and_then(|inner| inner.strip_suffix("?=")) {
        Some(encoded) => base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok()),
        None => Some(raw.to_string()),
    }
}

/// Why a stateless request is refused, if it is: a version the studio does
/// not speak, or headers that do not say what its body says.
fn refused(headers: &HeaderMap, method: &str, params: &Value, version: &str) -> Option<(i64, String, Option<Value>)> {
    if !MODERN.contains(&version) {
        return Some((
            UNSUPPORTED_VERSION,
            "Unsupported protocol version".into(),
            Some(json!({ "supported": supported_versions(), "requested": version })),
        ));
    }
    let mismatch = |what: String| Some((HEADER_MISMATCH, format!("Header mismatch: {what}"), None));
    match header_value(headers, "mcp-protocol-version") {
        Some(value) if value == version => {}
        Some(value) => {
            return mismatch(format!(
                "MCP-Protocol-Version header value '{value}' does not match body value '{version}'"
            ))
        }
        None => return mismatch("the MCP-Protocol-Version header is missing".into()),
    }
    match header_value(headers, "mcp-method") {
        Some(value) if value == method => {}
        Some(value) => return mismatch(format!("Mcp-Method header value '{value}' does not match body value '{method}'")),
        None => return mismatch("the Mcp-Method header is missing".into()),
    }
    let named = match method {
        "tools/call" | "prompts/get" => params.get("name"),
        "resources/read" => params.get("uri"),
        _ => return None,
    }
    .and_then(Value::as_str)
    .unwrap_or_default();
    match header_value(headers, "mcp-name") {
        Some(value) if value == named => None,
        Some(value) => mismatch(format!("Mcp-Name header value '{value}' does not match body value '{named}'")),
        None => mismatch("the Mcp-Name header is missing".into()),
    }
}

/// A tool's answer: the text an agent reads, and the same data structured
/// when it is JSON and whole.
fn tool_result(id: Value, text: String, structured: Option<Value>, error: bool) -> Response {
    let mut result = json!({ "content": [{ "type": "text", "text": text }], "isError": error });
    if let Some(structured) = structured.filter(|value| value.is_object() || value.is_array()) {
        result["structuredContent"] = structured;
    }
    rpc(id, result)
}

fn tool_json(id: Value, value: Value) -> Response {
    let text = serde_json::to_string_pretty(&value).unwrap_or_default();
    if text.len() > LIMIT {
        tool_result(id, cut(text), None, false)
    } else {
        tool_result(id, text, Some(value), false)
    }
}

const MAX_STRUCTURED_BYTES: usize = 3 * 1024 * 1024;

fn tool_json_for(name: &str, id: Value, value: Value) -> Response {
    // Catalogues and complete recipes can exceed the readable text limit. Preserve
    // the bounded JSON just as for pipeline definitions, without expanding free-form lists.
    let subject = match name {
        "pipeline_create" | "pipeline_get" | "pipeline_update" => "Pipeline definition",
        "image_models" | "models_list" | "cloud_models" | "cloud_models_refresh" => "Model catalogue",
        "catalog_search" | "catalog_entry" | "catalog_example" => "Community catalogue",
        "open_api_get" => "Local OpenAPI document",
        "work_get" => "Work",
        _ => return tool_json(id, value),
    };
    let compact = match serde_json::to_string(&value) {
        Ok(text) => text,
        Err(error) => return tool_result(id, format!("Could not encode {subject}: {error}"), None, true),
    };
    if compact.len() > MAX_STRUCTURED_BYTES {
        return tool_result(
            id,
            format!("{subject} exceeds the structured result limit of {MAX_STRUCTURED_BYTES} bytes."),
            None,
            true,
        );
    }
    let text = match serde_json::to_string_pretty(&value) {
        Ok(text) => text,
        Err(error) => return tool_result(id, format!("Could not encode {subject}: {error}"), None, true),
    };
    tool_result(id, cut(text), Some(value), false)
}

/// The window's answer as a tool's: a picture it took as an image the agent sees, text as text,
/// and anything else as structured content.
fn window_reply(id: Value, result: Value) -> Response {
    let mut content = Vec::new();
    if let Some(image) = result.get("image").and_then(Value::as_str) {
        let mime = result.get("mime").and_then(Value::as_str).unwrap_or("image/png");
        content.push(json!({ "type": "image", "data": image, "mimeType": mime }));
    }
    let text = match result.get("text").and_then(Value::as_str) {
        Some(text) => text.to_string(),
        None if result.is_null() || result.get("image").is_some() => "Done.".into(),
        None => serde_json::to_string_pretty(&result).unwrap_or_default(),
    };
    content.push(json!({ "type": "text", "text": cut(text) }));
    let mut answer = json!({ "content": content, "isError": false });
    if result.get("image").is_none() && result.get("text").is_none() && (result.is_object() || result.is_array()) {
        answer["structuredContent"] = result;
    }
    rpc(id, answer)
}

/// The name a tool shows the user: its words, the first capitalised.
fn tool_title(name: &str) -> String {
    let words = name.replace('_', " ");
    let mut letters = words.chars();
    letters
        .next()
        .map(|first| first.to_uppercase().chain(letters).collect())
        .unwrap_or_default()
}

type RawObject<'a> = BTreeMap<String, &'a RawValue>;

fn raw_name(object: &RawObject<'_>, field: &str) -> Option<String> {
    serde_json::from_str(object.get(field)?.get()).ok()
}

#[derive(Default)]
struct RawValidation {
    pose: PoseValidation,
    repeated_color: Option<&'static str>,
    batch_colors: Vec<Option<&'static str>>,
}

pub(crate) fn repeated_color_error(field: &str) -> String {
    json!({ "error": "bad_works_parameter", "detail": format!("{field}: {}", t!("works-color-single")) }).to_string()
}

fn repeated_color_argument(name: &str, arguments: Option<&RawValue>) -> Option<&'static str> {
    use serde::de::{IgnoredAny, MapAccess, Visitor};

    struct ColorFields;

    impl<'de> Visitor<'de> for ColorFields {
        type Value = Option<&'static str>;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("a tool argument object")
        }

        fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
            let mut seen = [false; 2];
            let mut duplicate = None;
            while let Some((key, _)) = map.next_entry::<String, IgnoredAny>()? {
                for (index, field) in ["color", "color_distance"].into_iter().enumerate() {
                    if key == field && std::mem::replace(&mut seen[index], true) {
                        duplicate.get_or_insert(field);
                    }
                }
            }
            Ok(duplicate)
        }
    }

    if !matches!(name, "works_list" | "works_duplicates_list") {
        return None;
    }
    let mut deserializer = serde_json::Deserializer::from_str(arguments?.get());
    serde::Deserializer::deserialize_map(&mut deserializer, ColorFields).ok().flatten()
}

fn validate_raw_calls(body: &[u8]) -> Option<RawValidation> {
    let message: RawObject<'_> = serde_json::from_slice(body).ok()?;
    if raw_name(&message, "method")?.as_str() != "tools/call" {
        return None;
    }
    let params: RawObject<'_> = serde_json::from_str(message.get("params")?.get()).ok()?;
    let name = raw_name(&params, "name")?;
    let arguments = params.get("arguments").copied();
    if name != "studio_batch" {
        return Some(RawValidation {
            pose: validate_mcp_scene(&name, arguments).map(PoseValidation::Scene).unwrap_or_default(),
            repeated_color: repeated_color_argument(&name, arguments),
            ..RawValidation::default()
        });
    }

    let batch: RawObject<'_> = serde_json::from_str(arguments?.get()).ok()?;
    let calls: Vec<&RawValue> = serde_json::from_str(batch.get("calls")?.get()).ok()?;
    let (pose_errors, batch_colors) = calls.into_iter().map(|call| {
        let validate = || {
            let call: RawObject<'_> = serde_json::from_str(call.get()).ok()?;
            let name = raw_name(&call, "name")?;
            let arguments = call.get("arguments").copied();
            Some((validate_mcp_scene(&name, arguments), repeated_color_argument(&name, arguments)))
        };
        validate().unwrap_or_default()
    }).unzip();
    Some(RawValidation { pose: PoseValidation::Batch(pose_errors), repeated_color: None, batch_colors })
}

fn calls_local_plugin_tool(params: &Value) -> bool {
    fn is_plugin_tool(name: &str) -> bool {
        name == "plugins_list" || name == "open_api_get" || name.starts_with("plugin_")
    }

    match params.get("name").and_then(Value::as_str) {
        Some("studio_batch") => params.pointer("/arguments/calls").and_then(Value::as_array).is_some_and(|calls| {
            calls.iter().filter_map(|call| call.get("name").and_then(Value::as_str)).any(is_plugin_tool)
        }),
        Some(name) => is_plugin_tool(name),
        None => false,
    }
}

pub async fn handle(Extension(api): Extension<Router>, headers: HeaderMap, body: axum::body::Bytes) -> Response {
    with_api(api, handle_message(headers, body)).await
}

async fn handle_message(headers: HeaderMap, body: axum::body::Bytes) -> Response {
    // The outer guard checks Host. The plugin registry also requires a local Origin before tool dispatch.
    // Value would discard duplicate argument and joint names before tool dispatch.
    let validation = validate_raw_calls(&body).unwrap_or_default();
    let Ok(message) = serde_json::from_slice::<Value>(&body) else {
        return rpc_failure(StatusCode::BAD_REQUEST, Value::Null, -32700, "Parse error".into(), None);
    };
    let Some(method) = message.get("method").and_then(Value::as_str) else {
        return rpc_failure(
            StatusCode::BAD_REQUEST,
            Value::Null,
            -32600,
            "Invalid request: one JSON-RPC request or notification per POST".into(),
            None,
        );
    };
    let id = message.get("id").cloned().unwrap_or(Value::Null);
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    // a notification is only acknowledged
    if message.get("id").is_none() {
        return StatusCode::ACCEPTED.into_response();
    }
    if method == "tools/call" && !crate::app::local_origin(&headers) && calls_local_plugin_tool(&params) {
        return rpc_failure(StatusCode::FORBIDDEN, id, -32001, t!("plugins-local-only"), None);
    }
    // A request of the stateless revision says its version in _meta and is
    // checked against its headers; one without it is of the handshake era.
    if let Some(version) = params.get("_meta").and_then(|meta| meta.get(META_VERSION)).and_then(Value::as_str) {
        if let Some((code, text, data)) = refused(&headers, method, &params, version) {
            return rpc_failure(StatusCode::BAD_REQUEST, id, code, text, data);
        }
    }
    if method != "tools/call" {
        seen(method);
    }
    match method {
        "initialize" => {
            if let Some(name) = params
                .pointer("/clientInfo/name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|n| !n.is_empty())
            {
                name_agent(name);
            }
            let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or_default();
            let protocol = LEGACY.iter().find(|version| **version == asked).copied().unwrap_or(LEGACY[0]);
            rpc(
                id,
                json!({
                    "protocolVersion": protocol,
                    "capabilities": { "tools": {}, "resources": {}, "prompts": {} },
                    "serverInfo": server_info(),
                    "instructions": INSTRUCTIONS,
                }),
            )
        }
        "server/discover" => rpc(
            id,
            cacheable(json!({
                "supportedVersions": supported_versions(),
                "capabilities": { "tools": {}, "resources": {}, "prompts": {} },
                "instructions": INSTRUCTIONS,
            })),
        ),
        "ping" => rpc(id, json!({})),
        "resources/list" => {
            let mut list = vec![
                json!({ "uri": SKILL_URI, "name": "studio skill", "title": "How to drive the studio", "description": "How to drive Art Studio: every tool by area, the ground rules, step-by-step recipes.", "mimeType": "text/markdown" }),
            ];
            list.extend(guides::resources());
            rpc(id, cacheable(json!({ "resources": list })))
        }
        "resources/templates/list" => rpc(id, cacheable(json!({ "resourceTemplates": [] }))),
        "resources/read" => {
            let uri = params.get("uri").and_then(Value::as_str).unwrap_or_default();
            match resource(uri) {
                Some((mime, text)) => rpc(
                    id,
                    cacheable(json!({ "contents": [{ "uri": uri, "mimeType": mime, "text": text }] })),
                ),
                None => rpc_error(id, -32002, format!("Resource not found: {uri}")),
            }
        }
        "prompts/list" => {
            let mut list = vec![
                json!({ "name": "studio", "title": "Studio skill", "description": "Load the studio's skill: the tools, the ground rules and the recipes." }),
            ];
            list.extend(guides::prompts());
            rpc(id, cacheable(json!({ "prompts": list })))
        }
        "prompts/get" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or_default();
            let arguments = params.get("arguments").cloned().unwrap_or(Value::Null);
            let text = match name {
                "studio" => Some(skill().to_string()),
                other => guides::prompt(other, &arguments),
            };
            match text {
                Some(text) => rpc(
                    id,
                    json!({ "messages": [{ "role": "user", "content": { "type": "text", "text": text } }] }),
                ),
                None => rpc_error(id, -32602, format!("Unknown prompt: {name}")),
            }
        }
        "tools/list" => {
            let list: Vec<Value> = tools().iter().map(|tool| json!({ "name": tool.name, "title": tool_title(tool.name), "description": tool.description, "inputSchema": (tool.schema)(), "annotations": annotations(tool.name) })).collect();
            rpc(id, cacheable(json!({ "tools": list })))
        }
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or_default();
            seen(name);
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let Some(tool) = tools().iter().find(|tool| tool.name == name) else {
                return rpc_error(id, -32602, format!("Unknown tool: {name}; tools/list names them all."));
            };
            let answer = match validation.repeated_color {
                Some(field) => Err(repeated_color_error(field)),
                None => run_for_agent(tool, &args, &validation.pose, &validation.batch_colors).await,
            };
            match answer {
                Ok(Answer::Json(value)) => tool_json_for(name, id, value),
                Ok(Answer::Text(text)) => tool_result(id, text, None, false),
                Ok(Answer::Image { data, mime, text }) => rpc(
                    id,
                    json!({ "content": [{ "type": "image", "data": data, "mimeType": mime }, { "type": "text", "text": text }], "isError": false }),
                ),
                Ok(Answer::Window(result)) => window_reply(id, result),
                Err(problem) => tool_result(id, problem, None, true),
            }
        }
        _ => rpc_failure(StatusCode::NOT_FOUND, id, -32601, format!("Method not found: {method}"), None),
    }
}

/// What an agent is told when it connects.
const INSTRUCTIONS: &str = "You drive Art Studio on this computer: a studio for creating and editing images. Every tool runs the same code as a control of the studio, through the routes its window calls, and every change to models, keys and settings is written into its activity journal. Start with studio_status. Long work is a job: start it, then studio_wait with its job_id instead of polling. Look ids up instead of guessing them: models_status, jobs_list. Files on this computer are passed by path. To work in front of the user, use the ui_* tools; they need the window open, the rest works without it. The whole guide is the resource studio://skill (prompt 'studio').";

#[cfg(test)]
mod tests {
    use super::*;

    async fn request(method: &str, params: Value) -> Value {
        let body = json!({"jsonrpc":"2.0","id":7,"method":method,"params":params});
        let response = handle_message(HeaderMap::new(), body.to_string().into()).await;
        assert_eq!(response.status(), StatusCode::OK);
        serde_json::from_slice(&axum::body::to_bytes(response.into_body(), 1 << 22).await.unwrap()).unwrap()
    }

    async fn decoded_response(response: Response) -> Value {
        serde_json::from_slice(&axum::body::to_bytes(response.into_body(), 8 << 20).await.unwrap()).unwrap()
    }

    #[tokio::test]
    async fn catalogue_and_recipe_are_complete_even_for_long_responses() {
        let value = json!({"items": ["雪".repeat(LIMIT), "last"]});
        for name in ["models_list", "image_models", "cloud_models", "cloud_models_refresh", "work_get"] {
            let response = decoded_response(tool_json_for(name, json!(19), value.clone())).await;
            assert_eq!(response["result"]["isError"], false);
            assert_eq!(response["result"]["structuredContent"], value);
            assert!(!response["result"]["content"][0]["text"].as_str().unwrap().contains("last"));
        }
    }

    #[tokio::test]
    async fn pipeline_json_keeps_complete_structure_when_only_readable_text_is_cut() {
        let value = json!({
            "id": "pipeline-a",
            "revision": 7,
            "steps": [{"id": "a", "recipe": {"prompt": "雪".repeat(LIMIT)}}],
            "pins": [],
            "edges": [{"from": {"step": "a", "port": "image"}, "to": {"step": "b", "port": "source"}}]
        });
        for name in ["pipeline_create", "pipeline_get", "pipeline_update"] {
            let response = decoded_response(tool_json_for(name, json!(17), value.clone())).await;
            assert_eq!(response["id"], 17);
            assert_eq!(response["result"]["isError"], false);
            assert_eq!(response["result"]["structuredContent"], value);
            let text = response["result"]["content"][0]["text"].as_str().unwrap();
            assert!(text.contains("(cut:"));
            assert!(text.len() <= LIMIT + 40);
            assert!(text.is_char_boundary(text.len()));
            assert_eq!(response["result"]["resultType"], "complete");
        }
    }

    #[tokio::test]
    async fn pipeline_json_has_an_inclusive_compact_byte_limit() {
        let empty = json!({"payload": ""});
        let overhead = serde_json::to_string(&empty).unwrap().len();
        let value = json!({"payload": "x".repeat(MAX_STRUCTURED_BYTES - overhead)});
        assert_eq!(serde_json::to_string(&value).unwrap().len(), MAX_STRUCTURED_BYTES);
        let response = decoded_response(tool_json_for("pipeline_get", json!(18), value.clone())).await;
        assert_eq!(response["result"]["isError"], false);
        assert_eq!(response["result"]["structuredContent"], value);
        let too_large = json!({"payload": "x".repeat(MAX_STRUCTURED_BYTES - overhead + 1)});
        let refused = decoded_response(tool_json_for("pipeline_get", json!(19), too_large)).await;
        assert_eq!(refused["id"], 19);
        assert_eq!(refused["result"]["isError"], true);
        assert!(refused["result"].get("structuredContent").is_none());
        assert!(refused["result"]["content"][0]["text"].as_str().unwrap().contains("structured result limit"));
    }

    #[tokio::test]
    async fn bounded_pipeline_structure_does_not_expand_other_tools() {
        let value = json!({"payload": "x".repeat(LIMIT + 100)});
        let old = decoded_response(tool_json_for("pipelines_list", json!(20), value)).await;
        assert_eq!(old["result"]["isError"], false);
        assert!(old["result"].get("structuredContent").is_none());
        let small = json!({"id": "small", "revision": 1, "steps": [], "pins": []});
        let response = decoded_response(tool_json_for("pipeline_get", json!(21), small.clone())).await;
        assert_eq!(response["result"]["structuredContent"], small);
        assert_eq!(response["result"]["content"][0]["text"], serde_json::to_string_pretty(&small).unwrap());
    }

    #[tokio::test]
    async fn the_tool_list_is_the_catalogue_and_an_unknown_tool_is_an_error() {
        let listed = request("tools/list", json!({})).await;
        let list = listed["result"]["tools"].as_array().unwrap();
        assert_eq!(list.len(), tools().len());
        for tool in tools() {
            let shown = list.iter().find(|shown| shown["name"] == tool.name).unwrap();
            assert_eq!(shown["inputSchema"], (tool.schema)());
            assert_eq!(shown["description"], tool.description);
        }
        let missing = request("tools/call", json!({"name":"no_such_tool","arguments":{}})).await;
        assert_eq!(missing["id"], 7);
        assert_eq!(missing["error"]["code"], -32602);
    }

    #[tokio::test]
    async fn discovery_resources_and_window_images_keep_the_protocol_envelope() {
        let init = request("initialize", json!({"protocolVersion":"2025-11-25"})).await;
        assert_eq!(init["result"]["protocolVersion"], "2025-11-25");
        let resource = request("resources/read", json!({"uri":SKILL_URI})).await;
        let content = &resource["result"]["contents"][0];
        assert_eq!(content["uri"], SKILL_URI);
        assert_eq!(content["mimeType"], "text/markdown");
        let prompt = request("prompts/get", json!({"name":"studio"})).await;
        let message = &prompt["result"]["messages"][0];
        assert_eq!(message["role"], "user");
        assert_eq!(message["content"]["type"], "text");
        assert_eq!(content["text"], skill());
        assert_eq!(message["content"]["text"], content["text"]);
        let unknown = request("tools/call", json!({"name":"unknown"})).await;
        assert_eq!(unknown["error"]["code"], -32602);
        let response = window_reply(json!(8), json!({"image":"YWJj","mime":"image/jpeg","text":"Screen"}));
        let image: Value = serde_json::from_slice(&axum::body::to_bytes(response.into_body(), 1 << 20).await.unwrap()).unwrap();
        assert_eq!(
            image["result"]["content"][0],
            json!({"type":"image","data":"YWJj","mimeType":"image/jpeg"})
        );
        assert_eq!(image["result"]["content"][1]["text"], "Screen");
    }
}
