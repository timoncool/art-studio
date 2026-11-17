use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use serde_json::Value;
use tower::ServiceExt;

fn local(method: &str, uri: &str) -> Request<Body> {
    Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:8798").body(Body::empty()).unwrap()
}

async fn call(app: &axum::Router, request: Request<Body>) -> (StatusCode, Value) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or_else(|error| panic!("{error}: {}", String::from_utf8_lossy(&bytes))))
}

async fn ended(app: &axum::Router, job: &str) -> Value {
    for _ in 0..600 {
        let (_, state) = call(app, local("GET", &format!("/jobs/{job}"))).await;
        if matches!(state["status"].as_str(), Some("done" | "error" | "cancelled")) {
            return state;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("the check did not end");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn the_check_runs_as_a_job_of_its_own_keeps_its_report_and_makes_no_work() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let (status, none) = call(&app, local("GET", "/machine/check")).await;
    assert_eq!((status, none["report"].is_null()), (StatusCode::OK, true), "{none}");

    let (status, started) = call(&app, local("POST", "/machine/check")).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{started}");
    let job = started["job_id"].as_str().unwrap().to_string();
    let (_, listed) = call(&app, local("GET", &format!("/jobs/{job}"))).await;
    assert_eq!(listed["kind"], "benchmark", "{listed}");
    let end = ended(&app, &job).await;
    assert_eq!(end["status"], "done", "{end}");
    assert!(end["result"]["report"]["text"].as_str().is_some_and(|text| text.contains("check of this machine")), "{end}");

    let (_, last) = call(&app, local("GET", "/machine/check")).await;
    assert_eq!(last["report"]["text"], end["result"]["report"]["text"]);
    assert_eq!(last["running"], false);
    crate::i18n::set_language("ru").unwrap();
    let (_, told) = call(&app, local("GET", "/machine/check")).await;
    let text = told["report"]["text"].as_str().unwrap();
    assert!(text.contains("проверка этого компьютера") && !text.contains("check of this machine"), "the report is told in the window's language of now: {text}");
    let (_, works) = call(&app, local("GET", "/works")).await;
    assert!(works["works"].as_array().is_none_or(|works| works.is_empty()) && works["total"].as_u64().unwrap_or(0) == 0, "no work was made: {works}");
}
