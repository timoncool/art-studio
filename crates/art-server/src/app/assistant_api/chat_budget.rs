//! Budget the internal chat independently of the full MCP manual. Estimates are
//! not a tokenizer: keep headroom and also handle a provider's own limit error.
use serde_json::{json, Value};

pub(super) const FALLBACK_CONTEXT: usize = 8192;
pub(super) const CONTEXT_ERROR: &str = "assistant_context_limit";

pub(super) fn context_error(body: &str) -> bool {
    let lower = body.to_ascii_lowercase();
    ["exceeded_context_size", "context_length_exceeded", "context_window_exceeded",
     "exceeds the available context", "exceeds available context", "maximum context length",
     "exceeds the context window", "prompt is too long", "too many input tokens"]
        .iter().any(|&phrase| lower.contains(phrase))
}

fn estimate(text: &str) -> usize {
    // A conservative allowance for non-Latin scripts, punctuation and JSON.
    let mut ascii = 0usize;
    let mut other = 0usize;
    for c in text.chars() {
        if c.is_ascii_alphanumeric() || c == ' ' { ascii += 1; }
        else { other += if c.len_utf8() >= 3 { 2 } else { 1 }; }
    }
    ascii.div_ceil(3) + other
}

fn message_cost(message: &Value) -> usize {
    let content = &message["content"];
    let input = if let Some(parts) = content.as_array() {
        // A vision model tokenizes the image, not its base64 transport.
        parts.iter().map(|part| match part["type"].as_str() {
            Some("image_url") => 1536,
            _ => estimate(part["text"].as_str().unwrap_or_default()),
        }).sum()
    } else {
        estimate(content.as_str().unwrap_or_default())
    };
    16 + input + message.get("tool_calls").map_or(0, |calls| estimate(&calls.to_string()))
}

fn compact_schema(schema: &mut Value) {
    match schema {
        Value::Array(items) => items.iter_mut().for_each(compact_schema),
        Value::Object(fields) => {
            for key in ["description", "examples", "title", "$comment"] {
                if fields.get(key).is_some_and(|v| !v.is_object()) { fields.remove(key); }
            }
            fields.values_mut().for_each(compact_schema);
        }
        _ => {}
    }
}

pub(super) fn compact_tools(mut tools: Vec<Value>) -> Vec<Value> {
    for tool in &mut tools {
        let function = &mut tool["function"];
        if let Some(description) = function["description"].as_str() {
            let short: String = description.split(". ").next().unwrap_or("").chars().take(160).collect();
            function["description"] = Value::String(short);
        }
        compact_schema(&mut function["parameters"]);
    }
    // Keep routine creation/status tools ahead of administrative actions if
    // even the compact schema set doesn't fit in the model's window.
    const FIRST: &[&str] = &["studio_status", "image_models", "catalog_search", "catalog_entry", "catalog_example", "catalog_sources", "studio_system", "image_create", "image_plan", "works_list", "work_get", "image_edit"];
    tools.sort_by_key(|tool| FIRST.iter().position(|&name| tool["function"]["name"] == name).unwrap_or(FIRST.len()));
    tools.insert(0, json!({
        "type":"function","function":{
            "name":READ_MORE,
            "description":"Continue reading a long catalogue result at the supplied offset. No new network request.",
            "parameters":{"type":"object","properties":{"result":{"type":"integer","minimum":0},"offset":{"type":"integer","minimum":0}},"required":["result","offset"]}
        }
    }));
    tools.insert(0, json!({
        "type":"function", "function":{
            "name":DISCOVER,
            "description":"Find and enable more Art Studio tools for the next turn. Search by English keyword or exact name, e.g. upscale, queue, catalog, layer, project, settings.",
            "parameters":{"type":"object","properties":{"query":{"type":"string","minLength":1}},"required":["query"],"additionalProperties":false}
        }
    }));
    tools
}

pub(super) const READ_MORE: &str = "read_catalog_result";

// Keep complete JSON including statistics and media URLs local to this chat.
// Only the selected page is sent to the provider, without fetching any images.
#[derive(Default)]
pub(super) struct CataloguePages(Vec<String>);

impl CataloguePages {
    pub(super) fn save(&mut self, text: String, bytes: usize) -> String {
        if estimate(&text) <= bytes { return text; }
        let index = self.0.len();
        self.0.push(text);
        self.page(index, 0, bytes).unwrap_or_default()
    }

    fn page(&self, index: usize, offset: usize, bytes: usize) -> Option<String> {
        let text = self.0.get(index)?;
        let rest = text.get(offset..)?;
        if estimate(rest) <= bytes { return Some(rest.to_owned()); }
        let mut end = bytes.saturating_sub(100);
        while !rest.is_char_boundary(end) { end -= 1; }
        Some(format!("{}\n[Continue: read_catalog_result result={} offset={}]", &rest[..end], index, offset + end))
    }

