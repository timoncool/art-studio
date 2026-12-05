//! Exact duplicate groups in the Library use the same selectors as works_list.

use serde_json::{json, Value};

use super::art_tools::{color_query_pairs, works_color_list_schema, works_list_query_pairs};
use super::{get, given, post, query, Call, Tool};

const FORBIDDEN_FIELDS: &[&str] = &["before", "facets", "purpose", "sort", "random_seed"];
const DEFAULT_LIMIT: u64 = 30;
const MAX_LIMIT: u64 = 100;
const MAX_CURSOR_BYTES: usize = 1024;
const MAX_MAINTENANCE_LIMIT: u64 = 32;
const MAX_PROJECT_BYTES: usize = 256;

pub(super) fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "works_duplicates_list",
            description: "List exact duplicate groups of Library works within the selected filters. Pass the opaque next_cursor value as cursor with the same filters to continue.",
            schema,
            call,
        },
        Tool {
            name: "works_duplicates_readiness_status",
            description: "Check how many Library works still need duplicate fingerprints, up to the requested limit.",
            schema: || maintenance_schema(false),
            call: |args| {
                validate_maintenance_args(args, false)?;
                let pairs = [("project", given(args, "project")), ("limit", given(args, "limit"))];
                get(format!("/works/duplicates/readiness{}", query(&pairs)))
            },
        },
        Tool {
            name: "works_duplicates_backfill",
            description: "Explicitly compute missing duplicate fingerprints for a batch of legacy Library works. Pass the opaque next value as after with the same project scope to continue.",
            schema: || maintenance_schema(true),
            call: |args| {
                validate_maintenance_args(args, true)?;
                post("/works/duplicates/backfill".into(), args.clone())
            },
        },
    ]
}

fn maintenance_schema(backfill: bool) -> Value {
    let mut schema = json!({
        "type": "object",
        "additionalProperties": false,
        "properties": {
            "project": {
                "type": ["string", "null"], "minLength": 1, "maxLength": MAX_PROJECT_BYTES,
                "description": "project id up to 256 UTF-8 bytes; omit or use null for all projects"
            },
            "limit": {
                "type": "integer", "minimum": 1, "maximum": MAX_MAINTENANCE_LIMIT,
                "default": MAX_MAINTENANCE_LIMIT
            }
        }
    });
    if backfill {
        schema["properties"]["after"] = json!({
            "type": ["string", "null"], "minLength": 1, "maxLength": MAX_CURSOR_BYTES,
            "description": "opaque next token up to 1024 UTF-8 bytes from the preceding batch in the same project scope"
        });
    }
    schema
}

fn validate_maintenance_args(args: &Value, backfill: bool) -> Result<(), String> {
    let fields = args.as_object().ok_or("expected an argument object")?;
    for (name, value) in fields {
        match name.as_str() {
            "project" => {
                if !value.is_null()
                    && !value.as_str().is_some_and(|id| {
                        !id.trim().is_empty() && !id.contains('\0') && id.len() <= MAX_PROJECT_BYTES
                    })
                {
                    return Err(format!("project: expected a nonblank project id up to {MAX_PROJECT_BYTES} UTF-8 bytes without NUL, or null"));
                }
            }
            "limit" => {
                if !value
                    .as_u64()
                    .is_some_and(|n| (1..=MAX_MAINTENANCE_LIMIT).contains(&n))
                {
                    return Err(format!(
                        "limit: expected an integer from 1 to {MAX_MAINTENANCE_LIMIT}"
                    ));
                }
            }
            "after" if backfill => {
                if !value.is_null()
                    && !value
                        .as_str()
                        .is_some_and(|token| !token.is_empty() && token.len() <= MAX_CURSOR_BYTES)
                {
                    return Err(format!("after: expected a nonempty opaque token up to {MAX_CURSOR_BYTES} UTF-8 bytes or null"));
                }
            }
            _ => {
                return Err(format!(
                    "{name}: unavailable for this duplicate maintenance tool"
                ))
            }
        }
    }
    Ok(())
}

fn schema() -> Value {
    let mut schema = works_color_list_schema();
    schema["additionalProperties"] = json!(false);
    let fields = schema["properties"]
        .as_object_mut()
        .expect("works_list properties");
    for field in FORBIDDEN_FIELDS {
        fields.remove(*field);
    }
    fields.insert(
        "limit".into(),
        json!({
            "type": "integer", "minimum": 1, "maximum": MAX_LIMIT, "default": DEFAULT_LIMIT,
            "description": "maximum number of duplicate groups to return"
        }),
    );
    fields.insert(
        "cursor".into(),
        json!({
            "type": "string", "minLength": 1, "maxLength": MAX_CURSOR_BYTES,
            "description": "opaque next token from the preceding page, up to 1024 UTF-8 bytes"
        }),
    );
    schema
}

