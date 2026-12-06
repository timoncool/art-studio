use super::*;
use crate::engines::registry::{published_runtimes, SDCPP_VULKAN_DIR};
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
    if cfg!(windows) || cfg!(target_os = "linux") {
        assert_eq!(
            builds.iter().map(|build| (build.component, build.backend, build.dir)).collect::<Vec<_>>(),
            [
                ("sd-engine-cuda13", BackendId::Cuda13, "models/engine/sd-cuda13"),
                ("sd-engine-cuda12", BackendId::Cuda12, crate::engines::registry::SDCPP_CUDA12_DIR),
                ("sd-engine-vulkan", BackendId::Vulkan, SDCPP_VULKAN_DIR),
                ("sd-engine-cpu", BackendId::Cpu, "models/engine/sd-cpu"),
            ],
            "the shipped catalogue's builds, CUDA 13 first"
        );
        assert_eq!(builds[0].beside, ["models/cuda13-runtime"]);
        assert_eq!(builds[1].beside, ["models/cuda12-runtime"]);
    } else if cfg!(target_os = "macos") {
        assert_eq!(
            builds.iter().map(|build| (build.component, build.backend, build.dir)).collect::<Vec<_>>(),
            [
                ("sd-engine-metal", BackendId::Metal, "models/engine/sd-metal"),
            ],
            "the shipped catalogue's macOS Metal build"
        );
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

const WINDOWS_PIN: BundlePin<'static> = BundlePin {
    engine: art_engine_sdcpp::ENGINE_ID,
    selection: BundleSelection {
        platform: "windows-x86_64",
        backend: BackendId::Cuda12,
        protocol: "sdcpp-c-1",
        version: "fixture-1",
    },
    bytes: 3,
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    min_memory_bytes: 4 << 30,
};

const CUDA_HOST: BundleHost = BundleHost {
    cuda: Some(CudaCapability { compute: (8, 6), driver_api: 12_080 }),
    vulkan_validated: false,
    budget: art_engine_api::MemoryBudget { vram_bytes: Some(4 << 30), ram_bytes: 16 << 30 },
};

#[test]
fn local_bundle_requires_the_requested_identity_and_pinned_bytes() {
    use std::io::ErrorKind;
    use BundleRefusal::*;

    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("windows.bundle");
    let request = WINDOWS_PIN.selection;
    let evaluate = |request| evaluate_local_bundle(request, &WINDOWS_PIN, &file, CUDA_HOST);
    assert_eq!(evaluate(request), Err(UnreadableFile(ErrorKind::NotFound)));
    assert_eq!(
        evaluate_local_bundle(request, &WINDOWS_PIN, root.path(), CUDA_HOST),
        Err(UnreadableFile(ErrorKind::InvalidInput)),
    );
    std::fs::write(&file, b"ab").unwrap();
    assert_eq!(evaluate(request), Err(Length { expected: 3, actual: 2 }));
    std::fs::write(&file, b"abd").unwrap();
    assert_eq!(evaluate(request), Err(Digest));
    std::fs::write(&file, b"abc").unwrap();
    assert_eq!(evaluate(request), Ok(()));

    assert_eq!(evaluate(BundleSelection { platform: "linux-x86_64", ..request }), Err(Platform));
    assert_eq!(evaluate(BundleSelection { backend: BackendId::Cuda13, ..request }), Err(Backend));
    assert_eq!(evaluate(BundleSelection { version: "fixture-2", ..request }), Err(Version));
    let unsupported = BundleSelection { protocol: "sdcpp-c-99", ..request };
    assert_eq!(evaluate(unsupported), Err(Protocol));
    let unsupported_pin = BundlePin { selection: unsupported, ..WINDOWS_PIN };
    assert_eq!(evaluate_local_bundle(unsupported, &unsupported_pin, &file, CUDA_HOST), Err(Protocol));
}

