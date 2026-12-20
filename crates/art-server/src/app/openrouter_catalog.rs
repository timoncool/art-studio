//! Read-only discovery. A saved credential is not an authorization to generate.
pub(crate) mod chat;
pub(super) mod rankings;
use crate::{platform::credentials, AppState};
use art_engine_cloud::CloudCatalog;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use futures_util::{stream, StreamExt};
use serde_json::json;
use std::{path::Path, time::Duration};

const LIMIT: usize = 8 * 1024 * 1024;
const USERS: &str = "https://openrouter.ai/api/v1/models/user?output_modalities=image";
const IMAGES: &str = "https://openrouter.ai/api/v1/images/models";
static REFRESH: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
pub(super) static PUBLISH: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug)]
enum Error {
    Unconfigured,
    Unauthorized,
    Network,
    Format,
    Cache,
    Offline,
    Changed,
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let (status, error) = match self {
            Self::Unconfigured => (StatusCode::CONFLICT, "openrouter_key_missing"),
            Self::Unauthorized => (StatusCode::BAD_GATEWAY, "openrouter_key_rejected"),
            Self::Network => (StatusCode::BAD_GATEWAY, "cloud_catalog_unreachable"),
            Self::Format => (StatusCode::BAD_GATEWAY, "cloud_catalog_invalid"),
            Self::Cache => (StatusCode::INTERNAL_SERVER_ERROR, "cloud_catalog_storage"),
            Self::Offline => (StatusCode::CONFLICT, "offline"),
            Self::Changed => (StatusCode::CONFLICT, "cloud_catalog_changed"),
        };
        (status, Json(json!({"error":error, "detail":error}))).into_response()
    }
}

