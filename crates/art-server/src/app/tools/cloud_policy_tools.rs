use axum::http::Method;
use serde_json::json;

use super::{get, nothing, send, Tool};

pub(super) fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "cloud_models",
            description: "Local OpenRouter image model forms, including supported fields and display-only reasons. Does not contact the provider.",
            schema: nothing,
            call: |_| get("/cloud/models".into()),
        },
        Tool {
            name: "cloud_models_refresh",
            description: "Refresh the local OpenRouter image catalog, capabilities and pricing. Reads the provider catalog; no generation or purchase.",
            schema: nothing,
            call: |_| send(Method::POST, "/cloud/models/refresh".into(), json!({})),
        },
        Tool {
            name: "cloud_estimates",
            description: "Read local cloud catalog estimates for one text-to-image output at default settings. Decimal microUSD strings or null for unknown prices. No provider requests or consent.",
            schema: nothing,
            call: |_| get("/cloud/estimates".into()),
        },
        Tool {
            name: "cloud_policy_get",
            description: "Read this profile's execution policy for Create, Edit and Upscale. An unset policy defaults to local for every stage.",
            schema: nothing,
            call: |_| get("/cloud/policy".into()),
        },
        Tool {
            name: "cloud_policy_set",
            description: "Replace this profile's execution policy. Send Create, Edit and Upscale routes together. Local and cloud mode require all three to match the mode. Mixed mode accepts separate choices. This setting carries no approval to pay.",
            schema: || {
                let route = json!({ "type": "string", "enum": ["local", "cloud"] });
                json!({
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["mode", "stages"],
                    "properties": {
                        "mode": { "type": "string", "enum": ["local", "cloud", "mixed"] },
                        "stages": {
                            "type": "object",
                            "additionalProperties": false,
                            "required": ["create", "edit", "upscale"],
                            "properties": { "create": route, "edit": route, "upscale": route },
                        },
                    },
                })
            },
            call: |args| send(Method::PUT, "/cloud/policy".into(), args.clone()),
        },
    ]
}
