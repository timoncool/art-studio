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
            description: "Read the local OpenAPI document: HTTP methods, paths, query parameters and request bodies.",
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
            description: "Verify and save a signed local Marketplace snapshot and apply its blocklist.",
            schema: || strict(object(json!({
                "index": {"type": "string", "description": "Exact signed index JSON text, without reformatting."},
                "signature": {"type": "string", "description": "Detached updater-key signature, as produced by the Tauri signer."}
            }), &["index", "signature"])),
            call: |args| post("/plugins/marketplace/refresh".into(), body_without(args, &[])),
        },
        Tool {
            name: "plugin_install",
            description: "Install a verified indexed archive, explicitly replace a disabled plugin, or roll back to its saved previous package. Before replacing or rolling back, read the current SHA-256 with plugin_get and obtain explicit user approval for the operation. For rollback, show the previous_package version and SHA-256 and pass its snapshot_id from the same read. Neither operation enables the plugin.",
            schema: || {
                let mut schema = strict(object(json!({
                    "id": {"type": "string"},
                    "operation": {"enum": ["install", "replace", "rollback"]},
                    "version": {"type": "string"},
                    "platform": {"enum": ["windows-x86_64", "linux-x86_64", "macos-aarch64"]},
                    "archive_base64": {"type": "string"},
                    "expected_sha256": {
                        "type": "string", "minLength": 64, "maxLength": 64, "pattern": "^[a-f0-9]{64}$",
                        "description": "SHA-256 of the currently installed package."
                    },
                    "expected_snapshot_id": {
                        "type": "string",
                        "description": "The previous_package.snapshot_id reviewed for rollback."
                    },
                }), &["id"]));
                schema["oneOf"] = json!([
                    {
                        "properties": {"operation": {"const": "install"}, "expected_sha256": false, "expected_snapshot_id": false},
                        "required": ["version", "platform"],
                    },
                    {
                        "properties": {"operation": {"const": "replace"}, "expected_snapshot_id": false},
                        "required": ["operation", "version", "platform", "archive_base64", "expected_sha256"],
                    },
                    {
                        "properties": {
                            "operation": {"const": "rollback"},
                            "version": false, "platform": false, "archive_base64": false,
                        },
                        "required": ["operation", "expected_sha256", "expected_snapshot_id"],
                    },
                ]);
                schema
            },
            call: |args| post("/plugins/install".into(), body_without(args, &[])),
        },
        Tool {
            name: "plugin_get",
            description: "Read installed plugin metadata, permission state, and the saved previous package when rollback is available.",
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
            description: "Enable an installed plugin only with explicit user instruction approving exactly its declared permissions. Ask the user for approval before calling this tool. Read the installed version, permissions and sha256 with plugin_get, then pass that sha256 as expected_sha256 to bind approval to the package version the user reviewed.",
            schema: || {
                let mut schema = strict(object(json!({
                    "id": {"type": "string"},
                    "expected_sha256": {
                        "type": "string", "minLength": 64, "maxLength": 64, "pattern": "^[a-f0-9]{64}$",
                        "description": "Installed sha256 from plugin_get for the package version the user reviewed."
                    },
                    "approved_permissions": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": ["network", "folders", "processes"],
                        "properties": {
                            "network": {"type": "array", "uniqueItems": true, "items": {"enum": ["loopback", "internet"]}},
                            "folders": {"type": "array", "uniqueItems": true, "items": {"enum": ["plugin_data", "projects_read"]}},
                            "processes": {"type": "boolean"},
                            "gpu": {"type": "boolean", "default": false},
                        },
                    },
                }), &["id", "approved_permissions"]));
                schema["if"] = json!({"properties": {"approved_permissions": {
                    "required": ["gpu"], "properties": {"gpu": {"const": true}}
                }}});
                schema["then"] = json!({"required": ["expected_sha256"]});
                schema
            },
            call: |args| post(format!("/plugins/{}/enable", segment(&text(args, "id")?)), body_without(args, &["id"])),
        },
        Tool {
            name: "plugin_disable",
            description: "Disable an installed plugin.",
            schema: || strict(id_only("id", "Installed plugin id")),
            call: |args| post(format!("/plugins/{}/disable", segment(&text(args, "id")?)), body_without(args, &["id"])),
        },
        Tool {
            name: "plugin_invoke",
            description: "Invoke a declared contribution of an enabled plugin, pinned to its approved installed SHA-256.",
            schema: || strict(object(json!({
                "id": {"type": "string"},
                "expected_sha256": {"type": "string", "pattern": "^[a-f0-9]{64}$"},
                "contribution": {"type": "string"},
                "arguments": {"type": "object"},
            }), &["id", "expected_sha256", "contribution", "arguments"])),
            call: |args| post(format!("/plugins/{}/invoke", segment(&text(args, "id")?)), body_without(args, &["id"])),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::super::Payload;
    use super::*;

    #[test]
    fn plugin_enable_approval_pin_schema_matches_optional_rest_body() {
        let tools = tools();
        let enable = tools
            .iter()
            .find(|tool| tool.name == "plugin_enable")
            .unwrap();
        let schema = (enable.schema)();
        assert_eq!(schema["required"], json!(["id", "approved_permissions"]));
        assert_eq!(schema["additionalProperties"], false);
        let pin = &schema["properties"]["expected_sha256"];
        assert_eq!(pin["type"], "string");
        assert_eq!(pin["minLength"], 64);
        assert_eq!(pin["maxLength"], 64);
        assert_eq!(pin["pattern"], "^[a-f0-9]{64}$");
        assert_eq!(schema["properties"]["approved_permissions"]["properties"]["gpu"]["type"], "boolean");
        assert_eq!(schema["if"]["properties"]["approved_permissions"]["properties"]["gpu"]["const"], true);
        assert_eq!(schema["then"]["required"], json!(["expected_sha256"]));
        assert!(enable.description.contains("explicit user instruction"));
        assert!(enable.description.contains("plugin_get"));

        let permissions = json!({"network": ["loopback"], "folders": [], "processes": false});
        let sha256 = "a".repeat(64);
        let legacy = json!({"approved_permissions": permissions});
        let pinned = json!({"approved_permissions": permissions, "expected_sha256": sha256});
        let mut gpu_pinned = pinned.clone();
        gpu_pinned["approved_permissions"]["gpu"] = json!(true);
        for body in [legacy, pinned, gpu_pinned] {
            let mut supplied = body.clone();
            supplied["id"] = json!("animation");
            let call = (enable.call)(&supplied).unwrap();
            assert_eq!(call.method, Method::POST);
            assert_eq!(call.path, "/plugins/animation/enable");
            match call.payload {
                Payload::Json(payload) => assert_eq!(payload, body),
                _ => panic!("plugin_enable must send a JSON body"),
            }
        }
    }
}
