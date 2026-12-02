use serde::Deserialize;
use serde_json::value::RawValue;
use serde_json::{json, Value};

use super::{body_without, get, id_only, nothing, object, post, segment, text, Tool};
use crate::pose::{PoseError, PoseScene, MAX_DIMENSION, MAX_PEOPLE};

#[derive(Default)]
pub(crate) enum PoseValidation {
    #[default]
    None,
    Scene(PoseError),
    Batch(Vec<Option<PoseError>>),
}

pub(crate) fn validate_mcp_scene(tool: &str, arguments: Option<&RawValue>) -> Option<PoseError> {
    if !matches!(tool, "pose_render" | "pose_export") {
        return None;
    }

    #[derive(Deserialize)]
    struct Arguments {
        #[serde(rename = "scene")]
        _scene: PoseScene,
    }

    match arguments {
        Some(raw) if serde_json::from_str::<Arguments>(raw.get()).is_ok() => None,
        _ => Some(PoseError::Invalid),
    }
}

fn dimension() -> Value {
    json!({ "type": "integer", "minimum": 1, "maximum": MAX_DIMENSION })
}

fn format() -> Value {
    json!({ "type": "string", "enum": ["openpose", "vrm"] })
}

fn scene() -> Value {
    let coordinate = json!({ "type": "number", "minimum": -8, "maximum": 8 });
    let point = object(
        json!({
            "x": coordinate,
            "y": coordinate,
            "z": coordinate,
            "confidence": { "type": "number", "minimum": 0, "maximum": 1 },
        }),
        &["x", "y", "z", "confidence"],
    );
    let hand = json!({
        "type": ["array", "null"],
        "description": "OpenPose hand order, starting at the wrist. Use null for each absent keypoint.",
        "minItems": 21,
        "maxItems": 21,
        "items": { "anyOf": [point, { "type": "null" }] },
    });
    let skeleton = object(
        json!({
            "joints": {
                "type": "object",
                "description": "COCO-18 body joints plus pelvis, keyed by snake_case name. Omit missing joints.",
                "minProperties": 1,
                "additionalProperties": point,
            },
            "left_hand": hand,
            "right_hand": hand,
        }),
        &["joints"],
    );
    object(
        json!({
            "width": dimension(),
            "height": dimension(),
            "people": { "type": "array", "minItems": 1, "maxItems": MAX_PEOPLE, "items": skeleton },
        }),
        &["width", "height", "people"],
    )
}

pub(super) fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "pose_presets_list",
            description: "List the built-in body pose presets with stable IDs and localized labels.",
            schema: nothing,
            call: |_| get("/pose/presets".into()),
        },
        Tool {
            name: "pose_preset_get",
            description: "Get an editable 512 by 512 pose scene from a built-in preset.",
            schema: || id_only("id", "Preset ID from pose_presets_list."),
            call: |args| get(format!("/pose/presets/{}", segment(&text(args, "id")?))),
        },
        Tool {
            name: "pose_import",
            description: "Import an OpenPose 1.3 COCO-18 document or a VRM 1.0 humanoid rig. Returns a pose scene with x and y as canvas fractions (y down), and z in metres (zero for OpenPose).",
            schema: || {
                object(
                    json!({
                        "format": format(),
                        "width": dimension(),
                        "height": dimension(),
                        "keypoint_scale": {
                            "type": "integer",
                            "enum": [0, 1, 2, 3, 4],
                            "description": "OpenPose only: the source --keypoint_scale. Omit for pixels (0). For 0–2, width and height must match the coordinate frame. 3 means [0,1]; 4 means [-1,1].",
                        },
                        "document": { "type": "object", "description": "The pose or humanoid rig JSON document, not a file path." },
                    }),
                    &["format", "width", "height", "document"],
                )
            },
            call: |args| post("/pose/import".into(), body_without(args, &[])),
        },
        Tool {
            name: "pose_export",
            description: "Return {document} as OpenPose 1.3 COCO-18 (2D; depth and independent pelvis are not stored) or VRM 1.0 (one complete body; rig only, no mesh). VRM does not store scores, ears or hand tips, and uses the body wrist for hand index 0.",
            schema: || object(json!({ "format": format(), "scene": scene() }), &["format", "scene"]),
            call: |args| post("/pose/export".into(), body_without(args, &[])),
        },
        Tool {
            name: "pose_render",
            description: "Render a pose scene as a color stick-figure guide on black and return the PNG image directly.",
            schema: || object(json!({ "scene": scene() }), &["scene"]),
            call: |args| post("/pose/render".into(), body_without(args, &[])),
        },
    ]
}
