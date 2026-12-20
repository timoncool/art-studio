//! HTTP schemas. The tool registry owns the shared option shapes; the HTTP
//! adapters below account for path fields, renamed parameters and nested recipes.
use serde_json::{json, Value};

// Do not invoke tool.call here. Some call builders read local files.
const BINDINGS: &[(&str, &str, &str)] = &[
    ("put", "/settings/ui-lang", "studio_language_set"),
    ("post", "/detector/settings", "detector_settings_set"),
    ("post", "/detector/presets", "detector_preset_create"),
    ("post", "/library/detect", "library_detect"),
    ("post", "/engine/select", "settings_set"),
    ("post", "/engine/preset", "engine_preset_apply"),
    ("put", "/engine/openrouter/settings", "openrouter_set_key"),
    ("post", "/engine/openrouter/verify", "openrouter_verify"),
    ("put", "/engine/proxy/settings", "proxy_settings_set"),
    ("post", "/engine/proxy/test", "proxy_test"),
    ("post", "/setup/download", "models_download"),
    ("post", "/setup/remove", "models_remove"),
    ("post", "/setup/browse", "models_import_pick"),
    ("post", "/setup/import", "models_import"),
    ("post", "/updates/postpone", "updates_postpone"),
    (
        "post",
        "/diagnostics/report/reveal",
        "diagnostics_report_reveal",
    ),
    ("post", "/jobs/{job_id}/move", "job_move"),
    ("post", "/jobs/clear", "jobs_clear"),
    ("post", "/queue/save", "queue_save"),
    ("post", "/queue/load", "queue_load"),
    ("post", "/tasks/{id}/stop", "task_stop"),
    ("post", "/tasks/{id}/move", "task_move"),
    ("post", "/tasks/{id}/duplicate", "task_duplicate"),
    ("post", "/memory/calibrate", "memory_calibrate"),
    ("post", "/engines/components/update", "engines_update"),
    ("post", "/engines/pin", "engines_pin"),
    ("post", "/engines/rollback", "engines_rollback"),
    ("put", "/engines/folder", "engines_folder_set"),
    ("post", "/tasks", "image_create"),
    ("post", "/tasks/plan", "image_plan"),
    ("post", "/grids", "grid_create"),
    ("post", "/grids/plan", "grid_plan"),
    ("post", "/grids/{id}/stop", "grid_stop"),
    ("post", "/grids/{id}/picture", "grid_picture_save"),
    ("post", "/inputs", "input_add"),
    ("post", "/colour/preview", "colour_preview"),
    ("post", "/colour/apply", "colour_apply"),
    ("post", "/control/maps", "control_map_create"),
    ("post", "/control/plan", "control_plan"),
    ("post", "/control/submit", "control_edit_create"),
    ("post", "/region/quote", "region_edit"),
    ("post", "/region/edit", "region_edit"),
    ("post", "/upscale", "image_upscale"),
    ("post", "/upscale/zones", "image_detail_zones"),
    ("post", "/vision/device", "vision_device"),
    ("post", "/vision/erase", "vision_erase"),
    ("post", "/vision/preview", "vision_preview"),
    ("post", "/vision/select", "vision_select"),
    ("post", "/vision/text", "vision_text"),
    ("post", "/vision/background", "vision_background"),
    ("post", "/vision/depth", "vision_depth"),
    ("post", "/text/mask", "text_mask_render"),
    ("post", "/text/refine", "text_refine"),
    ("post", "/text/redraw", "text_redraw"),
    ("post", "/projects", "project_create"),
    ("post", "/documents", "document_open"),
    ("put", "/projects/{pid}/documents/{id}", "document_save"),
    (
        "post",
        "/projects/{pid}/documents/{id}/checkout",
        "document_checkout",
    ),
    (
        "post",
        "/projects/{pid}/documents/{id}/export",
        "document_export",
    ),
    ("put", "/projects/{pid}", "project_update"),
    ("post", "/projects/{pid}/duplicate", "project_duplicate"),
    ("post", "/projects/{pid}/export", "project_export"),
    ("post", "/projects/import", "project_import"),
    ("post", "/projects/{pid}/boards", "project_board_create"),
    (
        "patch",
        "/projects/{pid}/boards/{bid}",
        "project_board_update",
    ),
    (
        "post",
        "/works/duplicates/backfill",
        "works_duplicates_backfill",
    ),
    ("patch", "/works/{id}", "work_mark"),
    ("put", "/catalog/keys/{source}", "catalog_key_set"),
    ("post", "/catalog/install", "catalog_install"),
    ("post", "/families/install", "families_install"),
    ("post", "/first-run/mode", "first_run_set_mode"),
    ("post", "/first-run/low-memory", "first_run_set_low_memory"),
    ("post", "/first-run/finish", "first_run_finish"),
    ("post", "/consents/{id}", "consent_set"),
    ("put", "/prompts/wildcards/one", "wildcard_put"),
    ("post", "/prompts/wildcards/delete", "wildcards_delete"),
    ("post", "/prompts/wildcards/import", "wildcards_import"),
    ("post", "/prompts/styles", "style_create"),
    ("post", "/prompts/styles/import", "styles_import"),
    ("patch", "/prompts/styles/{id}", "style_update"),
    (
        "post",
        "/prompts/styles/{id}/preview",
        "style_render_preview",
    ),
    ("post", "/prompts/compose", "prompt_compose"),
    ("post", "/prompts/variants", "prompt_variants"),
    ("post", "/pose/import", "pose_import"),
    ("post", "/pose/export", "pose_export"),
    ("post", "/pose/render", "pose_render"),
    ("post", "/cloud/quote", "image_plan"),
    ("put", "/cloud/policy", "cloud_policy_set"),
    ("post", "/pipelines", "pipeline_create"),
    ("put", "/pipelines/{id}", "pipeline_update"),
    (
        "post",
        "/plugins/manifest/validate",
        "plugin_manifest_validate",
    ),
    (
        "post",
        "/plugins/marketplace/refresh",
        "plugin_marketplace_refresh",
    ),
    ("post", "/plugins/install", "plugin_install"),
    ("delete", "/plugins/{id}", "plugin_uninstall"),
    ("post", "/plugins/{id}/enable", "plugin_enable"),
    ("post", "/plugins/{id}/disable", "plugin_disable"),
    ("post", "/plugins/{id}/invoke", "plugin_invoke"),
    ("put", "/assistant/settings", "assistant_settings_set"),
    ("post", "/assistant/download", "assistant_download"),
    ("post", "/voice/install", "voice_install"),
    ("post", "/voice/select", "voice_select"),
    ("post", "/voice/remove", "voice_remove"),
    ("post", "/assistant/history", "assistant_work_history"),
    ("post", "/assistant/action", "assistant_action"),
    ("get", "/works/{id}/similar", "works_similar"),
    ("get", "/timings", "studio_timings"),
    ("get", "/jobs", "jobs_list"),
    ("get", "/runs", "runs_list"),
    ("get", "/grids/{id}/picture", "grid_image"),
    ("get", "/region/review", "region_review_list"),
    ("get", "/projects", "projects_list"),
    ("get", "/projects/{pid}/documents/{id}", "document_get"),
    ("get", "/prompts/history", "prompt_history"),
    ("get", "/works", "works_list"),
    ("get", "/works/duplicates", "works_duplicates_list"),
    (
        "get",
        "/works/duplicates/readiness",
        "works_duplicates_readiness_status",
    ),
    ("get", "/works/prompts", "works_prompts_list"),
    (
        "get",
        "/works/prompts/similar",
        "work_prompt_groups_similar",
    ),
    ("get", "/catalog/search", "catalog_search"),
    ("get", "/catalog/entry", "catalog_entry"),
    ("get", "/catalog/peek", "catalog_peek"),
    ("get", "/assets", "assets_list"),
    ("get", "/assets/{id}/updates", "asset_updates"),
    ("get", "/prompts/wildcards", "wildcards_list"),
    ("get", "/prompts/wildcards/one", "wildcard_get"),
    (
        "get",
        "/prompts/wildcards/civitai",
        "wildcards_civitai_search",
    ),
    ("get", "/prompts/styles", "styles_list"),
    ("get", "/prompts/styles/export", "styles_export"),
    ("get", "/prompts/random", "prompt_random"),
];

