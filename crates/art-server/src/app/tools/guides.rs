//! Guides an agent reads before working in the studio, as resources (`studio://guide/<topic>`), the `studio_guide`
//! tool and the task prompts. A topic is added with the feature it explains; while there is none, the tool is not
//! offered.

use serde_json::{json, Value};

use super::{composite, object, Tool};

pub(crate) const GUIDE_URI: &str = "studio://guide/";

/// A topic and what it is about.
pub(crate) const TOPICS: &[(&str, &str)] = &[];

/// A guide by its topic.
pub(crate) fn guide(topic: &str) -> Option<String> {
    let _ = topic;
    None
}

pub(crate) fn resources() -> Vec<Value> {
    TOPICS.iter().map(|(topic, about)| json!({ "uri": format!("{GUIDE_URI}{topic}"), "name": format!("guide: {topic}"), "title": format!("Guide: {topic}"), "description": about, "mimeType": "text/plain" })).collect()
}

pub(crate) fn prompts() -> Vec<Value> {
    Vec::new()
}

/// A task prompt with its arguments.
pub(crate) fn prompt(name: &str, arguments: &Value) -> Option<String> {
    let _ = (name, arguments);
    None
}

pub(crate) fn tools() -> Vec<Tool> {
    if TOPICS.is_empty() {
        return Vec::new();
    }
    vec![Tool {
        name: "studio_guide",
        description: "A guide to read before working in the studio, by topic. The same texts are the resources studio://guide/<topic>.",
        schema: || object(json!({ "topic": { "type": "string", "enum": TOPICS.iter().map(|(topic, _)| *topic).collect::<Vec<_>>() } }), &["topic"]),
        call: |_| composite("guide"),
    }]
}