#[test]
fn local_cuda_bundle_checks_the_explicit_build_not_the_preferred_one() {
    use BackendId::{Cuda12, Cuda13};
    use BundleRefusal::{UnsupportedCompute, UnsupportedDriver};

    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("windows.bundle");
    std::fs::write(&file, b"abc").unwrap();
    for (compute, driver_api, backend, expected) in [
        ((5, 1), 13_000, Cuda12, Err(UnsupportedCompute)),
        ((5, 2), 11_990, Cuda12, Err(UnsupportedDriver)),
        ((5, 2), 12_000, Cuda12, Ok(())),
        ((8, 6), 12_080, Cuda12, Ok(())),
        ((8, 6), 12_080, Cuda13, Err(UnsupportedDriver)),
        ((7, 4), 13_000, Cuda13, Err(UnsupportedCompute)),
        ((7, 5), 12_990, Cuda13, Err(UnsupportedDriver)),
        ((7, 5), 13_000, Cuda13, Ok(())),
        ((8, 9), 13_000, Cuda13, Ok(())),
        ((8, 9), 13_000, Cuda12, Ok(())),
    ] {
        let selection = BundleSelection { backend, ..WINDOWS_PIN.selection };
        let pin = BundlePin { selection, ..WINDOWS_PIN };
        let host = BundleHost { cuda: Some(CudaCapability { compute, driver_api }), ..CUDA_HOST };
        assert_eq!(evaluate_local_bundle(selection, &pin, &file, host), expected, "{backend:?}: {compute:?}, {driver_api}");
    }
}

#[test]
fn local_linux_bundle_needs_validated_vulkan_or_an_explicit_cpu_request() {
    use BackendId::{Cpu, Cuda12, Vulkan};
    use BundleRefusal::{Backend, InsufficientMemory, MissingCapability};

    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("linux.bundle");
    std::fs::write(&file, b"hello").unwrap();
    let vulkan = BundlePin {
        engine: WINDOWS_PIN.engine,
        selection: BundleSelection { platform: "linux-x86_64", backend: Vulkan, ..WINDOWS_PIN.selection },
        bytes: 5,
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
        min_memory_bytes: 4 << 30,
    };
    let host = BundleHost { cuda: None, vulkan_validated: true, ..CUDA_HOST };
    assert_eq!(evaluate_local_bundle(vulkan.selection, &vulkan, &file, host), Ok(()));
    let unvalidated = BundleHost { vulkan_validated: false, ..host };
    assert_eq!(
        evaluate_local_bundle(vulkan.selection, &vulkan, &file, unvalidated),
        Err(MissingCapability(Vulkan)),
    );
    let budget = art_engine_api::MemoryBudget { vram_bytes: Some(3 << 30), ..host.budget };
    assert_eq!(
        evaluate_local_bundle(vulkan.selection, &vulkan, &file, BundleHost { budget, ..host }),
        Err(InsufficientMemory { required: 4 << 30, available: 3 << 30 }),
    );

    let cuda = BundleSelection { backend: Cuda12, ..vulkan.selection };
    let cuda_pin = BundlePin { selection: cuda, ..vulkan };
    assert_eq!(evaluate_local_bundle(cuda, &cuda_pin, &file, host), Err(MissingCapability(Cuda12)));

    let cpu = BundleSelection { backend: Cpu, ..vulkan.selection };
    let cpu_pin = BundlePin { selection: cpu, ..vulkan };
    let budget = art_engine_api::MemoryBudget { vram_bytes: None, ram_bytes: 4 << 30 };
    let cpu_host = BundleHost { budget, ..unvalidated };
    assert_eq!(evaluate_local_bundle(vulkan.selection, &vulkan, &file, cpu_host), Err(MissingCapability(Vulkan)));
    assert_eq!(evaluate_local_bundle(vulkan.selection, &cpu_pin, &file, cpu_host), Err(Backend));
    assert_eq!(evaluate_local_bundle(cpu, &cpu_pin, &file, cpu_host), Ok(()));
    let budget = art_engine_api::MemoryBudget { ram_bytes: 3 << 30, ..budget };
    assert_eq!(
        evaluate_local_bundle(cpu, &cpu_pin, &file, BundleHost { budget, ..cpu_host }),
        Err(InsufficientMemory { required: 4 << 30, available: 3 << 30 }),
    );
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
    let builds = &Store::shipped().current().builds;
    let Some(build) = builds.first() else {
        return;
    };
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join(build.dir);
    std::fs::create_dir_all(dir.join("sub")).unwrap();
    std::fs::write(dir.join("engine.txt"), "old").unwrap();
    std::fs::write(dir.join("sub").join("more.txt"), "old").unwrap();
    keep_previous(&dir, "aaaaaaa").unwrap();
    std::fs::write(dir.join("engine.txt"), "new").unwrap();
    let mut settings = Settings::default();
    settings.rollback.push(build.component.into());
    settings.save(root.path()).unwrap();
    let current = |_: &str, _: &Settings| Some("bbbbbbb".to_string());
    assert_eq!(apply_pending(root.path(), &current).unwrap(), [build.component]);
    assert_eq!(std::fs::read_to_string(dir.join("engine.txt")).unwrap(), "old");
    let after = Settings::load(root.path()).unwrap();
    assert!(after.rollback.is_empty() && after.held.contains(build.component));
    assert_eq!(after.active.get(build.component).map(String::as_str), Some("aaaaaaa"));
    assert_eq!(apply_pending(root.path(), &current).unwrap(), Vec::<String>::new(), "done once");
}

