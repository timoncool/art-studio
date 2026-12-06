//! Shared application tools, route execution, journaling and window/agent coordination.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use axum::body::Body;
use axum::http::{header, HeaderMap, Method, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Json, Router};
use serde_json::{json, Value};
use tower::ServiceExt;

mod activity;
mod art_tools;
mod assistant;
mod catalog;
mod cloud_policy_tools;
mod control_tools;
mod first_run_tools;
pub(crate) mod guides;
mod project_tools;
mod library_duplicates_tools;
mod prompt_groups_tools;
mod prompt_tools;
mod queue_tools;
mod grid_tools;
mod pipeline_tools;
mod plugins_tools;
mod pose_tools;
mod text_fonts_tools;
mod routing;
mod shell_tools;
mod studio_tools;
mod summaries;
mod window;

use activity::*;
pub(crate) use activity::{agent_present, name_agent, seen, status};
pub(crate) use assistant::{agent_llm, ask_agent, ask_agent_model, follow_agent_steps};
use catalog::*;
pub(crate) use catalog::{annotations, resource};
pub(crate) use pose_tools::{validate_mcp_scene, PoseValidation};
use routing::*;
use summaries::*;

pub(crate) use window::{track, REV_HEADER};
pub use window::{window_events, window_focus, window_result};

tokio::task_local! {
    /// The API belonging to the MCP request currently being handled.
    static API: Router;
}

pub(crate) async fn with_api<R>(api: Router, request: impl std::future::Future<Output = R>) -> R {
    API.scope(api, request).await
}

const AUTHORED_SKILL: &str = include_str!("../../../../docs/mcp-skill.md");
pub(crate) use skill as SKILL;
pub(crate) const SKILL_URI: &str = "studio://skill";
/// Answers longer than this are cut: more than an agent reads in one call.
pub(crate) const LIMIT: usize = 60_000;

/// What a tool sends to its route.
enum Payload {
    None,
    Json(Value),
    /// A command for the studio's window: what is on screen and its controls. Answered by
    /// the page itself.
    Window {
        command: &'static str,
        args: Value,
        seconds: u64,
    },
    /// A stream the window follows (server-sent events), read for `seconds` or until it ends.
    Stream {
        body: Option<Value>,
        seconds: u64,
    },
}

struct Call {
    method: Method,
    path: String,
    payload: Payload,
}

pub(crate) struct Tool {
    pub(crate) name: &'static str,
    pub(crate) description: &'static str,
    pub(crate) schema: fn() -> Value,
    call: fn(&Value) -> Result<Call, String>,
}

/// Who runs a tool: an external MCP agent or the built-in Assistant panel.
#[derive(Clone, Copy)]
enum Caller {
    Agent,
    Assistant,
}

impl Caller {
    fn allows(self, name: &str) -> bool {
        match self {
            Self::Agent => true,
            Self::Assistant => !matches!(
                name,
                "assistant_requests_wait" | "assistant_request_answer" | "studio_batch" | "windows_watch" | "window_command_drop"
            ),
        }
    }
}

fn get(path: String) -> Result<Call, String> {
    Ok(Call {
        method: Method::GET,
        path,
        payload: Payload::None,
    })
}

fn post(path: String, body: Value) -> Result<Call, String> {
    Ok(Call {
        method: Method::POST,
        path,
        payload: Payload::Json(body),
    })
}

fn send(method: Method, path: String, body: Value) -> Result<Call, String> {
    Ok(Call {
        method,
        path,
        payload: Payload::Json(body),
    })
}

fn composite(kind: &'static str) -> Result<Call, String> {
    Ok(Call {
        method: Method::GET,
        path: format!("composite:{kind}"),
        payload: Payload::None,
    })
}

/// A GET inside the process, as JSON; a route that refuses says why.
async fn fetch(path: &str) -> Result<Value, String> {
    let (status, text) = call_route(Call {
        method: Method::GET,
        path: path.into(),
        payload: Payload::None,
    })
    .await?;
    if !status.is_success() {
        return Err(format!("GET {path}: {status} {text}"));
    }
    serde_json::from_str(&text).map_err(|_| format!("GET {path} did not answer JSON: {}", text.chars().take(200).collect::<String>()))
}

