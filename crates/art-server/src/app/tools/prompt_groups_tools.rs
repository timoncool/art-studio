//! Exact Library prompt groups use the same filters as works_list.

use serde_json::json;

use super::art_tools::{works_list_query_pairs, works_list_tool};
use super::{body_without, get, query, Tool};

pub(super) fn tools() -> Vec<Tool> {
    vec![Tool {
        name: "works_prompts_list",
        description: "List exact nonblank Library prompts and their use counts after applying the work filters. Results are sorted by count descending, then exact prompt text ascending. Pass next.count as after_count and next.prompt as after_prompt to continue.",
        schema: || {
            let mut schema = (works_list_tool().schema)();
            let fields = schema["properties"].as_object_mut().expect("works_list properties");
            fields.remove("before");
            fields.remove("facets");
            fields.insert("limit".into(), json!({
                "type": "integer", "minimum": 1, "maximum": 100, "default": 60,
                "description": "maximum number of prompt groups to return"
            }));
            fields.insert("after_count".into(), json!({
                "type": "integer", "minimum": 1, "description": "next.count from the preceding page; requires after_prompt"
            }));
            fields.insert("after_prompt".into(), json!({
                "type": "string", "minLength": 1, "description": "exact next.prompt from the preceding page; requires after_count"
            }));
            schema
        },
        call: |args| {
            let mut pairs = works_list_query_pairs(&body_without(args, &["before", "facets"]))?;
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
    fn works_prompts_list_inherits_filters_and_forwards_exact_group_cursor() {
        let tool = tools().pop().unwrap();
        let schema = (tool.schema)();
        let base = (works_list_tool().schema)();
        let fields = schema["properties"].as_object().unwrap();
        for (name, definition) in base["properties"].as_object().unwrap() {
            if !["before", "facets", "limit"].contains(&name.as_str()) {
                assert_eq!(&fields[name], definition);
            }
        }
        assert!(!fields.contains_key("before"));
        assert!(!fields.contains_key("facets"));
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
