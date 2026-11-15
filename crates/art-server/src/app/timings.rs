//! The latest timing steps kept in memory for the agent and the person to compare engines (`GET /timings`).

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use axum::extract::Query;
use axum::Json;
use serde_json::{json, Value};

static LOG: Mutex<VecDeque<Value>> = Mutex::new(VecDeque::new());

/// How many steps are kept; older ones leave.
const KEPT: usize = 500;

/// Keeps one finished step: its `kind` and what it took.
pub(crate) fn note(step: Value) {
    let mut log = LOG.lock().unwrap_or_else(|p| p.into_inner());
    if log.len() >= KEPT {
        log.pop_front();
    }
    log.push_back(step);
}

/// GET /timings?kind=&last= — the latest steps, oldest first: every kind or one `kind`; the last `last` (100).
pub async fn route(Query(q): Query<HashMap<String, String>>) -> Json<Value> {
    let kind = q.get("kind").map(String::as_str).filter(|k| !k.is_empty());
    let last = q.get("last").and_then(|n| n.parse::<usize>().ok()).unwrap_or(100);
    let log = LOG.lock().unwrap_or_else(|p| p.into_inner());
    let picked: Vec<&Value> = log.iter().filter(|s| kind.is_none_or(|k| s["kind"] == k)).collect();
    let from = picked.len().saturating_sub(last);
    Json(json!({ "steps": picked[from..] }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn query(pairs: &[(&str, &str)]) -> Query<HashMap<String, String>> {
        Query(pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
    }

    #[tokio::test]
    async fn the_latest_steps_of_a_kind_come_back_oldest_first() {
        {
            let mut log = LOG.lock().unwrap_or_else(|p| p.into_inner());
            log.clear();
            log.push_back(json!({ "kind": "generate", "engine": "a" }));
            log.push_back(json!({ "kind": "load", "engine": "b" }));
            log.push_back(json!({ "kind": "generate", "engine": "c" }));
            log.push_back(json!({ "kind": "generate", "engine": "d" }));
        }
        let Json(body) = route(query(&[("kind", "generate"), ("last", "2")])).await;
        let engines: Vec<&str> = body["steps"].as_array().unwrap().iter().map(|s| s["engine"].as_str().unwrap()).collect();
        assert_eq!(engines, ["c", "d"]);
    }
}

