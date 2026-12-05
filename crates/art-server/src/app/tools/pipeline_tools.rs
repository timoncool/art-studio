use axum::http::Method;
use serde_json::{json, Value};

use super::{body_without, get, id_only, nothing, object, post, segment, send, text, Tool};
use crate::pipelines::{MAX_ITEM_ID, MAX_LABEL_BYTES, MAX_PINS, MAX_STEPS, PIN_FIELDS};

fn definition(updating: bool) -> Value {
    let item_id = json!({ "type": "string", "minLength": 1, "maxLength": MAX_ITEM_ID, "pattern": "^[A-Za-z0-9_-]+$" });
    let label = json!({
        "type": "string", "minLength": 1, "maxLength": MAX_LABEL_BYTES,
        "description": "nonblank text of at most 200 UTF-8 bytes",
    });
    let step = object(
        json!({
            "id": item_id,
            "label": label,
            "kind": { "type": "string", "enum": ["recipe"] },
            "recipe": { "type": "object", "description": "Image recipe, count 1. Do not combine a direct source (source.input or source.work) with an incoming source edge. A source: {previous:true} marker refers to the preceding step unless the same marker and incoming edge already exist in the saved explicit graph." },
        }),
        &["id", "label", "kind", "recipe"],
    );
    let pin = object(
        json!({
            "id": item_id,
            "label": label,
            "step": item_id,
            "field": { "type": "string", "enum": PIN_FIELDS },
        }),
        &["id", "label", "step", "field"],
    );
    let port_ref = object(
        json!({
            "step": item_id,
            "port": { "type": "string", "description": "Named port from the step's signature" },
        }),
        &["step", "port"],
    );
    let edge = object(json!({ "from": port_ref, "to": port_ref }), &["from", "to"]);
    let edge_description = if updating {
        "Connections from output to input. Omit to retain saved explicit edges by step ID, or echo them to retain the same bindings. For a legacy definition (edges_derived in the response), omission derives connections from the submitted previous markers. An unchanged legacy echo may include its derived edges without converting to an explicit graph if conversion would exceed the size limit. Pass [] to clear edges; recipe sources must still be valid."
    } else {
        "Connections from output to input. If omitted, only legacy previous markers create connections."
    };
    let mut fields = json!({
        "name": label,
        "steps": { "type": "array", "maxItems": MAX_STEPS, "items": step },
        "pins": { "type": "array", "maxItems": MAX_PINS, "items": pin },
        "edges": { "type": "array", "items": edge, "description": edge_description },
        "layout": {
            "type": "array",
            "description": "Form items in display order. Each pin must exist in pins and appear at most once.",
            "items": {
                "oneOf": [
                    {
                        "type": "object", "additionalProperties": false,
                        "properties": { "kind": { "const": "pin" }, "pin": item_id },
                        "required": ["kind", "pin"],
                    },
                    {
                        "type": "object", "additionalProperties": false,
                        "properties": { "kind": { "const": "heading" }, "label": label },
                        "required": ["kind", "label"],
                    },
                    {
                        "type": "object", "additionalProperties": false,
                        "properties": { "kind": { "const": "divider" } },
                        "required": ["kind"],
                    },
                ],
            },
        },
    });
    if updating {
        fields["layout"]["description"] = json!(
            "Form items in display order. Each pin must exist in pins and appear at most once. Omit to keep the saved layout; send [] to remove all items."
        );
        fields["id"] =
            json!({ "type": "string", "description": "pipeline id from pipelines_list" });
        fields["revision"] =
            json!({ "type": "integer", "minimum": 1, "description": "current pipeline revision" });
        object(fields, &["id", "revision", "name", "steps"])
    } else {
        object(fields, &["name", "steps"])
    }
}

pub(super) fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "pipelines_list",
            description: "List saved pipeline definitions ordered by name and id.",
            schema: nothing,
            call: |_| get("/pipelines".into()),
        },
        Tool {
            name: "pipeline_create",
            description: "Save a pipeline definition with its first revision.",
            schema: || definition(false),
            call: |args| post("/pipelines".into(), args.clone()),
        },
        Tool {
            name: "pipeline_get",
            description: "Read a saved pipeline definition, including its revision.",
            schema: || id_only("id", "pipeline id from pipelines_list"),
            call: |args| get(format!("/pipelines/{}", segment(&text(args, "id")?))),
        },
        Tool {
            name: "pipeline_update",
            description: "Replace a saved pipeline definition if its revision is still current.",
            schema: || definition(true),
            call: |args| {
                send(
                    Method::PUT,
                    format!("/pipelines/{}", segment(&text(args, "id")?)),
                    body_without(args, &["id"]),
                )
            },
        },
    ]
}