/// The app's version: tauri.conf.json is its single source, as for the window.
pub(crate) fn app_version() -> &'static str {
    static VERSION: OnceLock<String> = OnceLock::new();
    VERSION.get_or_init(|| {
        let conf: Value =
            serde_json::from_str(include_str!("../../../../desktop/src-tauri/tauri.conf.json")).expect("tauri.conf.json is JSON");
        conf["version"]
            .as_str()
            .expect("tauri.conf.json names the app's version")
            .to_string()
    })
}

// ---------------------------------------------------------------- tools

pub(crate) fn tools() -> &'static [Tool] {
    catalog::tools()
}

/// The skill an agent reads, served as a resource and a prompt.
pub(crate) fn skill() -> &'static str {
    static RENDERED: OnceLock<String> = OnceLock::new();
    RENDERED.get_or_init(|| render_skill(AUTHORED_SKILL, tools()))
}

fn render_skill(authored: &str, registry: &[Tool]) -> String {
    let missing: BTreeSet<_> = registry
        .iter()
        .map(|tool| tool.name)
        .filter(|name| !authored.contains(&format!("`{name}`")))
        .collect();
    let mut markdown = authored.to_owned();
    if !missing.is_empty() {
        markdown.push_str("\n\n## Additional MCP commands\n\nSee `tools/list` for argument schemas.\n\n");
        for name in missing {
            markdown.push_str(&format!("- `{name}`\n"));
        }
    }
    markdown
}

/// Cuts an answer to what an agent reads in one go, and says how to get the rest.
pub(crate) fn cut(mut text: String) -> String {
    if text.len() > LIMIT {
        let mut end = LIMIT;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        text.push_str("\n... (cut: ask for a part of it)");
    }
    text
}

/// What a tool answered: JSON, text, a picture, or the window's own answer.
pub(crate) enum Answer {
    Json(Value),
    Text(String),
    Image { data: String, mime: String, text: String },
    Window(Value),
}

/// A route answered with a file, not with data: audio, video, an archive.
fn is_file_answer(mime: &str) -> bool {
    let mime = mime.split(';').next().unwrap_or_default().trim();
    mime.starts_with("audio/") || mime.starts_with("video/") || matches!(mime, "application/octet-stream" | "application/zip")
}

/// The studio's `agent-files` folder, where the files tools answer with are kept.
pub(super) async fn agent_files() -> Result<PathBuf, String> {
    let paths = fetch("/app/paths").await?;
    let data = paths["data_dir"].as_str().ok_or("the studio named no data folder")?;
    let folder = Path::new(data).join("agent-files");
    tokio::fs::create_dir_all(&folder)
        .await
        .map_err(|e| format!("{}: {e}", folder.display()))?;
    // an agent reads such a file right after the call: a day later it is only taking room
    let mut old = tokio::fs::read_dir(&folder)
        .await
        .map_err(|e| format!("{}: {e}", folder.display()))?;
    while let Some(entry) = old.next_entry().await.map_err(|e| format!("{}: {e}", folder.display()))? {
        let stale = entry
            .metadata()
            .await
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > Duration::from_secs(24 * 3600));
        if stale {
            if let Err(e) = tokio::fs::remove_file(entry.path()).await {
                tracing::warn!("{}: {e}", entry.path().display());
            }
        }
    }
    Ok(folder)
}

