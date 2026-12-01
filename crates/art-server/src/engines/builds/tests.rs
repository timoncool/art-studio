use super::*;
use crate::engines::registry::SDCPP_VULKAN_DIR;
use crate::families::Store;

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
fn every_engine_build_of_the_manifest_is_of_a_release_the_adapter_accepts() {
    let builds = builds();
    if cfg!(windows) {
        assert_eq!(builds.iter().map(|build| (build.component, build.backend, build.dir)).collect::<Vec<_>>(), [("sd-engine-cuda12", BackendId::Cuda12, crate::engines::registry::SDCPP_CUDA12_DIR), ("sd-engine-vulkan", BackendId::Vulkan, SDCPP_VULKAN_DIR)], "the shipped catalogue's builds, CUDA first");
        assert_eq!(builds[0].beside, ["models/cuda12-runtime"]);
    }
    for build in builds {
        let component = crate::setup::manifest().into_iter().find(|c| c.id == build.component).unwrap_or_else(|| panic!("{} is not in the manifest", build.component));
        for file in component.files {
            let commit = commit_of_url(file.url).unwrap_or_else(|| panic!("{}: no revision in {}", component.id, file.url));
            assert!(crate::engines::compat::is_accepted(&commit), "{} is {commit}, which the adapter does not take", build.component);
        }
    }
}

#[test]
fn a_release_of_a_protocol_the_adapter_does_not_speak_is_neither_offered_nor_loaded() {
    assert_eq!(protocols(art_engine_sdcpp::ENGINE_ID), art_engine_sdcpp::PROTOCOLS);
    assert!(protocols("an-engine-this-program-has-no-adapter-for").is_empty());
    assert_eq!(backend_of("cuda13"), Some(BackendId::Cuda13));
    assert_eq!(backend_of("remote"), None, "a downloaded build computes here");
    assert_eq!(backend_of("quantum"), None);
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
    if Store::shipped().current().builds.is_empty() {
        return;
    }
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
    if Store::shipped().current().builds.is_empty() {
        return;
    }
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