const RUNTIME_PLATFORM: &str = "windows-x86_64";
const OLDER_REVISION: &str = "abcdef10";
const OLD_ARCHIVE: &str = "models/engine/sd-vulkan/old.zip";
const NEW_ARCHIVE: &str = "models/engine/sd-vulkan/new.zip";
const CURRENT_BUILD: Build = Build {
    engine: art_engine_sdcpp::ENGINE_ID,
    component: "sd-engine-vulkan",
    backend: BackendId::Vulkan,
    dir: SDCPP_VULKAN_DIR,
    beside: &["models/new-runtime"],
    needs: &[],
    version: "12345678",
};
const ALTERNATE_BUILD: Build = Build {
    component: "sd-engine-cuda12",
    backend: BackendId::Cuda12,
    dir: crate::engines::registry::SDCPP_CUDA12_DIR,
    beside: &["models/alternate-runtime"],
    version: OLDER_REVISION,
    ..CURRENT_BUILD
};

fn runtime_catalogue() -> Doc {
    use serde_json::json;

    let program = |id: &str, dir: &str, revision: &str| json!({
        "id": id,
        "label": {"en": id},
        "purpose": {"en": "Test fixture"},
        "url": format!("https://example.test/releases/download/{revision}/{id}.zip"),
        "bytes": 3,
        "sha256": "a".repeat(64),
        "dest": format!("{dir}/{id}.zip"),
        "unpack": "flat",
        "marker": format!("{dir}/fixture.dll"),
    });
    let build = |identity: &Build, accelerator: &str, revision: &str, needs: &[&str]| {
        let mut entry = program(identity.component, identity.dir, revision);
        entry["platform"] = json!(RUNTIME_PLATFORM);
        entry["accelerator"] = json!(accelerator);
        entry["needs"] = json!(needs);
        entry
    };
    let runtime = |id: &str| program(id, &format!("models/{id}"), "fixture");
    let mut doc: Doc = serde_json::from_value(json!({
        "schema_version": 1,
        "product": "art-studio",
        "sequence": 1,
        "files": [],
        "families": [],
        "engines": {
            (CURRENT_BUILD.engine): {
                "releases": [
                    {"version": CURRENT_BUILD.version, "protocol": "sdcpp-c-1", "builds": [
                        build(&CURRENT_BUILD, "vulkan", CURRENT_BUILD.version, &["new-runtime"]),
                    ]},
                    {"version": OLDER_REVISION, "protocol": "sdcpp-c-1", "builds": [
                        build(&CURRENT_BUILD, "vulkan", OLDER_REVISION, &["old-runtime", "helper-runtime"]),
                        build(&ALTERNATE_BUILD, "cuda12", OLDER_REVISION, &["alternate-runtime"]),
                    ]},
                ],
                "runtimes": [runtime("new-runtime"), runtime("old-runtime"), runtime("helper-runtime"), runtime("alternate-runtime")],
            }
        }
    })).unwrap();
    let releases = &mut doc.engines.get_mut(CURRENT_BUILD.engine).unwrap().releases;
    releases[0].builds[0].program.dest = NEW_ARCHIVE.into();
    releases[1].builds[0].program.dest = OLD_ARCHIVE.into();
    doc
}

fn runtime_for_revision(
    doc: &Doc,
    platform: &str,
    build: &Build,
    root: &Path,
    installed: Option<&str>,
) -> Result<(PathBuf, Vec<PathBuf>), String> {
    let mut settings = Settings::default();
    if let Some(revision) = installed {
        settings.active.insert(build.component.into(), revision.into());
    }
    runtime_installation(doc, platform, build, root, &settings)
}

