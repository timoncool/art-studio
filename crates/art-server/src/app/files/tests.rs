use super::*;
use axum::body::{to_bytes, Body};
use axum::http::{header, Request, StatusCode};
use tower::ServiceExt;

#[tokio::test]
async fn work_file_preserves_stored_bytes_for_full_and_range_downloads() {
    let root = tempfile::tempdir().unwrap();
    let state = crate::AppState::new(root.path());
    let work = state.library.add(crate::library::tests::new_work("download fixture", 1)).unwrap();
    let stored = std::fs::read(state.library.image(&work.id).unwrap()).unwrap();
    let app = crate::build_router(state);
    let uri = format!("/works/{}/file", work.id);
    let request = || Request::builder().uri(uri.as_str()).header(header::HOST, "127.0.0.1:8798");

    let full = app.clone().oneshot(request().body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(full.status(), StatusCode::OK);
    assert_eq!(full.headers()[header::CONTENT_TYPE], "image/png");
    assert_eq!(full.headers()[header::ACCEPT_RANGES], "bytes");
    assert!(!full.headers().contains_key(header::CONTENT_RANGE));
    let last_modified = full.headers()[header::LAST_MODIFIED].clone();
    let etag = full.headers().get(header::ETAG).cloned();
    assert_eq!(&to_bytes(full.into_body(), usize::MAX).await.unwrap()[..], stored.as_slice());

    let range = request().header(header::RANGE, "bytes=2-5").body(Body::empty()).unwrap();
    let partial = app.oneshot(range).await.unwrap();
    assert_eq!(partial.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(partial.headers()[header::CONTENT_TYPE], "image/png");
    assert_eq!(partial.headers()[header::ACCEPT_RANGES], "bytes");
    assert_eq!(partial.headers()[header::CONTENT_RANGE], format!("bytes 2-5/{}", stored.len()));
    assert_eq!(partial.headers()[header::LAST_MODIFIED], last_modified);
    assert_eq!(partial.headers().get(header::ETAG), etag.as_ref());
    assert_eq!(&to_bytes(partial.into_body(), usize::MAX).await.unwrap()[..], &stored[2..6]);
}

#[tokio::test]
async fn ranges_and_unicode_download_names_keep_their_headers_and_bytes() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("clip.wav");
    std::fs::write(&path, b"0123456789").unwrap();
    let request = Request::builder().header(header::RANGE, "bytes=2-5").body(Body::empty()).unwrap();
    let response = serve_file_range(&path, request, Some("Тест.wav".into())).await;
    assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(response.headers()[header::CONTENT_RANGE], "bytes 2-5/10");
    assert_eq!(response.headers()[header::ACCEPT_RANGES], "bytes");
    let disposition = response.headers()[header::CONTENT_DISPOSITION].to_str().unwrap();
    assert!(disposition.contains("filename=\"____.wav\""), "{disposition}");
    assert!(
        disposition.contains("filename*=UTF-8''%D0%A2%D0%B5%D1%81%D1%82%2Ewav"),
        "{disposition}"
    );
    assert_eq!(&to_bytes(response.into_body(), usize::MAX).await.unwrap()[..], b"2345");
}

#[tokio::test]
async fn missing_files_and_unsatisfied_ranges_keep_http_errors() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("clip.wav");
    let response = serve_file_range(&path, Request::new(Body::empty()), None).await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let body = std::str::from_utf8(&body).unwrap();
    let temp_dir_name = root.path().file_name().unwrap().to_str().unwrap();
    assert!(!body.contains(temp_dir_name), "missing-file response exposed the temporary directory");

    std::fs::write(&path, b"abc").unwrap();
    let request = Request::builder().header(header::RANGE, "bytes=99-").body(Body::empty()).unwrap();
    let response = serve_file_range(&path, request, None).await;
    assert_eq!(response.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(response.headers()[header::CONTENT_RANGE], "bytes */3");
}
