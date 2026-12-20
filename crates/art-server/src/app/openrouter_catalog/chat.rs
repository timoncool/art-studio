//! Text-only output catalogue. Never persist account data or send prompts here.
use super::{download, Error, PUBLISH};
use crate::{platform::credentials, AppState};
use axum::{
    extract::State,
    response::{IntoResponse, Response},
    Json,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::RwLock, time::Duration};

const CHAT_MODELS: &str = "https://openrouter.ai/api/v1/models/user?output_modalities=text";

#[derive(Debug, Serialize)]
struct Model {
    id: String,
    name: String,
    context_length: usize,
    vision: bool,
    tools: bool,
    rank: Option<usize>,
    input_per_million: Option<f64>,
    output_per_million: Option<f64>,
}

// Only the public capability flags are used by the chat prompt budget.
// This is not a source of authorization for paid requests.
static CAPS: RwLock<BTreeMap<String, (usize, bool, bool)>> = RwLock::new(BTreeMap::new());

pub(crate) fn capabilities(id: &str) -> Option<(usize, bool)> {
    CAPS.read().ok()?.get(id).map(|m| (m.0, m.1))
}

pub(crate) fn vision(id: &str) -> Option<bool> {
    CAPS.read().ok()?.get(id).map(|m| m.2)
}

// OpenRouter reports USD per token. A missing or variable (-1) rate isn't zero.
fn per_million(value: &Value) -> Option<f64> {
    let price = match value {
        Value::String(raw) => {
            let raw = raw.trim();
            let rate = raw.parse::<f64>().ok()?;
            // Don't accidentally present an underflowed decimal as a free rate.
            let significand = raw.split(['e', 'E']).next()?;
            if rate == 0.0 && significand.bytes().any(|b| matches!(b, b'1'..=b'9')) {
                return None;
            }
            rate
        }
        Value::Number(n) => n.as_f64()?,
        _ => return None,
    };
    let scaled = price * 1_000_000.0;
    (scaled.is_finite() && !price.is_sign_negative()).then_some(scaled)
}

fn rates(pricing: &Value) -> (Option<f64>, Option<f64>) {
    let input = per_million(&pricing["prompt"]);
    let output = per_million(&pricing["completion"]);
    // A request-based or tiered plan cannot be represented by two free token prices.
    if input == Some(0.0)
        && output == Some(0.0)
        && pricing.as_object().is_some_and(|fees| {
            fees.iter().any(|(key, value)| {
                !matches!(key.as_str(), "prompt" | "completion") && per_million(value) != Some(0.0)
            })
        })
    {
        return (None, None);
    }
    (input, output)
}

