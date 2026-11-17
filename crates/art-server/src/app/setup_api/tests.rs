use super::*;
use axum::body::to_bytes;

#[tokio::test]
async fn component_errors_keep_their_status_code_and_cause() {
    for (code, status) in [
        ("busy", StatusCode::CONFLICT),
        ("disk_space", StatusCode::INSUFFICIENT_STORAGE),
        ("nothing_to_download", StatusCode::BAD_REQUEST),
        ("unknown_component", StatusCode::BAD_REQUEST),
        ("not_removable", StatusCode::BAD_REQUEST),
        ("no_ids", StatusCode::BAD_REQUEST),
        ("download_failed", StatusCode::INTERNAL_SERVER_ERROR),
    ] {
        let response = dl_error_response(setup::DlError::new(code, "the original cause"));
        assert_eq!(response.status(), status);
        let value: Value = serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
        assert_eq!(value, json!({"code":code,"detail":"the original cause"}));
    }
}


#[test]
fn an_earlier_revision_is_replaced_only_with_consent_and_through_the_bin() {
    use std::sync::Mutex;
    let root = tempfile::tempdir().unwrap();
    let models_root = root.path().join("models");
    let downloads = crate::app::Downloads::open(root.path());
    let mut doc = crate::families::doc().clone();
    let vae = doc.files.iter_mut().find(|file| file.id == "image-vae-wan21").unwrap();
    let place = root.path().join(&vae.dest);
    std::fs::create_dir_all(place.parent().unwrap()).unwrap();
    std::fs::write(&place, b"revision1").unwrap();
    // the file is read before anything may be written over it: the earlier revision is known by its hash
    let earlier = crate::setup::sha256_file(&place, &|| false).unwrap().unwrap();
    vae.replaces.push(crate::families::Earlier { bytes: 9, sha256: earlier });
    let binned: Mutex<Vec<std::path::PathBuf>> = Mutex::default();
    let full_bin = |paths: &[std::path::PathBuf]| {
        binned.lock().unwrap().extend_from_slice(paths);
        Err("the bin is full".to_string())
    };
    let ask = |body: Value| download_now(&doc, root.path(), &models_root, &downloads, &body, &full_bin);

    // the person did not agree: the request is refused and nothing is touched
    let refused = ask(json!({ "ids": ["image-vae-wan21"] })).unwrap_err();
    assert_eq!(refused.code, "update_needs_consent");
    assert_eq!(refused.details, Some(json!({ "outdated": [doc.file("image-vae-wan21").unwrap().dest], "unrecognised": [] })));
    assert!(binned.lock().unwrap().is_empty(), "nothing went to the bin");

    // with consent the earlier revision goes to the bin first, each file once; a bin that refuses stops the download
    let refused = ask(json!({ "ids": ["image-vae-wan21", "image-vae-wan21"], "update": true })).unwrap_err();
    assert_eq!(refused.code, "bin_failed");
    assert_eq!(*binned.lock().unwrap(), std::slice::from_ref(&place));
    assert!(downloads.active().is_none(), "nothing started");
    assert_eq!(std::fs::read(&place).unwrap(), b"revision1");

    // another file of the earlier revision's length is not that revision: no consent replaces it
    std::fs::write(&place, b"my own 9!").unwrap();
    std::fs::File::options().write(true).open(&place).unwrap().set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(90)).unwrap();
    let refused = ask(json!({ "ids": ["image-vae-wan21"], "update": true })).unwrap_err();
    assert_eq!(refused.code, "unrecognised_file");
    assert_eq!(binned.lock().unwrap().len(), 1, "the bin was not asked again");
    assert_eq!(std::fs::read(&place).unwrap(), b"my own 9!");
}
