use std::sync::{Arc, Mutex};

use axum::routing::post;
use axum::{Json, Router};
use serde_json::Value;

use super::*;

async fn fake_hub() -> (String, Arc<Mutex<Vec<Value>>>) {
    let reports: Arc<Mutex<Vec<Value>>> = Arc::default();
    let seen = reports.clone();
    let app = Router::new().route(
        "/v1/report",
        post(move |Json(body): Json<Value>| {
            let seen = seen.clone();
            async move {
                seen.lock().unwrap().push(body);
                Json(serde_json::json!({ "ok": true }))
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, reports)
}

fn hub_to(url: &str, data: &Path, lang: &str, env: &mut crate::test_env::EnvGuard) -> studio_hub_client::Hub {
    env.set("TIMONCOOL_SHARED_DIR", data.join("shared"));
    for name in ["STUDIO_HUB_URL", "DO_NOT_TRACK", "STUDIO_TELEMETRY"] {
        env.remove(name);
    }
    let config = studio_hub_client::HubConfig {
        app: "art".into(),
        version: "1.0.0".into(),
        data_dir: data.to_path_buf(),
        http: reqwest::Client::new(),
        os_label: "windows 11".into(),
        gpu: studio_hub_client::Gpu { active: None, compute: None, vendor: "nvidia".into(), vram_gb: "24+".into(), backend: "cuda".into() },
        ui_lang: lang.into(),
        urls: vec![url.to_string()],
    };
    studio_hub_client::Hub::new(config).unwrap()
}

fn unit() -> UnitWork<'static> {
    UnitWork { kind: "image", set: "flux3-klein-q4", components: vec!["klein-q4.gguf".into(), "qwen3-q4.gguf".into()], width: 1024, height: 1024, steps: 4, engine: std::time::Duration::from_millis(3000) }
}

#[tokio::test]
async fn a_report_carries_the_engine_seconds_the_model_set_and_the_real_language() {
    let mut env = crate::test_env::EnvGuard::take().await;
    let (url, reports) = fake_hub().await;
    let data = tempfile::tempdir().unwrap();
    let hub = hub_to(&url, data.path(), "ru", &mut env);
    hub.acknowledge(true);
    record_unit(&hub, &unit());
    record_unit(&hub, &unit());
    hub.send_reports().await;
    let sent = reports.lock().unwrap().clone();
    assert_eq!(sent.len(), 1, "{sent:?}");
    let report = &sent[0];
    assert_eq!(report["ui_lang"], "ru");
    assert_eq!(report["counts"]["image_work_s"], 6, "3 s of the engine, twice");
    assert!(report["counts"].get("image_media_s").is_none(), "a picture has no seconds of result");
    assert_eq!(report["model_sets"][0]["set"], "flux3-klein-q4");
    assert_eq!(report["model_sets"][0]["count"], 2);
    for key in ["work_mp_steps", "gpu_vram_gb", "ram_class", "run_place"] {
        assert!(report.get(key).is_none(), "{key} is not sent while the hub does not know it: {report}");
    }
}

#[tokio::test]
async fn the_wire_has_no_new_field_and_the_flagged_payload_has_them() {
    let mut env = crate::test_env::EnvGuard::take().await;
    let (url, reports) = fake_hub().await;
    let data = tempfile::tempdir().unwrap();
    let hub = hub_to(&url, data.path(), "en", &mut env);
    hub.acknowledge(true);
    record_unit(&hub, &unit());
    let day = chrono::Utc::now().format("%Y-%m-%d").to_string();
    extra::add_work(&day, "flux3-klein-q4", 1024, 1024, 4);
    let made = serde_json::to_value(hub.report_for(&day).unwrap()).unwrap();
    let fields = extra::fields(&day, 25_769_803_776, 34_359_738_368, "local");
    assert_eq!(extra::merged(made.clone(), &fields, false), made);
    let flagged = extra::merged(made.clone(), &fields, true);
    assert_eq!((flagged["gpu_vram_gb"].as_u64(), flagged["ram_class"].as_str(), flagged["run_place"].as_str()), (Some(24), Some("32"), Some("local")));
    assert!(flagged["work_mp_steps"]["flux3-klein-q4"].as_f64().is_some_and(|work| work > 0.0), "{flagged}");

    hub.send_reports().await;
    let sent = reports.lock().unwrap().clone();
    assert_eq!(sent[0], made, "what leaves is what `report_for` shows, so the preview is the truth");
}

#[tokio::test]
async fn the_language_the_window_reports_reaches_the_next_report() {
    let mut env = crate::test_env::EnvGuard::take().await;
    let (url, reports) = fake_hub().await;
    let data = tempfile::tempdir().unwrap();
    let hub = hub_to(&url, data.path(), "en", &mut env);
    hub.acknowledge(true);
    hub.set_ui_lang("fr");
    record_unit(&hub, &unit());
    hub.send_reports().await;
    assert_eq!(reports.lock().unwrap()[0]["ui_lang"], "fr");
}

#[tokio::test]
async fn opted_out_units_do_not_enter_work_mp_steps() {
    let mut env = crate::test_env::EnvGuard::take().await;
    let (url, reports) = fake_hub().await;
    let data = tempfile::tempdir().unwrap();
    let hub = hub_to(&url, data.path(), "en", &mut env);
    let day = "2099-01-04";
    let set = "work-consent-fixture";
    let large = UnitWork { kind: "work-consent-fixture", set, steps: 20, ..unit() };
    let small = UnitWork { kind: large.kind, set, width: 512, height: 512, steps: 10, ..unit() };
    let total = || extra::fields(day, 0, 0, "local").work_mp_steps.and_then(|sets| sets.get(set).copied());

    record_completed_unit(None, day, &large);
    record_completed_unit(Some(&hub), day, &large);
    hub.acknowledge(false);
    record_completed_unit(Some(&hub), day, &large);
    assert_eq!(total(), None);

    hub.acknowledge(true);
    assert_eq!(total(), None);
    record_completed_unit(Some(&hub), day, &large);
    record_completed_unit(Some(&hub), day, &small);
    assert_eq!(total(), Some(23.59));

    hub.set_telemetry(false);
    record_completed_unit(Some(&hub), day, &large);
    assert_eq!(total(), Some(23.59));
    assert!(reports.lock().unwrap().is_empty());
}