fn call(args: &Value) -> Result<Call, String> {
    let fields = args.as_object().ok_or("expected an argument object")?;
    let color = color_query_pairs(args)?;
    let schema = schema();
    let properties = &schema["properties"];
    for (name, value) in fields {
        if matches!(name.as_str(), "color" | "color_distance") {
            continue;
        }
        let property = properties
            .get(name)
            .ok_or_else(|| format!("{name}: unavailable for duplicate groups"))?;
        let matches_type = |kind: &Value| match kind.as_str() {
            Some("string") => value.is_string(),
            Some("integer") => value.is_i64() || value.is_u64(),
            Some("number") => value.is_number(),
            Some("boolean") => value.is_boolean(),
            Some("array") => value.is_array(),
            _ => false,
        };
        let kind = &property["type"];
        let valid = kind.as_array().map_or_else(
            || matches_type(kind),
            |kinds| kinds.iter().any(matches_type),
        );
        if !valid {
            return Err(format!("{name}: invalid argument type"));
        }
    }
    if let Some(limit) = fields.get("limit") {
        if !limit.as_u64().is_some_and(|n| (1..=MAX_LIMIT).contains(&n)) {
            return Err(format!("limit: expected an integer from 1 to {MAX_LIMIT}"));
        }
    }
    let cursor = match fields.get("cursor") {
        None => None,
        Some(value) => Some(
            value
                .as_str()
                .filter(|cursor| !cursor.is_empty() && cursor.len() <= MAX_CURSOR_BYTES)
                .ok_or_else(|| {
                    format!(
                        "cursor: expected a nonempty token up to {MAX_CURSOR_BYTES} UTF-8 bytes"
                    )
                })?
                .to_owned(),
        ),
    };
    let mut pairs = works_list_query_pairs(args)?;
    pairs.extend(color);
    pairs.push(("cursor", cursor));
    get(format!("/works/duplicates{}", query(&pairs)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::tools::{annotations, Payload};
    use axum::http::Method;

    fn tool(name: &str) -> Tool {
        tools().into_iter().find(|tool| tool.name == name).unwrap()
    }

    #[test]
    fn duplicate_readiness_is_a_read_only_get_with_nullable_scope() {
        let tool = tool("works_duplicates_readiness_status");
        let metadata = annotations(tool.name);
        assert_eq!(metadata["readOnlyHint"], true);
        assert_eq!(metadata["idempotentHint"], true);
        assert_eq!(metadata["openWorldHint"], false);
        let schema = (tool.schema)();
        assert_eq!(schema["additionalProperties"], false);
        assert_eq!(
            schema["properties"]["project"]["type"],
            json!(["string", "null"])
        );
        assert!(schema["properties"].get("after").is_none());
        let call = (tool.call)(&json!({"project": "p /é+", "limit": 32})).unwrap();
        assert_eq!(call.method, Method::GET);
        assert_eq!(
            call.path,
            "/works/duplicates/readiness?project=p%20%2F%C3%A9%2B&limit=32"
        );
        assert!(matches!(call.payload, Payload::None));
        for args in [json!({}), json!({"project": null})] {
            assert_eq!(
                (tool.call)(&args).unwrap().path,
                "/works/duplicates/readiness"
            );
        }
        assert!((tool.call)(&json!({"after": null})).is_err());
    }

    #[test]
    fn duplicate_backfill_posts_the_explicit_batch_as_json() {
        let tool = tool("works_duplicates_backfill");
        let metadata = annotations(tool.name);
        assert_eq!(metadata["readOnlyHint"], false);
        assert_eq!(metadata["idempotentHint"], false);
        assert_eq!(metadata["destructiveHint"], false);
        assert_eq!(metadata["openWorldHint"], false);
        let schema = (tool.schema)();
        assert_eq!(schema["additionalProperties"], false);
        assert_eq!(schema["properties"]["limit"]["maximum"], 32);
        assert_eq!(schema["properties"]["after"]["maxLength"], 1024);
        for args in [
            json!({}),
            json!({"project": null, "limit": 1, "after": null}),
            json!({"project": "p /é+", "limit": 32, "after": "+opaque/é="}),
        ] {
            let call = (tool.call)(&args).unwrap();
            assert_eq!(call.method, Method::POST);
            assert_eq!(call.path, "/works/duplicates/backfill");
            assert!(matches!(call.payload, Payload::Json(payload) if payload == args));
        }
    }

    #[test]
    fn duplicate_maintenance_refuses_invalid_arguments_before_dispatch() {
        let readiness = tool("works_duplicates_readiness_status");
        let backfill = tool("works_duplicates_backfill");
        for tool in [readiness, backfill] {
            for args in [
                json!(null),
                json!({"project": []}),
                json!({"project": " "}),
                json!({"project": "é".repeat(129)}),
                json!({"limit": 0}),
                json!({"limit": 33}),
                json!({"limit": "32"}),
                json!({"limit": 1.0}),
                json!({"limit": null}),
                json!({"cursor": "scope"}),
            ] {
                assert!((tool.call)(&args).is_err(), "{args}");
            }
        }
        let backfill = tool("works_duplicates_backfill");
        for after in [
            json!(""),
            json!(false),
            json!({"value": "cursor"}),
            json!("é".repeat(513)),
        ] {
            assert!((backfill.call)(&json!({"after": after})).is_err());
        }
        assert!(
            (backfill.call)(&json!({"project": "é".repeat(128), "after": "é".repeat(512)})).is_ok()
        );
    }

    #[test]
    fn duplicate_maintenance_tools_reject_nul_project_before_dispatch() {
        for (name, allows_after) in [
            ("works_duplicates_readiness_status", false),
            ("works_duplicates_backfill", true),
        ] {
            let tool = tool(name);
            for project in ["p\0q".to_owned(), " ".to_owned(), "é".repeat(128) + "x"] {
                let error = (tool.call)(&json!({"project": project}))
                    .err()
                    .expect("invalid project must not produce a Call");
                assert!(error.starts_with("project:"), "{name}: {error}");
            }
            for args in [
                json!({}),
                json!({"project": null}),
                json!({"project": "é".repeat(128)}),
            ] {
                assert!((tool.call)(&args).is_ok(), "{name}: {args}");
            }
            assert_eq!(
                (tool.call)(&json!({"after": "opaque"})).is_ok(),
                allows_after,
                "{name}"
            );
        }
    }

    #[test]
    fn duplicate_groups_inherit_work_selectors_and_encode_the_cursor() {
        let tool = tool("works_duplicates_list");
        let schema = (tool.schema)();
        let base = works_color_list_schema();
        let properties = schema["properties"].as_object().unwrap();
        for (name, selector) in base["properties"].as_object().unwrap() {
            if FORBIDDEN_FIELDS.contains(&name.as_str()) {
                assert!(!properties.contains_key(name));
            } else if name != "limit" && name != "cursor" {
                assert_eq!(&properties[name], selector);
            }
        }
        assert_eq!(properties["limit"]["default"], 30);
        assert_eq!(properties["limit"]["maximum"], 100);
        assert_eq!(properties["cursor"]["maxLength"], 1024);
        let call = (tool.call)(&json!({
            "limit": 2, "cursor": "opaque+/=", "project": "p1", "q": "cat|dog",
            "syntax": "expression", "prompt_exact": "  Élan + ", "favorite": false,
            "seed": "18446744073709551615", "size": "16:9",
            "model": ["art-a", "art / b"], "operation": ["generate", "edit"]
        }))
        .unwrap();
        assert_eq!(call.method, axum::http::Method::GET);
        assert_eq!(
            call.path,
            concat!(
                "/works/duplicates?limit=2&project=p1&q=cat%7Cdog&syntax=expression",
                "&prompt_exact=%20%20%C3%89lan%20%2B%20&favorite=0&seed=18446744073709551615",
                "&size=16%3A9&model=art-a&model=art%20%2F%20b&operation=generate&operation=edit",
                "&cursor=opaque%2B%2F%3D"
            )
        );
        assert_eq!((tool.call)(&json!({})).unwrap().path, "/works/duplicates");
    }

    #[test]
    fn duplicate_groups_reject_invalid_options() {
        for field in FORBIDDEN_FIELDS {
            assert!(call(&json!({ (*field): null })).is_err());
        }
        for args in [
            json!([]),
            json!({ "filters": { "project": "p1" } }),
            json!({ "project": { "id": "p1" } }),
            json!({ "model": [["nested"]] }),
            json!({ "q": false }),
            json!({ "favorite": "false" }),
            json!({ "limit": null }),
            json!({ "limit": 0 }),
            json!({ "limit": 101 }),
            json!({ "limit": -1 }),
            json!({ "limit": "30" }),
            json!({ "limit": 1.0 }),
            json!({ "cursor": "" }),
            json!({ "cursor": 1 }),
            json!({ "cursor": "é".repeat(513) }),
        ] {
            assert!(call(&args).is_err(), "{args}");
        }
        assert!(call(&json!({ "limit": 1, "cursor": "é".repeat(512) })).is_ok());
        assert!(call(&json!({ "limit": 100 })).is_ok());
    }
}
