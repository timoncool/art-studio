//! Exact and similar Library prompt groups use the same filters as works_list.

use serde_json::{json, Value};

use super::art_tools::{works_list_query_pairs, works_list_tool};
use super::{body_without, get, given, query, Tool};
use crate::library::MAX_PROMPT_SIMILARITY_SCORE;

const SIMILAR_FORBIDDEN: &[&str] = &[
    "prompt_exact",
    "before",
    "after",
    "after_count",
    "after_prompt",
    "facets",
];
const RANDOM_ORDER_FIELDS: &[&str] = &["sort", "random_seed"];

fn group_schema() -> Value {
    let mut schema = (works_list_tool().schema)();
    let fields = schema["properties"]
        .as_object_mut()
        .expect("works_list properties");
    fields.remove("before");
    fields.remove("facets");
    fields.remove("cursor");
    for field in RANDOM_ORDER_FIELDS {
        fields.remove(*field);
    }
    fields.insert(
        "limit".into(),
        json!({
            "type": "integer", "minimum": 1, "maximum": 100, "default": 60,
            "description": "maximum number of prompt groups to return"
        }),
    );
    schema
}

fn group_query_pairs(args: &Value) -> Result<Vec<(&'static str, Option<String>)>, String> {
    for field in RANDOM_ORDER_FIELDS {
        if args.get(*field).is_some() {
            return Err(format!("{field}: unavailable for prompt groups"));
        }
    }
    works_list_query_pairs(&body_without(args, &["before", "facets"]))
}

fn similar_tool() -> Tool {
    Tool {
        name: "work_prompt_groups_similar",
        description: "Find similar Library prompt templates using local lexical trigram matching. Counts use the selected work filters. Results sort by score descending, then count descending, then exact prompt text ascending. Pass the opaque next value as cursor with the same anchor and filters.",
        schema: || {
            let mut schema = group_schema();
            let fields = schema["properties"].as_object_mut().expect("works_list properties");
            for field in SIMILAR_FORBIDDEN {
                fields.remove(*field);
            }
            fields.insert("anchor".into(), json!({
                "type": "string", "minLength": 1, "maxLength": 4096,
                "description": "exact nonblank reference prompt, up to 4096 UTF-8 bytes, preserving case and whitespace"
            }));
            fields.insert("min_score".into(), json!({
                "type": "integer", "minimum": 0, "maximum": MAX_PROMPT_SIMILARITY_SCORE, "default": 8000,
                "description": "inclusive lexical similarity threshold in basis points"
            }));
            fields.insert("cursor".into(), json!({
                "type": "string", "minLength": 1,
                "description": "opaque next token from the preceding page; repeat the original anchor and filters"
            }));
            schema["required"] = json!(["anchor"]);
            schema
        },
        call: |args| {
            for field in SIMILAR_FORBIDDEN {
                if args.get(*field).is_some() {
                    return Err(format!("{field}: unavailable for similar prompts"));
                }
            }
            let anchor = args.get("anchor").and_then(Value::as_str)
                .filter(|anchor| !anchor.trim().is_empty() && !anchor.contains('\0') && anchor.len() <= 4096)
                .ok_or("anchor: expected a nonblank prompt without null characters, up to 4096 UTF-8 bytes")?;
            for (key, min, max) in [("limit", 1, 100), ("min_score", 0, u64::from(MAX_PROMPT_SIMILARITY_SCORE))] {
                if let Some(value) = args.get(key) {
                    if !value.as_u64().is_some_and(|number| (min..=max).contains(&number)) {
                        return Err(format!("{key}: expected an integer from {min} to {max}"));
                    }
                }
            }
            let cursor = match args.get("cursor") {
                None => None,
                Some(value) => Some(value.as_str().filter(|cursor| !cursor.is_empty())
                    .ok_or("cursor: expected an opaque next token")?.to_owned()),
            };
            let mut pairs = group_query_pairs(args)?;
            pairs.push(("anchor", Some(anchor.to_owned())));
            pairs.push(("min_score", given(args, "min_score")));
            pairs.push(("cursor", cursor));
            get(format!("/works/prompts/similar{}", query(&pairs)))
        },
    }
}

