use std::collections::BTreeMap;

use futures_util::future::BoxFuture;
use reqwest::Url;
use serde::Deserialize;

use super::source::{bad_response, get_public, verified_install, web_url, with_mirrors, Ctx, Source, Spec};
use super::{
    normalize_sha256, text, Access, Card, CatalogError, Entry, FileRef, Kind, Licence, Media,
    MediaKind, Page, Query, Sort, Version,
};

const ID: &str = "openmodeldb";
const SITE: &str = "https://openmodeldb.info";
const INDEX: &str = "https://openmodeldb.info/api/v1/models.json";
static SPEC: Spec = Spec {
    id: ID,
    name: "OpenModelDB",
    needs_key_for: &[],
    environment_variable: "",
    key_host: "",
    adult_toggle: false,
    many_families: false,
    sorts: &[Sort::Relevance, Sort::Newest],
    periods: false,
};

pub(crate) struct OpenModelDb;

#[derive(Deserialize)]
#[serde(untagged)]
enum AuthorField {
    One(String),
    Many(Vec<String>),
}

fn deserialize_author<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<AuthorField>::deserialize(deserializer)?;
    Ok(match value {
        None => None,
        Some(AuthorField::One(one)) => {
            let trimmed = one.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Some(AuthorField::Many(many)) => {
            let names: Vec<_> = many.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
            (!names.is_empty()).then(|| names.join(", "))
        }
    })
}

#[derive(Deserialize)]
struct Record {
    name: String,
    #[serde(default, deserialize_with = "deserialize_author")]
    author: Option<String>,
    architecture: String,
    description: Option<String>,
    date: Option<String>,
    license: Option<String>,
    #[serde(alias = "document_url")]
    url: Option<String>,
    links: Option<Vec<DocumentLink>>,
    resources: Vec<Resource>,
    images: Option<Vec<Image>>,
}

#[derive(Deserialize)]
struct DocumentLink {
    #[serde(rename = "type")]
    kind: String,
    url: String,
}

#[derive(Deserialize)]
struct Resource {
    platform: String,
    #[serde(rename = "type")]
    kind: String,
    size: Option<u64>,
    sha256: Option<String>,
    urls: Vec<String>,
}

#[derive(Deserialize)]
struct Image {
    thumbnail: Option<String>,
}

fn is_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..")
        && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
}

async fn index(ctx: &Ctx<'_>) -> Result<BTreeMap<String, Record>, CatalogError> {
    let reply = get_public(ctx, ID, Url::parse(INDEX).expect("a constant URL"), None).await?;
    serde_json::from_slice(&reply.body).map_err(|error| bad_response(ID, error.to_string()))
}

fn card(id: &str, record: &Record) -> Result<Card, CatalogError> {
    if !is_id(id) || record.name.trim().is_empty() || record.architecture.trim().is_empty() {
        return Err(bad_response(ID, format!("{id}: invalid model identity")));
    }
    let document = record.url.as_deref().or_else(|| {
        record.links.iter().flatten().find(|link| link.kind == "document").map(|link| link.url.as_str())
    });
    let site = Url::parse(SITE).expect("a constant URL");
    let url = match document {
        Some(url) if !url.trim().is_empty() => {
            let document = site.join(url).map_err(|error| bad_response(ID, error.to_string()))?;
            web_url(ID, document.as_str())?.into()
        }
        Some(_) => return Err(bad_response(ID, format!("{id}: empty document URL"))),
        None => format!("{SITE}/models/{id}"),
    };
    let cover = record.images.iter().flatten().find_map(|image| image.thumbnail.as_deref())
        .map(|path| {
            let image = site.join(path).map_err(|error| bad_response(ID, error.to_string()))?;
            Ok::<_, CatalogError>(Media {
                url: web_url(ID, image.as_str())?.into(),
                width: None,
                height: None,
                kind: MediaKind::Image,
                preview_url: None,
                adult_level: 0,
            })
        }).transpose()?;
    let hashes = record.resources.iter().filter_map(|resource| resource.sha256.as_deref())
        .map(|hash| normalize_sha256(hash).ok_or_else(|| bad_response(ID, format!("{id}: invalid resource SHA-256"))))
        .collect::<Result<_, _>>()?;
    Ok(Card {
        source: ID,
        id: id.into(),
        name: record.name.clone(),
        author: record.author.clone(),
        kind: Kind::Upscaler,
        sub_kind: Some(record.architecture.clone()),
        base: None,
        family: None,
        adult_level: 0,
        cover,
        downloads: None,
        likes: None,
        updated: record.date.clone(),
        access: Some(Access::Open),
        url,
        installed: None,
        mark: None,
        hashes,
        versions: Vec::new(),
    })
}

fn direct_name(url: &Url, kind: &str) -> Option<String> {
    let path = url.path_segments()?.next_back()?;
    let name = percent_encoding::percent_decode_str(path).decode_utf8().ok()?;
    let (_, extension) = name.rsplit_once('.')?;
    (extension.eq_ignore_ascii_case(kind) && !name.contains(['/', '\\'])).then(|| name.into_owned())
}

