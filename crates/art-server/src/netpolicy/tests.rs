use super::*;
use crate::engines::selection::set_selection;
use crate::setup::{testserver, LooseFile};
use serde_json::Value;

fn loose(url: &str, dest_rel: &str, body: &[u8]) -> LooseFile {
    let sha: String = <sha2::Sha256 as sha2::Digest>::digest(body).iter().map(|b| format!("{b:02x}")).collect();
    LooseFile { id: "net-a".into(), url: url.into(), dest_rel: dest_rel.into(), size: Some(body.len() as u64), sha256: Some(sha), key_of: None, meta: Value::Null }
}

#[test]
fn the_mode_and_the_limit_are_read_from_the_settings() {
    let root = tempfile::tempdir().unwrap();
    assert!(!offline(root.path()));
    assert_eq!(limit_kbps(root.path()), 0);
    set_selection(root.path(), OFFLINE_KEY, "on").unwrap();
    set_selection(root.path(), LIMIT_KEY, "750").unwrap();
    assert!(offline(root.path()));
    assert_eq!(limit_kbps(root.path()), 750);
    assert_eq!(ensure_online(root.path()).unwrap_err().code, "offline");
    set_selection(root.path(), OFFLINE_KEY, "off").unwrap();
    assert!(ensure_online(root.path()).is_ok());
}

#[test]
fn the_limit_takes_whole_numbers_only() {
    use crate::engines::selection::{is_selection_key, is_selection_value};
    assert!(is_selection_key(LIMIT_KEY));
    for good in ["0", "256", "500", "10000000"] {
        assert!(is_selection_value(LIMIT_KEY, good), "{good}");
    }
    for bad in ["-1", "1.5", "fast", "10000001", "", "1", "255"] {
        assert!(!is_selection_value(LIMIT_KEY, bad), "{bad}");
    }
}

#[test]
fn a_download_in_the_mode_without_the_network_makes_no_request_and_one_with_it_does() {
    let root = tempfile::tempdir().unwrap();
    let models_root = crate::app::models_root(root.path());
    let body: Vec<u8> = (0..4096u32).map(|n| (n % 251) as u8).collect();
    let served = testserver::serve(body.clone(), true);
    let file = loose(&served.url, "models/lora/other/net.safetensors", &body);
    std::fs::create_dir_all(&models_root).unwrap();
    set_selection(&models_root, OFFLINE_KEY, "on").unwrap();
    let refused = crate::setup::fetch_files(root.path(), &crate::setup::direct_agent(), std::slice::from_ref(&file), &|_| None, &|| false, &|_| {}).unwrap_err();
    assert_eq!(refused.code, "offline");
    assert!(served.heads().is_empty(), "the server saw {:?}", served.heads());
    assert!(!root.path().join("models/lora/other/net.safetensors").exists());

    set_selection(&models_root, OFFLINE_KEY, "off").unwrap();
    crate::setup::fetch_files(root.path(), &crate::setup::direct_agent(), std::slice::from_ref(&file), &|_| None, &|| false, &|_| {}).unwrap();
    assert!(!served.heads().is_empty(), "without the mode the same call reaches the server");
}

#[test]
fn the_report_names_what_is_missing_and_leaves_the_optional_out() {
    use crate::setup::{ComponentStatus, Delivery, Requirement};
    let part = |id: &str, requirement, installed, delivery, size: u64, on_disk: u64| ComponentStatus {
        id: id.into(),
        name: id.into(),
        purpose: String::new(),
        requirement,
        delivery,
        size,
        installed,
        bytes_on_disk: on_disk,
        space_needed: 0,
        missing: if installed { vec![] } else { vec![format!("models/{id}/file.bin")] },
        detail: None,
        external_url: None,
        vram: 0,
        fits_vram: None,
        taken_from: None,
    };
    let parts = vec![
        part("engine", Requirement::Required, false, Delivery::Download, 1000, 400),
        part("vae", Requirement::Recommended, false, Delivery::Download, 500, 0),
        part("done", Requirement::Required, true, Delivery::Download, 700, 700),
        part("quant", Requirement::Optional, false, Delivery::Download, 9000, 0),
        part("driver", Requirement::Recommended, false, Delivery::External, 0, 0),
    ];
    let report = report(true, 0, &parts);
    let ids: Vec<&str> = report.missing.iter().map(|m| m.component.as_str()).collect();
    assert_eq!(ids, ["engine", "vae"]);
    assert_eq!((report.total_bytes, report.optional_absent), (1100, 1));
    assert_eq!(report.missing[0].files, ["models/engine/file.bin"]);
}

