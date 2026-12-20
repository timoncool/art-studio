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
fn loose_work_uses_one_store_with_independent_heads_and_revisions() {
    use crate::documents::SaveReason;
    use crate::library::{tests::new_work, Library};

    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let library = Library::new(root.path().join("lib"));
    let a = library.add(new_work("first", 1)).unwrap();
    let b = library.add(new_work("second", 2)).unwrap();
    let c = library.add(new_work("third", 3)).unwrap();
    let first = projects.canvas_open_work(&library, None, &a.id).unwrap();
    let mut document = projects.canvas_get(&first.pid, &first.id, None).unwrap().document;
    document.edit_metadata = Some(Map::from_iter([("caption".into(), json!("original edit"))]));
    let save = projects.canvas_prepare(&library, &first.pid, &first.id, first.head.clone(), SaveReason::Edit, document).unwrap();
    let (second, third) = std::thread::scope(|scope| {
        let second = scope.spawn(|| projects.canvas_open_work(&library, None, &b.id).unwrap());
        let third = scope.spawn(|| projects.canvas_open_work(&library, None, &c.id).unwrap());
        (second.join().unwrap(), third.join().unwrap())
    });
    assert_eq!(first.pid, second.pid);
    assert_eq!(first.pid, third.pid);
    assert_ne!(first.id, second.id);
    assert_ne!(second.id, third.id);
    assert_ne!(first.id, third.id);
    assert_ne!(second.revision, third.revision);
    // Opening another document must not invalidate a prepared edit to this one.
    let saved = projects.canvas_commit(&first.pid, &first.id, save).unwrap();
    assert_eq!(saved.revision, 4);
    let restarted = Projects::new(root.path());
    let reopened = restarted.canvas_open_work(&library, None, &a.id).unwrap();
    assert_eq!((reopened.pid, reopened.id, reopened.head, reopened.revision),
        (first.pid.clone(), first.id.clone(), saved.head, saved.revision));
    let view = restarted.canvas_get(&first.pid, &first.id, None).unwrap();
    assert_eq!(view.document.edit_metadata.unwrap()["caption"], "original edit");
    assert_eq!(restarted.canvas_open_work(&library, None, &b.id).unwrap().head, second.head);
    let list = restarted.list(&query(), 0, &no_jobs()).unwrap();
    assert_eq!(list.total, 1);
    assert_eq!(list.projects.len(), 1);
    assert_eq!(list.resume, None);
    assert_eq!(serde_json::to_value(&list).unwrap()["projects"][0]["is_canvas_storage"], true);
    assert!(library.get(&a.id).unwrap().work.project.is_none());
}

