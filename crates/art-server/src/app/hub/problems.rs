//! Explicit problem reports, not part of automatic statistics.
use axum::{Json, http::StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use studio_hub_client::Hub;
use studio_hub_client::problems::{ProblemKind, ProblemReport, ReportError};

#[derive(Deserialize)]
pub(crate) struct Draft {
    kind: String,
    ui_lang: Option<String>,
    what: String,
    steps: Option<String>,
    expected: Option<String>,
    #[serde(default)]
    attach_log: bool,
}

type Failure = (StatusCode, Json<Value>);
type Response = Result<Json<Value>, Failure>;

fn refusal(error: ReportError) -> Failure {
    let (status, body) = match error {
        ReportError::Field(field) if field.starts_with("app:") => {
            (503, json!({"code":"not_configured"}))
        }
        ReportError::Field(field) => (400, json!({"code":"field","field":field})),
        ReportError::Rate { retry_after_s } => {
            (429, json!({"code":"rate","retry_after_s":retry_after_s}))
        }
        ReportError::NotConfigured => (503, json!({"code":"not_configured"})),
        ReportError::Busy => (503, json!({"code":"busy"})),
        ReportError::Unreachable(_) => (502, json!({"code":"unreachable"})),
    };
    (StatusCode::from_u16(status).unwrap(), Json(body))
}

// Do not forward arbitrary log text, even after masking keys: it may contain prompts or filenames.
fn diagnostics(lines: &[String]) -> Option<String> {
    let mut tail = Vec::new();
    for line in lines.iter().rev() {
        let Some((kind, data)) = ["ART_PASS", "ART_LOAD", "ART_CANCEL", "ART_ERROR"]
            .into_iter()
            .find_map(|key| {
                line.split_once(&format!(" {key} "))
                    .map(|(_, data)| (key, data))
            })
        else {
            continue;
        };
        let Ok(Value::Object(mut row)) = serde_json::from_str(data) else {
            continue;
        };
        row.retain(|k, v| {
            matches!(
                k.as_str(),
                "ms" | "elapsed_ms"
                    | "width"
                    | "height"
                    | "steps"
                    | "sent_cap"
                    | "native"
                    | "pin"
                    | "peak_vram_bytes"
            ) && (v.is_number() || v.is_boolean())
        });
        if !row.is_empty() {
            tail.push(format!("{kind} {}", Value::Object(row)));
        }
        if tail.len() == 20 {
            break;
        }
    }
    tail.reverse();
    (!tail.is_empty()).then(|| tail.join("\n"))
}

fn build(draft: Draft) -> Result<ProblemReport, Failure> {
    let kind = match draft.kind.as_str() {
        "bug" => ProblemKind::Bug,
        "idea" => ProblemKind::Idea,
        "question" => ProblemKind::Question,
        _ => return Err(refusal(ReportError::Field("kind".into()))),
    };
    let details = kind != ProblemKind::Question;
    Ok(ProblemReport {
        kind,
        what: draft.what,
        steps: draft.steps.filter(|_| details),
        expected: draft.expected.filter(|_| details),
        models: None,
        log: draft
            .attach_log
            .then(|| diagnostics(&crate::app::diagnostics::recent_log()))
            .flatten(),
    })
}

fn hub() -> Result<&'static Hub, Failure> {
    super::HUB
        .get()
        .and_then(Option::as_ref)
        .ok_or_else(|| refusal(ReportError::NotConfigured))
}

// Another window can refresh /v1/hub/state between opening the form and sending it.
// Keep the language of this draft, not the language of the most recent background poll.
fn draft_language(draft: &Draft) -> String {
    draft.ui_lang.as_deref()
        .filter(|lang| crate::i18n::LANGUAGES.contains(lang))
        .map(str::to_owned)
        .unwrap_or_else(super::ui_lang)
}

fn preview_body(client: &Hub, draft: Draft) -> Result<Value, Failure> {
    let language = draft_language(&draft);
    let mut body = client.problem_body(&build(draft)?).map_err(refusal)?;
    body["ui_lang"] = json!(language);
    Ok(body)
}

async fn file_issue(client: &Hub, draft: Draft) -> Result<u64, Failure> {
    let language = draft_language(&draft);
    let report = build(draft)?;
    client.set_ui_lang(&language);
    Ok(client.report_problem(report).await.map_err(refusal)?.number)
}

