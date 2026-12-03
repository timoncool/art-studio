use super::*;

const GIB: u64 = 1 << 30;

struct Every;

impl Runs for Every {
    fn family(&self, _family: &str) -> bool {
        true
    }
    fn lora(&self, _family: &str) -> bool {
        false
    }
}

fn machine(vram_gb: u64) -> Machine {
    Machine { gpu_name: (vram_gb > 0).then(|| "Test card".to_string()), vram: vram_gb * GIB, ram: 32 * GIB }
}

fn least_ids(vram: u64, low_memory: bool, root: &Path) -> Vec<String> {
    let disk = Folder::new(root);
    families::minimum(families::doc(), vram, &Every, &disk, low_memory).unwrap().files.iter().map(|file| file.id.clone()).collect()
}

#[test]
fn a_clean_folder_waits_for_the_least_model_of_the_card() {
    let root = tempfile::tempdir().unwrap();
    for vram_gb in [24, 12, 8] {
        let gate = gate_for(families::doc(), vram_gb * GIB, &Every, &Folder::new(root.path()), "local", false);
        let wanted = least_ids(vram_gb * GIB, false, root.path());
        assert!(!wanted.is_empty());
        assert!(wanted.iter().all(|id| gate.contains(id)), "{vram_gb} GB: {gate:?} lacks some of {wanted:?}");
        assert!(gate.iter().all(|id| wanted.contains(id) || engine_builds("sdcpp").contains(&id.as_str())), "{vram_gb} GB: {gate:?} holds more than the least model and its engine");
    }
}

#[test]
fn the_required_set_follows_the_memory_of_the_card() {
    let root = tempfile::tempdir().unwrap();
    let small = gate_for(families::doc(), 8 * GIB, &Every, &Folder::new(root.path()), "local", false);
    let big = gate_for(families::doc(), 24 * GIB, &Every, &Folder::new(root.path()), "local", false);
    assert_ne!(small, big, "an 8 GB and a 24 GB card are not offered the same model");
}

#[test]
fn nothing_is_waited_for_in_the_cloud_or_on_a_computer_that_cannot_run_it() {
    let root = tempfile::tempdir().unwrap();
    assert!(gate_for(families::doc(), 24 * GIB, &Every, &Folder::new(root.path()), "cloud", false).is_empty());
    assert!(gate_for(families::doc(), 24 * GIB, &Every, &Folder::new(root.path()), "mixed", false).is_empty());
    assert!(gate_for(families::doc(), 2 * GIB, &Every, &Folder::new(root.path()), "local", false).is_empty(), "a 2 GB card cannot run the least model");
}

#[test]
fn low_memory_changes_what_is_waited_for() {
    let root = tempfile::tempdir().unwrap();
    let usual = gate_for(families::doc(), 24 * GIB, &Every, &Folder::new(root.path()), "local", false);
    let low = gate_for(families::doc(), 24 * GIB, &Every, &Folder::new(root.path()), "local", true);
    assert_ne!(usual, low);
}

#[test]
fn the_report_says_whether_it_runs_and_where_to_go_when_it_does_not() {
    let root = tempfile::tempdir().unwrap();
    let kept = Saved::default();
    let say = |vram_gb: u64| report(families::doc(), &machine(vram_gb), &Every, root.path(), "local", &kept, Some(100 * GIB));
    let ready = say(12);
    assert_eq!((ready["verdict"].as_str(), ready["exits"].clone()), (Some("ready"), json!(["look_around"])));
    assert!(ready["reason"].as_str().is_some_and(|words| words.contains("Test card") && words.contains("12") && !words.starts_with("first-run-")), "{}", ready["reason"]);
    assert_eq!(ready["minimum"]["gated"], true);
    assert!(ready["minimum"]["missing_bytes"].as_u64().unwrap() > 0);
    assert!(ready["minimum"]["family"].is_string());
    assert_eq!(ready["minimum"]["model_terms"]["id"], ready["minimum"]["family"]);
    assert_eq!(ready["minimum"]["model_terms"]["id"], ready["minimum"]["picture_family"]);
    let slow = say(0);
    assert_eq!(slow["verdict"], "slow");
    let cannot = say(2);
    assert_eq!((cannot["verdict"].as_str(), cannot["exits"].clone()), (Some("cannot"), json!(["cloud", "look_around", "check_again"])));
    assert!(cannot["reason"].as_str().is_some_and(|words| words.contains("Test card") && !words.starts_with("first-run-")));
    assert_eq!(cannot["minimum"]["gated"], false, "a computer that cannot run it is held back by nothing");
}

