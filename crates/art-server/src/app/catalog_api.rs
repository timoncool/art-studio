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
fn search_query(pairs: &[(String, String)]) -> Result<(String, Query, Option<Sort>), CatalogError> {
    let mut source = None;
    let mut sort = None;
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
            "sort" => sort = Some(Sort::parse(value).ok_or_else(|| bad("sort", "downloads, newest, rating or relevance"))?),
            "period" if value.is_empty() => {}
            "period" => query.period = Some(Period::parse(value).ok_or_else(|| bad("period", "all_time, year, month, week or day"))?),
            "adult" => query.adult = switch("adult", value)?,
            "cursor" => query.cursor = Some(value.to_string()).filter(|cursor| !cursor.is_empty()),
            "limit" => query.limit = value.parse().map_err(|_| bad("limit", "a whole number"))?,
            _ => return Err(bad(name, "not a field of a search")),
        }
    }
    let source = source.filter(|source| !source.is_empty()).ok_or_else(|| bad("source", "a source ID from /catalog/sources"))?;
    Ok((source, query, sort))
}

pub(super) async fn sources(State(state): State<AppState>) -> Json<Value> {
    Json(json!({ "sources": state.catalog.sources() }))
}

pub(super) async fn search(State(state): State<AppState>, AxQuery(pairs): AxQuery<Vec<(String, String)>>) -> Response {
    let (source, query, sort) = match search_query(&pairs) {
        Ok(parsed) => parsed,
        Err(error) => return failed(&error),
    };
    let search_site = |site: String, mut q: Query| {
        let catalog = &state.catalog;
        async move {
            q.sort = sort.map_or_else(|| catalog.default_sort(&site), Ok)?;
            catalog.search(&site, &q).await
        }
    };
    let mut sources = json!({});
    let mut page = if source == "community" {
        if query.cursor.is_some() {
            return failed(&bad("cursor", "use the source of the cursor"));
        }
        let (civitai, hf) = tokio::join!(search_site("civitai".into(), query.clone()), search_site("hf".into(), query));
        if let (Err(error), Err(_)) = (&civitai, &hf) {
            return failed(error);
        }
        let mut combined = crate::catalog::Page { items: Vec::new(), next: None };
        for (site, result) in [("civitai", civitai), ("hf", hf)] {
            match result {
                Ok(page) => {
                    sources[site] = json!({"next":page.next});
                    combined.items.extend(page.items);
                }
                Err(error) => sources[site] = json!({"error":error.code(),"detail":error.localize()}),
            }
        }
        combined
    } else {
        match search_site(source.clone(), query).await {
            Ok(page) => page,
            Err(error) => return failed(&error),
        }
    };
    match super::assets_api::installed(&state).await {
        Ok(installed) => page.mark_installed(&installed),
        Err(fail) => return fail.into_response(),
    }
    let (runs, doc) = (super::families_api::EngineRuns::of(&state.engines), crate::families::doc());
    let mut answer = json!(page);
    if source == "community" {
        answer["sources"] = sources;
    }
    for (at, card) in page.items.iter().enumerate() {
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
    let mut answer = json!(entry);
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

mod example;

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
    if let Some(view) = field("view") {
        let Some(version) = field("version") else { return failed(&bad("version", "version required")) };
        let Some(index) = field("example").and_then(|s| s.parse::<usize>().ok()) else {
            return failed(&bad("example", "expected a zero-based index"));
        };
        let Some(v) = entry.versions.iter().find(|v| v.id == version) else {
            return failed(&bad("version", "version not found"));
        };
        let Some(sample) = v.examples.get(index) else { return failed(&bad("example", "example not found")) };
        return match view.as_str() {
            "example" => Json(json!({"id":id, "source":source, "version":version, "example":index,
                "base":v.base, "family":v.family, "triggers":v.triggers, "sample":sample})).into_response(),
            "preview" => example::preview(&state, &sample.media).await,
            _ => failed(&bad("view", "expected example or preview")),
        };
    }
    match super::assets_api::installed(&state).await {
        Ok(installed) => entry.mark_installed(&installed),
        Err(fail) => return fail.into_response(),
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
    const OPENMODELDB: &str = include_str!("../../tests/fixtures/catalog/openmodeldb_live_1204.json");
    const ARCHIVE_SEARCH: &str = include_str!("../../tests/fixtures/catalog/civarchive_search_1204.html");
    const ARCHIVE_HASH: &str = include_str!("../../tests/fixtures/catalog/civarchive_sha_1204.html");
    const ARCHIVE_ENTRY: &str = include_str!("../../tests/fixtures/catalog/civarchive_entry_1204.html");
    const ARCHIVE_SHA: &str = "0187833b4ab2e095c88ee2e224131c5cc771070f9d9fdea48eaf9134a5cd5b54";
    const MODELSCOPE_SEARCH: &str = include_str!("../../tests/fixtures/catalog/modelscope_search_1204.json");
    const MODELSCOPE_ENTRY: &str = include_str!("../../tests/fixtures/catalog/modelscope_entry_1204.json");
    const MODELSCOPE_REVISIONS: &str = include_str!("../../tests/fixtures/catalog/modelscope_revisions_1204.json");
    const MODELSCOPE_FILES: &str = include_str!("../../tests/fixtures/catalog/modelscope_files_1204.json");
    const REPOSITORY: &str = "AI-ModelScope/stable-diffusion-v1-5";
    const PINNED: &str = "dc983240dd78d8251f6bbad75fd837e54006b3cc";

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

    fn with_sites(root: &tempfile::TempDir, fake: Arc<Fake>) -> axum::Router {
        let mut state = crate::AppState::new(root.path());
        state.catalog = Arc::new(Catalog::with_transport(fake, None));
        crate::build_router(state)
    }

    fn next_data(html: &str, patch: impl FnOnce(&mut Value)) -> String {
        let (tag, content) = html.split_once('>').unwrap();
        let (body, _) = content.split_once("</script>").unwrap();
        let mut data = serde_json::from_str(body).unwrap();
        patch(&mut data);
        format!("{tag}>{data}</script>")
    }

    #[test]
    fn a_search_reads_every_field_and_refuses_what_it_does_not_know() {
        let pairs = |text: &str| -> Vec<(String, String)> {
            text.split('&').map(|pair| pair.split_once('=').unwrap()).map(|(a, b)| (a.to_string(), b.to_string())).collect()
        };
        let (source, query, sort) = search_query(&pairs("source=hf&kind=lora&family=krea2-raw,krea2-turbo&family=qwen-image-21&sort=newest&adult=1&limit=5&cursor=c1")).unwrap();
        assert_eq!(source, "hf");
        assert_eq!(query.families, vec!["krea2-raw", "krea2-turbo", "qwen-image-21"]);
        assert_eq!((query.kind, sort, query.adult, query.limit, query.cursor.as_deref()), (Some(Kind::Lora), Some(Sort::Newest), true, 5, Some("c1")));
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
        assert_eq!(ids, ["civitai", "hf", "civarchive", "modelscope", "openmodeldb"]);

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

    #[tokio::test]
    async fn openmodeldb_routes_use_resources_mirrors_and_exact_ids() {
        let mut altered: Value = serde_json::from_str(OPENMODELDB).unwrap();
        let record = &mut altered["16x-ESRGAN"];
        record["links"] = json!([{ "type": "document", "url": "https://example.test/notes/16x-release" }]);
        let resource = record["resources"][0].as_object_mut().unwrap();
        resource.remove("size");
        resource.remove("sha256");
        let altered = altered.to_string();
        let fake = Fake::new(vec![("openmodeldb.info/api/v1/models.json", vec![
            Ok(Reply::ok(OPENMODELDB)), Ok(Reply::ok(OPENMODELDB)), Ok(Reply::ok(OPENMODELDB)),
            Ok(Reply::ok(OPENMODELDB)), Ok(Reply::ok(&altered)), Ok(Reply::ok(&altered)),
            Ok(Reply::status(403, "index access denied")), Ok(Reply::ok("{\"models\":[]}")),
        ])]);
        let root = tempfile::tempdir().unwrap();
        let app = with_sites(&root, fake.clone());
        let (status, _, sources) = call(&app, local("GET", "/catalog/sources", None)).await;
        assert_eq!(status, StatusCode::OK, "{sources}");
        let ids: Vec<_> = sources["sources"].as_array().unwrap().iter().map(|source| source["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["civitai", "hf", "civarchive", "modelscope", "openmodeldb"]);
        let source = &sources["sources"][4];
        assert_eq!(source["family_filter"], false);
        assert_eq!(source["kind_filter"], json!(["upscaler"]));
        assert_eq!(source["sorts"], json!(["relevance", "newest"]));
        for (filters, code) in [("sort=downloads", "unsupported_sort"), ("kind=lora", "unsupported_filter"), ("family=krea2-raw", "unsupported_filter")] {
            let (status, _, body) = call(&app, local("GET", &format!("/catalog/search?source=openmodeldb&{filters}"), None)).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(body["error"], code);
        }
        assert!(fake.requests().is_empty());
        for (query, first) in [("", "16x-ESRGAN"), ("&sort=newest", "4x-UltraSharp")] {
            let (status, _, page) = call(&app, local("GET", &format!("/catalog/search?source=openmodeldb&text=esrgan{query}"), None)).await;
            assert_eq!(status, StatusCode::OK, "{page}");
            assert_eq!(page["items"][0]["id"], first);
        }
        let exact = "/catalog/entry?source=openmodeldb&id=16x-ESRGAN";
        let (status, _, entry) = call(&app, local("GET", exact, None)).await;
        assert_eq!(status, StatusCode::OK, "{entry}");
        assert_eq!(entry["url"], "https://openmodeldb.info/models/16x-ESRGAN");
        assert_eq!(entry["sub_kind"], "esrgan");
        let file = &entry["versions"][0]["files"][0];
        assert_eq!(file["name"], "16x-ESRGAN.pth");
        assert_eq!(file["bytes"], 67249159);
        assert_eq!(file["sha256"], "8701acac21c4c412a3e05242b389700c1248ff52314380793c045326f4c61dfb");
        assert_eq!((file["compat"]["state"].as_str(), file["compat"]["reason"].as_str()), (Some("works"), Some("works")));
        let landing = &entry["versions"][0]["files"][1];
        assert!(landing["url"].as_str().unwrap().starts_with("https://mega.nz/"));
        assert_eq!(landing["sha256"], file["sha256"]);

        let (status, _, absent) = call(&app, local("GET", "/catalog/entry?source=openmodeldb&id=16x-ESRG", None)).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{absent}");
        assert_eq!(absent["details"]["source"], "openmodeldb");
        assert_eq!(absent["details"]["id"], "16x-ESRG");
        let (status, _, optional) = call(&app, local("GET", exact, None)).await;
        assert_eq!(status, StatusCode::OK, "{optional}");
        assert_eq!(optional["url"], "https://example.test/notes/16x-release");
        assert_eq!(optional["versions"][0]["files"][0]["bytes"], 0);
        assert!(optional["versions"][0]["files"][0]["sha256"].is_null());
        let (status, _, refuse) = call(&app, local("POST", "/catalog/install", Some(json!({
            "source": "openmodeldb", "entry": "16x-ESRGAN", "version": "16x-ESRGAN",
            "file": "16x-ESRGAN.pth", "accept_unverified": true,
        })))).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{refuse}");
        assert_eq!(refuse["error"], "bad_response");
        let (status, _, refused) = call(&app, local("GET", "/catalog/search?source=openmodeldb", None)).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{refused}");
        assert_eq!(refused["details"]["source"], "openmodeldb");
        assert_eq!(refused["details"]["cause"], "HTTP 403: index access denied");
        let (status, _, malformed) = call(&app, local("GET", exact, None)).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{malformed}");
    }

    #[tokio::test]
    async fn civarchive_routes_use_ssr_search_and_only_exact_sha_mirrors() {
        let mismatch = "aa".repeat(32);
        let absent = "bb".repeat(32);
        let denied = "cc".repeat(32);
        let adult = next_data(ARCHIVE_SEARCH, |data| {
            let props = &mut data["props"]["pageProps"];
            props["filters"]["rating"] = json!("all");
            props["data"]["results"][0]["is_nsfw"] = json!(true);
        });
        let mirror_fixture = next_data(ARCHIVE_HASH, |data| {
            let props = &mut data["props"]["pageProps"];
            props["models"][0]["version"] = Value::Null;
            let files = props["files"].as_array_mut().unwrap();
            let mut second = files[0].clone();
            second["url"] = json!("https://example.test/mirror.safetensors");
            second["source"] = json!("mirror");
            files.push(second);
        });
        let lookalike = next_data(ARCHIVE_HASH, |data| {
            let files = data["props"]["pageProps"]["models"][0]["version"]["files"].as_array_mut().unwrap();
            files.retain(|file| file["sha256"] != ARCHIVE_SHA);
        });
        let fake = Fake::new(vec![
            ("civarchive.com/search?q=UltraSharp&rating=safe", vec![Ok(Reply::ok(ARCHIVE_SEARCH))]),
            ("civarchive.com/search?q=UltraSharp&rating=all", vec![Ok(Reply::ok(&adult))]),
            ("civarchive.com/search?q=Ignored", vec![Ok(Reply::ok(r#"<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"isHomePage":true}}}</script>"#))]),
            (&format!("/sha256/{ARCHIVE_SHA}"), vec![
                Ok(Reply::ok(ARCHIVE_HASH)), Ok(Reply::ok(&mirror_fixture)), Ok(Reply::ok(&lookalike)),
            ]),
            (&format!("/sha256/{mismatch}"), vec![Ok(Reply::ok(ARCHIVE_HASH))]),
            (&format!("/sha256/{absent}"), vec![Ok(Reply::status(404, "unknown digest"))]),
            (&format!("/sha256/{denied}"), vec![Ok(Reply::status(403, "archive access denied"))]),
            ("/models/3068776?modelVersionId=3494800", vec![Ok(Reply::ok(ARCHIVE_ENTRY))]),
        ]);
        let root = tempfile::tempdir().unwrap();
        let app = with_sites(&root, fake.clone());
        for (suffix, level) in [("", 0), ("&adult=1", 3)] {
            let (status, _, page) = call(&app, local("GET", &format!(
                "/catalog/search?source=civarchive&text=UltraSharp&limit=10{suffix}"
            ), None)).await;
            assert_eq!(status, StatusCode::OK, "{page}");
            assert_eq!(page["items"][0]["id"], "a5812231fc936b42af08a5edba784195495d303d5b3248c24489ef0c4021fe01");
            assert_eq!(page["items"][0]["adult_level"], level);
            assert_eq!(page["next"], "10");
            assert!(page["items"].as_array().unwrap().iter().any(|card| card["id"] == "/models/1613840?modelVersionId=1826385"));
        }
        let (status, _, malformed) = call(&app, local("GET", "/catalog/search?source=civarchive&text=Ignored", None)).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{malformed}");
        let (status, _, exact) = call(&app, local("GET", &format!(
            "/catalog/search?source=civarchive&text={}", ARCHIVE_SHA.to_ascii_uppercase()
        ), None)).await;
        assert_eq!(status, StatusCode::OK, "{exact}");
        assert_eq!(exact["items"].as_array().unwrap().len(), 1);
        assert_eq!(exact["items"][0]["id"], ARCHIVE_SHA);
        let (status, _, mirrors) = call(&app, local("GET", &format!("/catalog/entry?source=civarchive&id={ARCHIVE_SHA}"), None)).await;
        assert_eq!(status, StatusCode::OK, "{mirrors}");
        assert_eq!(mirrors["versions"].as_array().unwrap().len(), 2);
        for (version, url) in mirrors["versions"].as_array().unwrap().iter().zip([
            "https://civitai.com/api/download/models/3494800", "https://example.test/mirror.safetensors",
        ]) {
            let file = &version["files"][0];
            assert_eq!(file["url"], url);
            assert_eq!(file["sha256"], ARCHIVE_SHA);
            assert_eq!(file["bytes"], 95443208);
        }
        assert_ne!(mirrors["versions"][0]["id"], mirrors["versions"][1]["id"]);
        let (status, _, unknown_size) = call(&app, local("GET", &format!("/catalog/entry?source=civarchive&id={ARCHIVE_SHA}"), None)).await;
        assert_eq!(status, StatusCode::OK, "{unknown_size}");
        assert_eq!(unknown_size["versions"][0]["files"][0]["bytes"], 0);
        assert_eq!(unknown_size["versions"][0]["files"][0]["sha256"], ARCHIVE_SHA);

        let (status, _, normal) = call(&app, local("GET",
            "/catalog/entry?source=civarchive&id=%2Fmodels%2F3068776%3FmodelVersionId%3D3494800", None,
        )).await;
        assert_eq!(status, StatusCode::OK, "{normal}");
        assert_eq!(normal["versions"][0]["id"], "3494800");
        assert_eq!(normal["versions"][0]["files"].as_array().unwrap().len(), 2);
        for (hash, expected) in [(&mismatch, StatusCode::NOT_FOUND), (&absent, StatusCode::NOT_FOUND), (&denied, StatusCode::BAD_GATEWAY)] {
            let (status, _, error) = call(&app, local("GET", &format!("/catalog/search?source=civarchive&text={hash}"), None)).await;
            assert_eq!(status, expected, "{error}");
            assert_eq!(error["details"]["source"], "civarchive");
            if status == StatusCode::NOT_FOUND {
                assert_eq!(error["details"]["id"].as_str(), Some(hash.as_str()));
            } else {
                assert_eq!(error["details"]["cause"], "HTTP 403: archive access denied");
            }
        }
        assert_eq!(fake.requests().iter().filter(|(url, _)| url.contains("civarchive.com/models/3068776")).count(), 2);
    }

    #[tokio::test]
    async fn modelscope_routes_search_and_install_from_one_pinned_snapshot() {
        let mut optional: Value = serde_json::from_str(MODELSCOPE_FILES).unwrap();
        let files = optional["Data"]["Files"].as_array_mut().unwrap();
        let weight = files.iter_mut().find(|row| row["Path"] == "v1-5-pruned-emaonly.safetensors").unwrap();
        let weight = weight.as_object_mut().unwrap();
        weight.remove("Size");
        weight.remove("Sha256");
        let optional = optional.to_string();
        let mut incomplete: Value = serde_json::from_str(MODELSCOPE_FILES).unwrap();
        let files = incomplete["Data"]["Files"].as_array_mut().unwrap();
        *files = files.iter().cycle().take(100).cloned().collect();
        let incomplete = incomplete.to_string();
        let mut encoded: Value = serde_json::from_str(MODELSCOPE_ENTRY).unwrap();
        encoded["data"]["id"] = json!("Studio #1/Weight+Test");
        let fake = Fake::new(vec![
            ("modelscope.cn/openapi/v1/models?search=stable-diffusion&page_number=1&page_size=2", vec![Ok(Reply::ok(MODELSCOPE_SEARCH))]),
            ("modelscope.cn/openapi/v1/models/AI-ModelScope/stable-diffusion-v1-5", vec![Ok(Reply::ok(MODELSCOPE_ENTRY))]),
            ("modelscope.cn/openapi/v1/models/Studio/missing", vec![Ok(Reply::status(404, "repository absent"))]),
            ("modelscope.cn/openapi/v1/models/Studio/private", vec![Ok(Reply::status(403, "repository denied"))]),
            ("modelscope.cn/openapi/v1/models/Studio/broken", vec![Ok(Reply::ok(r#"{"success":true}"#))]),
            ("modelscope.cn/openapi/v1/models/Studio%20%231/Weight+Test", vec![Ok(Reply::ok(&encoded.to_string()))]),
            ("/revisions", vec![Ok(Reply::ok(MODELSCOPE_REVISIONS))]),
            (&format!("/repo/files?Revision={PINNED}&Recursive=True"), vec![
                Ok(Reply::ok(MODELSCOPE_FILES)), Ok(Reply::ok(&optional)), Ok(Reply::ok(&optional)), Ok(Reply::ok(&incomplete)),
            ]),
        ]);
        let root = tempfile::tempdir().unwrap();
        let app = with_sites(&root, fake.clone());
        for filter in ["kind=lora", "family=krea2-raw", "sort=downloads"] {
            let (status, _, error) = call(&app, local("GET", &format!("/catalog/search?source=modelscope&{filter}"), None)).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
            assert_eq!(error["details"]["source"], "modelscope");
        }
        assert!(fake.requests().is_empty());
        for (query, count) in [("text=stable-diffusion&limit=2", 2), ("text=AI-ModelScope%2Fstable-diffusion-v1-5", 1)] {
            let (status, _, page) = call(&app, local("GET", &format!("/catalog/search?source=modelscope&{query}"), None)).await;
            assert_eq!(status, StatusCode::OK, "{page}");
            assert_eq!(page["items"].as_array().unwrap().len(), count);
            assert_eq!(page["items"][0]["id"], REPOSITORY);
        }
        let exact = "/catalog/entry?source=modelscope&id=AI-ModelScope%2Fstable-diffusion-v1-5";
        let (status, _, entry) = call(&app, local("GET", exact, None)).await;
        assert_eq!(status, StatusCode::OK, "{entry}");
        assert_eq!(entry["id"], REPOSITORY);
        assert_eq!(entry["versions"][0]["id"], PINNED);
        let files = entry["versions"][0]["files"].as_array().unwrap();
        let wanted = "v1-5-pruned-emaonly.safetensors";
        let weight = files.iter().find(|row| row["name"] == wanted).unwrap();
        assert_eq!(weight["bytes"], 4265146304_u64);
        assert_eq!(weight["sha256"], "6ce0161689b3853acaa03779ec93eafe75a02f4ced659bee03f50797806fa2fa");
        for file in files {
            let url = reqwest::Url::parse(file["url"].as_str().unwrap()).unwrap();
            assert_eq!(url.path(), format!("/api/v1/models/{REPOSITORY}/repo"));
            assert_eq!(url.query_pairs().find(|(name, _)| name == "Revision").unwrap().1, PINNED);
            assert_eq!(url.query_pairs().find(|(name, _)| name == "FilePath").unwrap().1.as_ref(), file["name"].as_str().unwrap());
        }
        assert!(files.iter().any(|file| file["url"].as_str().unwrap().contains("FilePath=safety_checker%2Fmodel.safetensors")));
        assert_eq!(fake.requests().iter().filter(|(url, _)| url.ends_with("/revisions")).count(), 1);
        assert_eq!(fake.requests().iter().filter(|(url, _)| url.contains("/repo/files")).count(), 1);

        let (status, _, optional) = call(&app, local("GET", exact, None)).await;
        assert_eq!(status, StatusCode::OK, "{optional}");
        let weight = optional["versions"][0]["files"].as_array().unwrap().iter().find(|row| row["name"] == wanted).unwrap();
        assert_eq!(weight["bytes"], 0);
        assert!(weight["sha256"].is_null());
        let (status, _, refuse) = call(&app, local("POST", "/catalog/install", Some(json!({
            "source": "modelscope", "entry": REPOSITORY, "version": PINNED, "file": wanted, "accept_unverified": true,
        })))).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{refuse}");
        let (status, _, incomplete) = call(&app, local("GET", exact, None)).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{incomplete}");
        assert!(incomplete["details"]["cause"].as_str().unwrap().contains("incomplete ModelScope file listing"));
        for (id, expected) in [("missing", StatusCode::NOT_FOUND), ("private", StatusCode::BAD_GATEWAY), ("broken", StatusCode::BAD_GATEWAY)] {
            let (status, _, error) = call(&app, local("GET", &format!("/catalog/entry?source=modelscope&id=Studio%2F{id}"), None)).await;
            assert_eq!(status, expected, "{error}");
            assert_eq!(error["details"]["source"], "modelscope");
            if id == "private" {
                assert_eq!(error["details"]["cause"], "HTTP 403: repository denied");
            }
        }
        let (status, _, encoded) = call(&app, local("GET",
            "/catalog/search?source=modelscope&text=Studio+%231%2FWeight%2BTest", None,
        )).await;
        assert_eq!(status, StatusCode::OK, "{encoded}");
        assert_eq!(encoded["items"][0]["id"], "Studio #1/Weight+Test");
    }
}
