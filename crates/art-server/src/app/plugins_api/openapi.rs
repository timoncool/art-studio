#[path = "http_contract.rs"]
mod http_contract;

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

use serde_json::{json, Value};

const SOURCE: &str = include_str!("../router.rs");
const METHODS: &[&str] = &["get", "post", "put", "patch", "delete"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Token<'a> {
    Word(&'a str),
    Text(&'a str),
    Mark(u8),
}

fn tokens(mut source: &str) -> Result<Vec<Token<'_>>, String> {
    let mut found = Vec::new();
    while let Some(&first) = source.as_bytes().first() {
        if first.is_ascii_whitespace() {
            source = &source[1..];
        } else if source.starts_with("//") {
            let end = source.find('\n').unwrap_or(source.len());
            source = &source[end..];
        } else if let Some(rest) = source.strip_prefix("/*") {
            let mut depth = 1;
            let mut index = 0;
            while depth > 0 {
                let next = rest
                    .as_bytes()
                    .get(index..index + 2)
                    .ok_or("unclosed router comment")?;
                match next {
                    b"/*" => {
                        depth += 1;
                        index += 2;
                    }
                    b"*/" => {
                        depth -= 1;
                        index += 2;
                    }
                    _ => index += 1,
                }
            }
            source = &rest[index..];
        } else if let Some(rest) = source.strip_prefix('"') {
            let mut escaped = false;
            let mut end = None;
            for (index, byte) in rest.bytes().enumerate() {
                if byte == b'"' && !escaped {
                    end = Some(index);
                    break;
                }
                escaped = byte == b'\\' && !escaped;
            }
            let end = end.ok_or("unclosed router string")?;
            found.push(Token::Text(&rest[..end]));
            source = &rest[end + 1..];
        } else if first.is_ascii_alphanumeric() || first == b'_' {
            let end = source
                .bytes()
                .take_while(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
                .count();
            found.push(Token::Word(&source[..end]));
            source = &source[end..];
        } else if first.is_ascii() {
            found.push(Token::Mark(first));
            source = &source[1..];
        } else {
            return Err("unsupported token in build_router".into());
        }
    }
    Ok(found)
}

fn parens<'a, 't>(items: &'t [Token<'a>]) -> Result<(&'t [Token<'a>], &'t [Token<'a>]), String> {
    let Some((Token::Mark(b'('), items)) = items.split_first() else {
        return Err("expected opening parenthesis".into());
    };
    let mut depth = 1;
    for (index, item) in items.iter().enumerate() {
        match item {
            Token::Mark(b'(') => depth += 1,
            Token::Mark(b')') => {
                depth -= 1;
                if depth == 0 {
                    return Ok((&items[..index], &items[index + 1..]));
                }
            }
            _ => {}
        }
    }
    Err("unclosed router call".into())
}

fn route_methods<'a>(call: &[Token<'a>]) -> Result<(&'a str, Vec<&'a str>), String> {
    let [Token::Text(path), Token::Mark(b','), rest @ ..] = call else {
        return Err("route must use a literal path".into());
    };
    let mut chain = rest;
    let mut methods = Vec::new();
    let mut layered = false;
    let mut first = true;
    while !chain.is_empty() && chain != [Token::Mark(b',')] {
        if !first {
            chain = chain
                .strip_prefix(&[Token::Mark(b'.')])
                .ok_or("unsupported route method chain")?;
        } else {
            while let [Token::Word(_), Token::Mark(b':'), Token::Mark(b':'), rest @ ..] = chain {
                chain = rest;
            }
        }
        let Some((Token::Word(method), rest)) = chain.split_first() else {
            return Err(format!("missing route method on {path}"));
        };
        let (arguments, rest) = parens(rest)?;
        if arguments.is_empty() {
            return Err(format!("missing route handler or layer on {path}"));
        }
        if *method == "layer" && !first {
            layered = true;
        } else if METHODS.contains(method) && !layered {
            methods.push(*method);
        } else {
            return Err(format!("unsupported route method {method} on {path}"));
        }
        first = false;
        chain = rest;
    }
    if methods.is_empty() {
        return Err(format!("route {path} has no supported method"));
    }
    Ok((path, methods))
}