    pub(super) fn read(&self, args: &Value, bytes: usize) -> Result<super::tools::Answer, String> {
        let part = |key: &str| args[key].as_u64().and_then(|v| usize::try_from(v).ok());
        part("result").zip(part("offset")).and_then(|(i, at)| self.page(i, at, bytes))
            .map(super::tools::Answer::Text).ok_or_else(|| "Invalid catalogue page".into())
    }
}

pub(super) const DISCOVER: &str = "find_studio_tools";

// Change only this conversation's selection. Calls still need to be present
// in the actual outgoing payload and pass Caller::Assistant at execution.
pub(super) fn discover(defs: &mut [Value], args: &Value) -> Result<super::tools::Answer, String> {
    let query = args["query"].as_str().unwrap_or_default().trim().to_ascii_lowercase();
    let terms: Vec<_> = query.split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty()).take(8).collect();
    if terms.is_empty() { return Err("Provide a tool name or keyword".into()); }
    let rank = |tool: &Value| {
        let name = tool["function"]["name"].as_str().unwrap_or_default();
        if name == DISCOVER { return 0; }
        if name == READ_MORE { return 1; }
        if name == query { return 2; }
        let desc = tool["function"]["description"].as_str().unwrap_or_default().to_ascii_lowercase();
        let score = terms.iter().map(|term| if name.contains(term) { 3 } else { usize::from(desc.contains(term)) }).sum::<usize>();
        27 - score
    };
    defs.sort_by_cached_key(rank);
    let matches: Vec<_> = defs.iter().skip(2).take_while(|t| rank(t) < 27).take(8)
        .map(|t| t["function"]["name"].clone()).collect();
    Ok(super::tools::Answer::Json(json!({"matches":matches})))
}

pub(super) fn tool_text(mut text: String, context: usize, calls: usize) -> String {
    // Each response in a parallel group needs its own corresponding tool message.
    let bytes = (context / 3 / calls.max(1)).clamp(128, 60_000);
    if text.len() > bytes {
        let mut end = bytes;
        while !text.is_char_boundary(end) { end -= 1; }
        text.truncate(end);
        text.push_str("\n[Partial result: request a narrower selection.]");
    }
    text
}

