//! Exact duplicate groups in the Library use the same selectors as works_list.

use serde_json::{json, Value};

use super::art_tools::{works_list_query_pairs, works_list_tool};
use super::{get, query, Call, Tool};

const FORBIDDEN_FIELDS: &[&str] = &["before", "facets", "purpose"];
const DEFAULT_LIMIT: u64 = 30;
const MAX_LIMIT: u64 = 100;
const MAX_CURSOR_BYTES: usize = 1024;

pub(super) fn tools() -> Vec<Tool> {
    vec![Tool {
        name: "works_duplicates_list",
        description: "List exact duplicate groups of Library works within the selected filters. Pass the opaque next value as cursor with the same filters to continue.",
        schema,
        call,
    }]
}

fn schema() -> Value {
    let mut schema = (works_list_tool().schema)();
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
    let schema = schema();
    let properties = &schema["properties"];
    for (name, value) in fields {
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
    pairs.push(("cursor", cursor));
    get(format!("/works/duplicates{}", query(&pairs)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_groups_inherit_work_selectors_and_encode_the_cursor() {
        let tool = tools().pop().unwrap();
        let schema = (tool.schema)();
        let base = (works_list_tool().schema)();
        let properties = schema["properties"].as_object().unwrap();
        for (name, selector) in base["properties"].as_object().unwrap() {
            if FORBIDDEN_FIELDS.contains(&name.as_str()) {
                assert!(!properties.contains_key(name));
            } else if name != "limit" {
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