type Routes<'a> = BTreeMap<&'a str, BTreeSet<&'a str>>;

fn routes(source: &str) -> Result<Routes<'_>, String> {
    let (_, body) = source
        .split_once("pub fn build_router(")
        .ok_or("missing build_router")?;
    let (body, _) = body.split_once("\n}").ok_or("unterminated build_router")?;
    let tokens = tokens(body)?;
    let mut inventory = BTreeMap::<_, BTreeSet<_>>::new();
    let mut remaining = tokens.as_slice();
    while let Some((item, rest)) = remaining.split_first() {
        remaining = rest;
        if *item != Token::Mark(b'.') {
            continue;
        }
        match remaining {
            [Token::Word("route"), tail @ ..] => {
                let (call, tail) = parens(tail)?;
                let (path, methods) = route_methods(call)?;
                let registered = inventory.entry(path).or_default();
                for method in methods {
                    if !registered.insert(method) {
                        return Err(format!("duplicate route {method} {path}"));
                    }
                }
                remaining = tail;
            }
            [Token::Word("merge"), tail @ ..] => {
                let (call, tail) = parens(tail)?;
                if call
                    != [
                        Token::Word("hub"),
                        Token::Mark(b':'),
                        Token::Mark(b':'),
                        Token::Word("router"),
                        Token::Mark(b'('),
                        Token::Mark(b')'),
                    ]
                {
                    return Err("unsupported router merge".into());
                }
                remaining = tail;
            }
            [Token::Word(name), ..] if name.starts_with("route_") || name.starts_with("nest") => {
                return Err(format!("unsupported route registration {name}"));
            }
            _ => {}
        }
    }
    if inventory.is_empty() {
        return Err("build_router registers no literal routes".into());
    }
    Ok(inventory)
}

fn parameters(path: &str) -> Result<(String, Vec<Value>), String> {
    if !path.starts_with('/') || path.contains(['?', '#', '\\']) {
        return Err(format!("unsupported route path {path}"));
    }
    let mut names = BTreeSet::new();
    let mut parameters = Vec::new();
    let mut shape = Vec::new();
    for part in path.split('/') {
        if let Some(raw) = part
            .strip_prefix('{')
            .and_then(|part| part.strip_suffix('}'))
        {
            let name = raw.strip_prefix('*').unwrap_or(raw);
            if name.is_empty()
                || !name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
                || !names.insert(name)
            {
                return Err(format!("unsupported path parameter in {path}"));
            }
            parameters.push(
                json!({"name": name, "in": "path", "required": true, "schema": {"type": "string"}}),
            );
            shape.push("{}");
        } else {
            if part.contains(['{', '}', '*']) {
                return Err(format!("unsupported path parameter in {path}"));
            }
            shape.push(part);
        }
    }
    Ok((shape.join("/"), parameters))
}

fn operation_id(method: &str, path: &str) -> String {
    let mut id = method.to_owned();
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() {
            id.push(char::from(byte));
        } else {
            write!(id, "_{byte:02x}").expect("writing to a String cannot fail");
        }
    }
    id
}

fn inventory(source: &str, version: &str) -> Result<Value, String> {
    let mut shapes = BTreeSet::new();
    let mut paths = BTreeMap::new();
    for (path, methods) in routes(source)? {
        let (shape, parameters) = parameters(path)?;
        if !shapes.insert(shape) {
            return Err(format!("duplicate route path template {path}"));
        }
        let path = path.replace("{*", "{");
        let mut item = BTreeMap::new();
        for method in methods {
            item.insert(
                method,
                json!({
                    "operationId": operation_id(method, &path),
                    "responses": {"default": {"description": "Response defined by the route"}}
                }),
            );
        }
        if !parameters.is_empty() {
            item.insert("parameters", json!(parameters));
        }
        paths.insert(path, item);
    }
    Ok(
        json!({"openapi": "3.1.0", "info": {"title": "Art Studio Local API", "version": version}, "paths": paths}),
    )
}

