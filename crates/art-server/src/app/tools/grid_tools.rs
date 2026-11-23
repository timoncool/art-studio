//! The comparison grids as tools: one recipe made again along up to three axes, each cell a task of the queue.

use serde_json::{json, Value};

use super::{get, id_only, object, post, segment, send, text, Method, Tool};

fn order_schema() -> Value {
    object(
        json!({
            "base": {
                "type": "object",
                "description": "the recipe every cell starts from, as POST /tasks takes it (model, prompt, steps, seed, loras, raw...); count must be 1 or absent. Without a seed one is chosen and shared by every cell",
            },
            "axes": {
                "type": "array",
                "minItems": 1,
                "maxItems": 3,
                "description": "one to three axes; at most 12 values on an axis and 256 cells in all; two axes cannot change the same field",
                "items": {
                    "type": "object",
                    "properties": {
                        "kind": { "type": "string", "enum": ["value", "model", "lora_weight", "replace", "matrix", "drop"], "description": "value: a field of the recipe; model: models by id on the same prompt and seed (each on its own defaults for steps, guidance, sampler, scheduler, size and raw unless another axis sets them); lora_weight: the weight of one LoRA of the base; replace: words of the prompt replaced; matrix: every combination of fragments added to the prompt (at most 5); drop: the prompt as it is, then with each fragment taken out (at most 11)" },
                        "field": { "type": "string", "description": "value: steps, guidance, seed, sampler, scheduler, width, height, size (values like \"1024x768\") or raw.<key>" },
                        "values": { "type": "array", "description": "value: the values; model: model ids; lora_weight: weights from -4 to 4; replace: the words put in place of find" },
                        "range": { "type": "object", "properties": { "from": { "type": "number" }, "to": { "type": "number" }, "step": { "type": "number" } }, "description": "value and lora_weight: instead of values, from..to by step" },
                        "asset": { "type": "string", "description": "lora_weight: the LoRA's asset id, one of the base's loras" },
                        "find": { "type": "string", "description": "replace: the words as they are in the prompt" },
                        "fragments": { "type": "array", "items": { "type": "string" }, "description": "matrix: fragments to add; drop: fragments of the prompt to take out" },
                    },
                    "required": ["kind"],
                },
            },
            "project": { "type": "string", "description": "project id the works go to" },
        }),
        &["base", "axes"],
    )
}

fn order(args: &Value) -> Result<Value, String> {
    let mut body = json!({ "base": args.get("base").cloned().ok_or("'base' is required")?, "axes": args.get("axes").cloned().ok_or("'axes' is required")? });
    if let Some(project) = args.get("project").and_then(Value::as_str) {
        body["project"] = json!(project);
    }
    Ok(body)
}

pub(super) fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "grid_plan",
            description: "Plan a comparison grid without queueing anything: the number of cells, the header of each axis (labels), the seed they share, the seconds they add up to (seconds_unknown counts cells without a time), the most memory one cell takes, how many models load, and the cells that would not fit (blocked). A cell the studio cannot make refuses the whole grid with its number (cell_refused).",
            schema: order_schema,
            call: |args| post("/grids/plan".into(), order(args)?),
        },
        Tool {
            name: "grid_create",
            description: "Make a comparison grid: every cell becomes a task of the queue making one picture, queued with the model axis outermost so each model loads once. Every cell is checked first: one that cannot be made refuses the whole grid and nothing is queued. Answers the grid as grid_get does.",
            schema: order_schema,
            call: |args| post("/grids".into(), order(args)?),
        },
        Tool {
            name: "grids_list",
            description: "The comparison grids, newest first: id, when made, the number of cells, the axes and their labels, the model and prompt of the base.",
            schema: super::nothing,
            call: |_| get("/grids".into()),
        },
        Tool {
            name: "grid_get",
            description: "A comparison grid with each cell: its place on the axes (at), its task, status (queued, running, done, failed, interrupted, cancelled, removed, or gone when the queue no longer knows the task), work (the picture's work id once made), pct, error. live is true while a cell waits or runs.",
            schema: || id_only("id", "grid id"),
            call: |args| get(format!("/grids/{}", segment(&text(args, "id")?))),
        },
        Tool {
            name: "grid_stop",
            description: "Stop a grid: the waiting cells are cancelled first from the end of the queue, the running one last. when after_current lets the picture being made end; when now tells it to stop at its next step. What was made is kept.",
            schema: || object(json!({ "id": { "type": "string", "description": "grid id" }, "when": { "type": "string", "enum": ["after_current", "now"] } }), &["id", "when"]),
            call: |args| post(format!("/grids/{}/stop", segment(&text(args, "id")?)), json!({ "when": text(args, "when")? })),
        },
        Tool {
            name: "grid_continue",
            description: "Put back into the queue the cells a restart of the studio interrupted (status interrupted). Cells a stop cancelled stay cancelled.",
            schema: || id_only("id", "grid id"),
            call: |args| post(format!("/grids/{}/continue", segment(&text(args, "id")?)), json!({})),
        },
        Tool {
            name: "grid_retry",
            description: "Make again the cells that failed.",
            schema: || id_only("id", "grid id"),
            call: |args| post(format!("/grids/{}/retry", segment(&text(args, "id")?)), json!({})),
        },
        Tool {
            name: "grid_image",
            description: "The picture of a grid's page to look at: the works of the cells side by side, the values of the first axis over the columns, of the second beside the rows; a cell not made yet is an empty square. page is the value of the third axis, from 0.",
            schema: || object(json!({ "id": { "type": "string", "description": "grid id" }, "page": { "type": "integer", "minimum": 0 } }), &["id"]),
            call: |args| get(format!("/grids/{}/picture?page={}", segment(&text(args, "id")?), args.get("page").and_then(Value::as_u64).unwrap_or(0))),
        },
        Tool {
            name: "grid_picture_save",
            description: "Keep the picture of a grid's page as a work of the library, in the grid's project. Answers the work.",
            schema: || object(json!({ "id": { "type": "string", "description": "grid id" }, "page": { "type": "integer", "minimum": 0 } }), &["id"]),
            call: |args| post(format!("/grids/{}/picture", segment(&text(args, "id")?)), json!({ "page": args.get("page").and_then(Value::as_u64).unwrap_or(0) })),
        },
        Tool {
            name: "grid_delete",
            description: "Remove a grid's record; the works of its cells stay in the library. Refused while a cell waits or runs: stop the grid first.",
            schema: || id_only("id", "grid id"),
            call: |args| send(Method::DELETE, format!("/grids/{}", segment(&text(args, "id")?)), json!({})),
        },
    ]
}