/// The file a route answered with, written as it comes into the `agent-files` folder: the agent gets its path, size
/// and type. A type that names no format keeps the extension of the file the route was asked for.
async fn keep_file(name: &str, asked: &str, response: Response) -> Result<Value, String> {
    let mime = mime_of(&response).split(';').next().unwrap_or_default().trim().to_string();
    let ext = match mime.as_str() {
        "audio/wav" | "audio/x-wav" | "audio/wave" | "audio/pcm" => "wav",
        "audio/flac" => "flac",
        "audio/mpeg" => "mp3",
        "audio/ogg" => "ogg",
        "audio/mp4" | "audio/aac" | "audio/x-m4a" => "m4a",
        "video/mp4" => "mp4",
        "application/zip" => "zip",
        "application/octet-stream" => Path::new(asked.split('?').next().unwrap_or_default())
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("bin"),
        other => other.rsplit('/').next().unwrap_or("bin"),
    };
    let file = agent_files().await?.join(format!("{name}-{}.{ext}", chrono_stamp()));
    let written = async {
        let mut out = tokio::fs::File::create(&file).await.map_err(|e| e.to_string())?;
        let mut body = response.into_body().into_data_stream();
        let mut bytes = 0u64;
        while let Some(chunk) = futures_util::StreamExt::next(&mut body).await {
            let chunk = chunk.map_err(|e| e.to_string())?;
            bytes += chunk.len() as u64;
            tokio::io::AsyncWriteExt::write_all(&mut out, &chunk)
                .await
                .map_err(|e| e.to_string())?;
        }
        tokio::io::AsyncWriteExt::flush(&mut out).await.map_err(|e| e.to_string())?;
        Ok::<u64, String>(bytes)
    }
    .await;
    match written {
        Ok(bytes) => Ok(json!({ "file": file.to_string_lossy(), "mime": mime, "bytes": bytes })),
        Err(error) => {
            let _ = tokio::fs::remove_file(&file).await;
            Err(format!("{}: {error}", file.display()))
        }
    }
}

/// A stream the window follows, read for `seconds` or until it ends: its events in order.
async fn read_stream(name: &str, call: Call, seconds: u64) -> Result<Value, String> {
    let response = respond(call).await?;
    if !response.status().is_success() {
        return Err(reply_text(&reply_of(response).await?));
    }
    let until = tokio::time::Instant::now() + Duration::from_secs(seconds);
    let mut body = response.into_body().into_data_stream();
    let mut pending: Vec<u8> = Vec::new();
    let mut events = Vec::new();
    let ended = loop {
        match tokio::time::timeout_at(until, futures_util::StreamExt::next(&mut body)).await {
            Err(_) => break false,
            Ok(None) => break true,
            Ok(Some(Err(error))) => return Err(format!("{name}: {error}")),
            Ok(Some(Ok(chunk))) => {
                pending.extend(chunk.iter().filter(|byte| **byte != b'\r'));
                while let Some(at) = pending.windows(2).position(|pair| pair == b"\n\n") {
                    let event: Vec<u8> = pending.drain(..at + 2).collect();
                    let event = String::from_utf8_lossy(&event);
                    let data: Vec<&str> = event
                        .lines()
                        .filter_map(|line| line.strip_prefix("data:"))
                        .map(|data| data.strip_prefix(' ').unwrap_or(data))
                        .collect();
                    if !data.is_empty() {
                        let data = data.join("\n");
                        events.push(serde_json::from_str(&data).unwrap_or(Value::String(data)));
                    }
                }
            }
        }
    };
    Ok(json!({ "events": events, "ended": ended }))
}

