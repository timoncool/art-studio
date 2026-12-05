use std::collections::HashSet;

use futures_util::future::BoxFuture;
use reqwest::Url;
use serde::{de::DeserializeOwned, Deserialize};

use super::source::{bad_response, get_public, verified_install, Ctx, Source, Spec};
use super::{normalize_sha256, text, Access, Card, CatalogError, Entry, FileRef, Kind, Licence, Page, Query, Sort, Version};

const ID: &str = "modelscope";
const SITE: &str = "https://modelscope.cn";
const SEARCH_WINDOW: u32 = 3000;
const MAX_LISTED_FILES: usize = 100;
static SPEC: Spec = Spec {
    id: ID,
    name: "ModelScope",
    needs_key_for: &[],
    environment_variable: "",
    key_host: "",
    adult_toggle: false,
    many_families: false,
    sorts: &[Sort::Relevance],
    periods: false,
};

pub(crate) struct ModelScope;

#[derive(Deserialize)]
struct OpenApi<T> {
    success: bool,
    data: Option<T>,
    message: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Legacy<T> {
    code: u16,
    success: bool,
    data: Option<T>,
    message: Option<String>,
}

#[derive(Deserialize)]
struct Models {
    models: Vec<Model>,
    total_count: u64,
    page_number: u32,
    page_size: u32,
}

#[derive(Deserialize)]
struct Model {
    id: String,
    display_name: Option<String>,
    description: Option<String>,
    license: Option<String>,
    downloads: Option<u64>,
    likes: Option<u64>,
    last_modified: Option<String>,
    gated: bool,
    tags: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Revisions {
    revision_map: RevisionMap,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RevisionMap {
    branches: Vec<Revision>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Revision {
    revision: String,
    sha: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct FileList {
    files: Vec<RepositoryFile>,
    truncated: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RepositoryFile {
    #[serde(rename = "Type")]
    kind: String,
    path: String,
    size: Option<u64>,
    sha256: Option<String>,
}

fn valid_part(part: &str) -> bool {
    !matches!(part, "" | "." | "..") && !part.contains(['/', '\\']) && !part.chars().any(char::is_control)
}

fn is_model_file(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, extension)| {
        matches!(extension.to_ascii_lowercase().as_str(), "safetensors" | "sft" | "gguf" | "ckpt" | "pth" | "pt" | "bin" | "onnx")
    })
}

fn repository(id: &str) -> Option<[&str; 2]> {
    let (owner, name) = id.split_once('/')?;
    (valid_part(owner) && valid_part(name)).then_some([owner, name])
}

fn url<'a>(segments: impl IntoIterator<Item = &'a str>) -> Url {
    let mut url = Url::parse(SITE).expect("a constant URL");
    url.path_segments_mut().expect("an https URL").pop_if_empty().extend(segments);
    url
}

async fn open<T: DeserializeOwned>(ctx: &Ctx<'_>, url: Url, id: Option<&str>) -> Result<T, CatalogError> {
    let reply = get_public(ctx, ID, url, id).await?;
    let envelope: OpenApi<T> = serde_json::from_slice(&reply.body).map_err(|error| bad_response(ID, error.to_string()))?;
    if !envelope.success {
        return Err(bad_response(ID, envelope.message.unwrap_or_else(|| "OpenAPI request failed".into())));
    }
    envelope.data.ok_or_else(|| bad_response(ID, "missing OpenAPI data"))
}

async fn legacy<T: DeserializeOwned>(ctx: &Ctx<'_>, url: Url, id: &str) -> Result<T, CatalogError> {
    let reply = get_public(ctx, ID, url, Some(id)).await?;
    let envelope: Legacy<T> = serde_json::from_slice(&reply.body).map_err(|error| bad_response(ID, error.to_string()))?;
    if !envelope.success || envelope.code != 200 {
        if envelope.code == 404 {
            return Err(CatalogError::NotFound { source: ID.into(), id: id.into() });
        }
        let message = envelope.message.as_deref().unwrap_or("request failed");
        return Err(bad_response(ID, format!("API {}: {message}", envelope.code)));
    }
    envelope.data.ok_or_else(|| bad_response(ID, "missing legacy API Data"))
}

fn card(model: &Model) -> Result<Card, CatalogError> {
    let [owner, name] = repository(&model.id).ok_or_else(|| bad_response(ID, "invalid repository ID"))?;
    let model_type = model.tags.iter().flatten().find_map(|tag| tag.strip_prefix("model_type:"));
    let kind = match model_type {
        Some("stable_diffusion") => Kind::Checkpoint,
        Some("lora") => Kind::Lora,
        Some("vae") => Kind::Vae,
        _ => Kind::Other,
    };
    Ok(Card {
        source: ID,
        id: model.id.clone(),
        name: model.display_name.clone().filter(|name| !name.trim().is_empty()).unwrap_or_else(|| name.into()),
        author: Some(owner.into()),
        kind,
        sub_kind: model_type.map(str::to_string),
        base: None,
        family: None,
        adult_level: 0,
        cover: None,
        downloads: model.downloads,
        likes: model.likes,
        updated: model.last_modified.clone(),
        access: Some(if model.gated { Access::Gated } else { Access::Open }),
        url: url(["models", owner, name]).into(),
        installed: None,
        mark: None,
        hashes: Vec::new(),
        versions: Vec::new(),
    })
}

async fn model(ctx: &Ctx<'_>, id: &str, [owner, name]: [&str; 2]) -> Result<Model, CatalogError> {
    let model: Model = open(ctx, url(["openapi", "v1", "models", owner, name]), Some(id)).await?;
    if model.id != id {
        return Err(bad_response(ID, format!("repository ID does not match {id}")));
    }
    Ok(model)
}

async fn search(ctx: &Ctx<'_>, query: &Query) -> Result<Page, CatalogError> {
    if query.adult {
        return Err(CatalogError::UnsupportedFilter { source: ID.into(), filter: "adult".into() });
    }
    let text = query.text.as_deref().map(str::trim).filter(|text| !text.is_empty());
    if let Some((id, repo)) = text.and_then(|id| repository(id).map(|repo| (id, repo))) {
        if query.cursor.is_some() {
            return Err(CatalogError::BadQuery { field: "cursor".into(), detail: "an exact repository lookup is not paginated".into() });
        }
        return Ok(Page { items: vec![card(&model(ctx, id, repo).await?)?], next: None });
    }

    let page = query.cursor.as_deref().map(str::parse::<u32>).transpose()
        .map_err(|error| CatalogError::BadQuery { field: "cursor".into(), detail: error.to_string() })?
        .unwrap_or(1);
    let limit = query.limit.min(50);
    if page == 0 || page.checked_mul(limit).is_none_or(|end| end > SEARCH_WINDOW) {
        return Err(CatalogError::BadQuery {
            field: "cursor".into(), detail: "ModelScope limits page_number × page_size to 3000".into(),
        });
    }
    let mut endpoint = url(["openapi", "v1", "models"]);
    {
        let mut params = endpoint.query_pairs_mut();
        if let Some(text) = text {
            params.append_pair("search", text);
        }
        params.append_pair("page_number", &page.to_string());
        params.append_pair("page_size", &limit.to_string());
    }
    let data: Models = open(ctx, endpoint, None).await?;
    if data.page_number != page || data.page_size != limit || data.models.len() > limit as usize {
        return Err(bad_response(ID, "ModelScope returned a different page"));
    }
    let end = u64::from((page - 1) * limit) + data.models.len() as u64;
    if end < data.total_count && data.models.len() != limit as usize {
        return Err(bad_response(ID, "incomplete ModelScope search page"));
    }
    let items = data.models.iter().map(card).collect::<Result<_, _>>()?;
    Ok(Page { items, next: (end < data.total_count).then(|| (page + 1).to_string()) })
}

async fn snapshot(ctx: &Ctx<'_>, id: &str, [owner, name]: [&str; 2]) -> Result<Version, CatalogError> {
    let revisions: Revisions = legacy(ctx, url(["api", "v1", "models", owner, name, "revisions"]), id).await?;
    let branches = &revisions.revision_map.branches;
    let mut defaults = branches.iter().filter(|branch| branch.revision == "master");
    let sha = match (defaults.next(), defaults.next(), branches.as_slice()) {
        (Some(branch), None, _) | (None, None, [branch]) => &branch.sha,
        _ => return Err(bad_response(ID, "cannot identify a unique default branch")),
    };
    if sha.len() != 40 || !sha.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(bad_response(ID, "default branch has no immutable commit SHA"));
    }
    let revision = sha.to_ascii_lowercase();
    let mut endpoint = url(["api", "v1", "models", owner, name, "repo", "files"]);
    endpoint.query_pairs_mut().append_pair("Revision", &revision).append_pair("Recursive", "True");
    let listing: FileList = legacy(ctx, endpoint, id).await?;
    // The SDK's unpaginated recursive endpoint can truncate silently. Refuse before the upstream cap.
    if listing.truncated == Some(true) || listing.files.len() >= MAX_LISTED_FILES {
        return Err(bad_response(ID, "incomplete ModelScope file listing (recursive listing limit)"));
    }
    let mut files = Vec::new();
    let mut paths = HashSet::new();
    for file in listing.files {
        if !file.path.split('/').all(valid_part) || !paths.insert(file.path.clone()) {
            return Err(bad_response(ID, "invalid or duplicate repository file path"));
        }
        match file.kind.as_str() {
            "tree" => continue,
            "blob" => {}
            _ => return Err(bad_response(ID, "unknown repository file type")),
        }
        if !is_model_file(&file.path) {
            continue;
        }
        let sha256 = file.sha256.as_deref().filter(|hash| !hash.is_empty())
            .map(|hash| normalize_sha256(hash).ok_or_else(|| bad_response(ID, format!("{}: invalid SHA-256", file.path))))
            .transpose()?;
        let mut address = url(["api", "v1", "models", owner, name, "repo"]);
        address.query_pairs_mut().append_pair("Revision", &revision).append_pair("FilePath", &file.path);
        files.push(FileRef {
            format: text::format(&file.path, None),
            quant: text::quant(&file.path),
            name: file.path,
            bytes: file.size.unwrap_or(0),
            sha256,
            primary: false,
            url: address.into(),
            needs_key: None,
            safetensors_header: None,
            installed: None,
        });
    }
    if let [file] = files.as_mut_slice() {
        file.primary = true;
    }
    Ok(Version {
        name: revision.clone(),
        id: revision,
        base: None,
        family: None,
        published: None,
        access: Access::Open,
        triggers: Vec::new(),
        files,
        examples: Vec::new(),
        installed: None,
    })
}

async fn entry(ctx: &Ctx<'_>, id: &str) -> Result<Entry, CatalogError> {
    let repo = repository(id).ok_or_else(|| CatalogError::BadQuery {
        field: "id".into(), detail: "a ModelScope repository ID is owner/name".into(),
    })?;
    let model = model(ctx, id, repo).await?;
    let mut card = card(&model)?;
    let mut versions = Vec::new();
    if !model.gated {
        let repo = repository(&model.id).expect("card validated the repository ID");
        let version = snapshot(ctx, &model.id, repo).await?;
        card.hashes = version.files.iter().filter_map(|file| file.sha256.clone()).collect();
        versions.push(version);
    }
    Ok(Entry {
        card,
        description: model.description.as_deref().and_then(text::markdown_to_text),
        licence: Licence {
            name: model.license,
            url: None,
            commercial: None,
            derivatives: None,
            credit_required: None,
        },
        versions,
    })
}

impl Source for ModelScope {
    fn spec(&self) -> &'static Spec { &SPEC }

    fn family_filter(&self) -> bool { false }

    fn kind_filter(&self) -> Option<&'static [Kind]> { Some(&[]) }

    fn check_install(&self, file: &FileRef) -> Result<(), CatalogError> {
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
