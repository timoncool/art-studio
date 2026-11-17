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
        let gate = gate_for(families::doc(), vram_gb * GIB, &Every, root.path(), "local", false);
        let wanted = least_ids(vram_gb * GIB, false, root.path());
        assert!(!wanted.is_empty());
        assert!(wanted.iter().all(|id| gate.contains(id)), "{vram_gb} GB: {gate:?} lacks some of {wanted:?}");
        assert!(gate.iter().all(|id| wanted.contains(id) || engine_builds("sdcpp").contains(&id.as_str())), "{vram_gb} GB: {gate:?} holds more than the least model and its engine");
    }
}

#[test]
fn the_required_set_follows_the_memory_of_the_card() {
    let root = tempfile::tempdir().unwrap();
    let small = gate_for(families::doc(), 8 * GIB, &Every, root.path(), "local", false);
    let big = gate_for(families::doc(), 24 * GIB, &Every, root.path(), "local", false);
    assert_ne!(small, big, "an 8 GB and a 24 GB card are not offered the same model");
}

#[test]
fn nothing_is_waited_for_in_the_cloud_or_on_a_computer_that_cannot_run_it() {
    let root = tempfile::tempdir().unwrap();
    assert!(gate_for(families::doc(), 24 * GIB, &Every, root.path(), "cloud", false).is_empty());
    assert!(gate_for(families::doc(), 24 * GIB, &Every, root.path(), "mixed", false).is_empty());
    assert!(gate_for(families::doc(), 2 * GIB, &Every, root.path(), "local", false).is_empty(), "a 2 GB card cannot run the least model");
}

#[test]
fn low_memory_changes_what_is_waited_for() {
    let root = tempfile::tempdir().unwrap();
    let usual = gate_for(families::doc(), 24 * GIB, &Every, root.path(), "local", false);
    let low = gate_for(families::doc(), 24 * GIB, &Every, root.path(), "local", true);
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
    let slow = say(0);
    assert_eq!(slow["verdict"], "slow");
    let cannot = say(2);
    assert_eq!((cannot["verdict"].as_str(), cannot["exits"].clone()), (Some("cannot"), json!(["cloud", "look_around", "check_again"])));
    assert!(cannot["reason"].as_str().is_some_and(|words| words.contains("Test card") && !words.starts_with("first-run-")));
    assert_eq!(cannot["minimum"]["gated"], false, "a computer that cannot run it is held back by nothing");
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
    let mut all = consents(root.path()).unwrap();
    all.insert("download".into(), true);
    store_consents(root.path(), &all).unwrap();
    assert_eq!(consents(root.path()).unwrap().get("download"), Some(&true));
    all.insert("download".into(), false);
    store_consents(root.path(), &all).unwrap();
    assert_eq!(consents(root.path()).unwrap().get("download"), Some(&false));
}

#[test]
fn the_privacy_table_says_what_is_on() {
    let rows = privacy_table(&PrivacyInputs { statistics: false, offline: true, mode: "local" });
    let on = |id: &str| rows.iter().find(|row| row.id == id).unwrap().on;
    assert!(!on("statistics") && !on("models") && !on("catalogue") && !on("cloud"));
    assert!(rows.iter().all(|row| !row.what.is_empty() && !row.to.is_empty() && !row.how_off.is_empty() && !row.what.starts_with("privacy-")));
    let cloud = privacy_table(&PrivacyInputs { statistics: true, offline: false, mode: "cloud" });
    assert!(cloud.iter().all(|row| row.on));
}