/// Several tools in one call, run as `tools/call` runs each. Its future is boxed: it runs tools, and a tool runs it.
fn batch<'a>(
    args: &'a Value,
    caller: Caller,
    validation: &'a PoseValidation,
    repeated_colors: &'a [Option<&'static str>],
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send + 'a>> {
    Box::pin(async move {
        let calls = args
            .get("calls")
            .and_then(Value::as_array)
            .ok_or("'calls' must be a list of {name, arguments}")?;
        let keep_going = args.get("keep_going").and_then(Value::as_bool).unwrap_or(false);
        let pose_errors = match validation {
            PoseValidation::Batch(errors) => errors.as_slice(),
            _ => &[],
        };
        let mut done = Vec::new();
        for (index, call) in calls.iter().enumerate() {
            let name = call.get("name").and_then(Value::as_str).unwrap_or_default();
            let arguments = call.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let tool = tools().iter().find(|tool| tool.name == name);
            let repeated_color = repeated_colors.get(index).copied().flatten();
            let answer = match (tool, repeated_color) {
                (None, _) => Err(format!("Unknown tool: {name}; tools/list names them all.")),
                (Some(tool), _) if tool.name == "studio_batch" => Err("studio_batch does not run inside itself.".into()),
                (Some(_), Some(field)) => {
                    Err(crate::mcp::repeated_color_error(field))
                }
                (Some(tool), None) => {
                    let validation = pose_errors
                        .get(index)
                        .copied()
                        .flatten()
                        .map(PoseValidation::Scene)
                        .unwrap_or_default();
                    run_tool(tool, &arguments, caller, &validation, &[]).await
                }
            };
            let failed = answer.is_err();
            done.push(match answer {
                Ok(Answer::Json(value)) | Ok(Answer::Window(value)) => json!({ "name": name, "result": value }),
                Ok(Answer::Text(text)) => json!({ "name": name, "result": text }),
                Ok(Answer::Image { mime, .. }) => {
                    json!({ "name": name, "result": format!("a picture ({mime}): call {name} alone to see it") })
                }
                Err(error) => json!({ "name": name, "error": error }),
            });
            if failed && !keep_going {
                break;
            }
        }
        Ok(json!({ "calls": done }))
    })
}