#[test]
fn staged_rollback_preserves_revision_runtime_folders_and_hold_across_restarts() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let doc = runtime_catalogue();
    let build = CURRENT_BUILD;
    let resolve = |build: &Build, installed: Option<&str>| {
        runtime_for_revision(&doc, RUNTIME_PLATFORM, build, root, installed).unwrap().1
    };
    assert_eq!(resolve(&build, None), [root.join("models/new-runtime")]);
    assert_eq!(resolve(&build, Some(build.version)), [root.join("models/new-runtime")]);

    let dir = build_in(root, "old");
    keep_previous(&dir, "abcdef1").unwrap();
    std::fs::write(dir.join("engine.txt"), "new").unwrap();
    let mut settings = Settings::default();
    settings.rollback.push(build.component.to_string());
    settings.save(root).unwrap();
    let current = |_: &str, _: &Settings| Some(CURRENT_BUILD.version.to_string());
    let published = [build, ALTERNATE_BUILD];
    assert_eq!(apply_pending_builds(root, &published, &current).unwrap(), [CURRENT_BUILD.component]);
    for _ in 0..2 {
        assert!(apply_pending_builds(root, &published, &current).unwrap().is_empty());
        let settings = Settings::load(root).unwrap();
        let installed = installed_commit(root, CURRENT_BUILD.component, &settings);
        assert_eq!(installed.as_deref(), Some("abcdef1"));
        assert!(settings.held.contains(CURRENT_BUILD.component));
        assert!(!settings.held.contains(ALTERNATE_BUILD.component));
        assert_eq!(std::fs::read_to_string(dir.join("engine.txt")).unwrap(), "old");
        let listed = published_runtimes(root, &doc, RUNTIME_PLATFORM, &published);
        assert_eq!(listed[0].backend, CURRENT_BUILD.backend);
        assert_eq!(listed[0].dir, dir);
        assert_eq!(listed[0].beside, [root.join("models/old-runtime"), root.join("models/helper-runtime")]);
        assert_eq!(resolve(&published[1], Some(OLDER_REVISION)), [root.join("models/alternate-runtime")]);
    }
}

#[test]
fn unresolved_installed_runtime_metadata_never_uses_current_folders() {
    let root = tempfile::tempdir().unwrap();
    let mut doc = runtime_catalogue();
    let resolve = |doc: &Doc, platform, revision| {
        runtime_for_revision(doc, platform, &CURRENT_BUILD, root.path(), Some(revision)).unwrap_err()
    };
    assert!(resolve(&doc, RUNTIME_PLATFORM, "deadbeef").contains("no compatible published build"));
    assert!(resolve(&doc, "linux-x86_64", OLDER_REVISION).contains("no compatible published build"));
    for mismatched in [
        Build { component: ALTERNATE_BUILD.component, ..CURRENT_BUILD },
        Build { backend: ALTERNATE_BUILD.backend, ..CURRENT_BUILD },
    ] {
        let error = runtime_for_revision(&doc, RUNTIME_PLATFORM, &mismatched, root.path(), Some(OLDER_REVISION)).unwrap_err();
        assert!(error.contains("no compatible published build"), "{error}");
    }

    let engine = doc.engines.get_mut(CURRENT_BUILD.engine).unwrap();
    let mut collision = engine.releases[1].clone();
    collision.version = "abcdef100".into();
    engine.releases.push(collision);
    assert!(resolve(&doc, RUNTIME_PLATFORM, "abcdef1").contains("ambiguous"));
    let (_, beside) = runtime_for_revision(&doc, RUNTIME_PLATFORM, &CURRENT_BUILD, root.path(), Some(OLDER_REVISION)).unwrap();
    assert_eq!(beside, [root.path().join("models/old-runtime"), root.path().join("models/helper-runtime")]);

    let engine = doc.engines.get_mut(CURRENT_BUILD.engine).unwrap();
    engine.releases[1].withdrawn = true;
    assert!(resolve(&doc, RUNTIME_PLATFORM, OLDER_REVISION).contains("no compatible published build"));

    let engine = doc.engines.get_mut(CURRENT_BUILD.engine).unwrap();
    engine.releases[1].withdrawn = false;
    let protocol = std::mem::replace(&mut engine.releases[1].protocol, "unsupported".into());
    assert!(resolve(&doc, RUNTIME_PLATFORM, OLDER_REVISION).contains("no compatible published build"));

    let engine = doc.engines.get_mut(CURRENT_BUILD.engine).unwrap();
    engine.releases[1].protocol = protocol;
    engine.runtimes.retain(|runtime| runtime.id != "helper-runtime");
    assert!(resolve(&doc, RUNTIME_PLATFORM, OLDER_REVISION).contains("runtime helper-runtime is absent"));
}