#[test]
fn explicit_and_legacy_canvas_projects_are_distinguished_without_migrating_files() {
    use crate::library::{tests::new_work, Library};

    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let library = Library::new(root.path().join("lib"));
    let a = library.add(new_work("legacy", 4)).unwrap();
    let b = library.add(new_work("loose", 5)).unwrap();
    let c = library.add(new_work("named", 6)).unwrap();
    let legacy = projects.canvas_open_work(&library, None, &a.id).unwrap();
    rewrite(root.path(), &legacy.pid, |file| {
        file.as_object_mut().unwrap().remove("canvas_storage");
        file["name"] = json!("Проект 23");
        file["canvas"][legacy.id.as_str()]["steps"][0]["at"] = file["created_at"].clone();
    });
    let legacy_file = root.path().join("projects").join(&legacy.pid).join("project.json");
    let bytes = std::fs::read(&legacy_file).unwrap();
    let explicit = projects.create(Some("Проект 24")).unwrap();
    projects.canvas_open_work(&library, Some(&explicit.id), &c.id).unwrap();
    let forced = projects.canvas_open_work_in_new_project(&library, &a.id).unwrap();
    let blank = projects.canvas_open_blank(None, 8, 8).unwrap();
    let loose = projects.canvas_open_work(&library, None, &b.id).unwrap();
    assert_ne!(legacy.pid, loose.pid);
    assert_eq!(projects.canvas_open_work(&library, None, &a.id).unwrap().id, legacy.id);
    assert_eq!(std::fs::read(legacy_file).unwrap(), bytes);
    let flags = || projects.list(&query(), 0, &no_jobs()).unwrap().projects.into_iter()
        .map(|entry| (entry.id, entry.is_canvas_storage)).collect::<HashMap<_, _>>();
    let initial = flags();
    assert_eq!(initial.len(), 5);
    assert!(initial[&legacy.pid] && initial[&loose.pid]);
    assert!(!initial[&explicit.id] && !initial[&forced.pid] && !initial[&blank.pid]);
    projects.patch(&legacy.pid, Some("Compositions"), None).unwrap();
    projects.patch(&loose.pid, None, Some(true)).unwrap();
    assert!(flags().values().all(|hidden| !hidden));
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

/// A project with three works, two of them stamped with it and one only on its board, the second made from the
/// first, and a work marked as liked.
struct Sample {
    library: crate::library::Library,
    pid: String,
    ids: Vec<String>,
}

fn sample(projects: &Projects, root: &Path) -> Sample {
    use crate::library::{tests::new_work, Library, Parent};
    let library = Library::new(root.join("lib"));
    let made = projects.create(Some("Harbour")).unwrap();
    let mut first = new_work("a red kite", 1);
    first.project = Some(made.id.clone());
    let first = library.add(first).unwrap();
    let mut second = new_work("a blue kite", 2);
    second.project = Some(made.id.clone());
    second.parent = Some(Parent { work: first.id.clone(), relation: "refine".into() });
    let second = library.add(second).unwrap();
    let loose = library.add(new_work("a green kite", 3)).unwrap();
    library.mark(&first.id, Some(true), None).unwrap();
    let mut settings = Map::new();
    settings.insert("steps".into(), json!(30));
    projects.replace(&made.id, None, Some(settings)).unwrap();
    projects.record_prompt(Some(&made.id), "a red kite").unwrap();
    let ids = vec![first.id, second.id, loose.id];
    projects.board_create(&made.id, "Best", vec![ids[1].clone(), ids[2].clone(), "gone1".into()]).unwrap();
    Sample { library, pid: made.id, ids }
}

fn works_of(library: &crate::library::Library, pid: &str) -> Vec<crate::library::Summary> {
    let mut found = library.list(&crate::library::Query { limit: 50, project: Some(pid.to_string()), ..Default::default() }).unwrap().works;
    found.reverse();
    found
}

#[test]
fn a_duplicate_has_its_own_copies_of_the_pictures_and_the_original_stays_as_it_was() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let sample = sample(&projects, root.path());
    let before = projects.get(&sample.pid).unwrap();

    let copy = projects.duplicate(&sample.library, &sample.pid, None).unwrap();
    assert_eq!(copy.project.project.name, "Harbour (copy)");
    assert_eq!((copy.works, copy.missing), (3, 1), "the stamped works and the board's, and the board's dangling id");
    assert_ne!(copy.project.id, sample.pid);
    assert_eq!(copy.project.project.settings["steps"], 30);
    assert_eq!(copy.project.project.prompt_history[0].prompt, "a red kite");
    assert!(!copy.project.project.pinned);

    let made = works_of(&sample.library, &copy.project.id);
    assert_eq!(made.len(), 3);
    assert!(made.iter().all(|work| !sample.ids.contains(&work.id)), "new ids");
    assert_eq!(made.iter().map(|work| work.seed).collect::<Vec<_>>(), [1, 2, 3], "oldest first, as they were made");
    let board = &copy.project.project.boards[0];
    assert_ne!(board.id, before.project.boards[0].id);
    assert_eq!(board.works, [made[1].id.clone(), made[2].id.clone()], "the board names the copies, and drops what the library lost");
    assert_eq!(made[1].parent.as_deref(), Some(made[0].id.as_str()), "a parent inside the project points at its copy");
    let first = sample.library.get(&made[0].id).unwrap();
    assert!(first.favorite, "the mark goes with the picture");
    assert_eq!(sample.library.pixels(&made[0].id).unwrap().pixel(0, 0), sample.library.pixels(&sample.ids[0]).unwrap().pixel(0, 0));
    assert_eq!(works_of(&sample.library, &sample.pid).iter().map(|work| work.id.clone()).collect::<Vec<_>>(), sample.ids[..2], "the original's works are the same");
    assert_eq!(projects.get(&sample.pid).unwrap(), before, "the original project is not touched");

    let named = projects.duplicate(&sample.library, &sample.pid, Some(" Second ")).unwrap();
    assert_eq!(named.project.project.name, "Second");
    assert_eq!(projects.duplicate(&sample.library, "neverwas1", None).unwrap_err().code(), "project_not_found");
}