fn without(schema: &mut Value, name: &str) {
    if let Some(required) = schema.get_mut("required").and_then(Value::as_array_mut) {
        required.retain(|key| key != name);
    }
    if let Some(fields) = schema.get_mut("properties").and_then(Value::as_object_mut) {
        fields.remove(name);
    }
}

fn rename(schema: &mut Value, from: &str, to: &str) {
    if let Some(field) = schema["properties"]
        .as_object_mut()
        .and_then(|p| p.remove(from))
    {
        schema["properties"][to] = field;
        if let Some(required) = schema.get_mut("required").and_then(Value::as_array_mut) {
            for key in required {
                if key.as_str() == Some(from) {
                    *key = json!(to);
                }
            }
        }
    }
}

fn approval() -> Value {
    json!({"type":"object","required":["quote_id","amount_microusd","seed"],"properties":{
        "quote_id":{"type":"string","format":"uuid"},"amount_microusd":{"type":"integer","minimum":0},
        "seed":{"type":"integer","minimum":0}
    }})
}

fn recipe(mut schema: Value, path: &str) -> Value {
    let mut props = schema["properties"].take();
    let fields = props.as_object_mut().expect("image tool properties");
    fields.retain(|name, _| {
        !["source_", "mask_", "reference_", "extend_"]
            .iter()
            .any(|prefix| name.starts_with(*prefix))
            && !matches!(name.as_str(), "strength" | "upscale_factor")
    });
    let picture = json!({"type":"object","additionalProperties":false,
        "oneOf":[{"required":["work"]},{"required":["input"]}],
        "properties":{"work":{"type":"string"},"input":{"type":"string"}}});
    props["mask"] = picture.clone();
    props["source"] = picture.clone();
    props["source"]["properties"]["strength"] = json!({"type":"number","minimum":0,"maximum":1});
    props["source"]["properties"]["of"] = json!({"type":"string"});
    props["source"]["properties"]["preserve_alpha"] = json!({"type":"boolean"});
    props["references"] = json!({"type":"array","items":picture});
    props["upscale"] =
        json!({"type":"object","required":["factor"],"properties":{"factor":{"type":"integer"}}});
    let pixels = json!({"type":"integer","minimum":0});
    props["extend"] = json!({"type":"object","properties":{"left":pixels,"right":pixels,"top":pixels,"bottom":pixels}});
    props["extend_context"] = pixels;
    props["project"] = json!({"type":"string"});
    if path != "/tasks/plan" {
        props["first"] = json!({"type":"boolean"});
    }
    if path == "/tasks" {
        props["cloud_approval"] = approval();
    }
    props["loras"] = json!({"type":"array","items":{"type":"object","required":["asset"],
        "properties":{"asset":{"type":"string"},"weight":{"type":"number","minimum":-4,"maximum":4}}}});
    json!({"type":"object","not":{"required":["kind"]},"properties":props,"required":["model"],"allOf":[
        {"if":{"required":["operation"],"properties":{"operation":{"enum":["refine","fill","edit","upscale","extend"]}}},
         "then":{"required":["source"]}},
        {"if":{"required":["operation"],"properties":{"operation":{"const":"fill"}}},"then":{"required":["mask"]}}
    ]})
}

