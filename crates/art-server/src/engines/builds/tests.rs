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
    let unsupported = BundleSelection { protocol: "sdcpp-c-2", ..request };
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
