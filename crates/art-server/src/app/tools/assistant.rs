//! The connected MCP agent acting as Art Studio's assistant or studio model: when the user picks
//! "Agent (MCP)" as the assistant provider, requests from the Assistant panel and quick prompt/vision
//! actions queue here; the MCP agent reads them via `assistant_requests_wait`, runs studio tools while
//! the panel streams each step live, and replies via `assistant_request_answer`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};

use super::{composite, object, text, Tool};

const AGENT_ANSWER: Duration = Duration::from_secs(900);
const AGENT_AS_MODEL: Duration = Duration::from_secs(570);

struct AgentQuestion {
    question: Value,
    answer: tokio::sync::oneshot::Sender<String>,
}

static QUESTIONS: Mutex<Vec<AgentQuestion>> = Mutex::new(Vec::new());
static QUESTION_ID: AtomicU64 = AtomicU64::new(1);
static CHAT_STEPS: Mutex<Vec<(u64, tokio::sync::mpsc::Sender<Value>)>> = Mutex::new(Vec::new());
static STEP_ID: AtomicU64 = AtomicU64::new(1);

pub(super) fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "assistant_requests_wait",
            description: "When the user has selected 'Agent (MCP)' as Art Studio's assistant, messages from the Assistant panel and studio prompt/vision actions (improve, translate, describe, tags as kind 'studio_model') queue here. Returns waiting requests (id, kind, instructions, request, context, work_id, answer_schema) immediately or after seconds (30 default, 55 max). Execute panel requests with studio tools (the panel displays each call live) and answer via assistant_request_answer.",
            schema: || object(json!({ "seconds": { "type": "integer", "minimum": 1, "maximum": 55 } }), &[]),
            call: |_| composite("assistant_questions"),
        },
        Tool {
            name: "assistant_request_answer",
            description: "Answer a request returned by assistant_requests_wait: plain text for an Assistant panel chat request, or the requested text/JSON for a studio_model request.",
            schema: || object(json!({ "request_id": { "type": "string" }, "answer": { "anyOf": [{ "type": "object" }, { "type": "string" }] } }), &["request_id", "answer"]),
            call: |_| composite("assistant_answer"),
        },
    ]
}

pub(super) fn step_of(name: &str) -> Option<String> {
    (!name.starts_with("assistant_") && !CHAT_STEPS.lock().unwrap_or_else(|p| p.into_inner()).is_empty())
        .then(|| format!("agent-{}", STEP_ID.fetch_add(1, Ordering::Relaxed)))
}

pub(super) fn chat_step(event: Value) {
    for (_, steps) in CHAT_STEPS.lock().unwrap_or_else(|p| p.into_inner()).iter() {
        let _ = steps.try_send(event.clone());
    }
}

pub(crate) fn follow_agent_steps(steps: tokio::sync::mpsc::Sender<Value>) -> impl Drop {
    struct Following(u64);
    impl Drop for Following {
        fn drop(&mut self) {
            CHAT_STEPS.lock().unwrap_or_else(|p| p.into_inner()).retain(|(id, _)| *id != self.0);
        }
    }
    let id = STEP_ID.fetch_add(1, Ordering::Relaxed);
    CHAT_STEPS.lock().unwrap_or_else(|p| p.into_inner()).push((id, steps));
    Following(id)
}

pub(super) fn open_questions() -> Vec<Value> {
    let mut waiting = QUESTIONS.lock().unwrap_or_else(|p| p.into_inner());
    waiting.retain(|q| !q.answer.is_closed());
    waiting.iter().map(|q| q.question.clone()).collect()
}

pub(crate) async fn ask_agent(question: Value) -> Result<String, String> {
    ask_agent_within(question, AGENT_ANSWER).await
}

pub(crate) async fn ask_agent_model(question: Value) -> Result<String, String> {
    ask_agent_within(question, AGENT_AS_MODEL).await
}