pub(crate) async fn preview(Json(draft): Json<Draft>) -> Response {
    preview_body(hub()?, draft).map(Json)
}

pub(crate) async fn send(Json(draft): Json<Draft>) -> Response {
    if super::is_offline() {
        return Err((StatusCode::CONFLICT, Json(json!({"code":"offline"}))));
    }
    let number = file_issue(hub()?, draft).await?;
    Ok(Json(
        json!({"number":number,"url":format!("https://github.com/timoncool/art-studio/issues/{number}")}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn preview_matches_the_issue_sent_by_the_pinned_hub_client() {
        use std::sync::{Arc, Mutex};
        let mut env = crate::test_env::EnvGuard::take().await;
        let data = tempfile::tempdir().unwrap();
        env.set("TIMONCOOL_SHARED_DIR", data.path().join("shared"));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        env.set("STUDIO_HUB_URL", &url);
        let sent = Arc::new(Mutex::new(Vec::<Value>::new()));
        let received = sent.clone();
        let router = axum::Router::new().route("/v1/issue", axum::routing::post(move |Json(body): Json<Value>| {
            received.lock().unwrap().push(body);
            async { Json(json!({"number": 31, "url": "https://github.com/timoncool/art-studio/issues/31"})) }
        }));
        let endpoint = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let client = Hub::new(studio_hub_client::HubConfig {
            app: "art".into(), version: "1.0.0".into(), os_label: "test".into(),
            data_dir: data.path().to_path_buf(), ui_lang: "en".into(), urls: vec![url],
            http: super::super::gated_client(reqwest::Client::builder().no_proxy(), Arc::new(|| None)).unwrap(),
            gpu: studio_hub_client::Gpu {
                active: None, compute: None, vendor: "none".into(), vram_gb: "?".into(), backend: "cpu".into(),
            },
        }).unwrap();
        for lang in ["en", "ru", "es", "fr", "pt", "zh"] {
            let other = if lang == "ru" { "en" } else { "ru" };
            for kind in ["bug", "idea", "question"] {
                let draft = || Draft {
                    kind: kind.into(), ui_lang: Some(lang.into()), what: "Example report to local test fixture".into(),
                    steps: Some("Step one".into()), expected: Some("Expected result".into()), attach_log: false,
                };
                client.set_ui_lang(other);
                let preview = preview_body(&client, draft()).unwrap();
                assert!(sent.lock().unwrap().is_empty());
                assert_eq!(preview["app"], "art");
                assert_eq!(preview["kind"], kind);
                assert_eq!(preview["ui_lang"], lang);
                assert_eq!(preview.get("steps").is_some(), kind != "question");
                assert_eq!(preview.get("expected").is_some(), kind != "question");
                assert!(preview.get("log").is_none());
                client.set_ui_lang(other);
                assert_eq!(file_issue(&client, draft()).await.unwrap(), 31);
                assert_eq!(std::mem::take(&mut *sent.lock().unwrap()), vec![preview]);
            }
        }
        endpoint.abort();
    }

    #[test]
    fn technical_lines_only() {
        let clean = diagnostics(&[
            "ERROR user secret".into(),
            r#"INFO ART_PASS {"prompt":"secret","work":"secret","ms":91,"width":"secret"}"#.into(),
            "INFO ART_LOAD malformed".into(),
        ]);
        assert_eq!(clean.as_deref(), Some(r#"ART_PASS {"ms":91}"#));
        assert!(diagnostics(&["unrelated".into()]).is_none());
    }

    #[test]
    fn question_omits_invisible_fields_and_log() {
        let draft = serde_json::from_value(
            json!({"kind":"question","what":"what happened?","steps":"hidden","expected":"hidden"}),
        )
        .unwrap();
        let r = build(draft).unwrap();
        assert!(r.steps.is_none() && r.expected.is_none() && r.log.is_none());
        assert_eq!(
            refusal(ReportError::Field("app: no repository".into())).1.0["code"],
            "not_configured"
        );
        assert_eq!(
            refusal(ReportError::Rate { retry_after_s: 132 }).1.0["retry_after_s"],
            132
        );
    }
}
