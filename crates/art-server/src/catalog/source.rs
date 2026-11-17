//! A site of models as the catalogue sees it. A new site is one more implementation and one more entry of
//! `registry`; the routes, the tools and the window do not change.

use futures_util::future::BoxFuture;

use super::net::Net;
use super::{CatalogError, Entry, Page, Query, Sort};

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
    /// The query is already checked against `spec`.
    fn search<'a>(&'a self, ctx: &'a Ctx<'a>, query: &'a Query) -> BoxFuture<'a, Result<Page, CatalogError>>;
    fn entry<'a>(&'a self, ctx: &'a Ctx<'a>, id: &'a str, adult: bool) -> BoxFuture<'a, Result<Entry, CatalogError>>;
    /// One cheap authorised call: `Ok` when the site accepts `ctx.key`.
    fn check_key<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<(), CatalogError>>;
}

/// The sites in the order the window shows them.
pub(crate) fn registry() -> Vec<Box<dyn Source>> {
    vec![Box::new(super::civitai::Civitai), Box::new(super::hf::HuggingFace)]
}