async fn ask_agent_within(mut question: Value, wait: Duration) -> Result<String, String> {
    if !super::agent_present() {
        return Err("No MCP agent is connected. Connect an agent to /mcp or switch the assistant provider to Local VLM.".into());
    }
    let id = format!("q{}", QUESTION_ID.fetch_add(1, Ordering::Relaxed));
    let (sender, receiver) = tokio::sync::oneshot::channel();
    question["id"] = json!(id);
    QUESTIONS.lock().unwrap_or_else(|p| p.into_inner()).push(AgentQuestion { question, answer: sender });
    match tokio::time::timeout(wait, receiver).await {
        Ok(Ok(answer)) => Ok(answer),
        _ => {
            QUESTIONS.lock().unwrap_or_else(|p| p.into_inner()).retain(|q| q.question["id"] != id.as_str());
            Err(format!("Connected MCP agent did not answer within {} min.", wait.as_secs() / 60))
        }
    }
}

pub(crate) async fn agent_llm(axum::Json(body): axum::Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let text_of = |m: &Value| match &m["content"] {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    };
    let messages = body["messages"].as_array().cloned().unwrap_or_default();
    let instructions = messages.iter().filter(|m| m["role"] == "system").map(text_of).collect::<Vec<_>>().join("\n\n");
    let request = messages.iter().filter(|m| m["role"] != "system").map(text_of).collect::<Vec<_>>().join("\n\n");
    let schema = body.pointer("/response_format/json_schema/schema").cloned();
    let question = json!({ "kind": "studio_model", "instructions": instructions, "request": request, "answer_schema": schema });
    let fail = |code: axum::http::StatusCode, message: String| (code, axum::Json(json!({ "error": { "message": message } }))).into_response();
    if request.is_empty() {
        return fail(axum::http::StatusCode::BAD_REQUEST, "messages carry no request".into());
    }
    if !super::agent_present() {
        return fail(axum::http::StatusCode::CONFLICT, "No MCP agent is connected.".into());
    }
    match ask_agent_within(question, AGENT_AS_MODEL).await {
        Ok(answer) => axum::Json(json!({ "choices": [{ "message": { "role": "assistant", "content": answer }, "finish_reason": "stop" }] })).into_response(),
        Err(e) => fail(axum::http::StatusCode::GATEWAY_TIMEOUT, e),
    }
}

pub(super) async fn wait_for_questions(args: &Value) -> Value {
    let seconds = args.get("seconds").and_then(Value::as_u64).unwrap_or(30).clamp(1, 55);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(seconds);
    loop {
        let waiting = open_questions();
        if !waiting.is_empty() {
            return json!({ "requests": waiting });
        }
        if tokio::time::Instant::now() >= deadline {
            return json!({ "requests": [], "note": "no request yet; call assistant_requests_wait again to keep listening" });
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

pub(super) fn answer_question(args: &Value) -> Result<Value, String> {
    let id = text(args, "request_id")?;
    let answer = match args.get("answer") {
        Some(Value::String(s)) => s.clone(),
        Some(v) if !v.is_null() => v.to_string(),
        _ => return Err("'answer' is required".into()),
    };
    let found = {
        let mut waiting = QUESTIONS.lock().unwrap_or_else(|p| p.into_inner());
        waiting.iter().position(|q| q.question["id"] == id.as_str()).map(|at| waiting.remove(at))
    };
    let Some(question) = found else {
        return Err(format!("No request {id} is waiting; assistant_requests_wait lists the open ones."));
    };
    let model_work = question.question["kind"] == "studio_model";
    question.answer.send(answer).map_err(|_| format!("Request {id} was cancelled before the answer arrived."))?;
    let note = if model_work { "Studio received the model answer." } else { "The Assistant panel received the answer." };
    Ok(json!({ "answered": id, "note": note }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn assistant_question_and_answer_roundtrip() {
        let (sender, receiver) = tokio::sync::oneshot::channel();
        QUESTIONS.lock().unwrap().push(AgentQuestion { question: json!({ "id": "q-art-test", "request": "hello" }), answer: sender });
        assert!(open_questions().iter().any(|q| q["id"] == "q-art-test"));
        assert!(answer_question(&json!({ "request_id": "q-missing", "answer": "x" })).is_err());
        answer_question(&json!({ "request_id": "q-art-test", "answer": "ok" })).unwrap();
        assert_eq!(receiver.await.unwrap(), "ok");
    }
}
