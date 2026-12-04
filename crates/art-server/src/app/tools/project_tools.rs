//! Projects as tools: the list, one project, its settings and boards, and the history of prompts.

use axum::http::Method;
use serde_json::{json, Value};

use super::{body_without, get, given, id_only, object, pid, post, query, segment, send, text, Tool};

fn board_id() -> Value {
    json!({ "type": "string", "description": "board id from project_get" })
}

fn project_path(args: &Value) -> Result<String, String> {
    Ok(format!("/projects/{}", segment(&text(args, "pid")?)))
}

fn document_path(args: &Value) -> Result<String, String> {
    Ok(format!("{}/documents/{}", project_path(args)?, segment(&text(args, "id")?)))
}

fn canvas_schema() -> Value {
    let media = json!({ "oneOf": [
        object(json!({ "hash": { "type": "string", "pattern": "^[a-f0-9]{64}$" } }), &["hash"]),
        object(json!({ "input_id": { "type": "string", "pattern": "^[a-f0-9]{32}$" } }), &["input_id"]),
    ] });
    let mut canvas = object(json!({
        "width": { "type": "integer", "minimum": 1 },
        "height": { "type": "integer", "minimum": 1 },
        "resolution": { "type": ["array", "null"], "minItems": 2, "maxItems": 2, "items": { "type": "integer", "minimum": 0 } },
        "merged": media.clone(),
        "stack": { "type": "array", "items": { "$ref": "#/properties/document/$defs/node" } },
        "work_ids": { "type": "array", "items": { "type": "string" }, "uniqueItems": true },
        "edit_metadata": { "type": "object" },
    }), &["width", "height", "merged", "stack"]);
    canvas["$defs"] = json!({ "node": { "oneOf": [
        object(json!({
            "kind": { "enum": ["layer"] }, "name": { "type": "string" },
            "x": { "type": "integer" }, "y": { "type": "integer" },
            "opacity": { "type": "number", "minimum": 0, "maximum": 1 },
            "visible": { "type": "boolean" }, "op": { "type": "string" }, "png": media,
        }), &["kind", "name", "x", "y", "opacity", "visible", "op", "png"]),
        object(json!({
            "kind": { "enum": ["stack"] }, "name": { "type": "string" },
            "opacity": { "type": "number", "minimum": 0, "maximum": 1 },
            "visible": { "type": "boolean" }, "op": { "type": "string" }, "isolated": { "type": "boolean" },
            "children": { "type": "array", "items": { "$ref": "#/properties/document/$defs/node" } },
        }), &["kind", "name", "opacity", "visible", "op", "isolated", "children"]),
    ] } });
    canvas
}

