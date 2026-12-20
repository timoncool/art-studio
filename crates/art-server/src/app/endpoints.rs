//! Routes of the settings: the OpenRouter key check, the proxy check, the hardware presets and the selection slots.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use crate::AppState;

// ─── POST /engine/openrouter/verify {key} ───────────────────────────────────
// Проверка ключа OpenRouter (GET /key) без сохранения. Ключ из формы, НЕ логируется. Ответ:
// {ok:true, data:{label, limit, usage, …}} | {ok:false, error}.
pub async fn openrouter_verify(Json(body): Json<Value>) -> Response {
    let key = body.get("key").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if key.is_empty() {
        return (StatusCode::BAD_REQUEST, t!("openrouter-empty-key")).into_response();
    }
    let res = tokio::task::spawn_blocking(move || {
        let check = dub_llm::openrouter::OpenRouter::new(Some(key.clone()))
            .and_then(|client| client.check_key()).map_err(|_| "verify_failed")?;
        super::secrets_api::key_result(&key, check)
    }).await.unwrap_or(Err("verify_failed"));
    match res {
        Ok(data) => Json(json!({ "ok": true, "data": data })).into_response(),
        Err(code) => Json(json!({ "ok": false, "error": code })).into_response(),
    }
}

// ─── POST /engine/proxy/test {mode?, kind?, url, password?} — проверить связность ──────────────────────────
// Отвечают ли HF (закачка моделей) и OpenRouter (облако) при таком прокси — до сохранения. mode по умолчанию
// custom (прежняя форма {url}); прямой доступ — mode=off, прокси Windows — mode=system. Ответ с любым
// HTTP-статусом считается: меряем транспорт. 15 с на каждый, оба параллельно, причины ошибок цепочкой.
pub async fn proxy_test(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let mode = match body.get("mode").and_then(Value::as_str) {
        None => dub_llm::net::ProxyMode::Custom,
        Some(mode) => match dub_llm::net::ProxyMode::parse(mode) {
            Some(mode) => mode,
            None => return (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid_proxy_mode", "detail": mode }))).into_response(),
        },
    };
    let kind = match body.get("kind").and_then(Value::as_str) {
        None => crate::engines::selection::proxy_kind(&crate::engines::selection::load_selection(&st.models_root)),
        Some(kind) => match dub_llm::net::ProxyKind::parse(kind) {
            Some(kind) => kind,
            None => return (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid_proxy_kind", "detail": kind }))).into_response(),
        },
    };
    let address = crate::app::secrets_api::proxy_test_address(
        &st.models_root,
        crate::platform::credentials::secrets_dir().as_deref(),
        body.get("url").and_then(Value::as_str).unwrap_or(""),
        body.get("password").and_then(Value::as_str),
    );
    let settings = dub_llm::net::ProxySettings { mode, kind, address: Some(address).filter(|a| !a.trim().is_empty()) };
    let res = tokio::task::spawn_blocking(move || dub_llm::net::test(settings).map_err(|e| format!("{e:#}")))
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
    match res {
        Ok(v) => {
            let hf = v["huggingface"].as_bool() == Some(true);
            let or = v["openrouter"].as_bool() == Some(true);
            Json(json!({
                "ok": hf && or,
                "hf": hf,
                "openrouter": or,
                "hf_error": v["huggingface_error"],
                "openrouter_error": v["openrouter_error"],
            }))
            .into_response()
        }
        Err(e) => Json(json!({ "ok": false, "error": e })).into_response(),
    }
}

// ─── Пресеты железа: GET /engine/presets (список + детект GPU + рекомендация + текущий), POST /engine/preset {id} ──

pub async fn presets_list(State(st): State<AppState>) -> Response {
    let models_root = st.models_root.clone();
    let lookup = move || {
        let rec = crate::engines::presets::recommend();
        let current = crate::engines::presets::current(&models_root, rec.recommended);
        (rec, current)
    };
    let (rec, current) = match tokio::task::spawn_blocking(lookup.clone()).await {
        Ok(found) => found,
        Err(_) => lookup(),
    };
    let list: Vec<Value> = crate::engines::presets::PRESETS
        .iter()
        .map(|p| json!({ "id": p.id, "title": (p.title)(), "subtitle": (p.subtitle)() }))
        .collect();
    Json(json!({ "presets": list, "hardware": rec, "current": current })).into_response()
}

pub async fn preset_apply(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let id = body.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    match crate::engines::presets::apply(&st.models_root, &id) {
        Ok(applied) => Json(json!({
            "ok": true,
            "id": id,
            "applied": applied.iter().map(|(k, v)| json!({ "key": k, "value": v })).collect::<Vec<_>>(),
        }))
        .into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e).into_response(),
    }
}

// ─── POST /engine/select ────────────────────────────────────────────────────
// Selects the active variant (quantization) of a model for an engine. Body: {"id":"model-a-q6_k"}, a component id of
// the settings manifest. Writes models/active.json; the next creation picks the choice up without a restart.
pub async fn select_model(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    // Form 1: {"key":"<slot>","value":"<choice>"} sets a slot (engine, model, quantization) from the settings without
    // a download. The key is checked against an allow-list.
    if let (Some(key), Some(val)) =
        (body.get("key").and_then(Value::as_str), body.get("value").and_then(Value::as_str))
    {
        if key.starts_with("part.") {
            use crate::engines::selection::{set_part_selection, PartSelectionError};
            let key = key.to_string();
            let value = val.to_string();
            let result = tokio::task::spawn_blocking(move || {
                set_part_selection(&st.repo_root, &st.models_root, &key, &value)?;
                Ok(super::studio_settings::visible_selection(&st))
            }).await;
            return match result {
                Ok(Ok(settings)) => Json(settings).into_response(),
                Ok(Err(PartSelectionError::Slot)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid_part_slot", "code": "invalid_part_slot", "detail": t!("engine-part-slot-invalid") }))).into_response(),
                Ok(Err(PartSelectionError::Candidate)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid_part_candidate", "code": "invalid_part_candidate", "detail": t!("engine-part-candidate-invalid") }))).into_response(),
                Ok(Err(PartSelectionError::Write(error))) => super::setup_api::internal_error(error.to_string()),
                Err(error) => super::setup_api::internal_error(error.to_string()),
            };
        }
        if !crate::engines::selection::is_selection_key(key) {
            return (StatusCode::BAD_REQUEST, format!("unknown selection key: {key:?}")).into_response();
        }
        if val.trim().is_empty() {
            return (StatusCode::BAD_REQUEST, "empty value").into_response();
        }
        if !crate::engines::selection::is_selection_value(key, val) {
            // an address refused for the key it carries is not repeated in the answer
            if key == "families_url" {
                return (StatusCode::BAD_REQUEST, "invalid value for families_url: it takes default or an https address without a login, a query or a fragment").into_response();
            }
            return (StatusCode::BAD_REQUEST, format!("invalid value for {key}: {val:?}")).into_response();
        }
        if key == "run_mode" {
            // A single legacy value cannot represent the routes of a mixed policy.
            return super::http::refuse(StatusCode::BAD_REQUEST, "cloud_policy_required", t!("cloud-policy-invalid"));
        }
        if let Err(e) = crate::engines::selection::set_selection(&st.models_root, key, val) {
            return (StatusCode::INTERNAL_SERVER_ERROR, format!("write selection: {e}")).into_response();
        }
        if key == "cloud_daily_limit_usd" {
            return Json(super::studio_settings::visible_selection(&st)).into_response();
        }
        // the clients and the downloads that are running take the mode and the limit at once
        crate::netpolicy::follow(&st.models_root);
        crate::netpolicy::apply_limit(&st.models_root);
        return Json(super::studio_settings::visible_selection(&st)).into_response();
    }
    // Form 2: {"id":"model-a"}, a manifest component id, maps to a set of slots (activation on download and variant
    // switch). An empty set means an unknown component.
    let id = body.get("id").and_then(Value::as_str).unwrap_or("");
    let pairs = crate::setup::component_selection(id);
    if pairs.is_empty() {
        return (StatusCode::BAD_REQUEST, format!("unknown model component: {id:?}")).into_response();
    }
    for (engine, variant) in pairs {
        if let Err(e) = crate::engines::selection::set_selection(&st.models_root, engine, &variant) {
            return (StatusCode::INTERNAL_SERVER_ERROR, format!("write selection: {e}")).into_response();
        }
    }
    Json(super::studio_settings::visible_selection(&st)).into_response()
}

