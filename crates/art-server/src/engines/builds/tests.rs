use super::*;

fn build_in(root: &Path, text: &str) -> PathBuf {
    let dir = root.join(SDCPP_VULKAN_DIR);
    std::fs::create_dir_all(dir.join("sub")).unwrap();
    std::fs::write(dir.join("engine.txt"), text).unwrap();
    std::fs::write(dir.join("sub").join("more.txt"), text).unwrap();
    dir
}

#[test]
fn the_revision_is_read_from_the_address_of_a_build() {
    assert_eq!(commit_of_url("https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-b0d4b74/sd-b0d4b74-win-vulkan-x64.zip").as_deref(), Some("b0d4b74"));
    assert_eq!(commit_of_url("https://example.com/releases/v1.2/x.zip"), None);
    assert_eq!(commit_of_url("https://example.com/engine-zzz/x.zip"), None);
}

#[test]
fn every_engine_build_of_the_manifest_names_a_revision_the_adapter_knows() {
    for component in crate::setup::manifest().into_iter().filter(|c| c.id.starts_with("sd-engine-")) {
        let build = build_of(component.id).unwrap_or_else(|| panic!("{} is not a build of the Engines screen", component.id));
        for file in component.files {
            let commit = commit_of_url(file.url).unwrap_or_else(|| panic!("{}: no revision in {}", component.id, file.url));
            assert!(art_engine_sdcpp::PINS.iter().any(|pin| commit.starts_with(pin)), "{} is {commit}, which the adapter is not written for", build.component);
        }
    }
}

#[test]
fn an_update_keeps_the_build_it_replaces_and_going_back_swaps_them() {
    let root = tempfile::tempdir().unwrap();
    let dir = build_in(root.path(), "old");
    assert!(keep_previous(&dir, "aaaaaaa").unwrap());
    assert_eq!(previous_commit(&dir).as_deref(), Some("aaaaaaa"));
    std::fs::write(dir.join("engine.txt"), "new").unwrap();
    swap_with_previous(&dir, "bbbbbbb").unwrap();
    assert_eq!(std::fs::read_to_string(dir.join("engine.txt")).unwrap(), "old");
    assert_eq!(std::fs::read_to_string(dir.join("sub").join("more.txt")).unwrap(), "old");
    assert_eq!(previous_commit(&dir).as_deref(), Some("bbbbbbb"), "the build that was replaced can be gone back to");
    swap_with_previous(&dir, "aaaaaaa").unwrap();
    assert_eq!(std::fs::read_to_string(dir.join("engine.txt")).unwrap(), "new");
}

#[test]
fn there_is_nothing_to_keep_without_a_build_and_nothing_to_go_back_to_without_a_copy() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join(SDCPP_VULKAN_DIR);
    assert!(!keep_previous(&dir, "aaaaaaa").unwrap());
    let dir = build_in(root.path(), "only");
    assert!(swap_with_previous(&dir, "x").unwrap_err().contains("no earlier build"));
    assert_eq!(std::fs::read_to_string(dir.join("engine.txt")).unwrap(), "only", "nothing moved");
}

#[test]
fn a_staged_rollback_is_done_once_at_the_next_start_and_holds_the_older_build() {
    let root = tempfile::tempdir().unwrap();
    let dir = build_in(root.path(), "old");
    keep_previous(&dir, "aaaaaaa").unwrap();
    std::fs::write(dir.join("engine.txt"), "new").unwrap();
    let mut settings = Settings::default();
    settings.rollback.push("sd-engine-vulkan".into());
    settings.save(root.path()).unwrap();
    let current = |_: &str, _: &Settings| Some("bbbbbbb".to_string());
    assert_eq!(apply_pending(root.path(), &current).unwrap(), ["sd-engine-vulkan"]);
    assert_eq!(std::fs::read_to_string(dir.join("engine.txt")).unwrap(), "old");
    let after = Settings::load(root.path()).unwrap();
    assert!(after.rollback.is_empty() && after.held.contains("sd-engine-vulkan"));
    assert_eq!(after.active.get("sd-engine-vulkan").map(String::as_str), Some("aaaaaaa"));
    assert_eq!(apply_pending(root.path(), &current).unwrap(), Vec::<String>::new(), "done once");
}

#[test]
fn a_rollback_that_cannot_be_done_stays_staged_and_says_why() {
    let root = tempfile::tempdir().unwrap();
    build_in(root.path(), "only");
    let mut settings = Settings::default();
    settings.rollback.push("sd-engine-vulkan".into());
    settings.save(root.path()).unwrap();
    let error = apply_pending(root.path(), &|_, _| None).unwrap_err();
    assert!(error.contains("no earlier build"), "{error}");
    assert_eq!(Settings::load(root.path()).unwrap().rollback, ["sd-engine-vulkan"]);
}

#[test]
fn settings_that_do_not_parse_are_an_error() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join(FILE), "{ nope").unwrap();
    assert!(Settings::load(root.path()).unwrap_err().contains(FILE));
    assert_eq!(Settings::load(tempfile::tempdir().unwrap().path()).unwrap(), Settings::default());
}