pub(super) fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "projects_list",
            description: "The projects: id, name, times (created_at, opened_at, changed_at, Unix seconds), pinned, revision, boards (how many), running (pictures being made), group (pinned, today, week or earlier) and, for a project that does not open, broken with its code and what to do. Pinned first, then by group, inside a group by sort. continue names the project opened last that opens; total counts the matches before limit.",
            schema: || {
                object(
                    json!({
                        "q": { "type": "string", "description": "words in the name" },
                        "sort": { "type": "string", "enum": ["opened", "changed", "created", "name"], "description": "opened by default; dates newest first, names A to Z" },
                        "limit": { "type": "integer", "minimum": 1 },
                    }),
                    &[],
                )
            },
            call: |args| get(format!("/projects{}", query(&[("q", given(args, "q")), ("sort", given(args, "sort")), ("limit", given(args, "limit"))]))),
        },
        Tool {
            name: "project_create",
            description: "Make a project: a folder with its settings, prompt history and boards. An empty name takes the next default name (Project 1, Project 2 ...). Answers the project with its id.",
            schema: || object(json!({ "name": { "type": "string", "description": "at most 120 characters" } }), &[]),
            call: |args| post("/projects".into(), body_without(args, &[])),
        },
        Tool {
            name: "project_get",
            description: "One project whole: name, times, pinned, settings (the form values it overrides), prompt_history (newest first), boards (id, name, works in order), revision and author (window, agent or api) of the last save. A project that does not open is refused with its code and what to do.",
            schema: || id_only("pid", "project id (projects_list)"),
            call: |args| get(project_path(args)?),
        },
        Tool {
            name: "project_open",
            description: "Mark a project as opened now: it moves up the list and becomes what continue names. It changes no revision. Answers the project.",
            schema: || id_only("pid", "project id (projects_list)"),
            call: |args| post(format!("{}/open", project_path(args)?), json!({})),
        },
        Tool {
            name: "project_update",
            description: "Save a project's own settings: settings replaces the whole set of form values the project overrides, name renames it. Answers the project with its new revision.",
            schema: || {
                object(
                    json!({ "pid": pid(), "name": { "type": "string" }, "settings": { "type": "object", "description": "the form values of the project, by key; the whole set, not a change" } }),
                    &["pid"],
                )
            },
            call: |args| send(Method::PUT, project_path(args)?, body_without(args, &["pid"])),
        },
        Tool {
            name: "project_rename",
            description: "Rename a project (at most 120 characters). Answers the project.",
            schema: || object(json!({ "pid": pid(), "name": { "type": "string" } }), &["pid", "name"]),
            call: |args| send(Method::PATCH, project_path(args)?, json!({ "name": text(args, "name")? })),
        },
        Tool {
            name: "project_pin",
            description: "Pin a project to the top of the list (pinned true) or let it go (false). Answers the project.",
            schema: || object(json!({ "pid": pid(), "pinned": { "type": "boolean" } }), &["pid", "pinned"]),
            call: |args| send(Method::PATCH, project_path(args)?, json!({ "pinned": args.get("pinned").and_then(Value::as_bool).ok_or("'pinned' is required (true or false)")? })),
        },
        Tool {
            name: "project_delete",
            description: "Move a project's folder to the system recycle bin: the pictures stay in the library, project_restore takes the folder back. A project whose pictures are being made is refused (project_busy).",
            schema: || id_only("pid", "project id (projects_list)"),
            call: |args| send(Method::DELETE, project_path(args)?, json!({})),
        },
        Tool {
            name: "project_restore",
            description: "Take the project deleted last under this id back from the recycle bin. Refused when the id is in use or the bin no longer has it; on macOS the Bin's Put Back does it.",
            schema: || id_only("pid", "the id of the deleted project"),
            call: |args| post(format!("{}/restore", project_path(args)?), json!({})),
        },
        Tool {
            name: "project_duplicate",
            description: "Copy a project with its pictures: the new project gets the settings, prompt history and boards of this one, and a copy of every picture of it (the works stamped with it and those its boards name) as new works of the copy. The original and its pictures do not change. name defaults to '<name> (copy)'. Answers {project, works (how many pictures were copied), missing (board entries whose picture the library no longer has)}.",
            schema: || object(json!({ "pid": pid(), "name": { "type": "string", "description": "at most 120 characters" } }), &["pid"]),
            call: |args| post(format!("{}/duplicate", project_path(args)?), body_without(args, &["pid"])),
        },
        Tool {
            name: "project_export",
            description: "Pack a project and its pictures into one file (a zip) on this computer. path is a full path of the file to write, or of a folder, which gets <project id>.art-project.zip. A file that exists is never overwritten (project_export_exists). Answers {path, works, missing}.",
            schema: || object(json!({ "pid": pid(), "path": { "type": "string", "description": "full path of the file or of an existing folder" } }), &["pid", "path"]),
            call: |args| post(format!("{}/export", project_path(args)?), body_without(args, &["pid"])),
        },
        Tool {
            name: "project_import",
            description: "Make a new project from a file project_export wrote, with its pictures as new works; importing the same file twice makes two projects. A file that is not a project of this program, is damaged or is of a newer format is refused (project_archive_unreadable or project_archive_invalid) and nothing is made. Answers {project, works, missing}.",
            schema: || object(json!({ "path": { "type": "string", "description": "full path of the file" } }), &["path"]),
            call: |args| post("/projects/import".into(), body_without(args, &[])),
        },
        Tool {
            name: "project_board_create",
            description: "Add a named board (an ordered list of works) to a project, with works already on it. Answers the board and the project.",
            schema: || {
                object(
                    json!({ "pid": pid(), "name": { "type": "string" }, "works": { "type": "array", "items": { "type": "string" }, "description": "work ids (works_list), in order" } }),
                    &["pid", "name"],
                )
            },
            call: |args| post(format!("{}/boards", project_path(args)?), body_without(args, &["pid"])),
        },
        Tool {
            name: "project_board_update",
            description: "Change a board: name renames it, add puts works at its end (a work already there stays where it is), remove takes works off (one that is not there is skipped), order is the whole new order - every work of the board once, after add and remove. Answers the project.",
            schema: || {
                object(
                    json!({
                        "pid": pid(),
                        "board_id": board_id(),
                        "name": { "type": "string" },
                        "add": { "type": "array", "items": { "type": "string" }, "description": "work ids" },
                        "remove": { "type": "array", "items": { "type": "string" }, "description": "work ids" },
                        "order": { "type": "array", "items": { "type": "string" }, "description": "every work id of the board once, in the new order" },
                    }),
                    &["pid", "board_id"],
                )
            },
            call: |args| send(Method::PATCH, format!("{}/boards/{}", project_path(args)?, segment(&text(args, "board_id")?)), body_without(args, &["pid", "board_id"])),
        },
        Tool {
            name: "project_board_delete",
            description: "Delete a board of a project; its works stay in the library. Answers the project.",
            schema: || object(json!({ "pid": pid(), "board_id": board_id() }), &["pid", "board_id"]),
            call: |args| send(Method::DELETE, format!("{}/boards/{}", project_path(args)?, segment(&text(args, "board_id")?)), json!({})),
        },
        Tool {
            name: "document_open",
            description: "Open a library work in a canvas, import an OpenRaster file, or create a transparent blank canvas with no layers or linked work. Pass exactly one of work_id, ora_base64, or blank. A blank canvas without pid gets a new project. By default, a loose work gets a project if needed and reopening a work reuses its canvas. Set new_project=true only with work_id and without pid: each call creates a separate project with the original picture as its first layer.",
            schema: || {
                let mut blank = object(json!({
                    "width": { "type": "integer", "minimum": 1, "maximum": 32768 },
                    "height": { "type": "integer", "minimum": 1, "maximum": 32768 },
                }), &["width", "height"]);
                blank["additionalProperties"] = json!(false);
                blank["description"] = json!("Canvas dimensions in pixels; width × height must not exceed 33,554,432 pixels.");
                let mut schema = object(json!({
                    "pid": pid(), "work_id": { "type": "string" }, "ora_base64": { "type": "string" },
                    "blank": blank,
                    "new_project": { "type": "boolean", "default": false },
                }), &[]);
                schema["oneOf"] = json!([
                    { "required": ["work_id"] }, { "required": ["ora_base64"] }, { "required": ["blank"] },
                ]);
                schema["not"] = json!({
                    "required": ["new_project"],
                    "properties": { "new_project": { "const": true } },
                    "anyOf": [{ "required": ["pid"] }, { "required": ["ora_base64"] }, { "required": ["blank"] }],
                });
                schema
            },
            call: |args| post("/documents".into(), body_without(args, &[])),
        },
        Tool {
            name: "document_get",
            description: "Read a canvas descriptor and its retained steps and recovery points. Optional step selects a snapshot without changing the head. For large replies, request each zero-based part, concatenate chunks with the same digest in order, then parse the JSON.",
            schema: || object(json!({
                "pid": pid(), "id": { "type": "string" }, "step": { "type": "string" },
                "part": { "type": "integer", "minimum": 0, "default": 0 },
            }), &["pid", "id"]),
            call: |args| get(format!("{}{}", document_path(args)?, query(&[
                ("step", given(args, "step")), ("part", given(args, "part").or_else(|| Some("0".into()))),
            ]))),
        },
        Tool {
            name: "document_save",
            description: "Save a complete canvas snapshot based on its current head. Clear and discard require an explicit save (omit autosave or set it to false) and save a recovery point of the previous head. Autosave waits for the durable save or reports that a newer snapshot superseded it.",
            schema: || object(json!({
                "pid": pid(), "id": { "type": "string" }, "base_step": { "type": "string" },
                "document": canvas_schema(), "reason": { "type": "string", "enum": ["edit", "clear", "discard"] },
                "autosave": { "type": "boolean", "default": false },
            }), &["pid", "id", "base_step", "document", "reason"]),
            call: |args| send(Method::PUT, document_path(args)?, body_without(args, &["pid", "id"])),
        },
        Tool {
            name: "document_checkout",
            description: "Move the canvas head to an existing step or recovery point. Optionally set prune_history=true to explicitly discard all other steps and recovery points for this canvas and free history space.",
            schema: || object(json!({
                "pid": pid(), "id": { "type": "string" }, "step": { "type": "string" },
                "prune_history": { "type": "boolean", "default": false },
            }), &["pid", "id", "step"]),
            call: |args| post(format!("{}/checkout", document_path(args)?), body_without(args, &["pid", "id"])),
        },
        Tool {
            name: "document_media",
            description: "Read a PNG by hash only if the canvas still references it.",
            schema: || object(json!({ "pid": pid(), "id": { "type": "string" }, "hash": { "type": "string" } }), &["pid", "id", "hash"]),
            call: |args| get(format!("{}/media/{}", document_path(args)?, segment(&text(args, "hash")?))),
        },
        Tool {
            name: "document_export",
            description: "Export the head or a retained step as OpenRaster. path must be an absolute .ora file path that does not exist.",
            schema: || object(json!({ "pid": pid(), "id": { "type": "string" }, "path": { "type": "string" }, "step": { "type": "string" } }), &["pid", "id", "path"]),
            call: |args| post(format!("{}/export", document_path(args)?), body_without(args, &["pid", "id"])),
        },
        Tool {
            name: "prompt_history",
            description: "The latest 100 prompts, newest first, with the time of each: of all work, or of one project (project). q keeps the prompts that contain the words, whatever their case. A prompt written again moves up instead of repeating.",
            schema: || {
                object(
                    json!({
                        "project": { "type": "string", "description": "project id (projects_list); absent is the history of all work" },
                        "q": { "type": "string" },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 100 },
                    }),
                    &[],
                )
            },
            call: |args| get(format!("/prompts/history{}", query(&[("project", given(args, "project")), ("q", given(args, "q")), ("limit", given(args, "limit"))]))),
        },
    ]
}

