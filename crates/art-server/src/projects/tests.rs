use std::collections::HashMap;
use std::path::Path;

use serde_json::{json, Map, Value};

use super::bin::FolderBin;
use super::model::Shown;
use super::*;

fn store(root: &Path) -> Projects {
    std::fs::create_dir_all(root.join("projects")).unwrap();
    Projects::with_bin(root, Box::new(FolderBin(root.join("bin"))))
}

fn query() -> ListQuery {
    ListQuery::default()
}

fn names(listing: &store::Listing) -> Vec<String> {
    listing.projects.iter().map(|project| project.name.clone()).collect()
}

fn rewrite(root: &Path, pid: &str, change: impl FnOnce(&mut Value)) {
    let file = root.join("projects").join(pid).join("project.json");
    let mut value: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    change(&mut value);
    std::fs::write(file, serde_json::to_vec(&value).unwrap()).unwrap();
}

fn no_jobs() -> HashMap<String, u32> {
    HashMap::new()
}

#[test]
fn a_new_project_is_a_folder_with_its_file_a_revision_and_a_numbered_default_name() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let first = projects.create(None).unwrap();
    let second = projects.create(Some("  ")).unwrap();
    assert_eq!(first.project.name, t!("project-default-name", n = "1".to_string()));
    assert_eq!(second.project.name, t!("project-default-name", n = "2".to_string()));
    assert!(root.path().join("projects").join(&first.id).join("project.json").is_file());
    assert_eq!((first.project.revision, first.project.version), (1, 1));
    assert_eq!(first.project.author, "studio");
    projects.delete(&first.id, 0).unwrap();
    assert_eq!(projects.create(None).unwrap().project.name, t!("project-default-name", n = "1".to_string()));
    assert_eq!(projects.create(Some(&"x".repeat(121))).unwrap_err().code(), "project_name_long");
    assert!(root.path().join("projects").read_dir().unwrap().all(|entry| entry.unwrap().path().join("project.json").is_file()));
}

#[test]
fn the_list_searches_sorts_groups_and_names_where_to_continue() {
    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let day = 86_400;
    let today = local_day_start();
    let mut made = HashMap::new();
    for (name, opened) in [("Harbour at dusk", today + 1), ("Alpine lake", today - 2 * day), ("Old castle", today - 30 * day), ("Harbour lights", today + 2)] {
        let project = projects.create(Some(name)).unwrap();
        rewrite(root.path(), &project.id, |value| value["opened_at"] = json!(opened));
        made.insert(name, project.id);
    }
    projects.patch(&made["Old castle"], None, Some(true)).unwrap();

    let all = projects.list(&query(), today, &no_jobs()).unwrap();
    assert_eq!(names(&all), ["Old castle", "Harbour lights", "Harbour at dusk", "Alpine lake"]);
    assert_eq!(all.projects.iter().map(|project| project.group).collect::<Vec<_>>(), ["pinned", "today", "today", "week"]);
    assert_eq!(all.resume.as_deref(), Some(made["Harbour lights"].as_str()));

    let found = projects.list(&ListQuery { text: Some("harbour".into()), sort: Sort::Name, limit: Some(1) }, today, &no_jobs()).unwrap();
    assert_eq!((names(&found), found.total), (vec!["Harbour at dusk".to_string()], 2));
    let running = HashMap::from([(made["Alpine lake"].clone(), 2)]);
    assert_eq!(projects.list(&query(), today, &running).unwrap().projects[3].running, 2);

    projects.open_project(&made["Alpine lake"]).unwrap();
    assert_eq!(projects.list(&query(), today, &no_jobs()).unwrap().resume.as_deref(), Some(made["Alpine lake"].as_str()));
}

#[test]
fn opening_stamps_the_time_and_keeps_the_revision_but_an_edit_raises_it() {
    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let made = projects.create(Some("One")).unwrap();
    rewrite(root.path(), &made.id, |value| value["opened_at"] = json!(5));
    let opened = projects.open_project(&made.id).unwrap();
    assert!(opened.project.opened_at > 5);
    assert_eq!(opened.project.revision, 1);
    let renamed = projects.patch(&made.id, Some("Two"), None).unwrap();
    assert_eq!((renamed.project.revision, renamed.project.name.as_str()), (2, "Two"));
    assert_eq!(crate::app::revision(&made.id), 2);
    assert_eq!(projects.patch(&made.id, Some("  "), None).unwrap_err().code(), "project_name_empty");
    assert_eq!(projects.get(&made.id).unwrap().project.revision, 2);
}