/// A model that was brought: the files of one family are on disk whole, the others are not.
struct Brought(&'static str);

impl Disk for Brought {
    fn len(&self, dest: &str) -> Option<u64> {
        let doc = families::doc();
        let family = doc.family(self.0)?;
        let ids = family.variants.iter().flat_map(|variant| variant.files.values()).chain(family.slots.iter().flat_map(|slot| slot.files.iter())).chain(family.extras.iter().map(|extra| &extra.file));
        ids.filter_map(|id| doc.file(id)).find(|file| file.dest == dest).map(|file| file.bytes)
    }
    fn sha256(&self, _dest: &str) -> Option<String> {
        None
    }
}

#[test]
fn a_model_that_works_here_on_disk_is_all_the_models_the_run_waits_for() {
    let doc = families::doc();
    let disk = Brought("flux3-klein");
    let chosen = Chosen::of(doc, 24 * GIB, &Every, &disk, false).unwrap();
    assert_eq!(chosen.least.family, "qwen-image-21-turbo", "the least model of a 24 GB card is not the one that was brought");
    let own = chosen.own.as_ref().expect("the brought model is whole on disk");
    assert_eq!(own.family, "flux3-klein");
    assert_eq!(chosen.family(), "flux3-klein");
    let gate = gate_for(doc, 24 * GIB, &Every, &disk, "local", false);
    if families::Store::shipped().current().builds.is_empty() {
        assert!(gate.is_empty(), "without a shipped engine build, nothing is owed: {gate:?}");
    } else {
        assert!(!gate.is_empty() && gate.iter().all(|id| engine_builds("sdcpp").contains(&id.as_str())), "only the engine build is owed: {gate:?}");
    }
    assert_eq!(install_target(doc, 24 * GIB, &Every, &disk, false), Some(json!({ "family": "flux3-klein" })));
    let empty = tempfile::tempdir().unwrap();
    let none = gate_for(doc, 24 * GIB, &Every, &Folder::new(empty.path()), "local", false);
    assert!(none.len() > gate.len(), "an empty folder owes the files as well");
}

#[test]
fn a_computer_that_cannot_run_the_least_model_waits_for_an_exit_whatever_is_on_disk() {
    let doc = families::doc();
    let root = tempfile::tempdir().unwrap();
    let disk = Folder::new(root.path());
    assert!(gate_for(doc, 2 * GIB, &Every, &disk, "local", false).is_empty(), "nothing is waited for on a 2 GB card");
    assert!(waits_for_an_exit(doc, 2 * GIB, &Every, &disk, "local", false), "the first run must still be shown on a 2 GB card");
    assert!(!waits_for_an_exit(doc, 2 * GIB, &Every, &disk, "cloud", false), "in the cloud there is nothing to wait for");
    assert!(!waits_for_an_exit(doc, 24 * GIB, &Every, &disk, "local", false), "a 24 GB card runs the least model");
}

#[test]
fn the_minimum_view_counts_only_the_engine_when_a_model_is_on_disk() {
    let doc = families::doc();
    let owed = |disk: &dyn Disk| {
        let chosen = Chosen::of(doc, 24 * GIB, &Every, disk, false).unwrap();
        minimum_view(doc, &chosen, Vec::new(), 7, true)
    };
    let brought = owed(&Brought("flux3-klein"));
    assert_eq!((brought["models_ready"].clone(), brought["missing_bytes"].clone(), brought["picture_family"].clone()), (json!(true), json!(7), json!("flux3-klein")));
    let empty = owed(&Brought("nothing-here"));
    assert_eq!((empty["models_ready"].clone(), empty["picture_family"].clone()), (json!(false), json!("qwen-image-21-turbo")));
    assert!(empty["missing_bytes"].as_u64().unwrap() > 7);
}

#[test]
fn the_model_terms_describe_the_install_target() {
    let mut doc = families::doc().clone();
    let disk = Brought("flux3-klein");
    let chosen = Chosen::of(&doc, 24 * GIB, &Every, &disk, false).unwrap();
    let view = minimum_view(&doc, &chosen, Vec::new(), 0, false);
    assert_eq!(view["picture_family"], "flux3-klein");
    assert_eq!(view["family"], "qwen-image-21-turbo");
    assert_eq!(view["name"], "Qwen-Image 2.1 Turbo");
    assert_eq!(view["model_terms"], json!({
        "id": "flux3-klein",
        "name": "FLUX.3 Image Klein",
        "licence": {
            "name": null,
            "url": "https://huggingface.co/black-forest-labs/flux-3-image-klein",
        },
        "access": "open",
        "original_access": "on_request",
    }));
    assert_eq!(view["model_terms"]["id"], install_target(&doc, 24 * GIB, &Every, &disk, false).unwrap()["family"]);

    let empty = Chosen::of(&doc, 24 * GIB, &Every, &Brought("nothing-here"), false).unwrap();
    let view = minimum_view(&doc, &empty, Vec::new(), 0, true);
    assert_eq!(view["model_terms"], json!({
        "id": "qwen-image-21-turbo",
        "name": "Qwen-Image 2.1 Turbo",
        "licence": {
            "name": "qwen-research",
            "url": "https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo",
        },
        "access": "open",
        "original_access": "open",
    }));

    doc.families.retain(|family| family.id != chosen.family());
    let without_family = minimum_view(&doc, &chosen, Vec::new(), 0, false);
    assert_eq!(without_family.get("model_terms"), Some(&Value::Null));
}

#[test]
fn an_adapter_without_known_memory_is_not_called_no_card() {
    let root = tempfile::tempdir().unwrap();
    let kept = Saved::default();
    let integrated = Machine { gpu_name: Some("Intel UHD Graphics".into()), vram: 0, ram: 16 * GIB };
    let say = report(families::doc(), &integrated, &Every, root.path(), "local", &kept, None);
    assert_eq!(say["verdict"], "slow", "an integrated adapter runs on the processor, it is not a computer that cannot run it");
    assert!(say["reason"].as_str().is_some_and(|words| words.contains("Intel UHD Graphics") && !words.starts_with("first-run-")), "{}", say["reason"]);
    assert_eq!(say["exits"], json!(["look_around"]));
}

#[test]
fn how_the_run_was_left_is_kept_and_a_wrong_word_is_refused() {
    let root = tempfile::tempdir().unwrap();
    assert_eq!(saved(root.path()).unwrap(), Saved::default());
    let left = finish(root.path(), "look_around").unwrap();
    assert!(left.passed);
    assert_eq!(saved(root.path()).unwrap().how.as_deref(), Some("look_around"));
    assert_eq!(finish(root.path(), "whatever").unwrap_err().code, "bad_request");
    assert!(set_low_memory(root.path(), true).unwrap().low_memory);
    assert!(saved(root.path()).unwrap().passed, "a later change keeps what was recorded");
}

#[test]
fn a_record_that_cannot_be_read_is_an_error_and_not_a_blank_run() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("first-run.json"), "{ not json").unwrap();
    let error = saved(root.path()).unwrap_err();
    assert_eq!(error.code, "first_run_unreadable");
    assert!(error.detail.contains("first-run.json"));
}