pub(super) fn tools() -> Vec<Tool> {
    vec![similar_tool(), Tool {
        name: "works_prompts_list",
        description: "List exact nonblank Library prompts and their use counts after applying the work filters. Results are sorted by count descending, then exact prompt text ascending. Pass next.count as after_count and next.prompt as after_prompt to continue.",
        schema: || {
            let mut schema = group_schema();
            let fields = schema["properties"].as_object_mut().expect("works_list properties");
            fields.insert("after_count".into(), json!({
                "type": "integer", "minimum": 1, "description": "next.count from the preceding page; requires after_prompt"
            }));
            fields.insert("after_prompt".into(), json!({
                "type": "string", "minLength": 1, "description": "exact next.prompt from the preceding page; requires after_count"
            }));
            schema
        },
        call: |args| {
            if args.get("cursor").is_some() {
                return Err("cursor: use after_count and after_prompt for exact prompt groups".into());
            }
            let mut pairs = group_query_pairs(args)?;
            match (args.get("after_count"), args.get("after_prompt")) {
                (None, None) => {}
                (Some(count), Some(prompt)) => {
                    let count = count.as_i64().filter(|&count| count > 0)
                        .ok_or("after_count: expected a positive integer")?;
                    let prompt = prompt.as_str().filter(|prompt| !prompt.trim().is_empty())
                        .ok_or("after_prompt: expected an exact nonblank prompt")?;
                    pairs.push(("after_count", Some(count.to_string())));
                    pairs.push(("after_prompt", Some(prompt.to_owned())));
                }
                _ => return Err("after_count and after_prompt must be supplied together".into()),
            }
            get(format!("/works/prompts{}", query(&pairs)))
        },
    }]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn work_prompt_groups_similar_inherits_filters_and_forwards_opaque_cursor() {
        let tool = tools()
            .into_iter()
            .find(|tool| tool.name == "work_prompt_groups_similar")
            .unwrap();
        let schema = (tool.schema)();
        let base = group_schema();
        assert_eq!(schema["required"], json!(["anchor"]));
        assert_eq!(schema["properties"]["anchor"]["maxLength"], 4096);
        assert_eq!(schema["properties"]["min_score"]["minimum"], 0);
        assert_eq!(schema["properties"]["min_score"]["maximum"], 10_000);
        assert_eq!(schema["properties"]["min_score"]["default"], 8000);
        assert_eq!(schema["properties"]["min_technical_score"]["maximum"], 100);
        assert_eq!(schema["properties"]["max_technical_score"]["maximum"], 100);
        let filtered = (tool.call)(&json!({
            "anchor": "snow", "min_score": 8572, "min_technical_score": 0, "max_technical_score": 75,
        })).unwrap();
        assert_eq!(filtered.path, "/works/prompts/similar?max_technical_score=75&min_technical_score=0&anchor=snow&min_score=8572");
        assert_eq!(schema["properties"]["limit"]["maximum"], 100);
        for name in SIMILAR_FORBIDDEN {
            assert!(schema["properties"].get(*name).is_none());
        }
        for (name, property) in base["properties"].as_object().unwrap() {
            if !SIMILAR_FORBIDDEN.contains(&name.as_str()) {
                assert_eq!(&schema["properties"][name], property);
            }
        }
        let call = (tool.call)(&json!({
            "anchor": "  Élan + ", "cursor": "opaque+/=", "min_score": 0, "limit": 2,
            "project": "p1", "q": "cat|dog", "syntax": "expression", "seed": "18446744073709551615",
            "size": "16:9", "steps": "10-20", "model": ["art-a","art-b"],
        }))
        .unwrap();
        assert_eq!(call.path, "/works/prompts/similar?limit=2&project=p1&q=cat%7Cdog&syntax=expression&seed=18446744073709551615&size=16%3A9&steps=10-20&model=art-a&model=art-b&anchor=%20%20%C3%89lan%20%2B%20&min_score=0&cursor=opaque%2B%2F%3D");
        let minimal = (tool.call)(&json!({ "anchor": "cat" })).unwrap();
        assert_eq!(minimal.path, "/works/prompts/similar?anchor=cat");
    }

    #[test]
    fn work_prompt_groups_similar_rejects_invalid_arguments_and_exact_mode_options() {
        let tool = tools()
            .into_iter()
            .find(|tool| tool.name == "work_prompt_groups_similar")
            .unwrap();
        let exact = tools().pop().unwrap();
        assert_eq!(exact.name, "works_prompts_list");
        for field in SIMILAR_FORBIDDEN {
            assert!((tool.call)(&json!({ "anchor": "cat", (*field): 1 })).is_err());
        }
        for (field, value) in [("sort", json!("random")), ("random_seed", json!(7))] {
            assert!((tool.call)(&json!({ "anchor": "cat", (field): value })).is_err());
            assert!((exact.call)(&json!({ (field): value })).is_err());
        }
        assert!((exact.call)(&json!({ "cursor": "opaque" })).is_err());
        for args in [
            json!({}),
            json!({ "anchor": true }),
            json!({ "anchor": "\u{3000}" }),
            json!({ "anchor": "cat\0dog" }),
            json!({ "anchor": "é".repeat(2049) }),
            json!({ "anchor": "cat", "cursor": 1 }),
            json!({ "anchor": "cat", "cursor": "" }),
            json!({ "anchor": "cat", "min_score": 10001 }),
            json!({ "anchor": "cat", "min_score": -1 }),
            json!({ "anchor": "cat", "min_score": "8000" }),
            json!({ "anchor": "cat", "limit": 101 }),
            json!({ "anchor": "cat", "limit": true }),
        ] {
            assert!((tool.call)(&args).is_err(), "{args}");
        }
    }

    #[test]
    fn works_prompts_list_inherits_filters_and_forwards_exact_group_cursor() {
        let tool = tools().pop().unwrap();
        let schema = (tool.schema)();
        let base = (works_list_tool().schema)();
        let fields = schema["properties"].as_object().unwrap();
        for (name, definition) in base["properties"].as_object().unwrap() {
            if !["before", "facets", "limit", "cursor", "sort", "random_seed"]
                .contains(&name.as_str())
            {
                assert_eq!(&fields[name], definition);
            }
        }
        assert!(!fields.contains_key("before"));
        assert!(!fields.contains_key("facets"));
        assert!(!fields.contains_key("cursor"));
        assert!(!fields.contains_key("sort"));
        assert!(!fields.contains_key("random_seed"));
        assert_eq!(fields["limit"]["maximum"], 100);
        let call = (tool.call)(&json!({
            "limit": 3, "before": 1, "facets": true, "project": "p1", "q": "cat|dog",
            "syntax": "expression", "seed": "18446744073709551615", "size": "16:9",
            "model": ["art-a", "art-b"], "after_count": 2, "after_prompt": "cat + ",
        })).unwrap();
        assert_eq!(call.path, "/works/prompts?limit=3&project=p1&q=cat%7Cdog&syntax=expression&seed=18446744073709551615&size=16%3A9&model=art-a&model=art-b&after_count=2&after_prompt=cat%20%2B%20");
        assert!((tool.call)(&json!({ "after_count": 1 })).is_err());
        assert!((tool.call)(&json!({ "after_count": "1", "after_prompt": "cat" })).is_err());
        assert!((tool.call)(&json!({ "after_count": 1, "after_prompt": " " })).is_err());
    }
}