fn versions(id: &str, record: &Record) -> Result<Vec<Version>, CatalogError> {
    let mut mirrors = Vec::new();
    for resource in &record.resources {
        let hash = resource.sha256.as_deref().and_then(normalize_sha256);
        for address in &resource.urls {
            let url = web_url(ID, address)?;
            let host = url.host_str().expect("a checked web URL");
            let direct = direct_name(&url, &resource.kind);
            let mirror = format!("{} · {host}", resource.platform);
            mirrors.push((FileRef {
                name: direct.clone().unwrap_or_else(|| host.to_string()),
                bytes: resource.size.unwrap_or(0),
                sha256: hash.clone(),
                format: direct.as_deref().map_or(super::FileFormat::Other, |name| text::format(name, None)),
                quant: direct.as_deref().and_then(text::quant),
                primary: direct.is_some(),
                url: url.to_string(),
                needs_key: None,
                safetensors_header: None,
                installed: None,
            }, mirror));
        }
    }
    // Selectable direct downloads precede landing pages, which are kept as source links only.
    mirrors.sort_by_key(|(file, _)| !file.primary);
    if mirrors.is_empty() {
        return Ok(Vec::new());
    }
    Ok(with_mirrors(Version {
        id: id.into(),
        name: record.name.clone(),
        base: None,
        family: None,
        published: record.date.clone(),
        access: Access::Open,
        triggers: Vec::new(),
        files: Vec::new(),
        examples: Vec::new(),
        installed: None,
    }, mirrors))
}

async fn search(ctx: &Ctx<'_>, query: &Query) -> Result<Page, CatalogError> {
    if query.adult {
        return Err(CatalogError::UnsupportedFilter { source: ID.into(), filter: "adult".into() });
    }
    let offset = query.cursor.as_deref().map(str::parse::<usize>).transpose()
        .map_err(|error| CatalogError::BadQuery { field: "cursor".into(), detail: error.to_string() })?
        .unwrap_or(0);
    let needle = query.text.as_deref().map(|text| text.trim().to_lowercase());
    let mut matching: Vec<_> = index(ctx).await?.into_iter()
        .filter(|(id, record)| {
            needle.as_ref().is_none_or(|needle| {
                [Some(id.as_str()), Some(record.name.as_str()), record.author.as_deref(), Some(record.architecture.as_str())]
                    .into_iter().flatten().any(|word| word.to_lowercase().contains(needle))
            })
        }).collect();
    match query.sort {
        Sort::Newest => matching.sort_by(|(_, left), (_, right)| right.date.cmp(&left.date)),
        Sort::Relevance => {
            if let Some(needle) = needle {
                matching.sort_by_key(|(id, record)| {
                    !id.eq_ignore_ascii_case(&needle) && !record.name.eq_ignore_ascii_case(&needle)
                });
            }
        }
        _ => unreachable!("sort checked against the source spec"),
    }
    let limit = query.limit as usize;
    let next = offset.checked_add(limit).filter(|end| *end < matching.len()).map(|end| end.to_string());
    let items = matching.into_iter().skip(offset).take(limit).map(|(id, record)| card(&id, &record))
        .collect::<Result<_, _>>()?;
    Ok(Page { items, next })
}

async fn entry(ctx: &Ctx<'_>, id: &str) -> Result<Entry, CatalogError> {
    if !is_id(id) {
        return Err(CatalogError::BadQuery { field: "id".into(), detail: "an OpenModelDB model ID is a slug".into() });
    }
    let record = index(ctx).await?.remove(id)
        .ok_or_else(|| CatalogError::NotFound { source: ID.into(), id: id.into() })?;
    Ok(Entry {
        card: card(id, &record)?,
        versions: versions(id, &record)?,
        description: record.description.as_deref().and_then(text::markdown_to_text),
        licence: Licence {
            name: record.license,
            url: None,
            commercial: None,
            derivatives: None,
            credit_required: None,
        },
    })
}

impl Source for OpenModelDb {
    fn spec(&self) -> &'static Spec { &SPEC }

    fn family_filter(&self) -> bool { false }

    fn kind_filter(&self) -> Option<&'static [Kind]> { Some(&[Kind::Upscaler]) }

    fn check_install(&self, file: &FileRef) -> Result<(), CatalogError> {
        let url = web_url(ID, &file.url)?;
        let kind = file.name.rsplit_once('.').map(|(_, extension)| extension.to_ascii_lowercase());
        let direct = kind.as_deref().filter(|kind| matches!(*kind, "pth" | "pt" | "safetensors" | "onnx"))
            .and_then(|kind| direct_name(&url, kind));
        if direct.as_deref() != Some(file.name.as_str()) {
            return Err(bad_response(ID, "the mirror is a landing page, not a direct model file"));
        }
        verified_install(ID, file)
    }

    fn search<'a>(&'a self, ctx: &'a Ctx<'a>, query: &'a Query) -> BoxFuture<'a, Result<Page, CatalogError>> {
        Box::pin(search(ctx, query))
    }

    fn entry<'a>(&'a self, ctx: &'a Ctx<'a>, id: &'a str, _adult: bool) -> BoxFuture<'a, Result<Entry, CatalogError>> {
        Box::pin(entry(ctx, id))
    }

    fn check_key<'a>(&'a self, _ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<(), CatalogError>> {
        Box::pin(async { Err(CatalogError::KeyRefused { source: ID.into() }) })
    }
}
