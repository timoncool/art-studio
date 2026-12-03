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
            description: "Enable an installed plugin only with explicit user instruction approving exactly its declared permissions. Ask the user for approval before calling this tool. Read the installed version, permissions and sha256 with plugin_get, then pass that sha256 as expected_sha256 to bind approval to the package version the user reviewed.",
            schema: || strict(object(json!({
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
        assert!(enable.description.contains("explicit user instruction"));
        assert!(enable.description.contains("plugin_get"));

        let permissions = json!({"network": ["loopback"], "folders": [], "processes": false});
        let sha256 = "a".repeat(64);
        let legacy = json!({"approved_permissions": permissions});
        let pinned = json!({"approved_permissions": permissions, "expected_sha256": sha256});
        for body in [legacy, pinned] {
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