/// A name part that keeps files of one tool apart: milliseconds since 1970.
fn chrono_stamp() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// Runs a tool as `tools/call` runs one, for an agent and for the Assistant panel alike, and journals its change.
async fn run_tool(
    tool: &'static Tool,
    args: &Value,
    caller: Caller,
    validation: &PoseValidation,
    repeated_colors: &[Option<&'static str>],
) -> Result<Answer, String> {
    let name = tool.name;
    if !caller.allows(name) {
        return Err(format!("Unknown tool: {name}"));
    }
    if let PoseValidation::Scene(error) = validation {
        let response = super::pose_api::failure(*error).into_response();
        return Err(reply_text(&reply_of(response).await?));
    }
    let target = if JOURNAL.iter().any(|(tool, _, _)| *tool == name) {
        journal_subject(name, args)
    } else {
        String::new()
    };
    // a tool may look at a file on disk before its call: off the runtime
    let prepare = tool.call;
    let call = {
        let args = args.clone();
        tokio::task::spawn_blocking(move || prepare(&args))
            .await
            .unwrap_or_else(|error| Err(format!("{name} failed: {error}")))?
    };
    Ok(match call {
        Call {
            payload: Payload::Window { command, args, seconds },
            ..
        } => Answer::Window(window::ask_window(command, args, seconds).await?),
        call if call.path == "composite:status" => Answer::Json(status_summary().await),
        call if call.path == "composite:wait" => Answer::Json(wait_for(args).await?),
        call if call.path == "composite:agent" => Answer::Json(status().await.0),
        call if call.path == "composite:windows" => Answer::Json(window::watch(args).await),
        call if call.path == "composite:window_focus" => Answer::Json(window::focus(args)?),
        call if call.path == "composite:window_drop" => Answer::Json(window::drop_command(args)?),
        call if call.path == "composite:batch" => Answer::Json(batch(args, caller, validation, repeated_colors).await?),
        call if call.path == "composite:assistant_questions" => Answer::Json(assistant::wait_for_questions(args).await),
        call if call.path == "composite:assistant_answer" => Answer::Json(assistant::answer_question(args)?),
        call if call.path == "composite:guide" => {
            let topic = text(args, "topic")?;
            Answer::Text(guides::guide(&topic).ok_or_else(|| {
                format!(
                    "No guide {topic}: {}.",
                    guides::TOPICS.iter().map(|(topic, _)| *topic).collect::<Vec<_>>().join(", ")
                )
            })?)
        }
        call @ Call {
            payload: Payload::Stream { .. },
            ..
        } => {
            let seconds = if let Payload::Stream { seconds, .. } = &call.payload {
                *seconds
            } else {
                WAIT_DEFAULT
            };
            Answer::Json(read_stream(name, call, seconds).await?)
        }
        call => {
            if QUEUED_BEHIND_JOBS.contains(&name) {
                graphics_card_free().await?;
            }
            let asked = call.path.clone();
            let response = respond(call).await?;
            if response.status().is_success() && is_file_answer(&mime_of(&response)) {
                let file = keep_file(name, &asked, response).await?;
                journal_call(name, &target, None);
                return Ok(Answer::Json(file));
            }
            let reply = reply_of(response).await?;
            if !reply.status.is_success() {
                return Err(reply_text(&reply));
            }
            if reply.mime.starts_with("image/") {
                use base64::Engine;
                let mime = reply.mime.split(';').next().unwrap_or_default().trim().to_string();
                Answer::Image {
                    data: base64::engine::general_purpose::STANDARD.encode(&reply.bytes),
                    mime,
                    text: format!("The picture {name} answered with."),
                }
            } else {
                let text = reply_text(&reply);
                match serde_json::from_str::<Value>(&text) {
                    Ok(value) if name == "pose_presets_list" => Answer::Json(json!({ "presets": value })),
                    Ok(value) => {
                        journal_call(name, &target, Some(&value));
                        Answer::Json(shape(name, args, redact_tool_answer(name, value)))
                    }
                    Err(_) => {
                        journal_call(name, &target, None);
                        Answer::Text(text)
                    }
                }
            }
        }
    })
}

#[cfg(test)]
mod tests;

pub(crate) async fn run_for_agent(
    tool: &'static Tool,
    args: &Value,
    validation: &PoseValidation,
    repeated_colors: &[Option<&'static str>],
) -> Result<Answer, String> {
    let step = assistant::step_of(tool.name);
    if let Some(ref id) = step {
        assistant::chat_step(json!({ "type": "tool_start", "id": id, "name": tool.name }));
    }
    let result = run_tool(tool, args, Caller::Agent, validation, repeated_colors).await;
    if let Some(id) = step {
        let (ok, summary) = match &result {
            Ok(Answer::Json(v)) | Ok(Answer::Window(v)) => (true, v.to_string().chars().take(120).collect::<String>()),
            Ok(Answer::Text(t)) => (true, t.chars().take(120).collect::<String>()),
            Ok(Answer::Image { text, .. }) => (true, text.clone()),
            Err(e) => (false, e.chars().take(120).collect::<String>()),
        };
        assistant::chat_step(json!({ "type": "tool_end", "id": id, "name": tool.name, "ok": ok, "summary": summary }));
    }
    result
}

/// Core studio tools offered to the built-in VLM assistant in OpenAI function-calling schema.
pub(crate) fn chat_tools() -> Vec<Value> {
    const CURATED: &[&str] = &[
        "studio_status",
        "studio_wait",
        "studio_system",
        "image_models",
        "image_plan",
        "image_create",
        "image_edit",
        "works_list",
        "work_get",
        "work_mark",
        "work_delete",
        "jobs_list",
        "job_get",
        "job_cancel",
        "styles_list",
        "wildcards_list",
        "projects_list",
        "project_create",
        "models_status",
        "models_download",
        "engine_unload",
    ];
    tools()
        .iter()
        .filter(|tool| CURATED.contains(&tool.name) && Caller::Assistant.allows(tool.name))
        .map(|tool| {
            json!({
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": (tool.schema)(),
                }
            })
        })
        .collect()
}

pub(crate) async fn run_for_assistant(name: &str, args: &Value) -> Result<Answer, String> {
    let Some(tool) = tools().iter().find(|t| t.name == name) else {
        return Err(format!("Unknown tool: {name}"));
    };
    run_tool(tool, args, Caller::Assistant, &PoseValidation::None, &[]).await
}