fn wire_schema(path: &str, mut schema: Value) -> Value {
    for field in path
        .split('/')
        .filter_map(|p| p.strip_prefix('{')?.strip_suffix('}'))
    {
        without(&mut schema, if field == "bid" { "board_id" } else { field });
    }
    match path {
        "/jobs/{job_id}/move" | "/tasks/{id}/move" => {
            without(&mut schema, "position");
            schema["properties"]["to"] =
                json!({"oneOf":[{"enum":["top","up","down"]},{"type":"integer","minimum":0}]});
        }
        "/tasks" | "/tasks/plan" | "/cloud/quote" => return recipe(schema, path),
        "/region/edit" | "/region/quote" => {
            schema["properties"]["first"] = json!({"type":"boolean"});
            if path == "/region/edit" {
                schema["properties"]["cloud_approval"] = approval();
            }
        }
        "/catalog/install" => {
            rename(&mut schema, "name", "file");
            rename(&mut schema, "names", "files");
            schema["properties"]["file"] = json!({"type":"string","minLength":1});
            schema["properties"]["files"] =
                json!({"type":"array","minItems":1,"items":{"type":"string","minLength":1}});
            schema["oneOf"] = json!([{"required":["file"]},{"required":["files"]}]);
        }
        "/catalog/entry" => {
            schema["properties"]["view"] = json!({"type":"string","enum":["preview","example"],"description":"Both views require version and a zero-based example index."});
            schema["properties"]["version"] = json!({"type":"string"});
            schema["properties"]["example"] = json!({"type":"integer","minimum":0});
        }
        "/catalog/search" => rename(&mut schema, "families", "family"),
        "/catalog/peek" => rename(&mut schema, "name", "file"),
        "/engine/openrouter/settings" => rename(&mut schema, "key", "api_key"),
        "/families/install" => {
            schema["oneOf"] = json!([{"required":["family"]},{"required":["set"]}])
        }
        _ => {}
    }
    schema
}

