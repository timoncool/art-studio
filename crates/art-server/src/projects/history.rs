use serde::{Deserialize, Serialize};

use super::model::{HistoryItem, HISTORY_KEPT, VERSION};

/// The history of all prompts, outside any project: `<data>/prompt-history.json`.
#[derive(Serialize, Deserialize)]
pub(super) struct Global {
    pub(super) version: u32,
    pub(super) items: Vec<HistoryItem>,
}

impl Global {
    pub(super) fn empty() -> Self {
        Global { version: VERSION, items: Vec::new() }
    }
}

/// Puts a prompt on top of a history: the same prompt written before moves up instead of repeating, and only the
/// latest `HISTORY_KEPT` stay. An empty prompt is not kept.
pub(super) fn push(items: &mut Vec<HistoryItem>, prompt: &str, at: u64) {
    let prompt = prompt.trim();
    if prompt.is_empty() {
        return;
    }
    items.retain(|item| item.prompt != prompt);
    items.insert(0, HistoryItem { prompt: prompt.to_string(), at });
    items.truncate(HISTORY_KEPT);
}

/// The prompts that contain `query` whatever its case, newest first.
pub(super) fn search(items: &[HistoryItem], query: Option<&str>, limit: usize) -> Vec<HistoryItem> {
    let wanted = query.map(str::trim).filter(|text| !text.is_empty()).map(str::to_lowercase);
    items
        .iter()
        .filter(|item| wanted.as_ref().is_none_or(|wanted| item.prompt.to_lowercase().contains(wanted)))
        .take(limit)
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_history_keeps_the_latest_hundred_newest_first_and_moves_a_repeat_to_the_top() {
        let mut items = Vec::new();
        for n in 0..120 {
            push(&mut items, &format!("prompt {n}"), n);
        }
        assert_eq!(items.len(), HISTORY_KEPT);
        assert_eq!((items[0].prompt.as_str(), items[99].prompt.as_str()), ("prompt 119", "prompt 20"));
        push(&mut items, "  prompt 50 ", 500);
        assert_eq!(items.len(), HISTORY_KEPT);
        assert_eq!((items[0].prompt.as_str(), items[0].at, items[1].prompt.as_str()), ("prompt 50", 500, "prompt 119"));
        assert_eq!(items.iter().filter(|item| item.prompt == "prompt 50").count(), 1);
        push(&mut items, "   ", 600);
        assert_eq!(items[0].prompt, "prompt 50");
    }

    #[test]
    fn a_search_ignores_case_and_keeps_the_order() {
        let mut items = Vec::new();
        for (at, prompt) in ["A Red Kite", "blue boat", "red barn", "Кошка на крыше"].into_iter().enumerate() {
            push(&mut items, prompt, at as u64);
        }
        let found: Vec<_> = search(&items, Some("RED"), 10).into_iter().map(|item| item.prompt).collect();
        assert_eq!(found, ["red barn", "A Red Kite"]);
        assert_eq!(search(&items, Some("кошка"), 10).len(), 1);
        assert_eq!(search(&items, Some(""), 2).len(), 2);
        assert!(search(&items, Some("zebra"), 10).is_empty());
    }
}