pub(super) fn document() -> Result<Value, String> {
    http_contract::describe(inventory(SOURCE, crate::app::tools::app_version())?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inventories_the_checked_in_router_including_method_chains_and_layers() {
        let document = document().unwrap();
        assert_eq!(document["openapi"], "3.1.0");
        assert!(document.get("servers").is_none());
        let paths = document["paths"].as_object().unwrap();
        assert!(paths.len() > 50);
        assert!(paths["/control/maps"]["post"].is_object());
        assert!(paths["/cloud/policy"]["put"].is_object());
        assert!(paths["/projects/{pid}"]["patch"].is_object());
        assert_eq!(
            paths["/projects/{pid}/documents/{id}/media/{hash}"]["parameters"],
            json!(["pid", "id", "hash"].map(|name| json!({
                "name": name, "in": "path", "required": true, "schema": {"type":"string"}
            })))
        );
        let mut ids = BTreeSet::new();
        for path in paths.values() {
            for (method, operation) in path.as_object().unwrap() {
                if method == "parameters" {
                    continue;
                }
                assert!(METHODS.contains(&method.as_str()));
                assert!(ids.insert(operation["operationId"].as_str().unwrap()));
                if let Some(body) = operation.get("requestBody") {
                    assert_ne!(method,"get");
                    assert!(body["content"]["application/json"]["schema"].is_object());
                }
                assert!(operation["responses"]["default"]["description"].is_string());
            }
        }
    }

    #[test]
    fn compares_method_path_inventory_with_the_literal_route_parity_grammar() {
        let body = SOURCE
            .split_once("pub fn build_router(")
            .unwrap()
            .1
            .split_once("\n}")
            .unwrap()
            .0;
        let stripped = body
            .lines()
            .map(|line| line.split("//").next().unwrap())
            .collect::<Vec<_>>()
            .join("\n");
        let mut expected = BTreeSet::new();
        for chunk in stripped.split(".route(").skip(1) {
            let path = chunk
                .trim_start()
                .strip_prefix('"')
                .unwrap()
                .split('"')
                .next()
                .unwrap();
            let handlers = [".fallback(", ".layer(", ".with_state("]
                .into_iter()
                .fold(chunk, |text, marker| {
                    text.split(marker).next().unwrap_or_default()
                });
            for &method in METHODS {
                let call = format!("{method}(");
                if handlers.match_indices(&call).any(|(at, _)| {
                    !handlers[..at]
                        .chars()
                        .last()
                        .is_some_and(|ch| ch.is_alphanumeric() || ch == '_')
                }) {
                    expected.insert((path, method));
                }
            }
        }
        let actual = routes(SOURCE)
            .unwrap()
            .into_iter()
            .flat_map(|(path, methods)| methods.into_iter().map(move |method| (path, method)))
            .collect::<BTreeSet<_>>();
        assert_eq!(actual, expected);
    }

    #[test]
    fn accepts_the_plugin_routes_and_ignores_comments_and_layer_arguments() {
        let source = r#"
pub fn build_router(state: AppState) -> Router {
    Router::new()
        // .route("/bogus", get(wrong))
        /* .route("/ignored", get(wrong)) */
        .route("/api/openapi.json", get(openapi))
        .route("/plugins", get(list))
        .route("/plugins/{id}", get(get_plugin).delete(uninstall))
        .route("/plugins/{id}/enable", post(enable))
        .route("/plugins/{id}/disable", post(disable))
        .route("/plugins/manifest/validate", post(validate))
        .route("/plugins/marketplace", get(marketplace))
        .route("/plugins/marketplace/refresh", post(refresh))
        .route("/plugins/install", post(install))
        .route("/config/{id}", axum::routing::put(config).post(other).layer(policy::get()))
        .fallback(spa_fallback)
}
"#;
        let document = inventory(source, "0.1.0").unwrap();
        let paths = document["paths"].as_object().unwrap();
        assert_eq!(paths.len(), 10);
        assert!(paths["/api/openapi.json"]["get"].is_object());
        assert!(paths["/plugins/{id}"]["delete"].is_object());
        assert!(paths["/plugins/marketplace/refresh"]["post"].is_object());
        assert!(paths["/config/{id}"]["put"].is_object());
        assert!(paths["/config/{id}"]["post"].is_object());
        assert!(paths["/config/{id}"].get("get").is_none());
    }

    #[test]
    fn catch_all_has_one_openapi_parameter_without_the_axum_star() {
        let source = r#"
pub fn build_router(state: AppState) -> Router {
    Router::new().route("/assets/{*path}", get(asset))
}
"#;
        let document = inventory(source, "0.1.0").unwrap();
        let item = &document["paths"]["/assets/{path}"];
        assert!(item["get"].is_object());
        assert_eq!(item["parameters"][0]["name"], "path");
        assert!(document["paths"].get("/assets/{*path}").is_none());
    }

    #[test]
    fn refuses_duplicate_or_unspecified_registrations() {
        for registration in [
            r#".route("/same", get(a)).route("/same", get(b))"#,
            r#".route("/same/{one}", get(a)).route("/same/{two}", post(b))"#,
            r#".route("/extra", get(a).options(b))"#,
            r#".route("/extra", route_method(a))"#,
            r#".route("/repeat/{id}/{id}", get(a))"#,
            r#".route(DYNAMIC_PATH, get(a))"#,
            r#".route_service("/extra", service)"#,
            r#".merge(unrelated::router())"#,
        ] {
            let source = format!("pub fn build_router(state: AppState) -> Router {{\nRouter::new(){registration}\n}}\n");
            assert!(inventory(&source, "0.1.0").is_err(), "{registration}");
        }
    }

    #[test]
    fn documents_http_payloads_not_flattened_agent_arguments() {
        let doc = document().unwrap();
        let paths = &doc["paths"];
        let post = |path: &str| &paths[path]["post"]["requestBody"]["content"]["application/json"]["schema"];
        for path in ["/tasks", "/tasks/plan", "/cloud/quote"] {
            let schema = if path == "/tasks" { &post(path)["oneOf"][0] } else { post(path) };
            let fields = &schema["properties"];
            assert_eq!(schema["required"], json!(["model"]));
            assert_eq!(fields["source"]["properties"]["strength"]["type"], "number");
            assert_eq!(fields["loras"]["items"]["required"], json!(["asset"]));
            for name in ["source_work", "mask_input", "reference_inputs", "upscale_factor", "extend_left"] {
                assert!(fields.get(name).is_none());
            }
        }
        assert!(post("/region/edit")["required"].as_array().unwrap().contains(&json!("mask_input")));
        assert_eq!(post("/catalog/install")["properties"]["files"]["type"], "array");
        assert!(post("/catalog/install")["properties"].get("name").is_none());
        assert!(paths["/inputs"]["post"]["requestBody"]["content"]["image/png"].is_object());
        assert!(paths["/queue/pause"]["post"].get("requestBody").is_none());
        let args = paths["/catalog/search"]["get"]["parameters"].as_array().unwrap();
        assert!(args.iter().any(|p| p["name"] == "family" && p["explode"] == true));
        assert!(!args.iter().any(|p| p["name"] == "families"));
        assert!(paths["/catalog/entry"]["get"]["parameters"].as_array().unwrap().iter().any(|p| p["name"] == "example"));
        assert!(paths["/catalog/entry"]["get"]["responses"]["200"]["content"]["image/jpeg"].is_object());
        assert!(paths["/projects/{pid}"]["put"]["requestBody"]["content"]["application/json"]["schema"]["properties"].get("pid").is_none());
    }
}