fn parse(
    raw: &[u8],
    rank: impl Fn(&str, Option<&str>) -> Option<usize>,
) -> Result<Vec<Model>, Error> {
    let doc: Value = serde_json::from_slice(raw).map_err(|_| Error::Format)?;
    let rows = doc["data"].as_array().ok_or(Error::Format)?;
    let mut models = BTreeMap::new();
    let has = |v: &Value, key: &str| v.as_array().is_some_and(|a| a.iter().any(|s| s == key));
    for row in rows {
        let Some(id) = row["id"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let inputs = &row["architecture"]["input_modalities"];
        let outputs = &row["architecture"]["output_modalities"];
        // Batch variants have a separate asynchronous endpoint and tariff.
        if id.ends_with(":batch") || !has(inputs, "text") || !has(outputs, "text") {
            continue;
        }
        let name = row["name"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(id);
        let limit = [
            row["context_length"].as_u64(),
            row["top_provider"]["context_length"].as_u64(),
        ]
        .into_iter()
        .flatten()
        .filter(|n| *n > 0)
        .min()
        .unwrap_or(8192);
        let (input_per_million, output_per_million) = rates(&row["pricing"]);
        models.entry(id).or_insert_with(|| Model {
            id: id.to_owned(),
            name: name.to_owned(),
            context_length: limit.min(usize::MAX as u64) as usize,
            vision: has(inputs, "image"),
            tools: has(&row["supported_parameters"], "tools"),
            rank: rank(id, row["canonical_slug"].as_str()),
            input_per_million,
            output_per_million,
        });
    }
    let mut models: Vec<_> = models.into_values().collect();
    models.sort_by_cached_key(|m| {
        (
            m.rank.unwrap_or(usize::MAX),
            !m.tools,
            !m.vision,
            m.name.to_lowercase(),
        )
    });
    Ok(models)
}

async fn account_models(
    key: &str,
    root: &std::path::Path,
) -> Result<(Vec<Model>, Option<String>), Error> {
    if crate::netpolicy::offline(root) {
        return Err(Error::Offline);
    }
    let client = dub_llm::net::async_builder()
        .user_agent(vs_providers::http::USER_AGENT)
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| Error::Network)?;
    // Rankings are advisory. Their loader has a bounded timeout and returns
    // empty ranks on failure; it can never add models outside this account.
    let (account, ranks) = tokio::join!(
        download(&client, CHAT_MODELS, key),
        super::rankings::load(key, false, root)
    );
    let rows = parse(&account?, |id, canonical| ranks.rank(id, canonical))?;
    Ok((rows, ranks.as_of))
}

async fn discover(st: AppState) -> Result<(Vec<Model>, Option<String>), Error> {
    if crate::netpolicy::offline(&st.models_root) {
        return Err(Error::Offline);
    }
    let (key, _) = credentials::openrouter_api_key().ok_or(Error::Unconfigured)?;
    let (rows, as_of) = account_models(&key, &st.models_root).await?;
    let _publish = PUBLISH.lock().await;
    if credentials::openrouter_api_key().is_none_or(|(current, _)| current != key) {
        return Err(Error::Changed);
    }
    *CAPS.write().map_err(|_| Error::Cache)? = rows
        .iter()
        .map(|m| (m.id.clone(), (m.context_length, m.tools, m.vision)))
        .collect();
    Ok((rows, as_of))
}

pub(crate) async fn list(State(st): State<AppState>) -> Response {
    match discover(st).await {
        Ok((models, as_of)) => (
            [("cache-control", "no-store")],
            Json(json!({ "models": models, "rankings_as_of": as_of })),
        )
            .into_response(),
        Err(err) => err.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_models_are_account_filtered_deduplicated_and_bounded() {
        let text = json!({"input_modalities":["text"], "output_modalities":["text"]});
        let account = json!({"data":[
            {"id":"a/text:free","architecture":text},
            {"id":"a/text:batch","architecture":text},
            {"id":"b/vision","name":"Visual","architecture":{"input_modalities":["text","image"],"output_modalities":["text"]},
             "supported_parameters":["tools"], "context_length":64000,"top_provider":{"context_length":16000}},
            {"id":"b/vision","architecture":text},
            {"id":"c/image","architecture":{"input_modalities":["text"],"output_modalities":["image"]}},
            {"id":"d/audio","architecture":{"input_modalities":["audio"],"output_modalities":["text"]}},
            {"id":"", "architecture":text}
        ]});
        let rows = parse(&serde_json::to_vec(&account).unwrap(), |_, _| None).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows[0].vision && rows[0].tools);
        assert_eq!(rows[0].context_length, 16000);
        assert_eq!(rows[1].name, "a/text:free");
        assert!(!rows[1].vision && !rows[1].tools);
        assert_eq!(rows[1].context_length, 8192);
        assert_eq!(rows[1].input_per_million, None);
        assert_eq!(rows[1].output_per_million, None);
        assert_eq!(rows[1].rank, None);
        assert!(parse(br#"{"error":"bad"}"#, |_, _| None).is_err());
        assert!(parse(br#"{"data":[]}"#, |_, _| None).unwrap().is_empty());
    }

    #[test]
    fn chat_rates_are_usd_per_million_and_only_explicit_free_is_zero() {
        assert_eq!(
            rates(&json!({"prompt":"0.0000025","completion":0.000008})),
            (Some(2.5), Some(8.0))
        );
        assert_eq!(
            rates(&json!({"prompt":"0", "completion":0, "request":"0.0"})),
            (Some(0.0), Some(0.0))
        );
        assert_eq!(rates(&json!({"completion":"0"})), (None, Some(0.0)));
        for fee in [
            json!("0.01"),
            json!(-1),
            json!({"tier":"variable"}),
            Value::Null,
        ] {
            assert_eq!(
                rates(&json!({"prompt":"0", "completion":"0", "request":fee})),
                (None, None)
            );
        }
        for invalid in [
            json!(-1),
            json!("-1"),
            json!("NaN"),
            json!("inf"),
            json!("1e308"),
            json!("1e-999"),
            json!("unknown"),
            json!([1, 2]),
            json!({"price":0}),
            Value::Null,
        ] {
            assert_eq!(per_million(&invalid), None, "{invalid}");
        }
    }

    #[test]
    fn ranked_account_models_match_canonical_slugs_and_keep_unranked_models() {
        let text = json!({"input_modalities":["text"], "output_modalities":["text"]});
        let account = json!({"data":[
            {"id":"a/unknown","architecture":text,"supported_parameters":["tools"]},
            {"id":"a/direct","architecture":text},
            {"id":"b/alias","canonical_slug":"b/version","architecture":text,
             "pricing":{"prompt":"0", "completion":"0.000001"}}
        ]});
        let models = parse(&serde_json::to_vec(&account).unwrap(), |id, slug| {
            match (id, slug) {
                ("b/alias", Some("b/version")) => Some(1),
                ("a/direct", _) => Some(3),
                _ => None,
            }
        })
        .unwrap();
        assert_eq!(
            models.iter().map(|m| m.rank).collect::<Vec<_>>(),
            [Some(1), Some(3), None]
        );
        let rows = json!(models);
        assert_eq!(rows[0]["id"], "b/alias");
        assert_eq!(rows[0]["input_per_million"], 0.0);
        assert_eq!(rows[0]["output_per_million"], 1.0);
        assert!(rows[2]["rank"].is_null() && rows[2]["input_per_million"].is_null());
    }

    #[tokio::test]
    #[ignore = "explicit read-only live OpenRouter chat account and ranking GETs"]
    async fn real_openrouter_chat_discovery_no_generation() {
        let key = std::env::var("OPENROUTER_API_KEY")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .expect("OPENROUTER_API_KEY is required");
        let root = tempfile::tempdir().unwrap();
        let (models, as_of) = account_models(&key, root.path()).await.unwrap();
        if let Some(dir) = std::env::var_os("ART_OR_AUDIT_DIR") {
            let report =
                serde_json::to_vec_pretty(&json!({"models":models, "rankings_as_of":as_of}))
                    .unwrap();
            assert!(!String::from_utf8_lossy(&report).contains(&key));
            std::fs::write(
                std::path::Path::new(&dir).join("openrouter-chat.json"),
                report,
            )
            .unwrap();
        }
        assert!(!models.is_empty());
        let ranked = models.iter().filter(|m| m.rank.is_some()).count();
        let priced = models
            .iter()
            .filter(|m| m.input_per_million.is_some() && m.output_per_million.is_some())
            .count();
        let free = models
            .iter()
            .filter(|m| m.input_per_million == Some(0.0) && m.output_per_million == Some(0.0))
            .count();
        println!(
            "models={} ranked={ranked} priced={priced} free={free}",
            models.len()
        );
        for model in models.iter().filter(|m| m.rank.is_some()).take(5) {
            println!(
                "{}",
                json!({
                    "rank": model.rank, "id": model.id.replace(key.as_str(), "[redacted]"),
                    "input_per_million": model.input_per_million, "output_per_million": model.output_per_million
                })
            );
        }
    }
}