#[test]
fn a_project_packed_into_one_file_comes_back_as_a_new_project_every_time_and_a_bad_file_makes_nothing() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let sample = sample(&projects, root.path());
    let folder = root.path().join("out");
    std::fs::create_dir_all(&folder).unwrap();

    let exported = projects.export(&sample.library, &sample.pid, &folder).unwrap();
    assert_eq!((exported.works, exported.missing), (3, 1));
    let file = folder.join(format!("{}.art-project.zip", sample.pid));
    assert_eq!(exported.path, file.display().to_string());
    assert_eq!(projects.export(&sample.library, &sample.pid, &folder).unwrap_err().code(), "project_export_exists");
    assert_eq!(projects.export(&sample.library, &sample.pid, Path::new("relative.zip")).unwrap_err().code(), "project_path_bad");
    assert!(!folder.join(format!("{}.art-project.zip.part", sample.pid)).exists());

    let first = projects.import(&sample.library, &file).unwrap();
    let second = projects.import(&sample.library, &file).unwrap();
    assert_ne!(first.project.id, second.project.id, "the same file twice makes two projects");
    for brought in [&first, &second] {
        assert_eq!(brought.project.project.name, "Harbour");
        assert_eq!(brought.works, 3);
        let made = works_of(&sample.library, &brought.project.id);
        assert_eq!(made.len(), 3);
        assert_eq!(made[1].parent.as_deref(), Some(made[0].id.as_str()));
        assert_eq!(brought.project.project.boards[0].works, [made[1].id.clone(), made[2].id.clone()]);
        assert_eq!(brought.project.project.settings["steps"], 30);
        assert!(sample.library.get(&made[0].id).unwrap().favorite);
        assert_eq!(sample.library.pixels(&made[2].id).unwrap().pixel(0, 0), &[3, 0, 0]);
    }
    assert_eq!(works_of(&sample.library, &sample.pid).len(), 2, "the original keeps its own works");

    let count = |projects: &Projects| projects.list(&query(), local_day_start(), &no_jobs()).unwrap().total;
    let projects_before = count(&projects);
    let library_before = sample.library.list(&crate::library::Query { limit: 100, ..Default::default() }).unwrap().works.len();
    let refuse = |path: &Path| projects.import(&sample.library, path).unwrap_err().code();
    assert_eq!(refuse(Path::new("relative.zip")), "project_path_bad");
    assert_eq!(refuse(&folder.join("absent.zip")), "project_path_bad");
    let text = folder.join("text.zip");
    std::fs::write(&text, b"not a zip").unwrap();
    assert_eq!(refuse(&text), "project_archive_unreadable");

    let rewritten = |name: &str, change: &dyn Fn(&mut Value), cut: Option<&str>| {
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&file).unwrap()).unwrap();
        let mut manifest = Vec::new();
        std::io::Read::read_to_end(&mut archive.by_name("manifest.json").unwrap(), &mut manifest).unwrap();
        let mut manifest: Value = serde_json::from_slice(&manifest).unwrap();
        change(&mut manifest);
        let path = folder.join(name);
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("manifest.json", options).unwrap();
        std::io::Write::write_all(&mut zip, manifest.to_string().as_bytes()).unwrap();
        for row in 0..3 {
            let entry = format!("works/{row:05}.png");
            if cut == Some(entry.as_str()) {
                continue;
            }
            let mut bytes = Vec::new();
            std::io::Read::read_to_end(&mut archive.by_name(&entry).unwrap(), &mut bytes).unwrap();
            zip.start_file(&entry, options).unwrap();
            std::io::Write::write_all(&mut zip, if cut == Some("garble") && row == 2 { b"not a png" } else { &bytes }).unwrap();
        }
        zip.finish().unwrap();
        path
    };
    assert_eq!(refuse(&rewritten("other.zip", &|manifest| manifest["format"] = json!("something"), None)), "project_archive_invalid");
    assert_eq!(refuse(&rewritten("newer.zip", &|manifest| manifest["version"] = json!(2), None)), "project_archive_invalid");
    assert_eq!(refuse(&rewritten("short.zip", &|_| {}, Some("works/00001.png"))), "project_archive_invalid");
    assert_eq!(refuse(&rewritten("garbled.zip", &|_| {}, Some("garble"))), "not_a_picture", "the third archived picture is not readable");
    assert_eq!(count(&projects), projects_before, "no project is made by a file that is refused");
    let library_after = sample.library.list(&crate::library::Query { limit: 100, ..Default::default() }).unwrap().works.len();
    assert_eq!(library_after, library_before, "a rejected archive leaves the library unchanged");
}

#[test]
fn a_project_that_does_not_open_is_not_copied_or_packed() {
    let root = tempfile::tempdir().unwrap();
    let projects = store(root.path());
    let sample = sample(&projects, root.path());
    rewrite(root.path(), &sample.pid, |value| value["version"] = json!(9));
    assert_eq!(projects.duplicate(&sample.library, &sample.pid, None).unwrap_err().code(), "project_unknown_version");
    assert_eq!(projects.export(&sample.library, &sample.pid, root.path()).unwrap_err().code(), "project_unknown_version");
}