fn operation<'a>(doc: &'a mut Value, method: &str, path: &str) -> Result<&'a mut Value, String> {
    doc["paths"]
        .get_mut(path)
        .and_then(|p| p.get_mut(method))
        .ok_or_else(|| format!("OpenAPI: no {method} {path}"))
}

fn body(op: &mut Value, schema: Value, required: bool) {
    op["requestBody"] =
        json!({"required":required,"content":{"application/json":{"schema":schema}}});
}

fn query(op: &mut Value, schema: &Value) {
    let required = schema["required"].as_array();
    let mut params = vec![];
    if let Some(fields) = schema["properties"].as_object() {
        for (name, shape) in fields {
            let required = required.is_some_and(|keys| keys.iter().any(|key| key == name.as_str()));
            let mut parameter =
                json!({"in":"query","name":name,"required":required,"schema":shape});
            if shape["type"] == "array" {
                parameter["style"] = json!("form");
                parameter["explode"] = json!(true);
            }
            params.push(parameter);
        }
    }
    if !params.is_empty() {
        op["parameters"] = Value::Array(params);
    }
}

pub(super) fn describe(mut doc: Value) -> Result<Value, String> {
    let tools = crate::app::tools::tools();
    for &(method, path, name) in BINDINGS {
        let tool = tools
            .iter()
            .find(|t| t.name == name)
            .ok_or_else(|| format!("OpenAPI: missing schema for {name}"))?;
        let schema = wire_schema(path, (tool.schema)());
        let op = operation(&mut doc, method, path)?;
        if method == "get" {
            query(op, &schema);
        } else {
            body(
                op,
                schema,
                !matches!(path, "/voice/install" | "/plugins/{id}"),
            );
        }
    }
    // /tasks accepts recorded edit recipes as well as new generation requests.
    // Replay payloads use their *saved* field names, not the live editor controls.
    let saved = |path: &str| {
        doc["paths"][path]["post"]["requestBody"]["content"]["application/json"]["schema"].clone()
    };
    let mut region = saved("/region/edit");
    let mut upscale = saved("/upscale");
    without(&mut upscale, "tile_recipe");
    without(&mut upscale, "pid");
    let mut zones = json!({"type":"object","required":["source_work","settings","zones","min_score"],
        "properties":{"source_work":{"type":"string"},"settings":{"type":"object"},"zones":{"type":"array","items":{"type":"object"}},
        "min_score":{"type":"number"},"iou":{"type":["number","null"]},"class_options":{"type":["object","null"]}}});
    for (schema, kind) in [
        (&mut region, "region_edit"),
        (&mut upscale, "image_upscale"),
        (&mut zones, "image_detail_zones"),
    ] {
        schema["properties"]["kind"] = json!({"const":kind});
        schema["properties"]["project"] = json!({"type":"string"});
        schema["properties"]["first"] = json!({"type":"boolean"});
        schema["properties"]["count"] = json!({"const":1});
        schema["properties"]["seed"] = json!({"type":"integer","minimum":0});
        schema["required"]
            .as_array_mut()
            .ok_or("Missing replay requirements")?
            .push(json!("kind"));
    }
    let recipe = saved("/tasks");
    let replay = json!({"type":"object","required":["kind","work_id"],"additionalProperties":false,
        "properties":{"kind":{"const":"image_upscale_replay"},"work_id":{"type":"string"},"first":{"type":"boolean"},"project":{"type":"string"}}});
    body(
        operation(&mut doc, "post", "/tasks")?,
        json!({"oneOf":[recipe,region,upscale,zones,replay]}),
        true,
    );
    let text = json!({"type":"string"});
    let flag = json!({"type":"boolean"});
    let number = json!({"type":"integer","minimum":0});
    let object = |props: Value, required: &[&str]| json!({"type":"object","properties":props,"required":required});
    let draft = object(
        json!({"kind":text,"what":text,"steps":text,"expected":text,"ui_lang":text,"attach_log":flag}),
        &["kind", "what"],
    );
    for path in ["/v1/problem/preview", "/v1/problem/report"] {
        body(operation(&mut doc, "post", path)?, draft.clone(), true);
    }
    body(
        operation(&mut doc, "patch", "/projects/{pid}")?,
        json!({"type":"object",
        "properties":{"name":text,"pinned":flag},"anyOf":[{"required":["name"]},{"required":["pinned"]}]}),
        true,
    );
    body(
        operation(&mut doc, "post", "/setup/cancel")?,
        object(json!({"expectedJobId":text}), &[]),
        false,
    );
    body(
        operation(&mut doc, "post", "/voice/start")?,
        object(json!({"device":text}), &[]),
        false,
    );
    body(
        operation(&mut doc, "post", "/journal")?,
        object(
            json!({"source":text,"tone":text,"verb":text,
        "kind":text,"target":text,"text":text}),
            &[],
        ),
        true,
    );
    body(
        operation(&mut doc, "post", "/works/{id}/convert")?,
        object(
            json!({"format":{"type":"string","enum":["jxl","jph","webp"]}}),
            &["format"],
        ),
        true,
    );
    let inputs = operation(&mut doc, "post", "/inputs")?;
    for mime in [
        "application/octet-stream",
        "image/png",
        "image/jpeg",
        "image/webp",
    ] {
        inputs["requestBody"]["content"][mime] =
            json!({"schema":{"type":"string","format":"binary"}});
    }
    let messages = json!({"type":"array","items":object(json!({"role":text,"content":text}),&["role","content"])});
    let chat = operation(&mut doc, "post", "/assistant/chat")?;
    body(
        chat,
        object(
            json!({"messages":messages,"work_id":text,"image_data_url":text,"language":text,"text_only":flag}),
            &["messages"],
        ),
        true,
    );
    chat["responses"]["200"] =
        json!({"description":"Assistant events","content":{"text/event-stream":{}}});
    body(
        operation(&mut doc, "post", "/mcp/agent-llm")?,
        object(
            json!({"messages":{"type":"array","items":{"type":"object"}},"response_format":{"type":"object"}}),
            &["messages"],
        ),
        true,
    );
    body(
        operation(&mut doc, "post", "/mcp/window/result")?,
        object(json!({"id":text,"error":text,"result":{}}), &["id"]),
        true,
    );
    body(
        operation(&mut doc, "post", "/mcp")?,
        object(
            json!({"id":{},"jsonrpc":{"const":"2.0"},"method":text,"params":{"type":"object"}}),
            &["jsonrpc", "method"],
        ),
        true,
    );
    for (method, path, props) in [
        (
            "post",
            "/tasks/plan",
            json!({"selection":{"type":"integer","enum":[0,1]}}),
        ),
        (
            "get",
            "/jobs/{job_id}/preview",
            json!({"frame":{"type":"integer","minimum":1},"raw":{"type":"integer","minimum":1},"frames":{"const":true}}),
        ),
        ("get", "/jobs/{job_id}", json!({"wait":number})),
        ("get", "/works/{id}/thumb", json!({"width":number})),
        (
            "get",
            "/works/{id}/file",
            json!({"format":{"type":"string","enum":["png","webp","jpg","jph","jxl"]},"quality":number,"original":flag,"with_params":flag}),
        ),
        (
            "get",
            "/assets/{id}/examples/{n}",
            json!({"size":{"type":"string","enum":["thumb","full"]}}),
        ),
        (
            "get",
            "/assets/{id}/cover",
            json!({"size":{"type":"string","enum":["thumb","full"]}}),
        ),
    ] {
        query(operation(&mut doc, method, path)?, &object(props, &[]));
    }
    operation(&mut doc, "get", "/catalog/entry")?["responses"]["200"] = json!({"description":"Catalogue entry or example metadata; preview returns JPEG",
            "content":{"application/json":{"schema":{"type":"object"}},"image/jpeg":{"schema":{"type":"string","format":"binary"}}}});
    Ok(doc)
}
