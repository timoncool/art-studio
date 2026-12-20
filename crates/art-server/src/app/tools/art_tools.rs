//! Pictures as tools: the models and their engines, a task and its plan, a job's preview, the works of the
//! library.

use axum::http::Method;
use serde_json::{json, Map, Value};

use super::{body_without, get, given, id_only, ids, nothing, object, pid, post, query, segment, send, text, Tool};

fn recipe_properties() -> Value {
    let mut properties = json!({
        "model": { "type": "string", "description": "a model id from image_models" },
        "prompt": { "type": "string", "description": "what the picture shows; it may use the syntax of prompt_compose ({a|b}, __wildcard__, ${v}, # comments): each picture of a task gets its own text, written before anything is queued" },
        "template": { "type": "string", "description": "the positive prompt as typed, from work_get. When either template is given, prompt and negative are final: neither is expanded or styled again. Pass the templates back with the rest of a work's recipe to repeat the picture" },
        "negative_template": { "type": "string", "description": "the Avoid text as typed, from work_get. An empty string means Avoid was left blank. This can be given without template; prompt and negative are still final" },
        "styles": { "type": "array", "items": { "type": "string" }, "description": "ids of styles (styles_list) put around the prompt and its negative part when the pictures are queued, the first innermost; their settings fill what is not given" },
        "variants": { "type": "string", "enum": ["random", "all"], "description": "random (default) writes each pass's text from its first seed; all takes the first count ways the prompt can be written, in order (prompt_variants counts them)" },
        "negative": { "type": "string", "description": "what it must not show; only for a model whose caps say negative_prompt" },
        "operation": { "type": "string", "enum": ["create", "refine", "fill", "edit", "upscale", "extend"], "default": "create", "description": "create makes a picture from the prompt; the others change a source picture: refine redraws it by strength, fill redraws what the mask covers, edit changes it by prompt, upscale enlarges it, extend adds new edges around it" },
        "source_work": { "type": "string", "description": "the work to start from (works_list): every operation but create needs source_work or source_input" },
        "source_input": { "type": "string", "description": "an input picture to start from instead of a work (input_add)" },
        "source_of": { "type": "string", "description": "with source_input: the work that input was made from, kept as the parent of the result" },
        "strength": { "type": "number", "minimum": 0, "maximum": 1, "description": "how far from the source: 0 keeps it, 1 ignores it; 0.6 by default. A refine above the model's caps.max_refine_strength (image_models) is refused with bad_request on source.strength, never run weaker" },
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
        "count": { "type": "integer", "minimum": 1, "maximum": 64, "description": "how many serial passes, 1 by default; alias of batch_count" },
    });
    properties["auto_batch"] = json!({"type":"boolean","default":false,"description":"With batch_size 1, use only measured faster passes fitting this GPU and dividing the requested count. Never mixes tasks."});
    properties["batch_count"] = json!({"type":"integer","minimum":1,"maximum":64,"description":"Serial groups, alias for count; never supply both. batch_count × batch_size must not exceed 64."});
    properties["batch_size"] = json!({"type":"integer","minimum":1,"maximum":64,"description":"Images per joint engine pass; requires batch support. No serial fallback."});
    properties["seed_mode"] = json!({"type":"string","enum":["random","up","locked"],"description":"Distinct reproducible draws, consecutive seeds, or one seed repeated across the series."});
    properties["loopback_count"] = json!({ "type": "integer", "minimum": 1, "maximum": 64, "description": "number of serial stages, 1 by default. More than 1 needs count 1 and a refine or edit of a source picture; each stage uses the preceding finished work as its source" });
    properties["guidance"] = json!({ "type": "number" });
    properties["sampler"] = json!({ "type": "string" });
    properties["scheduler"] = json!({ "type": "string" });
    properties["raw"] = json!({ "type": "object", "description": "settings only this model has, by the keys of its params in image_models" });
    properties["loras"] = json!({
        "type": "array",
        "items": { "type": "object", "properties": { "asset": { "type": "string", "description": "a LoRA's id from assets_list" }, "weight": { "type": "number", "minimum": -4, "maximum": 4, "description": "0.75 when absent" } }, "required": ["asset"] },
        "description": "LoRAs added to the model, only for a model whose caps.lora is true: refused when one is not installed (lora_not_installed), is of another family (lora_wrong_family) or the model takes none (lora_unsupported)",
    });
    properties["embeddings"] = json!({
        "type": "array",
        "items": {
            "type": "object", "required": ["asset", "token"], "additionalProperties": false,
            "properties": {
                "asset": { "type": "string", "description": "an installed embedding's id from assets_list" },
                "token": { "type": "string", "minLength": 1, "description": "a distinct prompt token without whitespace or control characters" }
            }
        },
        "description": "Textual inversion inputs, only for generation with a model whose caps.embeddings is true"
    });
    properties
}

fn region_options() -> Value {
    json!({
        "type": "object", "required": ["model", "strength"], "additionalProperties": false,
        "properties": {
            "model": { "type": "string" }, "prompt": { "type": "string", "default": "" },
            "negative": { "type": "string" },
            "strength": { "type": "number", "exclusiveMinimum": 0, "maximum": 1 },
            "steps": { "type": "integer", "minimum": 1 }, "seed": { "type": "integer", "minimum": 0 },
            "guidance": { "type": "number" }, "sampler": { "type": "string" },
            "scheduler": { "type": "string" },
            "loras": { "type": "array", "items": {
                "type": "object", "required": ["asset"], "additionalProperties": false,
                "properties": {
                    "asset": { "type": "string" },
                    "weight": { "type": "number", "minimum": -4, "maximum": 4 }
                }
            }},
            "raw": { "type": "object" }
        }
    })
}

fn region_area() -> Value {
    json!({
        "type": "object", "additionalProperties": false,
        "properties": {
            "expansion": { "type": "integer", "minimum": 0, "default": 4 },
            "blend": { "type": "integer", "minimum": 0, "default": 25 },
            "softness": { "type": "integer", "minimum": 0, "default": 0 },
            "context": { "type": "string", "enum": ["auto", "selection_bounds", "whole"], "default": "auto" },
            "context_padding": {
                "type": "integer", "minimum": 0, "maximum": 2048, "default": 0,
                "description": "Extra source pixels on each side of selection_bounds, clipped at the canvas. Does not expand the mask. Ignored for auto and whole."
            },
            "each_area": { "type": "boolean", "default": false },
            "target_long_side": {
                "type": "integer", "minimum": 1, "maximum": 8192,
                "description": "Requested long side in pixels for each masked crop, on the model grid. Omit for native size. The model pixel budget may reduce the crop; the saved canvas keeps its original size."
            }
        }
    })
}

fn text_mask_schema() -> Value {
    let mut schema = object(json!({
        "width": { "type": "integer", "minimum": 1, "maximum": 8192 },
        "height": { "type": "integer", "minimum": 1, "maximum": 8192 },
        "text": { "type": "string", "description": "text as typed, up to 4096 UTF-8 bytes; line breaks are kept" },
        "x": { "type": "integer", "minimum": i32::MIN, "maximum": i32::MAX },
        "y": { "type": "integer", "minimum": i32::MIN, "maximum": i32::MAX },
        "box_width": { "type": "integer", "minimum": 1, "maximum": 8192 },
        "font": { "type": "object", "required": ["family"], "additionalProperties": false, "properties": {
            "family": { "type": "string", "description": "Onest or an installed family" },
            "file_path": { "type": "string", "description": "select the face only from this local font file, up to 32 MiB" }
        }},
        "size": { "type": "number", "minimum": 1, "maximum": 512, "description": "glyph size in pixels" },
        "weight": { "type": "integer", "minimum": 1, "maximum": 1000, "default": 400 },
        "italic": { "type": "boolean", "default": false },
        "align": { "type": "string", "enum": ["left", "center", "right"], "default": "left" },
        "letter_spacing": { "type": "number", "minimum": -512, "maximum": 512, "default": 0, "description": "additional spacing in pixels" },
        "line_spacing": { "type": "number", "minimum": 0.25, "maximum": 8, "default": 1.3, "description": "line height as a multiple of glyph size" },
        "outline_px": { "type": "integer", "minimum": 0, "maximum": 128, "default": 0 },
        "opacity": { "type": "number", "minimum": 0, "maximum": 1, "default": 1 },
        "wider_px": { "type": "integer", "minimum": 0, "maximum": 128, "default": 0 }
    }), &["width", "height", "text", "x", "y", "box_width", "font", "size"]);
    schema["additionalProperties"] = json!(false);
    schema
}