async fn download(client: &reqwest::Client, url: &str, key: &str) -> Result<Vec<u8>, Error> {
    let mut response = client
        .get(url)
        .bearer_auth(key)
        .send()
        .await
        .map_err(|_| Error::Network)?;
    if matches!(response.status().as_u16(), 401 | 403) {
        return Err(Error::Unauthorized);
    }
    if !response.status().is_success() {
        return Err(Error::Network);
    }
    if response.content_length().is_some_and(|n| n > LIMIT as u64) {
        return Err(Error::Format);
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Error::Network)? {
        if data.len() + chunk.len() > LIMIT {
            return Err(Error::Format);
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

fn endpoint(id: &str) -> Option<String> {
    let (author, slug) = id.split_once('/')?;
    if [author, slug].iter().any(|s| {
        s.is_empty()
            || matches!(*s, "." | "..")
            || !s
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
    }) {
        return None;
    }
    Some(format!("{IMAGES}/{id}/endpoints"))
}

async fn discover(key: &str, models_root: &Path) -> Result<CloudCatalog, Error> {
    let client = dub_llm::net::async_builder()
        .user_agent(vs_providers::http::USER_AGENT)
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| Error::Network)?;
    let (account, images) = tokio::try_join!(
        download(&client, USERS, key),
        download(&client, IMAGES, key)
    )?;
    let mut catalog =
        CloudCatalog::from_openrouter_lists(&account, &images).map_err(|_| Error::Format)?;
    let ranks = rankings::load(key, true, models_root).await;
    catalog.set_openrouter_rankings(ranks.as_of.as_deref(), |id, canonical| {
        ranks.rank(id, canonical)
    });
    let ids = catalog.openrouter_price_ids();
    let mut rates = stream::iter(ids)
        .map(|id| {
            let client = client.clone();
            async move {
                if crate::netpolicy::offline(models_root) {
                    return Err(Error::Offline);
                }
                let Some(url) = endpoint(&id) else {
                    return Ok(None);
                };
                match download(&client, &url, key).await {
                    Ok(raw) => Ok(Some((id, raw))),
                    Err(Error::Unauthorized) => Err(Error::Unauthorized),
                    Err(_) => Ok(None),
                }
            }
        })
        .buffer_unordered(6);
    while let Some(row) = rates.next().await {
        if let Some((id, raw)) = row? {
            // A provider without a trustworthy price stays visible but cannot be charged.
            let _ = catalog.set_openrouter_prices(&id, &raw);
        }
    }
    Ok(catalog)
}

fn cache(root: &Path, fresh: CloudCatalog) -> Result<(), Error> {
    let mut all = crate::engines::read_cloud_catalog(root)
        .map_err(|_| Error::Cache)?
        .unwrap_or_default();
    all.replace_openrouter(fresh);
    let bytes = all.to_snapshot().map_err(|_| Error::Format)?;
    if bytes.len() > LIMIT || CloudCatalog::from_snapshot(&bytes).is_err() {
        return Err(Error::Format);
    }
    std::fs::create_dir_all(root.join("data")).map_err(|_| Error::Cache)?;
    crate::platform::fs::write_atomic(&root.join("data/cloud-catalog.json"), &bytes)
        .map_err(|_| Error::Cache)
}

// Called under PUBLISH whenever the identity changes. Never remove unrelated providers.
pub(super) async fn invalidate(st: AppState) -> Result<(), ()> {
    tokio::task::spawn_blocking(move || {
        st.engines.clear_cloud();
        if !st.repo_root.join("data/cloud-catalog.json").is_file() {
            return Ok(());
        }
        cache(&st.repo_root, CloudCatalog::default()).map_err(|_| ())?;
        st.engines.refresh_cloud().map(|_| ()).map_err(|_| ())
    })
    .await
    .map_err(|_| ())?
}

pub(super) async fn list(State(st): State<AppState>) -> Response {
    let configured = credentials::openrouter_source().is_some();
    let offline = crate::netpolicy::offline(&st.models_root);
    match tokio::task::spawn_blocking(move || {
        let age = st
            .repo_root
            .join("data/cloud-catalog.json")
            .metadata()
            .ok()?
            .modified()
            .ok()?
            .elapsed()
            .ok()?
            .as_secs();
        let catalog = crate::engines::read_cloud_catalog(&st.repo_root).ok()??;
        Some((catalog.openrouter_forms(), age))
    })
    .await
    {
        Ok(data) => {
            let (models, age) = data.unwrap_or_default();
            let refresh = configured && !offline && (models.is_empty() || age > 86400);
            Json(json!({"models":if configured { models } else { Vec::new() }, "configured":configured,
                "refresh_needed":refresh, "offline":offline})).into_response()
        }
        Err(_) => Error::Cache.into_response(),
    }
}

pub(super) async fn refresh(State(st): State<AppState>) -> Response {
    match sync(st).await {
        Ok((count, available)) => {
            Json(json!({"count":count, "available":available})).into_response()
        }
        Err(error) => error.into_response(),
    }
}

async fn sync(st: AppState) -> Result<(usize, usize), Error> {
    let _lock = REFRESH.lock().await;
    if crate::netpolicy::offline(&st.models_root) {
        return Err(Error::Offline);
    }
    let (key, _) = credentials::openrouter_api_key().ok_or(Error::Unconfigured)?;
    let fresh = tokio::time::timeout(Duration::from_secs(75), discover(&key, &st.models_root))
        .await
        .map_err(|_| Error::Network)??;
    let models = fresh.openrouter_forms();
    let available = models
        .iter()
        .filter(|row| row.display_only_reason.is_none())
        .count();
    let _publish = PUBLISH.lock().await;
    if credentials::openrouter_api_key().is_none_or(|(current, _)| current != key) {
        return Err(Error::Changed);
    }
    tokio::task::spawn_blocking(move || {
        cache(&st.repo_root, fresh)?;
        st.engines.refresh_cloud().map_err(|_| Error::Cache)?;
        Ok((models.len(), available))
    })
    .await
    .map_err(|_| Error::Cache)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pricing_keeps_the_provider_host_and_path() {
        assert!(endpoint("google/test-image.1").is_some());
        for bad in [
            "../foo",
            "foo//bar",
            "foo/..",
            "https://bad",
            "abc/d?key=oops",
            "abc/%2E",
            "abc/slug#other",
        ] {
            assert!(endpoint(bad).is_none());
        }
    }

    #[tokio::test]
    #[ignore = "explicit read-only live OpenRouter account test"]
    async fn real_openrouter_discovery_no_generation() {
        let key = std::env::var("OPENROUTER_API_KEY").unwrap();
        let root = tempfile::tempdir().unwrap();
        let catalog = discover(&key, root.path()).await.unwrap();
        let forms = catalog.openrouter_forms();
        assert!(!forms.is_empty());
        cache(root.path(), catalog).unwrap();
        let cached = crate::engines::read_cloud_catalog(root.path())
            .unwrap()
            .unwrap();
        let parsed = cached.openrouter_forms();
        assert_eq!(forms.len(), parsed.len());
        for form in &parsed {
            assert!(cached.form(&form.family).is_ok());
        }
        let available = parsed
            .iter()
            .filter(|row| row.display_only_reason.is_none())
            .count();
        println!(
            "Real account: {} image models; {} with verified tariffs",
            parsed.len(),
            available
        );
        if let Some(dir) = std::env::var_os("ART_OR_AUDIT_DIR") {
            let report = serde_json::to_vec_pretty(&parsed).unwrap();
            assert!(!String::from_utf8_lossy(&report).contains(&key));
            std::fs::write(
                std::path::PathBuf::from(dir).join("openrouter-forms.json"),
                report,
            )
            .unwrap();
        }
    }
}
