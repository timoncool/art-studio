//! Weekly popularity by tokens, not a quality score.
//! Source: OpenRouter (openrouter.ai/rankings), as of response meta.as_of.
//! https://openrouter.ai/docs/api/api-reference/datasets/daily-token-totals-for-top-50-models

use chrono::{DateTime, Datelike, Days, NaiveDate, Utc, Weekday};
use serde::Deserialize;
use std::{
    collections::HashMap,
    path::Path,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

const ENDPOINT: &str = "https://openrouter.ai/api/v1/datasets/rankings-daily";
const TIMEOUT: Duration = Duration::from_secs(9);
const TTL: Duration = Duration::from_secs(3600);
const RETRY: Duration = Duration::from_secs(120);

#[derive(Clone, Default)]
pub(crate) struct Ranks {
    pub(crate) as_of: Option<String>,
    positions: HashMap<String, usize>,
}

impl Ranks {
    pub(crate) fn rank(&self, id: &str, canonical: Option<&str>) -> Option<usize> {
        // A provider-supplied canonical slug, never a guessed date suffix or a
        // stripped :free variant. Keep the rank in the public chart, not in the
        // subset of models available to this particular user.
        let id = id.strip_prefix("cloud:openrouter:").unwrap_or(id);
        canonical
            .and_then(|slug| self.positions.get(slug))
            .or_else(|| self.positions.get(id))
            .copied()
    }
}

#[derive(Deserialize)]
struct Dataset {
    data: Vec<Row>,
    meta: Meta,
}

#[derive(Deserialize)]
struct Meta {
    start_date: String,
    end_date: String,
    as_of: String,
}

#[derive(Deserialize)]
struct Row {
    date: String,
    model_permaslug: String,
    total_tokens: String,
}

fn parse(bytes: &[u8], today: NaiveDate) -> Option<Ranks> {
    let Dataset { data, meta } = serde_json::from_slice(bytes).ok()?;
    let start = meta.start_date.parse::<NaiveDate>().ok()?;
    let end = meta.end_date.parse::<NaiveDate>().ok()?;
    let published = DateTime::parse_from_rfc3339(&meta.as_of)
        .ok()?
        .with_timezone(&Utc);
    let complete_through = end
        .min(today.pred_opt()?)
        .min(published.date_naive().pred_opt()?);

    // The default 30-day window lets us use the last fully reported week
    // even if publication lags. Ignore partial buckets on either boundary.
    let mut latest = None;
    let mut rows = Vec::new();
    for row in data {
        let date = row.date.parse::<NaiveDate>().ok()?;
        if date.weekday() != Weekday::Mon
            || date < start
            || date.checked_add_days(Days::new(6))? > complete_through
            || latest.is_some_and(|week| date < week)
        {
            continue;
        }
        if latest != Some(date) {
            latest = Some(date);
            rows.clear();
        }
        let slug = row.model_permaslug;
        if slug == "other" {
            continue;
        }
        if slug.is_empty() || slug.len() > 512 || rows.len() >= 50 {
            return None;
        }
        let tokens = row.total_tokens.parse::<u128>().ok()?;
        rows.push((std::cmp::Reverse(tokens), slug));
    }
    if rows.is_empty() {
        return None;
    }
    // Match the documented ordering including alphabetical tie breaks.
    rows.sort_unstable();
    let mut positions = HashMap::new();
    for (index, (_, slug)) in rows.into_iter().enumerate() {
        if positions.insert(slug, index + 1).is_some() {
            return None;
        }
    }
    Some(Ranks {
        positions,
        as_of: Some(meta.as_of),
    })
}

async fn fetch(key: &str, images: bool) -> Option<Ranks> {
    let modality = if images { "image_output" } else { "text" };
    let url = format!("{ENDPOINT}?period=week&modality={modality}");
    let client = dub_llm::net::async_builder()
        .user_agent(vs_providers::http::USER_AGENT)
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(8))
        .build()
        .ok()?;
    let bytes = super::download(&client, &url, key).await.ok()?;
    parse(&bytes, Utc::now().date_naive())
}