/// Keep the full latest user request and the most recent tool-call/result
/// group. Earlier turns are included newest first, never as orphaned replies.
pub(super) fn payload(model: &str, messages: &[Value], tools: &[Value], context: usize) -> Option<Value> {
    // A tool's requested preview is attached after all matching tool replies.
    // It is not a new instruction and must stay with that tool group.
    let user = messages.iter().enumerate().rfind(|(i, m)| m["role"] == "user"
        && (*i == 0 || messages[*i - 1]["role"] != "tool"))?.0;
    let latest = messages.iter().rposition(|m| m["role"] == "assistant" && m["tool_calls"].is_array())
        .filter(|&idx| idx > user).unwrap_or(messages.len());
    let costs: Vec<_> = messages.iter().map(message_cost).collect();
    let fixed = costs[0] + costs[user] + costs[latest..].iter().sum::<usize>();
    let available = context.checked_sub(fixed + (context / 16).clamp(128, 512))?;
    let reply = available.min(1024);
    if reply < 128 { return None; }
    let mut room = available - reply;
    let mut selected = Vec::new();
    // Reserve some history/context for follow-ups, even in small windows.
    let mut tool_room = room - room / 3;
    for tool in tools {
        let cost = estimate(&tool.to_string()) + 16;
        if cost <= tool_room {
            selected.push(tool);
            tool_room -= cost;
            room -= cost;
        }
    }
    let mut start = latest;
    while start > user + 1 {
        let Some(previous) = (user + 1..start).rev().find(|&idx| messages[idx]["role"] == "assistant") else { break };
        let cost = costs[previous..start].iter().sum::<usize>();
        if cost > room { break; }
        room -= cost;
        start = previous;
    }
    let mut history = user;
    while history >= 3 && messages[history - 1]["role"] == "assistant" && messages[history - 2]["role"] == "user" {
        let cost = costs[history - 1] + costs[history - 2];
        if cost > room { break; }
        room -= cost;
        history -= 2;
    }
    let mut kept = vec![&messages[0]];
    kept.extend(&messages[history..=user]);
    kept.extend(&messages[start..]);
    let mut request = json!({ "model": model, "messages": kept, "temperature": 0.4, "max_tokens": reply });
    if !selected.is_empty() {
        request["tools"] = json!(selected);
        request["tool_choice"] = json!("auto");
    }
    Some(request)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conversation() -> Vec<Value> {
        vec![
            json!({"role":"system", "content":super::super::assistant_system_prompt(Some("ru"))}),
            json!({"role":"user", "content":"Напиши сильный кинематографичный промпт для портрета на английском"}),
        ]
    }

    #[test]
    fn writing_shortcut_does_not_send_the_mcp_manual_or_tool_schemas() {
        let messages = conversation();
        let request = payload("local", &messages, &[], 8192).unwrap();
        assert_eq!(request["messages"][1], messages[1]);
        assert_eq!(request["max_tokens"], 1024);
        assert!(request.get("tools").is_none() && request.get("tool_choice").is_none());
        assert!(request.to_string().len() < 1024);
    }

    #[test]
    fn compact_tool_schemas_fit_local_context_and_leave_space_for_status() {
        let defs = compact_tools(super::super::tools::chat_tools());
        let request = payload("local", &conversation(), &defs, 8192).unwrap();
        let tools = request["tools"].as_array().unwrap();
        assert!(tools.iter().any(|tool| tool["function"]["name"] == "studio_status"));
        assert!(tools.iter().any(|tool| tool["function"]["name"] == "image_models"));
        assert!(estimate(&request.to_string()) + 1024 < 8192);
    }

    #[test]
    fn catalogue_is_available_and_discovery_rotates_the_shared_registry() {
        let mut defs = compact_tools(super::super::tools::chat_tools());
        let first = payload("local", &conversation(), &defs, 8192).unwrap();
        for name in [DISCOVER, "catalog_search", "catalog_entry"] {
            assert!(first["tools"].as_array().unwrap().iter().any(|t| t["function"]["name"] == name), "{name}");
        }
        assert!(defs.len() > 200);
        assert!(!defs.iter().any(|t| t["function"]["name"] == "assistant_request_answer"));
        for name in ["catalog_install","image_upscale","project_restore","queue_pause","style_create"] {
            assert!(discover(&mut defs, &json!({"query":name})).is_ok());
            let next = payload("openrouter", &conversation(), &defs, 8192).unwrap();
            assert_eq!(next["tools"][0]["function"]["name"], DISCOVER);
            assert_eq!(next["tools"][2]["function"]["name"], name);
        }
    }

    #[test]
    fn catalogue_pages_preserve_urls_and_unicode_without_reading_media() {
        let mut pages = CataloguePages::default();
        let text = json!({"likes":99, "downloads":555, "description":"雪".repeat(210), "cover":{"url":"https://image.civitai.com/example"}}).to_string();
        let first = pages.save(text.clone(), 280);
        let prefix = first.split_once("\n[Continue:").unwrap().0;
        assert_eq!(format!("{}{}",prefix,pages.page(0,prefix.len(),1000).unwrap()),text);
        assert!(pages.page(0,usize::MAX,400).is_none());
    }

    #[test]
    fn preview_is_not_a_new_user_instruction() {
        let mut messages = conversation();
        messages.extend([json!({"role":"assistant","tool_calls":[{"id":"one"}]}),
            json!({"role":"tool","tool_call_id":"one","content":"Preview"}),
            json!({"role":"user","content":[{"type":"image_url","image_url":{"url":"data:image/jpeg;base64,AAAA"}}]})]);
        let request = payload("vision", &messages, &[], 8192).unwrap();
        assert_eq!(request["messages"],json!(messages));
    }

    #[test]
    fn history_discards_only_old_pairs_and_never_slices_the_question() {
        let mut messages = conversation();
        messages.splice(1..1, [
            json!({"role":"user","content":"длинный текст ".repeat(2000)}),
            json!({"role":"assistant","content":"old answer"}),
            json!({"role":"user","content":"recent question"}),
            json!({"role":"assistant","content":"recent answer"}),
        ]);
        let request = payload("local", &messages, &[], 8192).unwrap();
        assert_eq!(request["messages"], json!([messages[0],messages[3],messages[4],messages[5]]));
        assert_eq!(payload("big", &messages, &[], 65536).unwrap()["messages"], json!(messages));
        messages[5]["content"] = json!("x".repeat(50000));
        assert!(payload("local", &messages, &[], 8192).is_none());
    }

    #[test]
    fn vision_is_not_charged_for_base64_and_tool_pairs_stay_together() {
        let mut messages = conversation();
        messages[1]["content"] = json!([
            {"type":"image_url","image_url":{"url":format!("data:image/png;base64,{}", "a".repeat(60000))}},
            {"type":"text","text":"Describe it."},
        ]);
        let previous = json!({"role":"assistant","tool_calls":[{"id":"old"}]});
        let latest = json!({"role":"assistant","tool_calls":[{"id":"next"}]});
        let result = json!({"role":"tool","tool_call_id":"next","content":tool_text("описание".repeat(3000),8192,1)});
        messages.extend([previous, json!({"role":"tool","tool_call_id":"old","content":"a".repeat(80000)}), latest.clone(), result.clone()]);
        let request = payload("local", &messages, &[], 8192).unwrap();
        assert_eq!(request["messages"], json!([messages[0],messages[1],latest,result]));
    }

    #[test]
    fn context_error_is_not_a_generic_http_400() {
        assert!(context_error("exceeded_context_size_error: prompt_tokens 26617"));
        assert!(context_error("This model's maximum context length is 8192 tokens"));
        assert!(!context_error("invalid model"));
    }
}