fn text_generation_schema(redraw: bool) -> Value {
    let mut options = region_options();
    if !redraw {
        options["properties"]["strength"] = json!({ "type": "number", "minimum": 0, "maximum": 1 });
    }
    let mut properties = json!({
        "source_work": { "type": "string", "description": "the source library work" },
        "pid": pid(),
        "text_layer_id": { "type": "string", "pattern": "^[A-Za-z0-9_-]{1,128}$", "description": "stable id of the editable text layer" },
        "text": text_mask_schema(),
        "options": options
    });
    if redraw {
        properties["area"] = region_area();
    }
    let mut schema = object(properties, &["source_work", "text_layer_id", "text", "options"]);
    schema["additionalProperties"] = json!(false);
    schema
}

fn colour_schema() -> Value {
    let mut sliders: Map<String, Value> = [
        "lightness", "contrast", "highlights", "shadows", "saturation", "vibrance",
        "hue", "temperature", "tint", "clarity", "texture", "dehaze",
    ]
    .into_iter()
    .map(|name| (name.into(), json!({ "type": "number", "minimum": -1, "maximum": 1, "default": 0 })))
    .collect();
    sliders.insert("sharpness".into(), json!({ "type": "number", "minimum": 0, "maximum": 1, "default": 0 }));
    let mut schema = object(json!({
        "source_input": { "type": "string", "description": "source image id from input_add" },
        "mask_input": { "type": ["string", "null"], "description": "optional input id of a matching-size 8-bit grayscale mask; white gives full coverage" },
        "sliders": { "type": "object", "properties": sliders, "additionalProperties": false },
        "lut": {
            "type": ["object", "null"],
            "properties": {
                "cube": { "type": "string", "description": "contents of a 3D .cube LUT, not a file path" },
                "intensity": { "type": "number", "minimum": 0, "maximum": 1 }
            },
            "required": ["cube", "intensity"],
            "additionalProperties": false
        }
    }), &["source_input", "sliders"]);
    schema["additionalProperties"] = json!(false);
    schema
}

fn point_selection_schema() -> Value {
    selection_schema(json!({
        "points": { "type": "array", "maxItems": crate::vision::MAX_POINTS, "items": {
            "type": "object", "additionalProperties": false, "required": ["x", "y", "label"],
            "properties": {
                "x": { "type": "integer", "minimum": 0 }, "y": { "type": "integer", "minimum": 0 },
                "label": { "type": "string", "enum": ["positive", "negative"] }
            }
        }},
        "box": { "type": "object", "additionalProperties": false, "required": ["x", "y", "width", "height"],
            "properties": {
                "x": { "type": "integer", "minimum": 0 }, "y": { "type": "integer", "minimum": 0 },
                "width": { "type": "integer", "minimum": 1 }, "height": { "type": "integer", "minimum": 1 }
            }
        }
    }), &[])
}

fn selection_schema(mut properties: Value, required: &[&str]) -> Value {
    properties["source_input"] = json!({
        "type": "string", "minLength": 1,
        "description": "an input_add id for an edited composite; overrides source_work"
    });
    let mut schema = vision_schema(properties, required);
    schema["anyOf"] = json!([{ "required": ["source_work"] }, { "required": ["source_input"] }]);
    schema
}

fn vision_schema(mut properties: Value, required: &[&str]) -> Value {
    properties["source_work"] = json!({ "type": "string", "description": "the source library work id" });
    let mut schema = object(properties, required);
    schema["additionalProperties"] = json!(false);
    schema
}

fn vision_text_field() -> Value {
    json!({
        "type": "string",
        "minLength": 1,
        "maxLength": crate::vision::MAX_TEXT_BYTES,
        "description": format!("Nonblank text, at most {} UTF-8 bytes.", crate::vision::MAX_TEXT_BYTES)
    })
}

