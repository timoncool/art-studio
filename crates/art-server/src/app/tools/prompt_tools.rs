//! The words of a prompt as tools: what a task would write, the wildcards and the styles.

use axum::http::Method;
use serde_json::{json, Value};

use super::{body_without, get, given, id_only, ids, object, post, query, segment, send, text, Tool};

fn written_properties() -> Value {
    json!({
        "prompt": { "type": "string", "description": "the prompt as typed, with its syntax" },
        "negative": { "type": "string", "description": "the negative prompt as typed" },
        "styles": { "type": "array", "items": { "type": "string" }, "description": "ids of styles (styles_list) put around the prompt, the first innermost" },
        "model": { "type": "string", "description": "the model the text is written for; one that takes no negative prompt leaves out the negative parts of the styles and the answer names those styles in negative_dropped. Without it the text is written as for a model that takes a negative prompt" },
        "guidance": { "type": "number", "description": "CFG override for the model. At 1, the style’s negative text is left out. If absent, style settings and then the model default apply." },
        "seed": { "type": "integer", "minimum": 0, "description": "the seed whose text is asked for; a new one when absent, answered back" },
    })
}

fn style_properties() -> Value {
    json!({
        "name": { "type": "string", "description": "the style's name; not another style's, whatever the case" },
        "prompt": { "type": "string", "description": "the style's text: {prompt} is where the typed prompt goes; without it the text follows the prompt after a comma" },
        "negative": { "type": "string", "description": "the style's negative part, with {prompt} for the typed negative prompt the same way" },
        "params": { "type": "object", "description": "settings that fill what a recipe leaves out: width, height, steps, guidance, sampler, scheduler" },
        "loras": { "type": "array", "items": { "type": "object" }, "description": "LoRAs of the style: not taken yet, a style with one is refused (style_loras_unsupported)" },
    })
}