#[test]
fn listing_refuses_an_abbreviated_rollback_that_collides_with_an_ineligible_release() {
    for withdrawn in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let dir = build_in(root, "old");
        keep_previous(&dir, "abcdef1").unwrap();
        std::fs::write(dir.join("engine.txt"), "new").unwrap();
        let mut settings = Settings::default();
        settings.rollback.push(CURRENT_BUILD.component.into());
        settings.save(root).unwrap();

        let mut doc = runtime_catalogue();
        let releases = &mut doc.engines.get_mut(CURRENT_BUILD.engine).unwrap().releases;
        let mut collision = releases[1].clone();
        collision.version = "abcdef11".into();
        collision.builds[0].needs = vec!["new-runtime".into()];
        releases.push(collision);
        if withdrawn {
            releases[1].withdrawn = true;
        } else {
            releases[1].protocol = "unsupported".into();
        }

        let published = [CURRENT_BUILD];
        let current = |_: &str, _: &Settings| Some(CURRENT_BUILD.version.to_string());
        assert_eq!(apply_pending_builds(root, &published, &current).unwrap(), [CURRENT_BUILD.component]);
        let settings = Settings::load(root).unwrap();
        assert_eq!(settings.active[CURRENT_BUILD.component], "abcdef1");
        let error = runtime_installation(&doc, RUNTIME_PLATFORM, &published[0], root, &settings).unwrap_err();
        assert!(error.contains("ambiguous"), "{error}");
        assert!(published_runtimes(root, &doc, RUNTIME_PLATFORM, &published).is_empty());
    }
}

#[test]
fn listing_reads_historical_archive_records_and_binds_them_to_their_directory() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let mut doc = runtime_catalogue();
    let dir = build_in(root, "old");
    let marker = dir.join("fixture.dll");
    std::fs::write(&marker, b"old binary").unwrap();
    let releases = &doc.engines[CURRENT_BUILD.engine].releases;
    let old = &releases[1].builds[0].program;
    crate::setup::write_install_record(root, OLD_ARCHIVE, &old.url, &old.sha256, &[marker], false).unwrap();
    assert!(!root.join(format!("{NEW_ARCHIVE}.json")).exists());

    let published = [CURRENT_BUILD];
    let listed = published_runtimes(root, &doc, RUNTIME_PLATFORM, &published);
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].dir, dir);
    let old_runtimes = [root.join("models/old-runtime"), root.join("models/helper-runtime")];
    assert_eq!(listed[0].beside, old_runtimes);

    const MOVED_DIR: &str = "models/engine/sd-vulkan-moved";
    let moved = root.join(MOVED_DIR);
    std::fs::create_dir_all(&moved).unwrap();
    std::fs::write(moved.join("fixture.dll"), b"unrelated binary").unwrap();
    let current = &mut doc.engines.get_mut(CURRENT_BUILD.engine).unwrap().releases[0].builds[0].program;
    current.dest = format!("{MOVED_DIR}/new.zip");
    current.marker = format!("{MOVED_DIR}/fixture.dll");
    let published = [Build { dir: MOVED_DIR, ..CURRENT_BUILD }];
    let listed = published_runtimes(root, &doc, RUNTIME_PLATFORM, &published);
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].dir, dir);
    assert_eq!(listed[0].beside, old_runtimes);

    let mut settings = Settings::default();
    settings.active.insert(CURRENT_BUILD.component.into(), OLDER_REVISION.into());
    settings.save(root).unwrap();
    let error = runtime_installation(&doc, RUNTIME_PLATFORM, &published[0], root, &settings).unwrap_err();
    assert!(error.contains("installation directory"), "{error}");
    assert!(published_runtimes(root, &doc, RUNTIME_PLATFORM, &published).is_empty());
}

#[test]
fn a_rollback_that_cannot_be_done_stays_staged_and_says_why() {
    let builds = &Store::shipped().current().builds;
    let Some(build) = builds.first() else {
        return;
    };
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join(build.dir);
    std::fs::create_dir_all(dir.join("sub")).unwrap();
    std::fs::write(dir.join("engine.txt"), "only").unwrap();
    std::fs::write(dir.join("sub").join("more.txt"), "only").unwrap();
    let mut settings = Settings::default();
    settings.rollback.push(build.component.into());
    settings.save(root.path()).unwrap();
    let error = apply_pending(root.path(), &|_, _| None).unwrap_err();
    assert!(error.contains("no earlier build"), "{error}");
    assert_eq!(Settings::load(root.path()).unwrap().rollback, [build.component]);
}

#[test]
fn settings_that_do_not_parse_are_an_error() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join(FILE), "{ nope").unwrap();
    assert!(Settings::load(root.path()).unwrap_err().contains(FILE));
    assert_eq!(Settings::load(tempfile::tempdir().unwrap().path()).unwrap(), Settings::default());
}
