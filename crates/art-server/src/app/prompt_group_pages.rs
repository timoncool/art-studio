//! Short-lived, in-memory snapshots of ranked Library prompt groups.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use uuid::Uuid;

use crate::library::SimilarPromptGroup;

const MAX_SNAPSHOTS: usize = 4;
const MAX_RETAINED_BYTES: usize = 32 * 1024 * 1024;
const TTL: Duration = Duration::from_secs(5 * 60);

#[derive(Clone, Default)]
pub(super) struct PromptGroupPages {
    snapshots: Arc<Mutex<VecDeque<Snapshot>>>,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Page {
    pub(super) rows: Vec<SimilarPromptGroup>,
    pub(super) next: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct StaleCursor;

struct Snapshot {
    key: String,
    rows: Vec<SimilarPromptGroup>,
    page_size: usize,
    created: Instant,
    text_bytes: usize,
    // A token is allocated only when its preceding page is returned. Both indices are
    // bounded by the number of remaining pages in this snapshot.
    tokens: Vec<Uuid>,
    offsets: HashMap<Uuid, usize>,
}

impl PromptGroupPages {
    /// Rows come from one bounded Library scan. The retention budget measures UTF-8 prompt
    /// and filter key bytes; row and cursor metadata are separately bounded by the scan and
    /// snapshot limits. Expiration and eviction are applied on cache access.
    pub(super) fn insert(
        &self,
        filter_key: String,
        rows: Vec<SimilarPromptGroup>,
        page_size: usize,
        now: Instant,
    ) -> Page {
        let page_size = page_size.max(1);
        if rows.len() <= page_size {
            return Page { rows, next: None };
        }
        let text_bytes = filter_key.len() + rows.iter().map(|row| row.prompt.len()).sum::<usize>();
        assert!(
            text_bytes <= MAX_RETAINED_BYTES,
            "a bounded Library scan and its filter key must fit in one retained snapshot"
        );
        let mut snapshots = self
            .snapshots
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        prune_expired(&mut snapshots, now);
        let mut retained = snapshots
            .iter()
            .map(|snapshot| snapshot.text_bytes)
            .sum::<usize>();
        while snapshots.len() >= MAX_SNAPSHOTS || retained + text_bytes > MAX_RETAINED_BYTES {
            let oldest = snapshots
                .pop_front()
                .expect("one snapshot fits the retention budget");
            retained -= oldest.text_bytes;
        }
        let index = snapshots.len();
        snapshots.push_back(Snapshot {
            key: filter_key,
            rows,
            page_size,
            created: now,
            text_bytes,
            tokens: Vec::new(),
            offsets: HashMap::new(),
        });
        render_page(&mut snapshots, index, 0)
    }

    pub(super) fn page(
        &self,
        token: &str,
        filter_key: &str,
        now: Instant,
    ) -> Result<Page, StaleCursor> {
        if token.len() != 32
            || !token
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            return Err(StaleCursor);
        }
        let token = Uuid::parse_str(token).map_err(|_| StaleCursor)?;
        let mut snapshots = self
            .snapshots
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        prune_expired(&mut snapshots, now);
        let (index, offset) = snapshots
            .iter()
            .enumerate()
            .find_map(|(index, snapshot)| {
                if snapshot.key != filter_key {
                    return None;
                }
                snapshot.offsets.get(&token).map(|&offset| (index, offset))
            })
            .ok_or(StaleCursor)?;
        Ok(render_page(&mut snapshots, index, offset))
    }
}

fn prune_expired(snapshots: &mut VecDeque<Snapshot>, now: Instant) {
    snapshots.retain(|snapshot| now.saturating_duration_since(snapshot.created) < TTL);
}

fn render_page(snapshots: &mut VecDeque<Snapshot>, index: usize, start: usize) -> Page {
    let snapshot = &snapshots[index];
    let end = start
        .saturating_add(snapshot.page_size)
        .min(snapshot.rows.len());
    let rows = snapshot.rows[start..end].to_vec();
    if end == snapshot.rows.len() {
        return Page { rows, next: None };
    }
    let next_index = end / snapshot.page_size - 1;
    let token = if let Some(&token) = snapshot.tokens.get(next_index) {
        token
    } else {
        let token = loop {
            let token = Uuid::new_v4();
            if !snapshots
                .iter()
                .any(|snapshot| snapshot.offsets.contains_key(&token))
            {
                break token;
            }
        };
        let snapshot = &mut snapshots[index];
        debug_assert_eq!(next_index, snapshot.tokens.len());
        snapshot.tokens.push(token);
        snapshot.offsets.insert(token, end);
        token
    };
    Page {
        rows,
        next: Some(token.simple().to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(prompt: impl Into<String>) -> SimilarPromptGroup {
        SimilarPromptGroup {
            prompt: prompt.into(),
            count: 2,
            score: 8_571,
        }
    }

    fn scan(prefix: &str) -> Vec<SimilarPromptGroup> {
        ["a", "b", "c", "d", "e"]
            .into_iter()
            .map(|prompt| row(format!("{prefix}{prompt}")))
            .collect()
    }

    #[test]
    fn prompt_group_pages_retry_returns_the_same_page_and_tie_order_after_another_scan() {
        let cache = PromptGroupPages::default();
        let shared = cache.clone();
        let now = Instant::now();
        let rows = scan("before ");
        let first = cache.insert("filter".into(), rows.clone(), 2, now);
        assert_eq!(first.rows, rows[..2]);
        let second_token = first.next.unwrap();
        let second = shared.page(&second_token, "filter", now).unwrap();
        assert_eq!(second.rows, rows[2..4]);
        let latest = cache.insert("filter".into(), scan("after "), 2, now);
        assert_ne!(latest.next.as_ref(), Some(&second_token));
        assert_eq!(cache.page(&second_token, "filter", now), Ok(second));
        let last_token = shared
            .page(&second_token, "filter", now)
            .unwrap()
            .next
            .unwrap();
        let last = cache.page(&last_token, "filter", now).unwrap();
        assert_eq!(last.rows, rows[4..]);
        assert_eq!(last.next, None);
        assert_eq!(cache.page(&last_token, "filter", now), Ok(last));
    }

    #[test]
    fn prompt_group_pages_refuses_wrong_filter_and_expires_on_fixed_boundary() {
        let cache = PromptGroupPages::default();
        let now = Instant::now();
        let token = cache
            .insert("scope=A".into(), scan("old "), 2, now)
            .next
            .unwrap();
        assert_eq!(token.len(), 32);
        assert_eq!(cache.page(&token, "scope=B", now), Err(StaleCursor));
        assert_eq!(cache.page("not-a-token", "scope=A", now), Err(StaleCursor));
        assert!(cache
            .page(&token, "scope=A", now + TTL - Duration::from_millis(1))
            .is_ok());
        assert_eq!(cache.page(&token, "scope=A", now + TTL), Err(StaleCursor));
    }

    #[test]
    fn prompt_group_pages_evicts_oldest_snapshot_regardless_of_recent_reads() {
        let cache = PromptGroupPages::default();
        let now = Instant::now();
        let first = cache
            .insert("first".into(), scan("old "), 2, now)
            .next
            .unwrap();
        for index in 1..MAX_SNAPSHOTS {
            cache.insert(index.to_string(), scan("later "), 2, now);
        }
        assert!(cache.page(&first, "first", now).is_ok());
        let latest = cache
            .insert("new".into(), scan("new "), 2, now)
            .next
            .unwrap();
        assert_eq!(cache.page(&first, "first", now), Err(StaleCursor));
        assert!(cache.page(&latest, "new", now).is_ok());
        assert_eq!(cache.snapshots.lock().unwrap().len(), MAX_SNAPSHOTS);
    }

    #[test]
    fn prompt_group_pages_evicts_for_the_combined_utf8_text_budget() {
        let cache = PromptGroupPages::default();
        let now = Instant::now();
        let input = || {
            vec![
                row("short first page"),
                row("é".repeat(MAX_RETAINED_BYTES / 6 + 1)),
            ]
        };
        let oldest = cache.insert("old".into(), input(), 1, now).next.unwrap();
        let middle = cache.insert("middle".into(), input(), 1, now).next.unwrap();
        let latest = cache.insert("latest".into(), input(), 1, now).next.unwrap();
        assert_eq!(cache.page(&oldest, "old", now), Err(StaleCursor));
        assert!(cache.page(&middle, "middle", now).is_ok());
        assert!(cache.page(&latest, "latest", now).is_ok());
        let retained = cache.snapshots.lock().unwrap();
        assert_eq!(retained.len(), 2);
        assert!(retained.iter().map(|scan| scan.text_bytes).sum::<usize>() <= MAX_RETAINED_BYTES);
    }

    #[test]
    fn prompt_group_pages_does_not_retain_empty_or_single_page_scans() {
        let cache = PromptGroupPages::default();
        let now = Instant::now();
        assert_eq!(
            cache.insert("empty".into(), Vec::new(), 2, now),
            Page {
                rows: Vec::new(),
                next: None
            }
        );
        let rows = vec![row("first"), row("second")];
        assert_eq!(
            cache.insert("one page".into(), rows.clone(), 2, now),
            Page { rows, next: None }
        );
        assert!(cache.snapshots.lock().unwrap().is_empty());
    }
}