#[test]
fn a_download_that_runs_when_the_mode_is_switched_on_stops_with_the_code_offline() {
    let _held = TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let root = tempfile::tempdir().unwrap();
    let models_root = crate::app::models_root(root.path());
    std::fs::create_dir_all(&models_root).unwrap();
    set_selection(&models_root, LIMIT_KEY, "256").unwrap();
    let body: Vec<u8> = (0..3_000_000u32).map(|n| (n % 251) as u8).collect();
    let served = testserver::serve_slowly(body.clone(), true);
    let file = loose(&served.url, "models/lora/other/running.safetensors", &body);
    let switched = std::sync::atomic::AtomicBool::new(false);
    let switch = |event: Value| {
        if event["downloaded"].as_u64().unwrap_or(0) > 0 && !switched.swap(true, std::sync::atomic::Ordering::SeqCst) {
            set_selection(&models_root, OFFLINE_KEY, "on").unwrap();
            follow(&models_root);
        }
    };
    let stopped = crate::setup::fetch_files(root.path(), &crate::setup::direct_agent(), std::slice::from_ref(&file), &|_| None, &|| false, &switch).unwrap_err();
    assert!(switched.load(std::sync::atomic::Ordering::SeqCst), "the mode was switched on while bytes were coming");
    assert_eq!(stopped.code, "offline");
    assert!(!served.heads().is_empty(), "the download had started");
    assert!(!root.path().join("models/lora/other/running.safetensors").exists());
    set_selection(&models_root, OFFLINE_KEY, "off").unwrap();
    set_selection(&models_root, LIMIT_KEY, "0").unwrap();
    follow(&models_root);
    apply_limit(&models_root);
}

/// Other tests start downloads under their own settings (no limit) and reset the shared limit; a run during which
/// that happened is detected by the limit not being 256 KB/s at its end and is made again.
fn timed_download_at_256(ranged: bool) -> (std::time::Duration, Vec<String>) {
    let body: Vec<u8> = (0..600_000u32).map(|n| (n % 241) as u8).collect();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
    while std::time::Instant::now() < deadline {
        let root = tempfile::tempdir().unwrap();
        let models_root = crate::app::models_root(root.path());
        std::fs::create_dir_all(&models_root).unwrap();
        set_selection(&models_root, LIMIT_KEY, "256").unwrap();
        let served = testserver::serve(body.clone(), ranged);
        let file = loose(&served.url, "models/lora/other/paced.safetensors", &body);
        let started = std::time::Instant::now();
        let fetched = crate::setup::fetch_files(root.path(), &crate::setup::direct_agent(), std::slice::from_ref(&file), &|_| None, &|| false, &|_| {});
        let elapsed = started.elapsed();
        let undisturbed = super::pace::limit_now() == 256_000;
        fetched.unwrap();
        if undisturbed {
            return (elapsed, served.heads());
        }
    }
    panic!("for two minutes every run had the limit reset by another test");
}

#[test]
fn a_download_under_the_speed_limit_takes_as_long_as_the_limit_says_on_both_read_loops() {
    let _held = TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let ranged = timed_download_at_256(true);
    let whole = timed_download_at_256(false);
    let reset = tempfile::tempdir().unwrap();
    apply_limit(reset.path());
    let probe = |head: &String| head.contains("range: bytes=0-0");
    assert!(ranged.1.iter().any(|head| head.contains("range: bytes=") && !probe(head)), "the ranged run used the range loop: {:?}", ranged.1);
    assert!(whole.1.iter().any(|head| !head.contains("range:")) && !whole.1.iter().any(|head| head.contains("range: bytes=") && !probe(head)), "the other run read the file whole: {:?}", whole.1);
    for (loop_name, elapsed) in [("range", ranged.0), ("whole", whole.0)] {
        assert!(elapsed >= std::time::Duration::from_millis(1500), "600 KB at 256 KB/s through the {loop_name} loop took {elapsed:?}");
    }
}