pub(super) fn tools() -> Vec<Tool> {
    vec![
        // ---------------------------------------------------------------- the text of a task
        Tool {
            name: "prompt_compose",
            description: "The final text of a prompt for one seed, nothing queued: the styles put around it, then the syntax written out - {a|b} chooses, {2::a|b} weighs, {2$$a|b|c} takes several, __name__ takes a line of a wildcard, ${v={a|b}} keeps a choice for ${v} (${v:x} has a default), __name(v=literal)__ calls a wildcard with parameters, # or // after a space starts a comment. The same seed always gives the same text. Answers seed, prompt, negative and template (what was typed, comments out; absent when the text is the typed one). A fault is refused with its code and its position (position, line, column, counted in characters).",
            schema: || object(written_properties(), &["prompt"]),
            call: |args| post("/prompts/compose".into(), body_without(args, &[])),
        },
        Tool {
            name: "prompt_variants",
            description: "How many different texts a prompt makes (total, counted up to 10000, capped true when there are more) and a numbered list of them: mode all (default) lists the first ones in a fixed order, as image_create with variants all makes them; mode random draws count texts from the seeds that follow seed. first (20, up to 200) and count (8, up to 200) say how many are listed.",
            schema: || {
                let mut properties = written_properties();
                properties["mode"] = json!({ "type": "string", "enum": ["all", "random"] });
                properties["first"] = json!({ "type": "integer", "minimum": 1, "maximum": 200 });
                properties["count"] = json!({ "type": "integer", "minimum": 1, "maximum": 200 });
                object(properties, &["prompt"])
            },
            call: |args| post("/prompts/variants".into(), body_without(args, &[])),
        },
        Tool {
            name: "prompt_examples",
            description: "Read the current local dice examples from prompts/examples.txt. One UTF-8 prompt per line.",
            schema: super::nothing,
            call: |_| get("/prompts/examples".into()),
        },
        Tool {
            name: "prompt_random",
            description: "Ready prompts to start from (count of them, 1 to 8) and prompts that use the syntax and need no wildcard, in a language: the window's by default (en, ru, zh, es, fr, pt).",
            schema: || object(json!({ "lang": { "type": "string", "enum": ["en", "ru", "zh", "es", "fr", "pt"] }, "count": { "type": "integer", "minimum": 1, "maximum": 8 } }), &[]),
            call: |args| get(format!("/prompts/random{}", query(&[("lang", given(args, "lang")), ("count", given(args, "count"))]))),
        },
        // ---------------------------------------------------------------- wildcards
        Tool {
            name: "wildcards_list",
            description: "The wildcards: name (folders joined with /, lowercase) and how many values each has. text keeps those whose name or a value holds it; limit is 500 by default (2000 at most); total is how many match.",
            schema: || object(json!({ "text": { "type": "string" }, "limit": { "type": "integer", "minimum": 1, "maximum": 2000 } }), &[]),
            call: |args| get(format!("/prompts/wildcards{}", query(&[("text", given(args, "text")), ("limit", given(args, "limit"))]))),
        },
        Tool {
            name: "wildcard_get",
            description: "One wildcard with its values as they are kept: a value is a text, `2::text` weighs it, and it may use the syntax of a prompt.",
            schema: || id_only("name", "the wildcard's name, as __name__ writes it"),
            call: |args| get(format!("/prompts/wildcards/one{}", query(&[("name", Some(text(args, "name")?))]))),
        },
        Tool {
            name: "wildcard_put",
            description: "Create a wildcard or replace the values of the one that has the name. Values are trimmed, empty ones dropped, each must read as a prompt and none may start with # or // (write \\# to mean the character). A name is letters, digits, - and _ in segments joined by /; it is kept lowercase. Answers name, count and whether it was created.",
            schema: || object(json!({ "name": { "type": "string" }, "values": ids("the values, one text each") }), &["name", "values"]),
            call: |args| send(Method::PUT, "/prompts/wildcards/one".into(), json!({ "name": text(args, "name")?, "values": args.get("values").cloned().unwrap_or_default() })),
        },
        Tool {
            name: "wildcards_delete",
            description: "Move wildcards to the system's recycle bin by name (several at once): answers deleted and missing - names there was nothing under.",
            schema: || object(json!({ "names": ids("wildcard names") }), &["names"]),
            call: |args| post("/prompts/wildcards/delete".into(), json!({ "names": args.get("names").cloned().unwrap_or_default() })),
        },
        Tool {
            name: "wildcards_import",
            description: "Take wildcards from a file, zip archive, folder on this computer, or URL (GitHub repo/file, Hugging Face, Civitai): txt is one value per line, yaml and json are a list (named by the file) or names that hold lists (nested names are joined with /); a subfolder is a folder of names. conflict says what to do with a name that is taken: skip (default), replace or keep_both (the new one gets -2, -3). Answers created, replaced, skipped, renamed, failed (file, name, code, detail) and ignored (files of other kinds).",
            schema: || {
                object(
                    json!({ "path": { "type": "string", "description": "a file, zip or folder" }, "url": { "type": "string", "description": "a GitHub, Hugging Face or Civitai URL" }, "conflict": { "type": "string", "enum": ["skip", "replace", "keep_both"] } }),
                    &[],
                )
            },
            call: |args| post("/prompts/wildcards/import".into(), body_without(args, &[])),
        },
        Tool {
            name: "wildcards_civitai_search",
            description: "Search Civitai for downloadable wildcard packs.",
            schema: || {
                object(
                    json!({ "query": { "type": "string", "description": "search query" }, "page": { "type": "integer", "minimum": 1 } }),
                    &[],
                )
            },
            call: |args| get(format!("/prompts/wildcards/civitai{}", query(&[("query", given(args, "query")), ("page", given(args, "page"))]))),
        },
        // ---------------------------------------------------------------- styles
        Tool {
            name: "styles_list",
            description: "The styles: eighteen shipped with the program (builtin true; they can be liked and previewed, not changed) and the person's own. Each has id, name, prompt, negative, params, favorite, has_cover, cover (the model and subject the cover was rendered with) preview_job while its cover is being made and preview_error (job, code, detail) when the last preview ended without a cover. text narrows by name or text; favorites true keeps the liked ones.",
            schema: || object(json!({ "text": { "type": "string" }, "favorites": { "type": "boolean" } }), &[]),
            call: |args| get(format!("/prompts/styles{}", query(&[("text", given(args, "text")), ("favorites", given(args, "favorites"))]))),
        },
        Tool {
            name: "style_get",
            description: "One style as styles_list shows it.",
            schema: || id_only("id", "style id (styles_list)"),
            call: |args| get(format!("/prompts/styles/{}", segment(&text(args, "id")?))),
        },
        Tool {
            name: "style_create",
            description: "Make a style: text that wraps a prompt when pictures are queued, so the prompt field is never changed. from_work takes the text, negative part and settings of a work (works_list) to start from; what is given beside it wins.",
            schema: || {
                let mut properties = style_properties();
                properties["from_work"] = json!({ "type": "string", "description": "a work id: its text and settings become the style's" });
                object(properties, &["name"])
            },
            call: |args| post("/prompts/styles".into(), body_without(args, &[])),
        },
        Tool {
            name: "style_update",
            description: "Change the fields of a style that are given. A style shipped with the program takes only favorite; negative null takes the negative part away. Answers the style.",
            schema: || {
                let mut properties = style_properties();
                properties["id"] = json!({ "type": "string", "description": "style id" });
                properties["favorite"] = json!({ "type": "boolean" });
                object(properties, &["id"])
            },
            call: |args| send(Method::PATCH, format!("/prompts/styles/{}", segment(&text(args, "id")?)), body_without(args, &["id"])),
        },
        Tool {
            name: "style_delete",
            description: "Delete a style of the person's; its cover goes to the system's recycle bin. A style shipped with the program cannot be deleted.",
            schema: || id_only("id", "style id"),
            call: |args| send(Method::DELETE, format!("/prompts/styles/{}", segment(&text(args, "id")?)), json!({})),
        },
        Tool {
            name: "style_image",
            description: "The cover of a style as an image to look at: the picture of the style rendered on the common subject. A style without one answers no_cover; make it with style_render_preview.",
            schema: || id_only("id", "style id"),
            call: |args| get(format!("/prompts/styles/{}/cover", segment(&text(args, "id")?))),
        },
        Tool {
            name: "style_render_preview",
            description: "Queue one picture of a style on a common subject with a model (image_models), the way image_create would; when its job is done the picture becomes the style's cover (style_image). Answers the task and its job: studio_wait job_id. The cover is kept by the running studio, so a restart before the job ends loses it. subject changes the common subject.",
            schema: || {
                object(
                    json!({
                        "id": { "type": "string", "description": "style id" },
                        "model": { "type": "string", "description": "a model id from image_models" },
                        "subject": { "type": "string" },
                        "seed": { "type": "integer", "minimum": 0 },
                        "width": { "type": "integer" },
                        "height": { "type": "integer" },
                        "steps": { "type": "integer", "minimum": 1 },
                    }),
                    &["id", "model"],
                )
            },
            call: |args| post(format!("/prompts/styles/{}/preview", segment(&text(args, "id")?)), body_without(args, &["id"])),
        },
        Tool {
            name: "styles_import",
            description: "Take styles from a csv file (A1111's styles.csv: name, prompt, negative_prompt) or a json file (SwarmUI presets or style objects) on disk or from a URL. A name that is taken is skipped. Answers created, skipped and failed.",
            schema: || object(json!({ "path": { "type": "string", "description": "a csv or json file on this computer" }, "url": { "type": "string", "description": "a direct or GitHub/Hugging Face URL" } }), &[]),
            call: |args| post("/prompts/styles/import".into(), body_without(args, &[])),
        },
        Tool {
            name: "styles_export",
            description: "The person's own styles as text: csv (A1111's columns, the default) or json. Answers format, count and text.",
            schema: || object(json!({ "format": { "type": "string", "enum": ["csv", "json"] } }), &[]),
            call: |args| get(format!("/prompts/styles/export{}", query(&[("format", given(args, "format"))]))),
        },
    ]
}
