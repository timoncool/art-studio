//! The rest of the studio as tools: the service itself, dialogs on the person's screen, the diagnostics, the
//! journal, the streams the window follows and the agent connection itself.

use axum::http::Method;
use serde_json::{json, Value};

use super::{composite, get, given, id_only, nothing, object, post, query, segment, send, text, Call, Payload, Tool};

/// A stream the window follows, read for `seconds` (at most 55) or until it ends.
fn stream(method: Method, path: String, body: Option<Value>, args: &Value) -> Result<Call, String> {
    let seconds = args.get("seconds").and_then(Value::as_u64).unwrap_or(10).clamp(1, 55);
    Ok(Call { method, path, payload: Payload::Stream { body, seconds } })
}

fn seconds() -> Value {
    json!({ "type": "integer", "minimum": 1, "maximum": 55, "description": "how long to listen, 10 s by default" })
}

pub(super) fn tools() -> Vec<Tool> {
    vec![
        // ---------------------------------------------------------------- the service
        Tool {
            name: "studio_health",
            description: "The service's identity: status, app id, version, the executable that runs, its data folder (repo_root) and port - what the desktop shell checks before starting a second copy.",
            schema: nothing,
            call: |_| get("/health".into()),
        },
        Tool {
            name: "folder_pick",
            description: "Ask the user to choose a folder in a dialog on their screen; answers its path (dir), null when they cancelled. Use it when the user, not you, should decide where something goes.",
            schema: nothing,
            call: |_| post("/pick-folder".into(), json!({})),
        },
        Tool {
            name: "models_import_pick",
            description: "Ask the user to choose a folder with model files in a dialog on their screen, then take every component found there as models_import does (id limits it to one component). Answers what was imported, or nothing when they cancelled.",
            schema: || object(json!({ "id": { "type": "string", "description": "one component id from models_status" } }), &[]),
            call: |args| post("/setup/browse".into(), match given(args, "id") { Some(id) => json!({ "id": id }), None => json!({}) }),
        },
        Tool {
            name: "studio_language_set",
            description: "The language the studio speaks in its messages and errors (the window sets it to the one it is shown in): en, ru, es, fr, pt or zh.",
            schema: || object(json!({ "lang": { "type": "string", "enum": ["en", "ru", "es", "fr", "pt", "zh"] } }), &["lang"]),
            call: |args| send(Method::PUT, "/settings/ui-lang".into(), json!({ "lang": text(args, "lang")? })),
        },
        Tool {
            name: "studio_timings",
            description: "How long the latest steps took, latest last: each with its kind and its milliseconds. kind narrows them to one kind, last to that many.",
            schema: || object(json!({ "kind": { "type": "string" }, "last": { "type": "integer", "minimum": 1 } }), &[]),
            call: |args| get(format!("/timings{}", query(&[("kind", given(args, "kind")), ("last", args.get("last").and_then(Value::as_u64).map(|v| v.to_string()))]))),
        },
        Tool {
            name: "job_events",
            description: "A job's progress as the window follows it, for seconds or until it ends: every stage, message and percent in order (studio_wait answers only where it got).",
            schema: || object(json!({ "job_id": { "type": "string" }, "seconds": seconds() }), &["job_id"]),
            call: |args| stream(Method::GET, format!("/jobs/{}/events", segment(&text(args, "job_id")?)), None, args),
        },
        // ---------------------------------------------------------------- diagnostics and the journal
        Tool {
            name: "diagnostics_get",
            description: "The studio's diagnostics: version, system, the graphics card against what the engine needs, every component and whether it is on disk, what the engines' libraries miss, and the latest log lines - as text to read and as data.",
            schema: nothing,
            call: |_| get("/diagnostics".into()),
        },
        Tool {
            name: "diagnostics_report",
            description: "Pack a bug report (the diagnostics, the activity journal and the log, keys masked) into a ZIP file: answers its path.",
            schema: nothing,
            call: |_| post("/diagnostics/report".into(), json!({})),
        },
        Tool {
            name: "diagnostics_report_reveal",
            description: "Show a bug report (path from diagnostics_report) in the file manager, selected, for the user.",
            schema: || id_only("path", "the report's path"),
            call: |args| post("/diagnostics/report/reveal".into(), json!({ "path": text(args, "path")? })),
        },
        Tool {
            name: "diagnostics_logs_reveal",
            description: "Open the folder of the studio's logs in the file manager, for the user.",
            schema: nothing,
            call: |_| post("/diagnostics/logs/reveal".into(), json!({})),
        },
        Tool {
            name: "journal_get",
            description: "The studio's activity journal, oldest first: what agents changed (verb, kind, target) and what the window told the user, each with its id and time.",
            schema: nothing,
            call: |_| get("/journal".into()),
        },
        Tool {
            name: "journal_note",
            description: "Write a line into the activity journal the user reads: text, and tone agent (default), work, done or error.",
            schema: || object(json!({ "text": { "type": "string" }, "tone": { "type": "string", "enum": ["agent", "work", "done", "error"] } }), &["text"]),
            call: |args| post("/journal".into(), json!({ "source": "studio", "tone": given(args, "tone").unwrap_or_else(|| "agent".into()), "text": text(args, "text")? })),
        },
        Tool {
            name: "journal_clear",
            description: "Empty the activity journal.",
            schema: nothing,
            call: |_| send(Method::DELETE, "/journal".into(), json!({})),
        },
        Tool {
            name: "journal_delete",
            description: "Remove one line of the activity journal by its id (journal_get).",
            schema: || object(json!({ "id": { "type": "integer", "minimum": 0 } }), &["id"]),
            call: |args| send(Method::DELETE, format!("/journal/{}", args.get("id").and_then(Value::as_u64).ok_or("'id' is required")?), json!({})),
        },
        // ---------------------------------------------------------------- this connection and the windows
        Tool {
            name: "agent_status",
            description: "This connection as the studio's settings show it: whether an agent is connected, its last call and how long ago, how many calls it made, and whether a window of the studio is open.",
            schema: nothing,
            call: |_| composite("agent"),
        },
        Tool {
            name: "windows_watch",
            description: "The studio's open windows (the last is the one the ui_* tools work in) and, for seconds, what the studio tells them: what changed behind them and the commands the ui_* tools send.",
            schema: || object(json!({ "seconds": seconds() }), &[]),
            call: |_| composite("windows"),
        },
        Tool {
            name: "window_focus",
            description: "Make an open window (its number from windows_watch) the one the ui_* tools work in, as when the user turns to it.",
            schema: || object(json!({ "window": { "type": "integer", "minimum": 0 } }), &["window"]),
            call: |_| composite("window_focus"),
        },
        Tool {
            name: "window_command_drop",
            description: "Give up a ui_* command a window has not answered (its id from windows_watch): the call waiting for it ends now with reason as its error.",
            schema: || object(json!({ "id": { "type": "string" }, "reason": { "type": "string" } }), &["id"]),
            call: |_| composite("window_drop"),
        },
        Tool {
            name: "studio_batch",
            description: "Run several tools in one call, in order, through this MCP server: calls is a list of {name, arguments}. It stops at the first that fails unless keep_going is true; answers each one's result or error. One call's time limit still applies, so put long work in jobs and studio_wait for them.",
            schema: || object(json!({ "calls": { "type": "array", "items": { "type": "object", "properties": { "name": { "type": "string" }, "arguments": { "type": "object" } }, "required": ["name"] } }, "keep_going": { "type": "boolean" } }), &["calls"]),
            call: |_| composite("batch"),
        },
    ]
}