/// The recipe a tool's arguments describe, with only what was given.
fn recipe(args: &Value) -> Result<Value, String> {
    let mut recipe = Map::new();
    recipe.insert("model".into(), json!(text(args, "model")?));
    for key in ["prompt", "negative", "operation", "width", "height", "steps", "seed", "count", "batch_count", "batch_size", "auto_batch", "seed_mode", "loopback_count", "guidance", "sampler", "scheduler", "variants", "template", "negative_template"] {
        if let Some(value) = args.get(key).filter(|value| !value.is_null()) {
            recipe.insert(key.into(), value.clone());
        }
    }
    if let Some(raw) = args.get("raw").filter(|raw| raw.as_object().is_some_and(|raw| !raw.is_empty())) {
        recipe.insert("raw".into(), raw.clone());
    }
    if let Some(loras) = args.get("loras").filter(|loras| loras.as_array().is_some_and(|loras| !loras.is_empty())) {
        recipe.insert("loras".into(), loras.clone());
    }
    if let Some(embeddings) = args.get("embeddings") {
        recipe.insert("embeddings".into(), embeddings.clone());
    }
    if let Some(styles) = args.get("styles").filter(|styles| styles.as_array().is_some_and(|styles| !styles.is_empty())) {
        recipe.insert("styles".into(), styles.clone());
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

/// The body of `/catalog/install`: `name` alone is one file (`file`); `names`, with `name` first when both are
/// given, are several files of one version (`files`), each once.
pub(super) fn catalog_install_body(args: &Value) -> Result<Value, String> {
    let mut body = json!({ "source": text(args, "source")?, "entry": text(args, "entry")?, "version": text(args, "version")? });
    let one = args.get("name").and_then(Value::as_str).map(str::trim).filter(|name| !name.is_empty());
    match args.get("names").filter(|names| !names.is_null()) {
        None => body["file"] = json!(one.ok_or("'name' or 'names' is required")?),
        Some(Value::Array(names)) => {
            let mut files: Vec<&str> = one.into_iter().collect();
            for name in names {
                let name = name.as_str().map(str::trim).filter(|name| !name.is_empty()).ok_or("'names' is a list of file names")?;
                if !files.contains(&name) {
                    files.push(name);
                }
            }
            if files.is_empty() {
                return Err("'name' or 'names' is required".into());
            }
            body["files"] = json!(files);
        }
        Some(_) => return Err("'names' is a list of file names".into()),
    }
    for flag in ["accept_unverified", "adult"] {
        if let Some(on) = args.get(flag).filter(|on| on.is_boolean()) {
            body[flag] = on.clone();
        }
    }
    Ok(body)
}

pub(super) fn works_list_tool() -> Tool {
    Tool {
        name: "works_list",
        description: "Search or filter library works. Use before for newest-first pages or cursor for seeded-random pages. With facets, each value is counted without its own filter, and total keeps all filters. Counts ignore pagination.",
        schema: || {
            let mut fields = json!({
            "limit": { "type": "integer", "minimum": 1, "maximum": 200, "description": "page size, 60 by default" },
            "before": { "type": "integer", "description": "next value from the previous newest-first page" },
            "sort": { "type": "string", "enum": ["random","detail","score","visual_score","detector_level","quality"], "description": "seeded random order, descending detail, technical score, local visual review score, image rating or detector quality score (unrated last); omit for newest first" },
            "random_seed": { "type": "integer", "minimum": 0, "maximum": 4294967295u64, "description": "32-bit unsigned seed for sort=random; separate from the work's generation seed" },
            "cursor": { "type": "string", "description": "next_cursor from the previous random page, used with the same seed and filters" },
            "task": { "type": "string", "description": "works of this task id" },
            "project": { "type": "string", "description": "works in this project id" },
            "purpose": { "type": "string", "enum": ["all"], "description": "also include pictures made for previews" },
            "q": { "type": "string", "description": "search text in the prompt or negative prompt; by default all words must match and the last can be a prefix" },
            "syntax": { "type": "string", "enum": ["expression"], "description": "interpret q as a text expression: whitespace or comma for AND, | for OR, parentheses for grouping, double quotes for an exact phrase" },
            "prompt_exact": { "type": "string", "minLength": 1, "description": "match the complete nonblank stored prompt, preserving case and whitespace, together with all other filters. The full encoded request target can be at most 65534 bytes." },
            "model": { "type": ["string", "array"], "items": { "type": "string" }, "minItems": 1, "description": "any of these model ids; an array or a comma-separated string" },
            "operation": { "type": ["string", "array"], "items": { "type": "string" }, "minItems": 1, "description": "any of these operations; an array or a comma-separated string" },
            "favorite": { "type": "boolean", "description": "true for favorites, false for works not marked favorite" },
            "kept": { "type": "boolean", "description": "explicit keep mark; false for unkept" },
            "metric_tag": { "type": "string", "description": "exact measured image tag (dark, bright, monochrome, colorful), local semantic review tag or detector tag" },
            "prompt_tag": { "type": "string", "description": "exact phrase tag extracted from the prompt" },
            "artifact": { "type": "string", "enum": ["overexposed","underexposed","oversaturated","blurry","noisy","artifacts","low_contrast","weird"], "description": "works flagged with this detected visual artifact" },
            "semantic": { "type": "boolean", "description": "rank by MobileCLIP2-S2 semantic similarity to q (plain words); prompt_exact remains a filter; incompatible with sort, cursor and random_seed" },
            "detector_level": { "type": "integer", "minimum": 0, "maximum": 3, "description": "exact image rating bucket: 0 safe, 1 sensitive, 2 mature, 3 explicit" },
            "detector_category": { "type": "string", "description": "exact detector category id" },
            "min_detector_level": { "type": "integer", "minimum": 0, "maximum": 3, "description": "image rating bucket at or above this level" },
            "disliked": { "type": "boolean", "description": "true for dislikes, false for works not marked disliked" },
            "since": { "type": "integer", "minimum": 0, "description": "created at or after these Unix seconds" },
            "until": { "type": "integer", "minimum": 0, "description": "created at or before these Unix seconds" },
            "seed": { "type": ["string", "integer"], "minimum": 0, "pattern": "^[0-9]+$", "description": "exact unsigned 64-bit seed; use decimal text for values greater than 9007199254740991 to preserve precision" },
            "size": { "type": "string", "description": "exact WIDTHxHEIGHT, ratio W:H (parts 1 to 16384), or landscape, portrait, square" },
            "steps": { "type": "string", "description": "positive decimal integer for exact steps or an inclusive MIN-MAX range" },
            "sampler": { "type": "string", "description": "exact sampler id (up to 128 UTF-8 bytes)" },
            "cfg": { "type": ["string", "number"], "minimum": 0, "description": "exact recipe.guidance at engine f32 precision; 0.3 and its stored representation 0.30000001192092896 match the same setting" },
            "min_width": { "type": "integer", "minimum": 0, "description": "minimum image width in pixels" },
            "min_height": { "type": "integer", "minimum": 0, "description": "minimum image height in pixels" },
            "parent": { "type": "string", "description": "only direct children of this work id" },
            "facets": { "type": "boolean", "description": "include the total and counts by model, operation, project, favorite, disliked, detector_levels, detector_categories, metric_tags and artifacts" },
            });
            for (key, title) in [("quality", "detector quality"), ("technical_score", "technical"), ("visual_score", "local visual review")] {
                for (prefix, direction) in [("min", "above"), ("max", "below")] {
                    fields[format!("{prefix}_{key}")] = json!({
                        "type": "integer", "minimum": 0, "maximum": 100,
                        "description": format!("{title} score at or {direction} this value")
                    });
                }
            }
            object(fields, &[])
        },
        call: |args| {
            let mut pairs = works_list_query_pairs(args)?;
            pairs.extend(color_query_pairs(args)?);
            if let Some(value) = args.get("kept") {
                pairs.push(("kept", Some(if value.as_bool().ok_or("kept: expected boolean")? { "1" } else { "0" }.to_owned())));
            }
            for name in ["sort", "cursor", "metric_tag", "prompt_tag"] {
                if args.get(name).is_some_and(|value| !value.is_string()) {
                    return Err(format!("{name}: expected text"));
                }
                pairs.push((name, given(args, name)));
            }
            if let Some(value) = args.get("semantic") {
                let on = value.as_bool().ok_or("semantic: expected boolean")?;
                if on { pairs.push(("semantic", Some("1".into()))); }
            }
            if args.get("random_seed").is_some_and(|value| value.as_u64().and_then(|seed| u32::try_from(seed).ok()).is_none()) {
                return Err("random_seed: expected an unsigned 32-bit integer".into());
            }
            pairs.push(("random_seed", given(args, "random_seed")));
            get(format!("/works{}", query(&pairs)))
        },
    }
}

pub(super) fn works_color_list_schema() -> Value {
    let mut schema = (works_list_tool().schema)();
    schema["properties"]["color"] = json!({
        "type": "string", "pattern": "^#[0-9a-fA-F]{6}(,#[0-9a-fA-F]{6}){0,15}$",
        "description": t!("works-color-selector-help")
    });
    schema["properties"]["color_distance"] = json!({
        "type": "integer", "minimum": 0, "maximum": 100,
        "description": t!("works-color-distance-help")
    });
    schema
}

pub(super) fn color_query_pairs(args: &Value) -> Result<[(&'static str, Option<String>); 2], String> {
    use super::super::create_api::color_parameter_error;

    if args.get("color").is_some_and(|value| !value.is_string()) {
        return Err(color_parameter_error("color", &t!("works-color-format")).to_string());
    }
    if args.get("color_distance").is_some() && args.get("color").is_none() {
        return Err(color_parameter_error("color_distance", &t!("works-color-required")).to_string());
    }
    if args.get("color_distance").is_some_and(|value| value.as_u64().is_none()) {
        return Err(color_parameter_error("color_distance", &t!("works-color-distance")).to_string());
    }
    Ok([("color", given(args, "color")), ("color_distance", given(args, "color_distance"))])
}

pub(super) fn works_list_query_pairs(args: &Value) -> Result<Vec<(&'static str, Option<String>)>, String> {
    if args.get("syntax").is_some_and(|value| !value.is_string()) {
        return Err("syntax: expected text".into());
    }
    if args.get("seed").is_some_and(|value| !value.is_string() && value.as_u64().is_none()) {
        return Err("seed: expected an unsigned integer or decimal text".into());
    }
    for name in ["size", "steps", "sampler", "prompt_exact", "artifact"] {
        if args.get(name).is_some_and(|value| !value.is_string()) {
            return Err(format!("{name}: expected text"));
        }
    }
    if args.get("cfg").is_some_and(|value| !value.is_string() && !value.is_number()) {
        return Err("cfg: expected a finite nonnegative decimal number or text".into());
    }
    let mut pairs: Vec<_> = ["limit", "before", "task", "project", "purpose", "q", "syntax", "prompt_exact", "artifact", "favorite", "disliked", "since", "until", "seed", "size", "steps", "sampler", "cfg", "min_width", "min_height", "parent", "detector_level", "detector_category", "min_detector_level", "max_quality", "min_quality", "max_technical_score", "min_technical_score", "max_visual_score", "min_visual_score"]
        .into_iter()
        .map(|name| (name, given(args, name)))
        .collect();
    for name in ["model", "operation"] {
        match args.get(name) {
            None => {}
            Some(Value::String(value)) => pairs.push((name, Some(value.clone()))),
            Some(Value::Array(values)) if !values.is_empty() => {
                for value in values {
                    let value = value.as_str().ok_or_else(|| format!("{name}: expected text values"))?;
                    pairs.push((name, Some(value.to_owned())));
                }
            }
            Some(_) => return Err(format!("{name}: expected text or a nonempty array of text")),
        }
    }
    match args.get("facets").map(Value::as_bool) {
        None | Some(Some(false)) => {}
        Some(Some(true)) => pairs.push(("facets", Some("1".into()))),
        Some(None) => return Err("facets: expected true or false".into()),
    }
    Ok(pairs)
}

pub(super) const IMAGE_MODELS: Tool = Tool {
    name: "image_models",
    description: "The models pictures are made with: id (what image_create takes), name, engine, family, whether it can run here (unavailable says why not), what it can do (caps), its default size and steps, the sizes it accepts and its own settings (params).",
    schema: nothing,
    call: |_| get("/models".into()),
};

pub(super) const REGION_EDIT: Tool = Tool {
    name: "region_edit",
    description: "Queue a crop, redraw and stitch of a white mask on a library work. Wait on job_id with studio_wait; the result names the new work. Remove reconstructs the masked background; Extend takes an already padded work.",
    schema: || {
        let mut schema = object(json!({
            "source_work": { "type": "string", "description": "the original library work; the new result keeps it as its parent" },
            "source_input": { "type": "string", "description": "optional input_add id providing composite pixels, with the same dimensions as the original and mask" },
            "mask_input": { "type": "string", "description": "input_add id of the white-coverage mask, the size of the source" },
            "pid": pid(),
            "operation": { "type": "string", "enum": ["remove", "fill", "add", "replace", "edit", "extend", "refine"] },
            "options": region_options(),
            "area": region_area(),
            "point": { "type": "array", "items": { "type": "integer", "minimum": 0 }, "minItems": 2, "maxItems": 2,
                "description": "Optional for Remove only: x, y of a pixel inside the selection" }
        }), &["source_work", "mask_input", "operation", "options"]);
        schema["additionalProperties"] = json!(false);
        schema
    },
    call: |args| post("/region/edit".into(), body_without(args, &[])),
};

fn recipe_schema(properties: Value) -> Value {
    let mut schema = object(properties, &["model"]);
    schema["allOf"] = json!([
        {
            "if": { "required": ["operation"], "properties": {
                "operation": { "enum": ["refine", "fill", "edit", "upscale", "extend"] }
            }},
            "then": { "oneOf": [{ "required": ["source_work"] }, { "required": ["source_input"] }] }
        },
        {
            "if": { "required": ["operation"], "properties": { "operation": { "const": "fill" } } },
            "then": { "oneOf": [{ "required": ["mask_work"] }, { "required": ["mask_input"] }] }
        },
        {
            "if": { "required": ["operation"], "properties": { "operation": { "const": "upscale" } } },
            "then": { "required": ["upscale_factor"] }
        },
        {
            "if": { "required": ["operation"], "properties": { "operation": { "const": "extend" } } },
            "then": { "anyOf": [
                { "required": ["extend_left"], "properties": { "extend_left": { "minimum": 1 } } },
                { "required": ["extend_right"], "properties": { "extend_right": { "minimum": 1 } } },
                { "required": ["extend_top"], "properties": { "extend_top": { "minimum": 1 } } },
                { "required": ["extend_bottom"], "properties": { "extend_bottom": { "minimum": 1 } } }
            ]}
        }
    ]);
    schema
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
            name: "memory_status",
            description: "The memory of this computer as the studio budgets it: the memory rules (rules: mode auto, ram or disk - how far weights may leave the card; reserve_bytes left free on the card; limit_bytes that makes the card count as a smaller one; idle seconds after which an idle model leaves, null for never; pin; weights quant or full) with the range each setting takes (limits), every card with its memory now and as it is counted under the limit (shared: integrated graphics that takes the computer's memory, and 4 GiB of it stay free; live: the NVIDIA driver reports the card's memory, so its peak is measured - a card without it counts its own memory and no peak), the computer's memory, the budget a model may take (budget.card_bytes is null on the processor), the loaded model with when it unloads (status), the helper models on the card, the driver, the measures of earlier runs per model and backend (measures: calibrated after memory_calibrate, stale when taken on another driver) and how the last run compared with its plan (last_run: peak_within is the peak at most the plan and 10 %, time_within the time within 25 %, symptom a known cause of a slow run) and the quantizations a person chose per family (quants: family, name, quant, in_use false while its files are not on disk; set back with settings_set quant.<family>=auto). The rules are changed with settings_set.",
            schema: nothing,
            call: |_| get("/memory".into()),
        },
        Tool {
            name: "memory_calibrate",
            description: "Measure a model on this computer: runs it at three sizes (512, 768 and 1024 pixels a side, as the model's size rule allows) with a few steps, keeps the peak of the card's memory and the time of a step of each, and drops the pictures. The plans of the model (image_plan) are then made from these measures: time_source becomes measured. It runs as a job of the queue (kind calibrate, job_id in the answer): it waits behind the pictures queued before it, no picture runs between its three runs, job_cancel stops it (refused cancelled, the earlier measures kept), and the call answers when it ends. A model that does not fit under the memory rules is refused with the same problems image_plan lists.",
            schema: || id_only("model", "the model id (image_models)"),
            call: |args| post("/memory/calibrate".into(), json!({ "model": text(args, "model")? })),
        },
        IMAGE_MODELS,
        // ---------------------------------------------------------------- creating
        Tool {
            name: "cloud_quote",
            description: "Preview the total exact price of an OpenRouter image recipe using only the local catalog. No generation, provider calls, reservation, or payment permission.",
            schema: || recipe_schema(recipe_properties()),
            call: |args| post("/cloud/quote".into(), recipe(args)?),
        },
        Tool {
            name: "image_plan",
            description: "Check a picture before making it: answers the recipe with every default filled and the plan - whether it fits the memory (fits, with_offload, does_not_fit), the memory it takes and the seconds it should take (time_source: measured on this computer, measured_other_start when only runs that started otherwise answer the size (runs of a loaded model for a picture that loads it first, or the reverse; a loaded model is also timed by the steps after the first of the run that loaded it), engine, journal (from the pictures made here, for a recipe the engine and the measures do not time), or unknown; time_stale when measured on another driver; with weights off the card, peak_overrun_bytes is the memory the engine takes above its budget, counted in the plan, and peak_overrun_source says whether it was measured on this model or is the recorded figure). problems lists what stops the launch for lack of memory: which memory (card or ram) and when (loading, drawing, decoding), the bytes needed and allowed, and the exits - weights_to_ram and weights_from_disk change the setting memory_mode (settings_set with exit.setting), smaller_size names a size that fits, smaller_quant a smaller quantization of the catalogue (settings_set with exit.setting, quant.<family>=<quant>, chooses it; when exit.quant.installed is false, families_install with its family and quant downloads it, and the model keeps its quantization until the files are on disk), tiled_decode a raw setting of the recipe. Nothing of these is ever applied by itself: a model larger than the card stops under memory_mode auto until a person or an agent chooses. memory is what the plan was made against (the card the engine computes on), weights_layout where the model lies (card, memory, disk) for a plan that runs. A recipe the model cannot honour is refused with the reason; a refused size comes with the size the model takes instead.",
            schema: || recipe_schema(recipe_properties()),
            call: |args| post("/tasks/plan".into(), recipe(args)?),
        },
        Tool {
            name: "image_create",
            description: "Make pictures: queues one job per picture and answers the task id and the jobs (job_id, seed) at once. Wait with studio_wait job_id; a finished job's result names its work (work_get, work_image). A picture made from another one (source_work) goes ahead of the pictures that wait in turn, and so does every picture of a task made with first true.",
            schema: || {
                let mut properties = recipe_properties();
                properties["project"] = json!({ "type": "string", "description": "the project the pictures belong to (projects_list): they become its works and the prompt goes into its history; none leaves them outside any project" });
                properties["first"] = json!({ "type": "boolean", "description": "put the pictures of this task first in the queue, before the jobs that wait (not a part of the recipe)" });
                recipe_schema(properties)
            },
            call: |args| {
                let mut body = recipe(args)?;
                if let Some(project) = given(args, "project") {
                    body["project"] = json!(project);
                }
                if let Some(first) = args.get("first").filter(|first| !first.is_null()) {
                    body["first"] = first.clone();
                }
                post("/tasks".into(), body)
            },
        },
        Tool {
            name: "image_upscale",
            description: "Enlarge a library work without changing it. Fast uses Lanczos3 without a model; Upscaler runs an installed ESRGAN/MoSR upscaler asset (asset id from assets_list with kind upscaler, no generation model or options) in overlapping tiles (512 pixels, 64 pixels overlap by default) and keeps the source alpha; Detail runs one Refine at the target size; Huge runs overlapping Refine tiles (512 pixels, 64 pixels overlap by default). Detail and Huge require model options. In Huge mode, tile_recipe uses a 1024-pixel grid and replaces options.model, options.prompt, options.strength and options.loras with settings from each tile. Returns a job_id.",
            schema: || {
                let side = json!({ "type": "integer", "minimum": 1 });
                let coordinate = json!({ "type": "integer", "minimum": 0 });
                let options = region_options();
                let source_crop = json!({
                    "type": "object", "additionalProperties": false,
                    "required": ["source_work", "x", "y", "width", "height"],
                    "description": "The same source work and tile rectangle, in enlarged canvas pixels.",
                    "properties": {
                        "source_work": { "type": "string" },
                        "x": coordinate, "y": coordinate, "width": side, "height": side
                    }
                });
                let tile_settings = json!({
                    "type": "object", "additionalProperties": false,
                    "required": ["x", "y", "width", "height", "strength", "source_crop", "material_prompt", "model", "loras"],
                    "properties": {
                        "x": coordinate, "y": coordinate, "width": side, "height": side,
                        "strength": { "type": "number", "minimum": 0, "maximum": 1 },
                        "source_crop": source_crop,
                        "material_prompt": { "type": "string" },
                        "region_prompt": { "type": "string", "description": "Additional description appended to the material prompt." },
                        "model": { "type": "string", "description": "A model id from image_models." },
                        "loras": options["properties"]["loras"]
                    }
                });
                let tile_recipe = json!({
                    "type": "object", "additionalProperties": false, "required": ["version", "tile", "tiles"],
                    "description": "Huge only, with common options. Include every tile in plan order. Round each tile strength to the nearest IEEE 754 binary32 value (ties to even, e.g. Math.fround in JavaScript), then take the maximum. Compute overlap in pixels as 64 + floor(192 × that maximum), using double precision. A maximum input strength of 0.33333333 gives 128 pixels. Do not include overlap inside tile_recipe.",
                    "properties": {
                        "version": { "const": 1 },
                        "tile": { "const": 1024 },
                        "tiles": { "type": "array", "minItems": 1, "maxItems": 256, "items": tile_settings }
                    }
                });
                object(json!({
                    "source_work": { "type": "string" }, "pid": pid(),
                    "mode": { "type": "string", "enum": ["fast", "upscaler", "detail", "huge"] },
                    "upscaler_asset": { "type": "string", "description": "Upscaler mode only: asset id from assets_list with kind upscaler (installed ESRGAN/MoSR file)." },
                    "scale": { "type": "object", "oneOf": [
                        { "required": ["kind", "factor"], "additionalProperties": false, "properties": {
                            "kind": { "const": "factor" }, "factor": { "type": "number", "enum": [1.5, 2, 4] }
                        }},
                        { "required": ["kind", "width"], "additionalProperties": false, "properties": {
                            "kind": { "const": "width" }, "width": side
                        }},
                        { "required": ["kind", "width", "height"], "additionalProperties": false, "properties": {
                            "kind": { "enum": ["size", "source_size"] }, "width": side, "height": side
                        }}
                    ]},
                    "options": options,
                    "tile": { "type": "integer", "minimum": 1, "maximum": 2048, "description": "Defaults to 512 without tile_recipe. With tile_recipe, omit or set to 1024." },
                    "overlap": { "type": "integer", "minimum": 0, "maximum": 2047, "description": "Defaults to 64 without tile_recipe. With tile_recipe, omit or match the computed overlap." },
                    "tile_recipe": tile_recipe
                }), &["source_work", "mode", "scale"])
            },
            call: |args| post("/upscale".into(), body_without(args, &[])),
        },
        Tool {
            name: "image_detail_zones",
            description: "Detail the boxes of selected classes from a precomputed YOLO tensor. Refines in descending score order with per-class options. Returns a job_id; no work is saved if a zone fails its checks or if no detections match.",
            schema: || object(json!({
                "source_work": { "type": "string" }, "pid": pid(),
                "tensor": { "type": "object", "additionalProperties": false,
                    "required": ["shape", "values", "input_width", "input_height"], "properties": {
                        "shape": { "type": "array", "minItems": 3, "maxItems": 3, "items": { "type": "integer", "minimum": 1 } },
                        "values": { "type": "array", "maxItems": 3145728, "items": { "type": "number" } },
                        "input_width": { "type": "integer", "minimum": 1, "maximum": 4096 },
                        "input_height": { "type": "integer", "minimum": 1, "maximum": 4096 },
                        "classes": { "type": "integer", "minimum": 1, "maximum": 1024 },
                        "layout": { "type": "string", "enum": ["v5", "v8", "end_to_end"], "description": "Required if the shape and class count allow more than one layout; v8 also covers v11." }
                    }
                },
                "zones": { "type": "array", "minItems": 1, "maxItems": 64, "items": {
                    "type": "object", "required": ["class", "options"], "additionalProperties": false,
                    "properties": { "class": { "type": "integer", "minimum": 0, "maximum": 1023 }, "options": region_options() }
                }},
                "min_score": { "type": "number", "minimum": 0, "maximum": 1, "default": 0.25 },
                "iou": { "type": "number", "minimum": 0, "maximum": 1, "description": "Suppression threshold for raw v5/v8 tensors only (default 0.45). Omit for end_to_end." },
                "margin": { "type": "integer", "minimum": 0, "maximum": 256, "default": 16 }
            }), &["source_work", "tensor", "zones"]),
            call: |args| post("/upscale/zones".into(), body_without(args, &[])),
        },
        REGION_EDIT,
        Tool {
            name: "vision_status",
            description: "Read the wired vision backend and its points, text, background and depth capabilities without loading a model.",
            schema: nothing,
            call: |_| get("/vision/status".into()),
        },
        Tool {
            name: "vision_device",
            description: "Save Auto, CPU, CUDA or Vulkan for vision selection. Vulkan accelerates the EdgeTAM and SAM3 image encoders only; check device.vulkan_available first. Returns vision status; restart only when device.restart_required is true.",
            schema: || {
                let mut schema = object(json!({"device":{"type":"string","enum":["auto","cpu","cuda","vulkan"]}}), &["device"]);
                schema["additionalProperties"] = json!(false);
                schema
            },
            call: |args| post("/vision/device".into(), args.clone()),
        },
        Tool {
            name: "vision_erase",
            description: "Erase details from one local crop with MI-GAN without changing the canvas or library. Pass bare base64 PNGs of equal dimensions up to 2048 x 2048; white mask pixels erase, black pixels keep. Returns image_png as a base64 RGB PNG.",
            schema: || {
                let png = json!({"type":"string", "minLength":1, "maxLength":crate::vision::erase::MAX_BASE64});
                let mut schema = object(json!({"image_png":png, "mask_png":png}), &["image_png", "mask_png"]);
                schema["additionalProperties"] = json!(false);
                schema
            },
            call: |args| {
                if args.as_object().is_none_or(|body| body.len() != 2) {
                    return Err("expected image_png and mask_png".into());
                }
                for key in ["image_png", "mask_png"] {
                    if args[key].as_str().is_none_or(|s| s.is_empty() || s.len() > crate::vision::erase::MAX_BASE64) {
                        return Err(format!("{key}: invalid base64 PNG size"));
                    }
                }
                post("/vision/erase".into(), args.clone())
            },
        },
        Tool {
            name: "vision_preview",
            description: "Preview a point or box selection without saving inputs. Returns a union PNG or no content for an empty mask.",
            schema: point_selection_schema,
            call: |args| post("/vision/preview".into(), args.clone()),
        },
        Tool {
            name: "vision_select",
            description: "Select objects by one or more positive points or a half-open box. Negative points exclude objects; positive points add them in order. Coordinates are source pixels. Returns per-instance mask inputs, bounds and a union input.",
            schema: point_selection_schema,
            call: |args| post("/vision/select".into(), args.clone()),
        },
        Tool {
            name: "vision_text",
            description: "Find instances named by the text in a library work or edited input. Returns a mask and bounds per instance and their union; no matches yields empty masks and a null union.",
            schema: || selection_schema(json!({
                "text": vision_text_field()
            }), &["text"]),
            call: |args| post("/vision/text".into(), args.clone()),
        },
        Tool {
            name: "vision_background",
            description: "By default returns {width,height,masks,union_input_id}, white where the background may be edited. Fast and precise invert foreground; text selects the named background objects. Give text only in text mode. With create_work: true (text mode only), name the objects to keep instead: their alpha is preserved and everything else becomes transparent. Returns {work_id,width,height} for a new RGBA PNG.",
            schema: || vision_schema(json!({
                "mode": { "type": "string", "enum": ["fast", "precise", "text"] },
                "text": vision_text_field(),
                "create_work": {
                    "type": "boolean", "default": false,
                    "description": "Set true only in text mode to name objects to keep and save a new transparent work instead of returning masks."
                }
            }), &["source_work", "mode"]),
            call: |args| post("/vision/background".into(), args.clone()),
        },
        Tool {
            name: "vision_depth",
            description: "Store or reuse a project's relative 16-bit depth map for a library work. Returns input_id, dimensions and whether it was cached. Brighter is nearer, not a camera distance.",
            schema: || vision_schema(json!({ "pid": pid() }), &["source_work", "pid"]),
            call: |args| post("/vision/depth".into(), args.clone()),
        },
        Tool {
            name: "colour_preview",
            description: "Preview colour and tone on an input image. Returns input_id, width and height; read the image with input_image. Preserves the source, alpha and pixels outside the mask.",
            schema: colour_schema,
            call: |args| post("/colour/preview".into(), args.clone()),
        },
        Tool {
            name: "colour_apply",
            description: "Render colour and tone for use on a layer. Returns input_id, width and height with the same pixels as colour_preview; does not modify a source image or document.",
            schema: colour_schema,
            call: |args| post("/colour/apply".into(), args.clone()),
        },
        Tool {
            name: "text_mask_render",
            description: "Shape editable text on the CPU and save a reusable grayscale PNG mask. The canvas may have up to 32 Mi pixels; coordinates are canvas pixels and may be negative. Returns input_id for input_image.",
            schema: text_mask_schema,
            call: |args| post("/text/mask".into(), body_without(args, &[])),
        },
        Tool {
            name: "text_refine",
            description: "Composite a white text guide over a copy of a work, then queue ordinary Refine without a mask. Returns a task id, its units and proposed placement above the editable text layer.",
            schema: || text_generation_schema(false),
            call: |args| post("/text/refine".into(), body_without(args, &[])),
        },
        Tool {
            name: "text_redraw",
            description: "Queue a region Add using the shaped text as the mask. Give a nonempty prompt. Returns a job id and proposed placement; do not hide the text layer if the job fails.",
            schema: || text_generation_schema(true),
            call: |args| post("/text/redraw".into(), body_without(args, &[])),
        },
        Tool {
            name: "region_review_list",
            description: "List historical review records from older versions. New region edits are not graded. Filter by source work id and paginate with before from next. Use work_get for the latest failed check and all attempts.",
            schema: || object(json!({
                "source_work": { "type": "string" }, "before": { "type": "integer" },
                "limit": { "type": "integer", "minimum": 1, "maximum": 200 }
            }), &[]),
            call: |args| get(format!("/region/review{}", query(&[
                ("source_work", given(args, "source_work")), ("before", given(args, "before")), ("limit", given(args, "limit")),
            ]))),
        },
        Tool {
            name: "job_preview",
            description: "The latest preview frame of a picture that is being made, as an image. There is none before the first step and after the job ended: then look at its work.",
            schema: || id_only("job_id", "job id image_create returned"),
            call: |args| get(format!("/jobs/{}/preview", segment(&text(args, "job_id")?))),
        },
        Tool {
            name: "runs_list",
            description: "The run journal: the latest pictures the engines made, oldest first, each with the time it took to load, to step and to decode, the memory of the card at its peak (and how it was seen: process or card), what the plan said beforehand and the settings the engine really applied; and beside them the medians by model, engine build and size. model narrows it to one model, last says how many runs (100 by default). image_plan's seconds come from these runs and are null until one of the same model, size and build was made.",
            schema: || {
                object(
                    json!({
                        "model": { "type": "string", "description": "a model id from image_models" },
                        "last": { "type": "integer", "minimum": 0, "description": "how many of the latest runs, 100 by default" },
                    }),
                    &[],
                )
            },
            call: |args| get(format!("/runs{}", query(&[("model", given(args, "model")), ("last", given(args, "last"))]))),
        },
        Tool {
            name: "input_add",
            description: "Hand the studio a picture for an operation without making it a work: a mask (white where a fill redraws) or a picture to start from. path names a PNG, JPEG or WebP file on this computer; answers its id (for mask_input or source_input of image_create or region_edit) and size. The same file handed twice is one input.",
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
        Tool { schema: works_color_list_schema, ..works_list_tool() },
        Tool {
            name: "work_folders",
            description: "Names of local output folders inside the works library, without absolute paths.",
            schema: nothing,
            call: |_| get("/works/folders".into()),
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
                    Some("full") => get(format!("/works/{id}/display")),
                    _ => get(format!("/works/{id}/thumb{}", query(&[("width", given(args, "width"))]))),
                }
            },
        },
        Tool {
            name: "work_mark",
            description: "Mark a work as the person would: favorite true likes it, disliked true dislikes it, false takes a mark away. kept true keeps an image. Each mark clears the other two without deleting files. Answers the work with its marks.",
            schema: || object(json!({ "id": { "type": "string", "description": "work id" }, "favorite": { "type": "boolean" }, "disliked": { "type": "boolean" }, "kept": { "type": "boolean" } }), &["id"]),
            call: |args| {
                let mut marks = Map::new();
                for key in ["favorite", "disliked", "kept"] {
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
            description: "The model sites the catalogue searches: whether a key is set for each (never the key), what needs a key there, whether the 18+ switch changes the answers, supported kind and family filters, the sort orders (default first), and whether a period is understood. A null kind_filter means no source-wide restriction on kinds.",
            schema: nothing,
            call: |_| get("/catalog/sources".into()),
        },
        Tool {
            name: "catalog_search",
            description: "Use community to search both Civitai and Hugging Face unless asked for one site. Use sources[site].next with that site for more. Returns cards with a cover picture, name, author, kind (sub_kind is the site's word: LoCon, DoRA, adapter, quantized), base as the site names it and family as the studio names it (none: the studio has no recipe for that base), adult_level 0-4, downloads, likes, access (open, early_access until, paid, gated), the page on the site, whether it works here (compat), installed (the asset one of its files is here) and mark against the files here: installed, outdated (a newer version of the same base exists) or newer_other_base (newer versions exist only for another base); none when nothing of it is installed. A Hugging Face card says installed only: a repository lists no earlier versions. next is the cursor of the next page. A sort or filter the site does not have is refused with a code, never replaced. Hugging Face takes one family per search and answers LoRAs of a family most downloaded first.",
            schema: || {
                object(
                    json!({
                        "source": { "type": "string", "enum": std::iter::once("community").chain(crate::catalog::source_ids()).collect::<Vec<_>>() },
                        "text": { "type": "string", "description": "words to look for" },
                        "kind": { "type": "string", "enum": ["checkpoint", "lora", "vae", "upscaler", "embedding", "other"] },
                        "families": { "type": "array", "items": { "type": "string" }, "description": "family ids of the studio (image_models); empty means every base" },
                        "sort": { "type": "string", "enum": ["downloads", "newest", "rating", "relevance"], "description": "omit to use the source's first sort order from catalog_sources" },
                        "period": { "type": "string", "enum": ["all_time", "year", "month", "week", "day"] },
                        "adult": { "type": "boolean", "description": "the 18+ switch for sites that support it (Civitai and CivArchive); off by default" },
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
                        "source": { "type": "string", "enum": crate::catalog::source_ids() },
                        "id": { "type": "string", "description": "the card's id from catalog_search, as named by its source" },
                        "adult": { "type": "boolean", "description": "the 18+ switch, as for catalog_search" },
                    }),
                    &["source", "id"],
                )
            },
            call: |args| get(format!("/catalog/entry{}", query(&[("source", Some(text(args, "source")?)), ("id", Some(text(args, "id")?)), ("adult", given(args, "adult"))]))),
        },
        Tool {
            name: "catalog_example",
            description: "Read example metadata (prompt, negative, parameters, triggers) or view the actual preview image from catalog_entry. Index starts at zero; use preview=true for pixels.",
            schema: || object(json!({
                "source": {"type":"string","enum":crate::catalog::source_ids()},
                "id":{"type":"string"}, "version":{"type":"string"},
                "example":{"type":"integer","minimum":0},
                "preview":{"type":"boolean"}, "adult":{"type":"boolean"}
            }), &["source","id","version","example"]),
            call: |args| {
                let view = if args["preview"].as_bool().unwrap_or_default() { "preview" } else { "example" };
                get(format!("/catalog/entry{}", query(&[("source",Some(text(args,"source")?)),
                    ("id",Some(text(args,"id")?)),("version",Some(text(args,"version")?)),
                    ("example",given(args,"example")),("view",Some(view.to_string())),("adult",given(args,"adult"))])))
            },
        },
        Tool {
            name: "catalog_peek",
            description: "What a safetensors file of a model's page says about itself before it is downloaded, read from its header with one request of its first bytes: the base the trainer wrote (base) beside the site's (site_base) and the studio's family, the kind (a LoRA when the trainer named a network), the trigger words from the site and from the header's most frequent training tags, each marked with where it came from, and the header's facts. version and file are the id of a version and the name of a file from catalog_entry.",
            schema: || {
                object(
                    json!({
                        "source": { "type": "string", "enum": crate::catalog::source_ids() },
                        "entry": { "type": "string", "description": "the card's id" },
                        "version": { "type": "string", "description": "a version's id from catalog_entry" },
                        "name": { "type": "string", "description": "a file's name from that version" },
                        "adult": { "type": "boolean", "description": "the 18+ switch, as for catalog_entry" },
                    }),
                    &["source", "entry", "version", "name"],
                )
            },
            call: |args| {
                let pairs = [("source", Some(text(args, "source")?)), ("entry", Some(text(args, "entry")?)), ("version", Some(text(args, "version")?)), ("file", Some(text(args, "name")?)), ("adult", given(args, "adult"))];
                get(format!("/catalog/peek{}", query(&pairs)))
            },
        },
        Tool {
            name: "catalog_install",
            description: "Download one file of a model's page (name), or several files of one version as one download (names), and install them: each goes to models/<kind>/<family or other>/<file name> through the studio's downloader (answers download, the same job models_status shows as active; studio_wait until download waits for it, models_cancel_download pauses it, models_download with the job's ids continues it), is checked against the size and SHA-256 the site stated, and becomes an asset with its sidecar, cover and examples. The answer says the sum of the bytes it fetches (bytes), the free space for models (free_bytes) and the files the site stated no size for, which the sum leaves out (unsized); with names it lists files and the assets that were here already (installed). Answers installed with the asset's id when the file is here already. Refused before the first byte with disk_space (details: need_bytes, free_bytes) when the sum does not fit the disk, and with not_supported (details: file, state, reason) for a file the program does not support, such as a model cut into several GGUF parts. A file the site stated no size or hash for is refused (unverified_file) unless accept_unverified is true on Civitai or Hugging Face: then its SHA-256 is computed after the download and recorded. CivArchive, ModelScope and OpenModelDB always require both a size and SHA-256. A link of the site that expires during the download is asked again and the download continues.",
            schema: || {
                object(
                    json!({
                        "source": { "type": "string", "enum": crate::catalog::source_ids() },
                        "entry": { "type": "string", "description": "the card's id" },
                        "version": { "type": "string", "description": "a version's id from catalog_entry" },
                        "name": { "type": "string", "description": "a file's name from that version; this or names" },
                        "names": { "type": "array", "items": { "type": "string" }, "description": "names of several files of that version, fetched as one download; instead of name" },
                        "accept_unverified": { "type": "boolean", "description": "for Civitai and Hugging Face only: the person confirmed a file without a stated size or hash" },
                        "adult": { "type": "boolean", "description": "the 18+ switch, as for catalog_entry" },
                    }),
                    &["source", "entry", "version"],
                )
            },
            call: |args| catalog_install_body(args).and_then(|body| post("/catalog/install".into(), body)),
        },
        // ---------------------------------------------------------------- the catalogue of families
        Tool {
            name: "families_list",
            description: "The catalogue of model families the studio offers, as data refreshed from the network without a release (revision, origin shipped or fetched, when it was last checked and why a fetched one was refused). Each family: whether it works here in three honest states (compat: works, installs_wont_run with the reason, not_supported), licence and access, defaults and the starting LoRA weight, its quantizations with size, the memory each takes on the card and whether it fits (fits, fits_with_swap when the text encoder leaves the card first, fits_with_offload when part of the model is kept in the computer's memory - offload then says card_bytes and ram_bytes, does_not_fit, no_card), which one is installed and which one is picked for this card with the reason (pick), its slots with the files that fit each, the files an install fetches with 'N of M on disk' (files_on_disk, files_total), the missing parts by name and size (missing, missing_bytes) and the slots without which it does not run (blocking). memory_min_bytes is the smallest card a quantization of the family draws on, with part of it in the computer's memory where its set is stated for such a card (a set's for_gb.with_swap_from): below it every quantization is does_not_fit, at it and above none of the smallest is. Each set: its models, what it is for, N of M files, whether all its models work here (compat, with the reason of the first that does not; wont_run names them) and whether it is the one recommended for this card. Only a set whose models all work is recommended: recommended_set is none when no such set suits the card. formats says each weight format in plain words; free_bytes is the free space for models.",
            schema: nothing,
            call: |_| get("/families".into()),
        },
        Tool {
            name: "families_install",
            description: "Download everything a model or a set of the catalogue is missing as one download of the studio (answers download, ids, bytes and free_bytes; studio_wait until download waits for it, models_cancel_download pauses it, models_download with the same ids continues it). family is a family's id from families_list, set a set's id: name one of them. Without quant the quantization picked for this card is taken, and one already on disk is never swapped. only narrows the download to the named files of missing (one missing part); an empty only is refused with bad_request, leave it out for the whole model. A file on disk that is an earlier revision is only listed in outdated; update true replaces it, the old file going to the recycle bin first; the file is read before that, and one that only has the earlier revision's size is left as it is. A file the catalogue does not know at a place of the install is never downloaded over: it is named in unrecognised, and when nothing else is left to download the call is refused with unrecognised_file (the person moves or renames the file). Answers installed true when nothing is missing. wont_run in the answer names the models of the install that do not work in this build, each with its reason: they are downloaded all the same, so read compat in families_list and tell the person before installing a model or a set that will not run. Refused with disk_space (details: need_bytes, free_bytes) when the disk is too full, and with offline in the mode without the network; an error names its code as error and as code.",
            schema: || {
                object(
                    json!({
                        "family": { "type": "string", "description": "a family id from families_list" },
                        "set": { "type": "string", "description": "a set id from families_list, instead of family" },
                        "quant": { "type": "string", "description": "a quantization of the family (families_list variants); only with family" },
                        "only": ids("ids of the files to fetch, from missing of families_list"),
                        "update": { "type": "boolean", "description": "the person agreed to replace the outdated files" },
                    }),
                    &[],
                )
            },
            call: |args| {
                let mut body = json!({});
                for name in ["family", "set", "quant", "only", "update"] {
                    if let Some(value) = args.get(name).filter(|value| !value.is_null()) {
                        body[name] = value.clone();
                    }
                }
                if body.get("family").is_none() && body.get("set").is_none() {
                    return Err("'family' or 'set' is required".into());
                }
                post("/families/install".into(), body)
            },
        },
        Tool {
            name: "families_refresh",
            description: "Fetch the catalogue of families from the network now (the address is the setting families_url, default: the catalogue on the program's repository): answers taken (newer, same or older) and the revision in use. A document that does not pass the checks is refused with its code and the catalogue in use stays. In the mode without the network (setting offline=on) nothing is asked.",
            schema: nothing,
            call: |_| post("/families/refresh".into(), json!({})),
        },
        // ---------------------------------------------------------------- the installed model files
        Tool {
            name: "asset_updates",
            description: "Ask the site an installed model file came from for its versions and mark them against the file on disk (the anchor is the file's SHA-256): mark is installed, outdated (a newer version of the same base exists; update names it) or newer_other_base (newer versions exist only for another base, so nothing is offered: an update never jumps to another base). Each version is marked installed, newer, newer_other_base or older. Nothing is downloaded: install the named version with catalog_install.",
            schema: || object(json!({ "id": { "type": "string", "description": "asset id (assets_list)" }, "adult": { "type": "boolean", "description": "the 18+ switch, as for catalog_entry" } }), &["id"]),
            call: |args| get(format!("/assets/{}/updates{}", segment(&text(args, "id")?), query(&[("adult", given(args, "adult"))]))),
        },
        Tool {
            name: "assets_list",
            description: "The model files a person added (LoRAs first; checkpoints, VAEs, upscalers and embeddings the same way), after a look through their folders: id (what a recipe's loras take), name, kind, family (none: not known, such a LoRA is offered to every model), base, file, size, SHA-256, where it came from, trigger words each marked site, sidecar or header, the licence as the site stated it, whether it has a cover, its examples with prompts, what could not be read about it, and whether it works here (compat). Whether a newer version exists is not in this list, because it takes a request to the file's site: ask asset_updates for one asset. kind, family and text narrow them.",
            schema: || {
                object(
                    json!({
                        "kind": { "type": "string", "enum": ["lora", "checkpoint", "vae", "upscaler", "embedding", "other"] },
                        "family": { "type": "string", "description": "a family id of the studio (image_models)" },
                        "text": { "type": "string", "description": "words in the name, the file or the trigger words" },
                    }),
                    &[],
                )
            },
            call: |args| get(format!("/assets{}", query(&[("kind", given(args, "kind")), ("family", given(args, "family")), ("text", given(args, "text"))]))),
        },
        Tool {
            name: "asset_get",
            description: "One installed model file in full, as assets_list shows it.",
            schema: || id_only("id", "asset id (assets_list)"),
            call: |args| get(format!("/assets/{}", segment(&text(args, "id")?))),
        },
        Tool {
            name: "asset_image",
            description: "A picture of an installed model file as an image to look at: its cover, or example n of its examples (asset_get lists them with their prompts). size thumb (default) is quick to read, full is the picture as it was kept.",
            schema: || {
                object(
                    json!({
                        "id": { "type": "string", "description": "asset id" },
                        "picture": { "type": "string", "enum": ["cover", "example"], "description": "cover by default" },
                        "n": { "type": "integer", "minimum": 1, "description": "which example, for picture example" },
                        "size": { "type": "string", "enum": ["thumb", "full"] },
                    }),
                    &["id"],
                )
            },
            call: |args| {
                let id = segment(&text(args, "id")?);
                let size = query(&[("size", given(args, "size"))]);
                match given(args, "picture").as_deref() {
                    Some("example") => get(format!("/assets/{id}/examples/{}{size}", args.get("n").and_then(Value::as_u64).ok_or("'n' is required for picture example")?)),
                    _ => get(format!("/assets/{id}/cover{size}")),
                }
            },
        },
        Tool {
            name: "asset_delete",
            description: "Move an installed model file to the system's recycle bin with its sidecar and its pictures; the person can restore them from there. Answers the bytes freed and what went. A recipe that names a deleted LoRA is refused, never run without it.",
            schema: || id_only("id", "asset id"),
            call: |args| send(Method::DELETE, format!("/assets/{}", segment(&text(args, "id")?)), json!({})),
        },
        Tool {
            name: "assets_scan",
            description: "Look through the folders of model files now (models/lora, models/checkpoint, models/vae, models/upscaler, models/embedding, models/other): a file put there by hand becomes an asset once its length is the same in two scans, so a file still being copied is not taken; pending lists the files that wait for the next scan. Sidecars other managers left (.civitai.info, .metadata.json, .cm-info.json) are read, never written.",
            schema: nothing,
            call: |_| post("/assets/scan".into(), json!({})),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn works_list_advertises_and_forwards_search_filters() {
        let tool = tools().into_iter().find(|tool| tool.name == "works_list").unwrap();
        let schema = (tool.schema)();
        for name in ["limit", "before", "task", "project", "purpose", "q", "syntax", "prompt_exact", "model", "operation", "favorite", "disliked", "since", "until", "seed", "size", "steps", "sampler", "cfg", "min_width", "min_height", "parent", "facets", "detector_level", "detector_category", "min_detector_level", "max_quality", "min_quality", "max_technical_score", "min_technical_score", "max_visual_score", "min_visual_score"] {
            assert!(schema["properties"][name]["description"].is_string(), "{name}");
        }
        let flagged = (tool.call)(&json!({ "artifact": "blurry" })).unwrap();
        assert_eq!(flagged.path, "/works?artifact=blurry");
        let detector = (tool.call)(&json!({
            "detector_level": 2, "detector_category": "blood", "min_detector_level": 1,
            "max_quality": 35, "min_quality": 10, "max_technical_score": 40, "min_technical_score": 0, "max_visual_score": 50, "min_visual_score": 5, "sort": "quality",
        })).unwrap();
        assert_eq!(detector.path, "/works?detector_level=2&detector_category=blood&min_detector_level=1&max_quality=35&min_quality=10&max_technical_score=40&min_technical_score=0&max_visual_score=50&min_visual_score=5&sort=quality");
        let call = (tool.call)(&json!({
            "q": "cat dog", "model": ["mock", "other"], "operation": "edit,refine", "parent": "a",
            "favorite": false, "disliked": true, "facets": true,
        }))
        .unwrap();
        assert_eq!(call.path, "/works?q=cat%20dog&favorite=0&disliked=1&parent=a&model=mock&model=other&operation=edit%2Crefine&facets=1");
        assert_eq!(schema["properties"]["syntax"]["enum"], json!(["expression"]));
        let expression = (tool.call)(&json!({ "q": "cat|dog", "syntax": "expression", "facets": true })).unwrap();
        assert_eq!(expression.path, "/works?q=cat%7Cdog&syntax=expression&facets=1");
        assert!((tool.call)(&json!({ "q": "cat", "syntax": true })).is_err());
        let exact = (tool.call)(&json!({ "q": "cat|dog", "syntax": "expression", "prompt_exact": "  Cat + ", "facets": true })).unwrap();
        assert_eq!(exact.path, "/works?q=cat%7Cdog&syntax=expression&prompt_exact=%20%20Cat%20%2B%20&facets=1");
        assert_eq!(schema["properties"]["prompt_exact"]["type"], "string");
        assert!((tool.call)(&json!({ "prompt_exact": true })).is_err());
        let groups = super::super::prompt_groups_tools::tools().pop().unwrap();
        let exact_groups = (groups.call)(&json!({ "prompt_exact": "  Cat + " })).unwrap();
        assert_eq!(exact_groups.path, "/works/prompts?prompt_exact=%20%20Cat%20%2B%20");
        assert_eq!((groups.schema)()["properties"]["prompt_exact"], schema["properties"]["prompt_exact"]);
        for seed in [json!("18446744073709551615"), json!(u64::MAX)] {
            let call = (tool.call)(&json!({ "seed": seed, "size": "16:9", "facets": true })).unwrap();
            assert_eq!(call.path, "/works?seed=18446744073709551615&size=16%3A9&facets=1");
        }
        assert!((tool.call)(&json!({ "seed": true })).is_err());
        assert!((tool.call)(&json!({ "size": ["square"] })).is_err());
        for cfg in [json!(0.3), json!("0.3")] {
            let call = (tool.call)(&json!({ "steps": "20-32", "sampler": "ehr's", "cfg": cfg })).unwrap();
            assert_eq!(call.path, "/works?steps=20-32&sampler=ehr%27s&cfg=0.3");
        }
        assert!((tool.call)(&json!({ "steps": 20 })).is_err());
        assert!((tool.call)(&json!({ "sampler": ["euler"] })).is_err());
        assert!((tool.call)(&json!({ "cfg": true })).is_err());
        let random = (tool.call)(&json!({ "sort": "random", "random_seed": 4294967295u64, "cursor": "v1:last" })).unwrap();
        assert_eq!(random.path, "/works?sort=random&cursor=v1%3Alast&random_seed=4294967295");
        assert!((tool.call)(&json!({ "random_seed": 4294967296u64 })).is_err());
        assert!((tool.call)(&json!({ "cursor": false })).is_err());
        assert_eq!(schema["properties"]["color_distance"]["maximum"], 100);
        let color = (tool.call)(&json!({ "color": "#FF0000", "color_distance": 24 })).unwrap();
        assert_eq!(color.path, "/works?color=%23FF0000&color_distance=24");
    }
}
