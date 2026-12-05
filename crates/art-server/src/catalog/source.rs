//! A site of models as the catalogue sees it. A new site is one more implementation and one more entry of
//! `registry`; the routes, the tools and the window do not change.

use std::collections::HashSet;

use futures_util::future::BoxFuture;

use reqwest::Url;
use sha2::{Digest, Sha256};

use super::net::{Auth, Net, Reply};
use super::{Access, CatalogError, Entry, FileRef, Kind, Page, Query, Sort, Version};

/// What a site is and what it can answer.
pub(crate) struct Spec {
    pub(crate) id: &'static str,
    pub(crate) name: &'static str,
    pub(crate) needs_key_for: &'static [&'static str],
    pub(crate) environment_variable: &'static str,
    /// The one host the site's key is sent to.
    pub(crate) key_host: &'static str,
    pub(crate) adult_toggle: bool,
    pub(crate) many_families: bool,
    pub(crate) sorts: &'static [Sort],
    pub(crate) periods: bool,
}

/// One call's client and the site's key, if one is stored.
pub(crate) struct Ctx<'a> {
    pub(crate) net: &'a Net,
    pub(crate) key: Option<String>,
}

pub(crate) trait Source: Send + Sync {
    fn spec(&self) -> &'static Spec;
    fn family_filter(&self) -> bool {
        true
    }
    fn kind_filter(&self) -> Option<&'static [Kind]> {
        None
    }
    fn check_install(&self, _file: &FileRef) -> Result<(), CatalogError> {
        Ok(())
    }
    /// The query is already checked against `spec`.
    fn search<'a>(&'a self, ctx: &'a Ctx<'a>, query: &'a Query) -> BoxFuture<'a, Result<Page, CatalogError>>;
    fn entry<'a>(&'a self, ctx: &'a Ctx<'a>, id: &'a str, adult: bool) -> BoxFuture<'a, Result<Entry, CatalogError>>;
    /// One cheap authorised call: `Ok` when the site accepts `ctx.key`.
    fn check_key<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<(), CatalogError>>;
}

pub(super) fn bad_response(source: &str, detail: impl Into<String>) -> CatalogError {
    CatalogError::BadResponse { source: source.into(), detail: detail.into() }
}

pub(super) async fn get_public(ctx: &Ctx<'_>, source: &str, url: Url, entry: Option<&str>) -> Result<Reply, CatalogError> {
    let reply = ctx.net.get(url, Auth { host: "", key: None }).await?;
    match (reply.status, entry) {
        (200..=299, _) => Ok(reply),
        (404, Some(id)) => Err(CatalogError::NotFound { source: source.into(), id: id.into() }),
        _ => Err(http_error(source, &reply)),
    }
}

pub(super) fn http_error(source: &str, reply: &Reply) -> CatalogError {
    let excerpt = reply.excerpt();
    let status = reply.status;
    let detail = if excerpt.trim_start().starts_with('<') {
        format!("HTTP {status}")
    } else {
        format!("HTTP {status}: {excerpt}")
    };
    bad_response(source, detail)
}

pub(super) fn web_url(source: &str, address: &str) -> Result<Url, CatalogError> {
    let url = Url::parse(address).map_err(|error| bad_response(source, format!("invalid URL: {error}")))?;
    if !matches!(url.scheme(), "https" | "http") || url.host_str().is_none()
        || !url.username().is_empty() || url.password().is_some()
    {
        return Err(bad_response(source, "invalid web URL"));
    }
    Ok(url)
}

pub(super) fn verified_install(source: &str, file: &FileRef) -> Result<(), CatalogError> {
    if file.bytes == 0 || file.normalized_sha256().is_none() {
        return Err(bad_response(source, format!("{} has no verified size or SHA-256", file.name)));
    }
    Ok(())
}

pub(super) fn with_mirrors(mut version: Version, mirrors: Vec<(FileRef, String)>) -> Vec<Version> {
    let template = version.clone();
    let mut alternatives = Vec::new();
    let mut names = HashSet::new();
    let mut endpoints = HashSet::new();
    for (file, mirror) in mirrors {
        if !endpoints.insert((file.url.clone(), file.name.clone(), file.sha256.clone(), file.bytes)) {
            continue;
        }
        if names.insert(file.name.clone()) {
            version.files.push(file);
        } else {
            // A pick is addressed by version and original filename, so same-name mirrors need separate IDs.
            let key = format!("{}\n{}\n{:?}\n{}", file.name, file.url, file.sha256, file.bytes);
            let hash: String = Sha256::digest(key.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect();
            let mut alternative = template.clone();
            alternative.id = format!("{}:{hash}", version.id);
            alternative.name = format!("{} · {mirror}", version.name);
            alternative.access = if file.needs_key == Some(true) { Access::Gated } else { Access::Open };
            alternative.files = vec![file];
            alternatives.push(alternative);
        }
    }
    let mut versions = vec![version];
    versions.extend(alternatives);
    versions
}

/// The sites in the order the window shows them.
pub(crate) fn registry() -> Vec<Box<dyn Source>> {
    vec![
        Box::new(super::civitai::Civitai),
        Box::new(super::hf::HuggingFace),
        Box::new(super::civarchive::CivArchive),
        Box::new(super::modelscope::ModelScope),
        Box::new(super::openmodeldb::OpenModelDb),
    ]
}