#[test]
fn a_project_keeps_its_own_settings_apart_from_the_defaults() {
    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let made = projects.create(Some("One")).unwrap();
    let mut settings = Map::new();
    settings.insert("steps".into(), json!(30));
    settings.insert("model".into(), json!("mock"));
    let saved = projects.replace(&made.id, None, Some(settings.clone())).unwrap();
    assert_eq!(saved.project.settings, settings);
    assert_eq!(projects.get(&made.id).unwrap().project.settings, settings);
    let emptied = projects.replace(&made.id, None, Some(Map::new())).unwrap();
    assert!(emptied.project.settings.is_empty());
    let untouched = projects.replace(&made.id, Some("Renamed"), None).unwrap();
    assert_eq!(untouched.project.name, "Renamed");
    let heavy: Map<String, Value> = Map::from_iter([("text".to_string(), json!("x".repeat(1 << 21)))]);
    assert_eq!(projects.replace(&made.id, None, Some(heavy)).unwrap_err().code(), "project_bad_settings");
}

#[test]
fn a_project_that_does_not_open_is_listed_with_its_reason_and_the_others_stay() {
    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let good = projects.create(Some("Good")).unwrap();
    let dir = |pid: &str| root.path().join("projects").join(pid);
    std::fs::create_dir_all(dir("brokenjson")).unwrap();
    std::fs::write(dir("brokenjson").join("project.json"), "{ not json").unwrap();
    std::fs::create_dir_all(dir("futureone")).unwrap();
    std::fs::write(dir("futureone").join("project.json"), r#"{"version":99,"name":"Later"}"#).unwrap();
    std::fs::create_dir_all(dir("nofile")).unwrap();
    std::fs::create_dir_all(root.path().join("projects").join(".stray")).unwrap();

    let again = store(root.path());
    assert_eq!(again.open(), 3);
    let listing = again.list(&query(), local_day_start(), &no_jobs()).unwrap();
    assert_eq!(listing.projects.len(), 4);
    let reason = |id: &str| listing.projects.iter().find(|project| project.id == id).and_then(|project| project.broken.as_ref()).map(|broken| broken.code);
    assert_eq!(reason("brokenjson"), Some("project_bad_json"));
    assert_eq!(reason("futureone"), Some("project_unknown_version"));
    assert_eq!(reason("nofile"), Some("project_file_missing"));
    assert_eq!(reason(&good.id), None);
    assert_eq!(listing.resume.as_deref(), Some(good.id.as_str()));

    let refused = again.get("brokenjson").unwrap_err();
    assert_eq!(refused.code(), "project_bad_json");
    assert!(crate::app::Localize::localize(&refused).contains("project.json"));
    assert_eq!(again.get(&good.id).unwrap().project.name, "Good");
    assert_eq!(again.check("brokenjson").unwrap_err().code(), "project_bad_json");
    assert_eq!(again.get("../outside").unwrap_err().code(), "project_not_found");
    assert_eq!(again.get("missing1").unwrap_err().code(), "project_not_found");

    again.delete("brokenjson", 0).unwrap();
    assert!(!dir("brokenjson").exists());
}

#[test]
fn the_revision_counter_goes_on_from_what_the_disk_holds_after_a_restart() {
    let root = tempfile::tempdir().unwrap();
    let pid = "restartedproject";
    std::fs::create_dir_all(root.path().join("projects").join(pid)).unwrap();
    let mut project = serde_json::to_value(super::model::Project::fresh("Back".into(), 10)).unwrap();
    project["revision"] = json!(7);
    project["author"] = json!("agent");
    std::fs::write(root.path().join("projects").join(pid).join("project.json"), serde_json::to_vec(&project).unwrap()).unwrap();
    assert_eq!(crate::app::revision(pid), 0);
    assert_eq!(store(root.path()).open(), 0);
    assert_eq!(crate::app::revision(pid), 7);
    assert_eq!(crate::app::last_author(pid).as_deref(), Some("agent"));
    let saved = store(root.path()).patch(pid, None, Some(true)).unwrap();
    assert_eq!(saved.project.revision, 8);
}

#[test]
fn prompts_go_into_both_histories_newest_first_capped_and_without_touching_the_revision() {
    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let made = projects.create(Some("One")).unwrap();
    for n in 0..105 {
        projects.record_prompt(Some(&made.id), &format!("prompt {n}")).unwrap();
    }
    projects.record_prompt(None, "outside any project").unwrap();
    projects.record_prompt(Some(&made.id), "   ").unwrap();
    projects.record_prompt(Some(&made.id), "prompt 50").unwrap();

    let own = projects.prompt_history(Some(&made.id), None, 200).unwrap();
    assert_eq!(own.len(), HISTORY_KEPT);
    assert_eq!((own[0].prompt.as_str(), own[1].prompt.as_str()), ("prompt 50", "prompt 104"));
    assert_eq!(own.iter().filter(|item| item.prompt == "prompt 50").count(), 1);
    let global = projects.prompt_history(None, None, 200).unwrap();
    assert_eq!(global.len(), HISTORY_KEPT);
    assert_eq!(global[0].prompt, "prompt 50");
    assert_eq!(global[1].prompt, "outside any project");
    let found = projects.prompt_history(None, Some("OUTSIDE"), 10).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(projects.get(&made.id).unwrap().project.revision, 1);
    assert_eq!(projects.record_prompt(Some("nothere1"), "x").unwrap_err().code(), "project_not_found");
}

#[test]
fn a_damaged_global_history_is_reported_and_never_overwritten() {
    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    std::fs::write(root.path().join("prompt-history.json"), "{ nope").unwrap();
    assert_eq!(projects.record_prompt(None, "a kite").unwrap_err().code(), "history_broken");
    assert_eq!(projects.prompt_history(None, None, 10).unwrap_err().code(), "history_broken");
    assert_eq!(std::fs::read_to_string(root.path().join("prompt-history.json")).unwrap(), "{ nope");
}

#[test]
fn boards_keep_an_ordered_list_of_works() {
    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let made = projects.create(Some("One")).unwrap();
    let (shown, board) = projects.board_create(&made.id, " Favourites ", vec!["w1".into(), "w2".into(), "w1".into()]).unwrap();
    assert_eq!((board.name.as_str(), board.works.clone()), ("Favourites", vec!["w1".to_string(), "w2".to_string()]));
    assert_eq!(shown.project.boards.len(), 1);
    let id = board.id;

    let change = |add: &[&str], remove: &[&str], order: Option<&[&str]>, name: Option<&str>| BoardEdit {
        name: name.map(str::to_string),
        add: add.iter().map(|work| work.to_string()).collect(),
        remove: remove.iter().map(|work| work.to_string()).collect(),
        order: order.map(|order| order.iter().map(|work| work.to_string()).collect()),
    };
    let works = |shown: Shown| shown.project.boards[0].works.clone();
    assert_eq!(works(projects.board_update(&made.id, &id, change(&["w3", "w2"], &[], None, None)).unwrap()), ["w1", "w2", "w3"]);
    assert_eq!(works(projects.board_update(&made.id, &id, change(&[], &["w1", "nothing"], None, None)).unwrap()), ["w2", "w3"]);
    assert_eq!(works(projects.board_update(&made.id, &id, change(&["w4"], &[], Some(&["w4", "w3", "w2"]), None)).unwrap()), ["w4", "w3", "w2"]);
    assert_eq!(projects.board_update(&made.id, &id, change(&[], &[], Some(&["w4", "w3"]), None)).unwrap_err().code(), "board_order_mismatch");
    assert_eq!(projects.board_update(&made.id, &id, change(&[], &[], Some(&["w4", "w3", "w3"]), None)).unwrap_err().code(), "board_order_mismatch");
    let renamed = projects.board_update(&made.id, &id, change(&[], &[], None, Some("Best"))).unwrap();
    assert_eq!((renamed.project.boards[0].name.as_str(), renamed.project.revision), ("Best", 6));
    assert_eq!(projects.board_update(&made.id, "nothere", change(&[], &[], None, None)).unwrap_err().code(), "board_not_found");
    assert_eq!(projects.board_create(&made.id, "", vec![]).unwrap_err().code(), "project_name_empty");
    assert!(projects.board_delete(&made.id, &id).unwrap().project.boards.is_empty());
    assert_eq!(projects.board_delete(&made.id, &id).unwrap_err().code(), "board_not_found");
}

#[test]
fn a_deleted_project_goes_to_the_bin_comes_back_and_a_busy_one_stays() {
    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let made = projects.create(Some("One")).unwrap();
    assert_eq!(projects.delete(&made.id, 2).unwrap_err().code(), "project_busy");
    assert!(projects.get(&made.id).is_ok());
    projects.delete(&made.id, 0).unwrap();
    assert_eq!(projects.get(&made.id).unwrap_err().code(), "project_not_found");
    assert_eq!(projects.restore("neverwas1").unwrap_err().code(), "project_restore_gone");
    let back = projects.restore(&made.id).unwrap();
    assert_eq!(back.project.name, "One");
    assert_eq!(projects.restore(&made.id).unwrap_err().code(), "project_exists");
}
