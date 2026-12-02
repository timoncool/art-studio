use serde_json::{json, Value};

use super::{object, post, Tool};

fn kind() -> Value {
    json!({ "type": "string", "enum": ["pose", "face", "depth", "soft_edges", "canny", "lines", "color"] })
}

fn map_schema() -> Value {
    let mut schema = object(json!({
        "kind": kind(),
        "source": {
            "type": "object",
            "properties": {
                "work": { "type": "string", "description": "Library work ID" },
                "input": { "type": "string", "description": "Uploaded input ID" }
            },
            "additionalProperties": false,
            "oneOf": [{ "required": ["work"] }, { "required": ["input"] }]
        }
    }), &["kind", "source"]);
    schema["additionalProperties"] = json!(false);
    schema
}

fn edit_schema() -> Value {
    let mut schema = object(json!({
        "kind": kind(),
        "map_input": { "type": "string", "description": "Input ID of the map shown by control_map_create" },
        "recipe": {
            "type": "object",
            "description": "An existing one-picture library recipe with operation edit and a source. Use nested source and references as in a work's recipe, not the flattened image_create arguments.",
            "required": ["model", "operation", "source"],
            "additionalProperties": false,
            "properties": {
                "model": { "type": "string" },
                "operation": { "const": "edit" },
                "count": { "const": 1 },
                "source": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "work": { "type": ["string", "null"] }, "input": { "type": ["string", "null"] },
                        "of": { "type": ["string", "null"] }, "strength": { "type": ["number", "null"] }
                    },
                    "oneOf": [
                        { "required": ["work"], "properties": { "work": { "type": "string" }, "input": { "type": "null" } } },
                        { "required": ["input"], "properties": { "input": { "type": "string" }, "work": { "type": "null" } } }
                    ]
                },
                "references": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "additionalProperties": false,
                        "properties": { "work": { "type": ["string", "null"] }, "input": { "type": ["string", "null"] } },
                        "oneOf": [
                            { "required": ["work"], "properties": { "work": { "type": "string" }, "input": { "type": "null" } } },
                            { "required": ["input"], "properties": { "input": { "type": "string" }, "work": { "type": "null" } } }
                        ]
                    }
                },
                "prompt": { "type": "string" },
                "negative": { "type": ["string", "null"] },
                "template": { "type": ["string", "null"] },
                "styles": { "type": "array", "items": { "type": "string" } },
                "variants": { "enum": ["random", "all"] },
                "width": { "type": ["integer", "null"] },
                "height": { "type": ["integer", "null"] },
                "steps": { "type": ["integer", "null"] },
                "seed": { "type": ["integer", "null"] },
                "guidance": { "type": ["number", "null"] },
                "sampler": { "type": ["string", "null"] },
                "scheduler": { "type": ["string", "null"] },
                "mask": { "type": "null" },
                "upscale": { "type": "null" },
                "extend": { "type": "null" },
                "loras": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": ["asset"],
                        "properties": { "asset": { "type": "string" }, "weight": { "type": ["number", "null"] } }
                    }
                },
                "raw": { "type": "object", "description": "Settings named by the chosen model's manifest" }
            }
        },
        "mode": { "type": "string", "enum": ["reference", "native"], "default": "reference", "description": "Only reference is supported; native is refused." },
        "strength": { "type": ["number", "null"], "description": "Omit; every explicit value is refused." },
        "start": { "type": ["number", "null"], "description": "Omit; every explicit value is refused." },
        "end": { "type": ["number", "null"], "description": "Omit; every explicit value is refused." },
        "project": { "type": ["string", "null"], "description": "Optional destination project ID" }
    }), &["kind", "map_input", "recipe"]);
    schema["additionalProperties"] = json!(false);
    schema
}

pub(super) fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "control_map_create",
            description: "Make a PNG control map from a library work or uploaded input. Inspect its input ID with input_image. Missing preprocessors are refused, not substituted.",
            schema: map_schema,
            call: |args| post("/control/maps".into(), args.clone()),
        },
        Tool {
            name: "control_plan",
            description: "Validate a one-picture edit using a map as the last image reference. Does not queue work. No native control, strength or timing settings.",
            schema: edit_schema,
            call: |args| post("/control/plan".into(), args.clone()),
        },
        Tool {
            name: "control_edit_create",
            description: "Queue the selected editing model with a map as its last image reference. Returns a normal task; no ControlNet is used.",
            schema: edit_schema,
            call: |args| post("/control/submit".into(), args.clone()),
        },
    ]
}