// Public chart data only: two bounded slots, no credentials or HTTP clients.
// Coalesce simultaneous requests per modality, including when the API is down.
struct Cached {
    at: Instant,
    ranks: Ranks,
}

static TEXT: Mutex<Option<Cached>> = Mutex::const_new(None);
static IMAGES: Mutex<Option<Cached>> = Mutex::const_new(None);

pub(crate) async fn load(key: &str, images: bool, root: &Path) -> Ranks {
    if key.trim().is_empty() || crate::netpolicy::offline(root) {
        return Ranks::default();
    }
    let slot = if images { &IMAGES } else { &TEXT };
    tokio::time::timeout(TIMEOUT, async {
        let mut cache = slot.lock().await;
        if let Some(entry) = cache.as_ref() {
            let ttl = if entry.ranks.as_of.is_some() {
                TTL
            } else {
                RETRY
            };
            if entry.at.elapsed() < ttl {
                return entry.ranks.clone();
            }
        }
        if crate::netpolicy::offline(root) {
            return Ranks::default();
        }
        let ranks = fetch(key, images).await.unwrap_or_default();
        *cache = Some(Cached {
            at: Instant::now(),
            ranks: ranks.clone(),
        });
        ranks
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn dataset(end: &str, rows: &[(&str, &str, &str)]) -> Ranks {
        let data: Vec<_> = rows
            .iter()
            .map(|(date, slug, count)| {
                json!({
                    "date": date, "model_permaslug": slug, "total_tokens": count
                })
            })
            .collect();
        let body = json!({
            "meta": {"start_date":"2026-04-29","end_date":end,"as_of":"2026-05-25T03:00:00Z"},
            "data": data
        });
        parse(
            &serde_json::to_vec(&body).unwrap(),
            "2026-05-26".parse().unwrap(),
        )
        .unwrap_or_default()
    }

    #[test]
    fn uses_the_latest_complete_iso_week_even_with_lag_or_unordered_rows() {
        let rows = [
            ("2026-05-25", "x/partial", "55"),
            ("2026-05-11", "x/previous", "999"),
            ("2026-05-18", "x/recent", "4"),
            ("2026-05-04", "x/older", "888"),
            ("2026-05-18", "other", "9999"),
            ("2026-04-27", "x/truncated", "22"),
        ];
        let current = dataset("2026-05-25", &rows);
        assert_eq!(current.rank("x/recent", None), Some(1));
        assert_eq!(current.rank("x/previous", None), None);
        assert_eq!(current.rank("other", None), None);
        let delayed = dataset("2026-05-23", &rows);
        assert_eq!(delayed.rank("x/previous", None), Some(1));
        assert_eq!(delayed.rank("x/recent", None), None);
        assert_eq!(dataset("2026-05-03", &rows).as_of, None);
    }

    #[test]
    fn canonical_slug_has_priority_and_only_exact_matches_receive_ranks() {
        let ranks = dataset(
            "2026-05-24",
            &[
                ("2026-05-18", "b/model", "9"),
                ("2026-05-18", "c/model-20260518", "100"),
                ("2026-05-18", "a/model", "9"),
            ],
        );
        assert_eq!(ranks.rank("b/model", Some("c/model-20260518")), Some(1));
        assert_eq!(ranks.rank("cloud:openrouter:a/model", None), Some(2));
        assert_eq!(ranks.rank("b/model", Some("unknown")), Some(3));
        assert_eq!(ranks.rank("b/model:free", None), None);
        assert_eq!(ranks.rank("c/model", None), None);
    }

    #[test]
    fn does_not_fabricate_positions_from_partial_or_invalid_data() {
        for rows in [
            [("2026-05-18", "a/a", "2"), ("2026-05-18", "a/a", "3")],
            [("2026-05-18", "a/a", "2"), ("2026-05-18", "b/b", "bad")],
            [("2026-05-11", "a/a", "2"), ("2026-05-18", "other", "3")],
        ] {
            assert_eq!(dataset("2026-05-24", &rows).rank("a/a", None), None);
        }
    }
}
