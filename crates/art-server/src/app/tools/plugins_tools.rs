use axum::http::Method;
use serde_json::{json, Value};

use super::{body_without, get, id_only, nothing, object, post, segment, send, text, Tool};

fn strict(mut schema: Value) -> Value {
    schema["additionalProperties"] = json!(false);
    schema
}

pub(super) fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "open_api_get",
            description: "Read the OpenAPI method and path inventory of the local studio router.",
            schema: nothing,
            call: |_| get("/api/openapi.json".into()),
        },
        Tool {
            name: "plugins_list",
            description: "List installed plugin metadata, approved scopes, enabled state, and block status.",
            schema: nothing,
            call: |_| get("/plugins".into()),
        },
        Tool {
            name: "plugin_manifest_validate",
            description: "Validate a v1 plugin manifest as data.",
            schema: || strict(object(json!({"manifest": {"type": "object"}}), &["manifest"])),
            call: |args| post("/plugins/manifest/validate".into(), body_without(args, &[])),
        },
        Tool {
            name: "plugin_marketplace_list",
            description: "Read the last validated local marketplace index.",
            schema: nothing,
            call: |_| get("/plugins/marketplace".into()),
        },
        Tool {
            name: "plugin_marketplace_refresh",
            description: "Validate and save a supplied local marketplace index and apply its blocklist.",
            schema: || strict(object(json!({"index": {"type": "object", "description": "Local fixture index"}}), &[])),
            call: |args| post("/plugins/marketplace/refresh".into(), body_without(args, &[])),
        },
        Tool {
            name: "plugin_install",
            description: "Store the explicitly requested plugin as disabled after matching the supplied base64 archive to the cached release's size and SHA-256.",
            schema: || strict(object(json!({
                "id": {"type": "string"}, "version": {"type": "string"},
                "platform": {"enum": ["windows-x86_64", "linux-x86_64", "macos-aarch64"]},
                "archive_base64": {"type": "string"},
            }), &["id", "version", "platform"])),
            call: |args| post("/plugins/install".into(), body_without(args, &[])),
        },
        Tool {
            name: "plugin_get",
            description: "Read installed plugin metadata and permission state.",
            schema: || strict(id_only("id", "Installed plugin id")),
            call: |args| get(format!("/plugins/{}", segment(&text(args, "id")?))),
        },
        Tool {
            name: "plugin_uninstall",
            description: "Remove the installed plugin and managed archive from the registry.",
            schema: || strict(id_only("id", "Installed plugin id")),
            call: |args| {
                send(Method::DELETE, format!("/plugins/{}", segment(&text(args, "id")?)), body_without(args, &["id"]))
            },
        },
        Tool {
            name: "plugin_enable",
            description: "Enable an installed plugin only with explicit user instruction approving exactly its declared permissions. Ask the user for approval before calling this tool.",
            schema: || strict(object(json!({
                "id": {"type": "string"},
                "approved_permissions": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["network", "folders", "processes"],
                    "properties": {
                        "network": {"type": "array", "uniqueItems": true, "items": {"enum": ["loopback", "internet"]}},
                        "folders": {"type": "array", "uniqueItems": true, "items": {"enum": ["plugin_data", "projects_read"]}},
                        "processes": {"type": "boolean"},
                    },
                },
            }), &["id", "approved_permissions"])),
            call: |args| post(format!("/plugins/{}/enable", segment(&text(args, "id")?)), body_without(args, &["id"])),
        },
        Tool {
            name: "plugin_disable",
            description: "Disable an installed plugin.",
            schema: || strict(id_only("id", "Installed plugin id")),
            call: |args| post(format!("/plugins/{}/disable", segment(&text(args, "id")?)), body_without(args, &["id"])),
        },
    ]
}