#[test]
fn consents_are_given_and_taken_back() {
    let root = tempfile::tempdir().unwrap();
    assert!(consents(root.path()).unwrap().is_empty());
    update_consents(root.path(), |all| {
        all.insert("download".into(), true);
    })
    .unwrap();
    assert_eq!(consents(root.path()).unwrap().get("download"), Some(&true));
    update_consents(root.path(), |all| {
        all.insert("download".into(), false);
    })
    .unwrap();
    assert_eq!(consents(root.path()).unwrap().get("download"), Some(&false));
}

#[test]
fn changes_made_at_once_keep_every_field_and_leave_no_temporary_file() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().to_path_buf();
    std::thread::scope(|scope| {
        for n in 0..16 {
            let path = &path;
            scope.spawn(move || {
                if n % 2 == 0 {
                    set_low_memory(path, true).unwrap();
                } else {
                    finish(path, "look_around").unwrap();
                }
            });
        }
    });
    let kept = saved(&path).unwrap();
    assert!(kept.passed && kept.low_memory && kept.how.as_deref() == Some("look_around"), "a field was lost: {kept:?}");
    let left: Vec<_> = std::fs::read_dir(&path).unwrap().filter_map(Result::ok).map(|entry| entry.file_name()).collect();
    assert_eq!(left, vec![std::ffi::OsString::from("first-run.json")]);
}

#[test]
fn a_record_that_cannot_be_saved_is_named_as_unsaved_not_as_unreadable() {
    let root = tempfile::tempdir().unwrap();
    let missing = root.path().join("no-such-folder");
    let error = set_low_memory(&missing, true).unwrap_err();
    assert_eq!(error.code, "first_run_unwritable", "{}", error.detail);
}

#[test]
fn the_privacy_table_says_what_is_on() {
    let rows = privacy_table(&PrivacyInputs { statistics: false, offline: true, mode: "local", cloud_key: false });
    let on = |id: &str| rows.iter().find(|row| row.id == id).unwrap().on;
    assert!(!on("statistics") && !on("models") && !on("catalogue") && !on("cloud"));
    assert!(rows.iter().all(|row| !row.what.is_empty() && !row.to.is_empty() && !row.how_off.is_empty() && !row.what.starts_with("privacy-")));
    let cloud = privacy_table(&PrivacyInputs { statistics: true, offline: false, mode: "cloud", cloud_key: true });
    assert!(cloud.iter().all(|row| row.on));
    let no_key = privacy_table(&PrivacyInputs { statistics: true, offline: false, mode: "cloud", cloud_key: false });
    assert!(!no_key.iter().find(|row| row.id == "cloud").unwrap().on);
    let not_ticked = privacy_table(&PrivacyInputs { statistics: false, offline: false, mode: "local", cloud_key: false });
    let on = |id: &str| not_ticked.iter().find(|row| row.id == id).unwrap().on;
    assert!(!on("statistics") && !on("news"), "the hub is closed until the box is ticked, the news request with it");
    assert!(on("models") && on("catalogue"));
}
