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
        "operation": { "type": "string", "enum": ["create", "refine", "fill", "edit", "upscale", "extend"], "description": "create (default) makes a picture from the prompt; the others change a source picture: refine redraws it by strength, fill redraws what the mask covers, upscale enlarges it, extend adds new edges around it" },
        "source_work": { "type": "string", "description": "the work to start from (works_list): every operation but create needs source_work or source_input" },
        "source_input": { "type": "string", "description": "an input picture to start from instead of a work (input_add)" },
        "source_of": { "type": "string", "description": "with source_input: the work that input was made from, kept as the parent of the result" },
        "strength": { "type": "number", "minimum": 0, "maximum": 1, "description": "how far from the source: 0 keeps it, 1 ignores it; 0.6 by default" },
        "mask_work": { "type": "string", "description": "for fill: a work of the source's size, white where the picture is redrawn" },
        "mask_input": { "type": "string", "description": "for fill: an input picture (input_add) of the source's size, white where the picture is redrawn" },
        "reference_works": { "type": "array", "items": { "type": "string" }, "description": "works the model looks at while it follows the words (a person, a thing, a style); only for a model whose caps.references is above 0" },
        "reference_inputs": { "type": "array", "items": { "type": "string" }, "description": "the same, as input pictures (input_add)" },
        "upscale_factor": { "type": "integer", "minimum": 2, "description": "for upscale: how many times larger" },
        "extend_left": { "type": "integer", "minimum": 0, "description": "for extend: pixels to add on the left; the other sides the same way" },
        "extend_right": { "type": "integer", "minimum": 0 },
        "extend_top": { "type": "integer", "minimum": 0 },
        "extend_bottom": { "type": "integer", "minimum": 0 },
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
    let mut source = Map::new();
    for (key, field) in [("source_work", "work"), ("source_input", "input"), ("source_of", "of")] {
        if let Some(value) = given(args, key) {
            source.insert(field.into(), json!(value));
        }
    }
    if !source.is_empty() {
        if let Some(strength) = args.get("strength").filter(|strength| strength.is_number()) {
            source.insert("strength".into(), strength.clone());
        }
        recipe.insert("source".into(), Value::Object(source));
    }
    let mut mask = Map::new();
    for (key, field) in [("mask_work", "work"), ("mask_input", "input")] {
        if let Some(value) = given(args, key) {
            mask.insert(field.into(), json!(value));
        }
    }
    if !mask.is_empty() {
        recipe.insert("mask".into(), Value::Object(mask));
    }
    let mut references = Vec::new();
    for (key, field) in [("reference_works", "work"), ("reference_inputs", "input")] {
        for id in args.get(key).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
            references.push(json!({ field: id }));
        }
    }
    if !references.is_empty() {
        recipe.insert("references".into(), Value::Array(references));
    }
    let mut sides = Map::new();
    for side in ["left", "right", "top", "bottom"] {
        if let Some(pixels) = args.get(format!("extend_{side}")).filter(|pixels| pixels.is_number()) {
            sides.insert(side.into(), pixels.clone());
        }
    }
    if !sides.is_empty() {
        recipe.insert("extend".into(), Value::Object(sides));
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
        Tool {
            name: "input_add",
            description: "Hand the studio a picture for an operation without making it a work: a mask (white where a fill redraws) or a picture to start from. path names a PNG, JPEG or WebP file on this computer; answers its id (for mask_input or source_input of image_create) and size. The same file handed twice is one input.",
            schema: || id_only("path", "the picture file on this computer"),
            call: |args| post("/inputs".into(), json!({ "path": text(args, "path")? })),
        },
        Tool {
            name: "input_image",
            description: "An input picture (its id from input_add) as an image to look at.",
            schema: || id_only("id", "input id"),
            call: |args| get(format!("/inputs/{}", segment(&text(args, "id")?))),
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
            name: "work_mark",
            description: "Mark a work as the person would: favorite true likes it, disliked true dislikes it, false takes a mark away. A like takes a dislike away and the other way round. Answers the work with its marks.",
            schema: || object(json!({ "id": { "type": "string", "description": "work id" }, "favorite": { "type": "boolean" }, "disliked": { "type": "boolean" } }), &["id"]),
            call: |args| {
                let mut marks = Map::new();
                for key in ["favorite", "disliked"] {
                    if let Some(on) = args.get(key).filter(|on| on.is_boolean()) {
                        marks.insert(key.into(), on.clone());
                    }
                }
                send(Method::PATCH, format!("/works/{}", segment(&text(args, "id")?)), Value::Object(marks))
            },
        },
        Tool {
            name: "work_delete",
            description: "Move a work to the system trash: its image and its record leave the library, the person can restore the files from the trash.",
            schema: || id_only("id", "work id"),
            call: |args| send(Method::DELETE, format!("/works/{}", segment(&text(args, "id")?)), json!({})),
        },
        // ---------------------------------------------------------------- the model catalogue of the sites
        Tool {
            name: "catalog_sources",
            description: "The model sites the catalogue searches (civitai, hf): whether a key is set for each (never the key), what needs a key there, whether the 18+ switch changes the answers, whether one search may name several families, the sort orders and whether a period is understood.",
            schema: nothing,
            call: |_| get("/catalog/sources".into()),
        },
        Tool {
            name: "catalog_search",
            description: "Search a model site: cards with a cover picture, name, author, kind (sub_kind is the site's word: LoCon, DoRA, adapter, quantized), base as the site names it and family as the studio names it (none: the studio has no recipe for that base), adult_level 0-4, downloads, likes, access (open, early_access until, paid, gated) and the page on the site. next is the cursor of the next page. A sort or filter the site does not have is refused with a code, never replaced. Hugging Face takes one family per search and answers LoRAs of a family most downloaded first.",
            schema: || {
                object(
                    json!({
                        "source": { "type": "string", "enum": ["civitai", "hf"] },
                        "text": { "type": "string", "description": "words to look for" },
                        "kind": { "type": "string", "enum": ["checkpoint", "lora", "vae", "upscaler", "embedding", "other"] },
                        "families": { "type": "array", "items": { "type": "string" }, "description": "family ids of the studio (image_models); empty means every base" },
                        "sort": { "type": "string", "enum": ["downloads", "newest", "rating", "relevance"], "description": "downloads by default" },
                        "period": { "type": "string", "enum": ["all_time", "year", "month", "week", "day"] },
                        "adult": { "type": "boolean", "description": "the 18+ switch: on Civitai it lets adult models in; off by default" },
                        "cursor": { "type": "string", "description": "next of the previous page" },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 100 },
                    }),
                    &["source"],
                )
            },
            call: |args| {
                let families = args.get("families").and_then(Value::as_array).map(|ids| ids.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(","));
                let fields = ["text", "kind", "sort", "period", "adult", "cursor", "limit"].map(|name| (name, given(args, name)));
                let mut pairs = vec![("source", Some(text(args, "source")?)), ("family", families.filter(|ids| !ids.is_empty()))];
                pairs.extend(fields);
                get(format!("/catalog/search{}", query(&pairs)))
            },
        },
        Tool {
            name: "catalog_entry",
            description: "A model's page on a site: the card, its description as plain text, the licence as the site states it (commercial use, derivatives, credit; none where it says nothing), and its versions newest first, each with base and family, date, access, trigger words, files (size and SHA-256 from the site without downloading, format, quantization, the download address, whether the site wants a key for it) and examples (picture or video, prompt, negative, steps, cfg, sampler, seed, size, the LoRAs it names).",
            schema: || {
                object(
                    json!({
                        "source": { "type": "string", "enum": ["civitai", "hf"] },
                        "id": { "type": "string", "description": "the card's id: a Civitai model number or a Hugging Face owner/name" },
                        "adult": { "type": "boolean", "description": "the 18+ switch, as for catalog_search" },
                    }),
                    &["source", "id"],
                )
            },
            call: |args| get(format!("/catalog/entry{}", query(&[("source", Some(text(args, "source")?)), ("id", Some(text(args, "id")?)), ("adult", given(args, "adult"))]))),
        },
        Tool {
            name: "catalog_keys",
            description: "Whether a key is set for each model site and where it comes from (the studio's store or an environment variable). Keys are never shown.",
            schema: nothing,
            call: |_| get("/catalog/keys".into()),
        },
        Tool {
            name: "catalog_key_set",
            description: "Set a model site's key (a Civitai API key or a Hugging Face token): the site checks it first and it is stored only if it works. It is sent only to its own site and never shown back.",
            schema: || {
                object(
                    json!({ "provider": { "type": "string", "enum": ["civitai", "hf"] }, "api_key": { "type": "string" } }),
                    &["provider", "api_key"],
                )
            },
            call: |args| send(Method::PUT, format!("/catalog/keys/{}", segment(&text(args, "provider")?)), json!({ "key": text(args, "api_key")? })),
        },
        Tool {
            name: "catalog_key_delete",
            description: "Remove a model site's stored key.",
            schema: || object(json!({ "provider": { "type": "string", "enum": ["civitai", "hf"] } }), &["provider"]),
            call: |args| send(Method::DELETE, format!("/catalog/keys/{}", segment(&text(args, "provider")?)), json!({})),
        },
    ]
}
