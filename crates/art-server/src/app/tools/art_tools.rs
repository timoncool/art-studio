//! Pictures as tools: the models and their engines, a task and its plan, a job's preview, the works of the
//! library.

use axum::http::Method;
use serde_json::{json, Map, Value};

use super::{get, given, id_only, nothing, object, post, query, segment, send, text, Tool};

fn recipe_properties() -> Value {
    json!({
        "model": { "type": "string", "description": "a model id from image_models" },
        "prompt": { "type": "string", "description": "what the picture shows" },
        "negative": { "type": "string", "description": "what it must not show; only for a model whose caps say negative_prompt" },
        "operation": { "type": "string", "enum": ["create", "refine", "fill", "edit", "upscale"], "description": "create (default) makes a picture from the prompt; the others change the picture source_work names" },
        "source_work": { "type": "string", "description": "the work to start from (works_list): required by every operation but create" },
        "strength": { "type": "number", "minimum": 0, "maximum": 1, "description": "how far from the source: 0 keeps it, 1 ignores it; 0.6 by default" },
        "mask_work": { "type": "string", "description": "for fill: a work of the source's size, white where the picture is redrawn" },
        "upscale_factor": { "type": "integer", "minimum": 2, "description": "for upscale: how many times larger" },
        "width": { "type": "integer", "description": "the model's own default when absent; the source's size when there is a source" },
        "height": { "type": "integer" },
        "steps": { "type": "integer", "minimum": 1 },
        "seed": { "type": "integer", "minimum": 0, "description": "absent asks for a new one; the pictures of one task take the seeds that follow it" },
        "count": { "type": "integer", "minimum": 1, "maximum": 64, "description": "how many pictures, 1 by default" },
        "guidance": { "type": "number" },
        "sampler": { "type": "string" },
        "scheduler": { "type": "string" },
        "raw": { "type": "object", "description": "settings only this model has, by the keys of its params in image_models" },
    })
}

/// The recipe a tool's arguments describe, with only what was given.
fn recipe(args: &Value) -> Result<Value, String> {
    let mut recipe = Map::new();
    recipe.insert("model".into(), json!(text(args, "model")?));
    for key in ["prompt", "negative", "operation", "width", "height", "steps", "seed", "count", "guidance", "sampler", "scheduler"] {
        if let Some(value) = args.get(key).filter(|value| !value.is_null()) {
            recipe.insert(key.into(), value.clone());
        }
    }
    if let Some(raw) = args.get("raw").filter(|raw| raw.as_object().is_some_and(|raw| !raw.is_empty())) {
        recipe.insert("raw".into(), raw.clone());
    }
    if let Some(work) = given(args, "source_work") {
        let mut source = json!({ "work": work });
        if let Some(strength) = args.get("strength").filter(|strength| strength.is_number()) {
            source["strength"] = strength.clone();
        }
        recipe.insert("source".into(), source);
    }
    if let Some(work) = given(args, "mask_work") {
        recipe.insert("mask".into(), json!({ "work": work }));
    }
    if let Some(factor) = args.get("upscale_factor").filter(|factor| factor.is_number()) {
        recipe.insert("upscale".into(), json!({ "factor": factor }));
    }
    Ok(Value::Object(recipe))
}

pub(super) fn tools() -> Vec<Tool> {
    vec![
        // ---------------------------------------------------------------- engines and models
        Tool {
            name: "engines_status",
            description: "Every image engine of the studio as it describes itself on this computer (version, backends with the reason one is unavailable, model families with what each can do), and the model loaded now: its engine, memory on the card and how long it has been idle.",
            schema: nothing,
            call: |_| get("/engines".into()),
        },
        Tool {
            name: "engine_unload",
            description: "Free the graphics card of the loaded model. Refused while a picture is being made; answers unloaded: false when nothing was loaded.",
            schema: nothing,
            call: |_| post("/engines/unload".into(), json!({})),
        },
        Tool {
            name: "image_models",
            description: "The models pictures are made with: id (what image_create takes), name, engine, family, whether it can run here (unavailable says why not), what it can do (caps), its default size and steps, the sizes it accepts and its own settings (params).",
            schema: nothing,
            call: |_| get("/models".into()),
        },
        // ---------------------------------------------------------------- creating
        Tool {
            name: "image_plan",
            description: "Check a picture before making it: answers the recipe with every default filled and the plan - whether it fits the memory (fits, with_offload, does_not_fit), the memory it takes and the seconds it should take. A recipe the model cannot honour is refused with the reason; a refused size comes with the size the model takes instead.",
            schema: || object(recipe_properties(), &["model"]),
            call: |args| post("/tasks/plan".into(), recipe(args)?),
        },
        Tool {
            name: "image_create",
            description: "Make pictures: queues one job per picture and answers the task id and the jobs (job_id, seed) at once. Wait with studio_wait job_id; a finished job's result names its work (work_get, work_image). A picture made from another one (source_work) goes ahead of the pictures that wait in turn.",
            schema: || object(recipe_properties(), &["model"]),
            call: |args| post("/tasks".into(), recipe(args)?),
        },
        Tool {
            name: "job_preview",
            description: "The latest preview frame of a picture that is being made, as an image. There is none before the first step and after the job ended: then look at its work.",
            schema: || id_only("job_id", "job id image_create returned"),
            call: |args| get(format!("/jobs/{}/preview", segment(&text(args, "job_id")?))),
        },
        // ---------------------------------------------------------------- the library
        Tool {
            name: "works_list",
            description: "The works of the library, newest first: id, time, size, prompt, operation, model, seed, the work it was made from, its task. limit is 60 by default (200 at most); next of an answer is the before of the next page; task narrows them to one task.",
            schema: || object(json!({ "limit": { "type": "integer", "minimum": 1, "maximum": 200 }, "before": { "type": "integer" }, "task": { "type": "string" } }), &[]),
            call: |args| get(format!("/works{}", query(&[("limit", given(args, "limit")), ("before", given(args, "before")), ("task", given(args, "task"))]))),
        },
        Tool {
            name: "work_get",
            description: "One work in full: its recipe (enough to repeat it with image_create), where and on what it was made, the seed and settings the engine used, timings, and the work it was made from.",
            schema: || id_only("id", "work id (works_list, a job's result)"),
            call: |args| get(format!("/works/{}", segment(&text(args, "id")?))),
        },
        Tool {
            name: "work_image",
            description: "A work as an image to look at: size thumb (default, width up to 1536, 384 by default) is quick to read; full is the picture itself.",
            schema: || {
                object(
                    json!({
                        "id": { "type": "string", "description": "work id" },
                        "size": { "type": "string", "enum": ["thumb", "full"] },
                        "width": { "type": "integer", "minimum": 1, "maximum": 1536 },
                    }),
                    &["id"],
                )
            },
            call: |args| {
                let id = segment(&text(args, "id")?);
                match given(args, "size").as_deref() {
                    Some("full") => get(format!("/works/{id}/file")),
                    _ => get(format!("/works/{id}/thumb{}", query(&[("width", given(args, "width"))]))),
                }
            },
        },
        Tool {
            name: "work_delete",
            description: "Move a work to the system trash: its image and its record leave the library, the person can restore the files from the trash.",
            schema: || id_only("id", "work id"),
            call: |args| send(Method::DELETE, format!("/works/{}", segment(&text(args, "id")?)), json!({})),
        },
    ]
}
