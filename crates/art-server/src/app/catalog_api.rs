//! HTTP adapters of the model catalogue: the sites, a search, a model's page and the sites' keys.

use axum::extract::{Path as AxPath, Query as AxQuery, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::Localize;
use crate::catalog::{CatalogError, Kind, Period, Query, Sort};
use crate::AppState;

/// A failure as the window reads it: the code, the words in its language and the details it acts on.
pub(super) fn failed(error: &CatalogError) -> Response {
    let status = match error {
        CatalogError::RateLimited { .. } => StatusCode::TOO_MANY_REQUESTS,
        CatalogError::Unreachable { .. } | CatalogError::BadResponse { .. } => StatusCode::BAD_GATEWAY,
        CatalogError::NotFound { .. } => StatusCode::NOT_FOUND,
        CatalogError::KeyRequired { .. } | CatalogError::KeyRefused { .. } | CatalogError::Gated { .. } => StatusCode::FORBIDDEN,
        CatalogError::EnvironmentKey { .. } => StatusCode::CONFLICT,
        CatalogError::KeyStore { .. } => StatusCode::INTERNAL_SERVER_ERROR,
        other if other.is_refusal() => StatusCode::BAD_REQUEST,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    let body = Json(json!({ "error": error.code(), "detail": error.localize(), "details": error.details() }));
    match error {
        CatalogError::RateLimited { retry_after_seconds, .. } => (status, [(header::RETRY_AFTER, retry_after_seconds.to_string())], body).into_response(),
        _ => (status, body).into_response(),
    }
}

pub(super) fn bad(field: &str, detail: impl Into<String>) -> CatalogError {
    CatalogError::BadQuery { field: field.into(), detail: detail.into() }
}

pub(super) fn switch(field: &str, value: &str) -> Result<bool, CatalogError> {
    match value {
        "1" | "true" => Ok(true),
        "0" | "false" | "" => Ok(false),
        _ => Err(bad(field, "1, true, 0 or false")),
    }
}

/// The query of a search from `?source=&text=&kind=&family=&sort=&period=&adult=&cursor=&limit=`; `family` may
/// repeat or list ids with commas.
fn search_query(pairs: &[(String, String)]) -> Result<(String, Query), CatalogError> {
    let mut source = None;
    let mut query = Query::default();
    for (name, value) in pairs {
        let value = value.trim();
        match name.as_str() {
            "source" => source = Some(value.to_string()),
            "text" => query.text = Some(value.to_string()).filter(|text| !text.is_empty()),
            "kind" if value.is_empty() => {}
            "kind" => query.kind = Some(Kind::parse(value).ok_or_else(|| bad("kind", "checkpoint, lora, vae, upscaler, embedding or other"))?),
            "family" => query.families.extend(value.split(',').map(str::trim).filter(|id| !id.is_empty()).map(str::to_string)),
            "sort" if value.is_empty() => {}
            "sort" => query.sort = Sort::parse(value).ok_or_else(|| bad("sort", "downloads, newest, rating or relevance"))?,
            "period" if value.is_empty() => {}
            "period" => query.period = Some(Period::parse(value).ok_or_else(|| bad("period", "all_time, year, month, week or day"))?),
            "adult" => query.adult = switch("adult", value)?,
            "cursor" => query.cursor = Some(value.to_string()).filter(|cursor| !cursor.is_empty()),
            "limit" => query.limit = value.parse().map_err(|_| bad("limit", "a whole number"))?,
            _ => return Err(bad(name, "not a field of a search")),
        }
    }
    let source = source.filter(|source| !source.is_empty()).ok_or_else(|| bad("source", "civitai or hf"))?;
    Ok((source, query))
}

pub(super) async fn sources(State(state): State<AppState>) -> Json<Value> {
    Json(json!({ "sources": state.catalog.sources() }))
}

pub(super) async fn search(State(state): State<AppState>, AxQuery(pairs): AxQuery<Vec<(String, String)>>) -> Response {
    let (source, query) = match search_query(&pairs) {
        Ok(parsed) => parsed,
        Err(error) => return failed(&error),
    };
    let mut page = match state.catalog.search(&source, &query).await {
        Ok(page) => page,
        Err(error) => return failed(&error),
    };
    match super::assets_api::installed(&state).await {
        Ok(installed) => page.mark_installed(&installed),
        Err(response) => return response,
    }
    let (runs, doc) = (super::families_api::EngineRuns::of(&state.engines), crate::families::doc());
    let mut answer = serde_json::to_value(&page).unwrap_or(Value::Null);
    for (at, card) in page.items.iter().enumerate() {
        answer["items"][at]["mark"] = json!(card.installed.is_some().then_some("installed"));
        answer["items"][at]["compat"] = json!(crate::families::kind_compat(doc, card.kind, card.family.as_deref(), &runs));
    }
    Json(answer).into_response()
}

/// A model's page with what the program adds to it: the marks of its versions against the files on this
/// computer (`mark`, `update`, a `mark` of every version) and, for the card and every file, whether it works
/// here (`compat`).
pub(super) fn entry_answer(state: &AppState, entry: &crate::catalog::Entry) -> Value {
    let (runs, doc) = (super::families_api::EngineRuns::of(&state.engines), crate::families::doc());
    let updates = entry.updates();
    let mut answer = serde_json::to_value(entry).unwrap_or(Value::Null);
    answer["mark"] = json!(updates.mark);
    answer["update"] = json!(updates.update);
    answer["compat"] = json!(crate::families::kind_compat(doc, entry.card.kind, entry.card.family.as_deref(), &runs));
    for (at, version) in entry.versions.iter().enumerate() {
        answer["versions"][at]["mark"] = json!(updates.versions[at].1);
        let family = version.family.as_deref().or(entry.card.family.as_deref());
        for (nth, file) in version.files.iter().enumerate() {
            answer["versions"][at]["files"][nth]["compat"] = json!(crate::families::file_compat(doc, &file.name, entry.card.kind, family, &runs));
        }
    }
    answer
}

pub(super) async fn entry(State(state): State<AppState>, AxQuery(pairs): AxQuery<Vec<(String, String)>>) -> Response {
    let field = |name: &str| pairs.iter().find(|(key, _)| key == name).map(|(_, value)| value.trim().to_string()).filter(|value| !value.is_empty());
    let (Some(source), Some(id)) = (field("source"), field("id")) else {
        return failed(&bad("id", "source and id are required"));
    };
    let adult = match field("adult").map(|value| switch("adult", &value)).transpose() {
        Ok(adult) => adult.unwrap_or(false),
        Err(error) => return failed(&error),
    };
    let mut entry = match state.catalog.entry(&source, &id, adult).await {
        Ok(entry) => entry,
        Err(error) => return failed(&error),
    };
    match super::assets_api::installed(&state).await {
        Ok(installed) => entry.mark_installed(&installed),
        Err(response) => return response,
    }
    Json(entry_answer(&state, &entry)).into_response()
}

pub(super) async fn keys(State(state): State<AppState>) -> Json<Value> {
    Json(json!({ "keys": state.catalog.keys() }))
}

/// `{key}`: checked against the site with one authorised call, stored only if it works, never shown back.
pub(super) async fn key_set(State(state): State<AppState>, AxPath(source): AxPath<String>, Json(body): Json<Value>) -> Response {
    let Some(key) = body.get("key").and_then(Value::as_str) else {
        return failed(&bad("key", "the body is {\"key\": \"...\"}"));
    };
    match state.catalog.set_key(&source, key).await {
        Ok(keys) => Json(json!({ "keys": keys })).into_response(),
        Err(error) => failed(&error),
    }
}

pub(super) async fn key_delete(State(state): State<AppState>, AxPath(source): AxPath<String>) -> Response {
    match state.catalog.delete_key(&source) {
        Ok(keys) => Json(json!({ "keys": keys })).into_response(),
        Err(error) => failed(&error),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    use super::*;
    use crate::catalog::{Catalog, Fake, Reply, DEFAULT_LIMIT};

    const LORA_LIST: &str = include_str!("../../tests/fixtures/catalog/civitai_models_lora.json");
    const HF_GGUF: &str = include_str!("../../tests/fixtures/catalog/hf_model_gguf.json");

    fn local(method: &str, uri: &str, body: Option<Value>) -> Request<Body> {
        let builder = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:8798");
        match body {
            Some(body) => builder.header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        }
    }

    async fn call(app: &axum::Router, request: Request<Body>) -> (StatusCode, Option<String>, Value) {
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let retry = response.headers().get(header::RETRY_AFTER).map(|value| value.to_str().unwrap().to_string());
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, retry, serde_json::from_slice(&bytes).unwrap())
    }

    #[test]
    fn a_search_reads_every_field_and_refuses_what_it_does_not_know() {
        let pairs = |text: &str| -> Vec<(String, String)> {
            text.split('&').map(|pair| pair.split_once('=').unwrap()).map(|(a, b)| (a.to_string(), b.to_string())).collect()
        };
        let (source, query) = search_query(&pairs("source=hf&kind=lora&family=krea2-raw,krea2-turbo&family=qwen-image-21&sort=newest&adult=1&limit=5&cursor=c1")).unwrap();
        assert_eq!(source, "hf");
        assert_eq!(query.families, vec!["krea2-raw", "krea2-turbo", "qwen-image-21"]);
        assert_eq!((query.kind, query.sort, query.adult, query.limit, query.cursor.as_deref()), (Some(Kind::Lora), Sort::Newest, true, 5, Some("c1")));
        assert_eq!(search_query(&pairs("source=hf")).unwrap().1.limit, DEFAULT_LIMIT);
        for wrong in ["kind=lycoris&source=hf", "sort=best&source=hf", "adult=maybe&source=hf", "limit=x&source=hf", "colour=red&source=hf", "text=a"] {
            assert_eq!(search_query(&pairs(wrong)).unwrap_err().code(), "bad_query", "{wrong}");
        }
    }

    #[tokio::test]
    async fn the_routes_answer_from_the_sites_without_the_network() {
        let root = tempfile::tempdir().unwrap();
        let secrets = tempfile::tempdir().unwrap();
        let mut limited = Reply::status(429, "");
        limited.retry_after = Some("120".into());
        let fake = Fake::new(vec![
            ("civitai.com/api/v1/models?", vec![Ok(Reply::ok(LORA_LIST))]),
            ("huggingface.co/api/models/unsloth/Qwen-Image-2.1-GGUF", vec![Ok(Reply::ok(HF_GGUF))]),
            ("huggingface.co/unsloth/Qwen-Image-2.1-GGUF/raw/main/README.md", vec![Ok(Reply::status(404, ""))]),
            ("huggingface.co/api/models?", vec![Ok(limited)]),
            ("civitai.com/api/v1/me", vec![Ok(Reply::ok("{\"id\":1}"))]),
        ]);
        let mut state = crate::AppState::new(root.path());
        state.catalog = Arc::new(Catalog::with_transport(fake.clone(), Some(secrets.path().to_path_buf())));
        let app = crate::build_router(state);

        let (status, _, sources) = call(&app, local("GET", "/catalog/sources", None)).await;
        assert_eq!(status, StatusCode::OK);
        let ids: Vec<&str> = sources["sources"].as_array().unwrap().iter().map(|source| source["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["civitai", "hf"]);

        let (status, _, page) = call(&app, local("GET", "/catalog/search?source=civitai&kind=lora&family=krea2-raw&period=month", None)).await;
        assert_eq!(status, StatusCode::OK, "{page}");
        assert_eq!(page["items"].as_array().unwrap().len(), 3);
        assert_eq!(page["items"][1]["family"], "krea2-raw");
        assert_eq!(page["items"][1]["access"]["kind"], "open");
        assert_eq!(page["next"], "27020|483|565034");

        let (status, _, entry) = call(&app, local("GET", "/catalog/entry?source=hf&id=unsloth/Qwen-Image-2.1-GGUF", None)).await;
        assert_eq!(status, StatusCode::OK, "{entry}");
        assert_eq!(entry["family"], "qwen-image-21");
        assert_eq!(entry["description"], Value::Null);
        assert_eq!(entry["versions"][0]["files"].as_array().unwrap().len(), 12);

        let (status, retry, refused) = call(&app, local("GET", "/catalog/search?source=hf&kind=lora&family=krea2-raw", None)).await;
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(retry.as_deref(), Some("120"));
        assert_eq!(refused["error"], "rate_limited");
        assert_eq!(refused["details"]["retry_after_seconds"], 120);
        assert!(refused["detail"].as_str().is_some_and(|words| !words.is_empty() && !words.contains("catalog-")));
        let sent = fake.requests().len();
        let (status, _, again) = call(&app, local("GET", "/catalog/search?source=hf", None)).await;
        assert_eq!((status, again["error"].as_str()), (StatusCode::TOO_MANY_REQUESTS, Some("rate_limited")));
        assert_eq!(fake.requests().len(), sent, "nothing goes to a host that refused us");

        let (status, _, refused) = call(&app, local("GET", "/catalog/search?source=civitai&sort=relevance", None)).await;
        assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("unsupported_sort")));
        let (status, _, refused) = call(&app, local("GET", "/catalog/entry?source=nowhere&id=1", None)).await;
        assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("unknown_source")));

        if std::env::var_os("HF_TOKEN").is_none() {
            let (status, _, refused) = call(&app, local("PUT", "/catalog/keys/hf", Some(json!({ "key": "hf_secret_test" })))).await;
            assert_eq!((status, refused["error"].as_str()), (StatusCode::TOO_MANY_REQUESTS, Some("rate_limited")), "the key check waits for the host too");
        }

        if std::env::var_os("CIVITAI_API_KEY").is_none() {
            let (status, _, keys) = call(&app, local("PUT", "/catalog/keys/civitai", Some(json!({ "key": "civitai_secret_test" })))).await;
            assert_eq!(status, StatusCode::OK, "{keys}");
            let (_, _, listed) = call(&app, local("GET", "/catalog/keys", None)).await;
            let civitai = listed["keys"].as_array().unwrap().iter().find(|key| key["source"] == "civitai").unwrap().clone();
            assert_eq!(civitai["set"], true);
            let (_, _, sources) = call(&app, local("GET", "/catalog/sources", None)).await;
            for answer in [&keys, &listed, &sources] {
                assert!(!answer.to_string().contains("civitai_secret_test"), "{answer}");
            }
            let (status, _, removed) = call(&app, local("DELETE", "/catalog/keys/civitai", None)).await;
            assert_eq!(status, StatusCode::OK);
            assert!(removed["keys"].as_array().unwrap().iter().all(|key| key["set"] == false || key["source"] != "civitai"));
        }
    }
}
