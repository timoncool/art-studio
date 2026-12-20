use std::collections::HashMap;

use super::model::{Project, Summary, BrokenShown, Broken};
use super::error::broken_words;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Sort {
    #[default]
    Opened,
    Changed,
    Created,
    Name,
}

impl Sort {
    pub(crate) fn parse(text: &str) -> Option<Sort> {
        match text {
            "opened" => Some(Sort::Opened),
            "changed" => Some(Sort::Changed),
            "created" => Some(Sort::Created),
            "name" => Some(Sort::Name),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct ListQuery {
    pub(crate) text: Option<String>,
    pub(crate) sort: Sort,
    pub(crate) limit: Option<usize>,
}

/// One folder of the projects folder, read.
pub(super) enum Entry<P = Project> {
    Open(String, P),
    Broken(String, Broken),
}

pub(super) struct ScannedProject {
    pub(super) is_canvas_storage: bool,
    pub(super) name: String,
    pub(super) opened_at: u64,
    pub(super) revision: u64,
    pub(super) author: String,
    created_at: u64,
    changed_at: u64,
    pinned: bool,
    boards: usize,
}

impl From<Project> for ScannedProject {
    fn from(project: Project) -> Self {
        Self {
            is_canvas_storage: project.is_canvas_storage(),
            name: project.name,
            opened_at: project.opened_at,
            revision: project.revision,
            author: project.author,
            created_at: project.created_at,
            changed_at: project.changed_at,
            pinned: project.pinned,
            boards: project.boards.len(),
        }
    }
}

/// The first second of the local day, as Unix seconds.
pub(crate) fn local_day_start() -> u64 {
    use chrono::Timelike;
    let now = chrono::Local::now();
    (now.timestamp() - i64::from(now.time().num_seconds_from_midnight())).max(0) as u64
}

/// Which group of the list a project belongs to: pinned first, then by when it was opened. `today_start` is the
/// first second of the local day; the week is the seven days that end today.
pub(super) fn group_of(pinned: bool, opened_at: u64, today_start: u64) -> &'static str {
    const DAY: u64 = 86_400;
    if pinned {
        "pinned"
    } else if opened_at >= today_start {
        "today"
    } else if opened_at + 6 * DAY >= today_start {
        "week"
    } else {
        "earlier"
    }
}

/// The list: filtered by the text over names, grouped (pinned, today, this week, earlier) and sorted inside a
/// group. `running` counts the pictures being made, by project.
pub(super) fn arrange(entries: Vec<Entry<ScannedProject>>, query: &ListQuery, today_start: u64, running: &HashMap<String, u32>) -> (Vec<Summary>, usize) {
    let mut shown: Vec<Summary> = entries
        .into_iter()
        .map(|entry| match entry {
            Entry::Open(id, project) => Summary {
                group: group_of(project.pinned, project.opened_at, today_start),
                running: running.get(&id).copied().unwrap_or(0),
                boards: project.boards,
                is_canvas_storage: project.is_canvas_storage,
                id,
                name: project.name,
                created_at: project.created_at,
                opened_at: project.opened_at,
                changed_at: project.changed_at,
                pinned: project.pinned,
                revision: project.revision,
                broken: None,
            },
            Entry::Broken(id, why) => Summary {
                group: "earlier",
                running: 0,
                boards: 0,
                is_canvas_storage: false,
                name: id.clone(),
                created_at: 0,
                opened_at: 0,
                changed_at: 0,
                pinned: false,
                revision: 0,
                broken: Some(BrokenShown { code: why.code, detail: broken_words(&why) }),
                id,
            },
        })
        .collect();
    if let Some(text) = query.text.as_deref().map(str::trim).filter(|text| !text.is_empty()).map(str::to_lowercase) {
        shown.retain(|item| item.name.to_lowercase().contains(&text));
    }
    let total = shown.len();
    let rank = |group: &str| super::model::GROUPS.iter().position(|known| *known == group).unwrap_or(usize::MAX);
    shown.sort_by(|a, b| {
        rank(a.group).cmp(&rank(b.group)).then_with(|| match query.sort {
            Sort::Opened => b.opened_at.cmp(&a.opened_at),
            Sort::Changed => b.changed_at.cmp(&a.changed_at),
            Sort::Created => b.created_at.cmp(&a.created_at),
            Sort::Name => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        })
        .then_with(|| a.id.cmp(&b.id))
    });
    if let Some(limit) = query.limit {
        shown.truncate(limit);
    }
    (shown, total)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: u64 = 86_400;

    fn project(name: &str, opened: u64, pinned: bool) -> ScannedProject {
        let mut project = Project::fresh(name.to_string(), opened);
        project.pinned = pinned;
        project.into()
    }

    fn ids(items: &[Summary]) -> Vec<&str> {
        items.iter().map(|item| item.id.as_str()).collect()
    }

    #[test]
    fn groups_split_at_the_local_day_and_the_week() {
        let today = 100 * DAY;
        assert_eq!(group_of(true, 0, today), "pinned");
        assert_eq!(group_of(false, today, today), "today");
        assert_eq!(group_of(false, today - 1, today), "week");
        assert_eq!(group_of(false, today - 6 * DAY, today), "week");
        assert_eq!(group_of(false, today - 6 * DAY - 1, today), "earlier");
    }

    #[test]
    fn a_list_puts_pinned_first_then_groups_and_sorts_inside_them() {
        let today = 100 * DAY;
        let entries = vec![
            Entry::Open("old".into(), project("Old harbour", today - 30 * DAY, false)),
            Entry::Open("now".into(), project("Zebra", today + 10, false)),
            Entry::Open("pin".into(), project("Pinned one", today - 40 * DAY, true)),
            Entry::Open("wk".into(), project("alpha", today - 2 * DAY, false)),
            Entry::Open("now2".into(), project("Apple", today + 20, false)),
        ];
        let (opened, total) = arrange(entries, &ListQuery::default(), today, &HashMap::new());
        assert_eq!(total, 5);
        assert_eq!(ids(&opened), ["pin", "now2", "now", "wk", "old"]);
        assert_eq!(opened.iter().map(|item| item.group).collect::<Vec<_>>(), ["pinned", "today", "today", "week", "earlier"]);
    }

    #[test]
    fn sorting_by_name_search_limit_and_running_counts() {
        let today = 100 * DAY;
        let entries = || {
            vec![
                Entry::Open("b".into(), project("beta", today, false)),
                Entry::Open("a".into(), project("Alpha", today, false)),
                Entry::Open("c".into(), project("Gamma beta", today - 20 * DAY, false)),
            ]
        };
        let by_name = ListQuery { sort: Sort::Name, ..Default::default() };
        assert_eq!(ids(&arrange(entries(), &by_name, today, &HashMap::new()).0), ["a", "b", "c"]);
        let search = ListQuery { text: Some(" BETA ".into()), ..Default::default() };
        let (found, total) = arrange(entries(), &search, today, &HashMap::from([("c".to_string(), 3)]));
        assert_eq!((ids(&found), total, found[1].running), (vec!["b", "c"], 2, 3));
        let limited = ListQuery { limit: Some(1), sort: Sort::Created, ..Default::default() };
        let (first, total) = arrange(entries(), &limited, today, &HashMap::new());
        assert_eq!((first.len(), total), (1, 3));
    }

    #[test]
    fn compact_scans_preserve_list_and_startup_data_without_retaining_canvas() {
        use serde_json::json;

        let _language = crate::i18n::test_language("en");
        let root = tempfile::tempdir().unwrap();
        let store = super::super::store::Projects::new(root.path());
        let pinned = crate::platform::ids::new_id();
        let recent = crate::platform::ids::new_id();
        let taken_name = t!("project-default-name", n = "1".to_string());
        let today = 100 * DAY;
        let write = |pid: &str, project: serde_json::Value| {
            let dir = store.dir.join(pid);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("project.json"), serde_json::to_vec(&project).unwrap()).unwrap();
        };
        let step = |id: &str, parent: Option<&str>| json!({
            "id": id, "parent": parent, "reason": "edit", "at": 2, "preview": "a".repeat(64),
            "document": { "width": 1, "height": 1, "merged": "a".repeat(64), "stack": [] }
        });
        let canvas = json!({ "canvasid": {
            "source_work": null, "head": "current", "head_revision": 7,
            "steps": [step("initial", None), step("current", Some("initial"))], "points": []
        }});
        for (pid, name, opened_at, pinned) in [
            (&pinned, taken_name.as_str(), today - DAY, true),
            (&recent, "Recent", today + 1, false),
        ] {
            write(pid, json!({
                "version": 2, "name": name, "created_at": 1, "opened_at": opened_at, "changed_at": 2,
                "pinned": pinned, "revision": 7, "author": "agent",
                "boards": [{ "id": "board", "name": "Board", "works": ["work"] }],
                "canvas": canvas,
            }));
        }
        write("broken", json!({
            "version": 2, "name": "Broken", "created_at": 1, "opened_at": today + 2, "changed_at": 2,
            "canvas": "not a canvas map",
        }));

        let entries = store.scan_compact().unwrap();
        assert_eq!(entries.len(), 3);
        let mut broken_detail = None;
        for entry in entries {
            match entry {
                Entry::Open(id, ScannedProject { name, opened_at, revision, author, created_at, changed_at, pinned: is_pinned, boards, is_canvas_storage }) => {
                    assert!(!is_canvas_storage);
                    let expected = if id == pinned {
                        (taken_name.as_str(), today - DAY, true)
                    } else {
                        assert_eq!(id, recent);
                        ("Recent", today + 1, false)
                    };
                    assert_eq!((name.as_str(), opened_at, is_pinned), expected);
                    assert_eq!((revision, author.as_str(), created_at, changed_at, boards), (7, "agent", 1, 2, 1));
                }
                Entry::Broken(id, why) => {
                    assert_eq!(id, "broken");
                    assert_eq!(why.code, "project_bad_json");
                    assert!(why.path.ends_with("project.json"));
                    assert!(!why.error.is_empty());
                    broken_detail = Some(broken_words(&why));
                }
            }
        }
        let listing = store.list(&ListQuery::default(), today, &HashMap::from([(pinned.clone(), 3)])).unwrap();
        assert_eq!(listing.total, 3);
        assert_eq!(listing.resume.as_deref(), Some(recent.as_str()));
        assert_eq!(ids(&listing.projects), [pinned.as_str(), recent.as_str(), "broken"]);
        let pinned_summary = &listing.projects[0];
        assert_eq!((pinned_summary.group, pinned_summary.running, pinned_summary.boards, pinned_summary.revision), ("pinned", 3, 1, 7));
        assert_eq!(listing.projects[1].group, "today");
        assert_eq!(listing.projects[2].broken, Some(BrokenShown { code: "project_bad_json", detail: broken_detail.unwrap() }));

        assert_eq!(store.default_name().unwrap(), t!("project-default-name", n = "2".to_string()));
        assert_eq!(store.open(), 1);
        for pid in [pinned, recent] {
            assert_eq!(crate::app::revision(&pid), 7);
            assert_eq!(crate::app::last_author(&pid).as_deref(), Some("agent"));
            let shown = store.get(&pid).unwrap();
            let steps = shown.project.canvas["canvasid"].retained().map(|step| step.info.id.as_str()).collect::<Vec<_>>();
            assert_eq!(steps, ["initial", "current"]);
        }
    }
}
