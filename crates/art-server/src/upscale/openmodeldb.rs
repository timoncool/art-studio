use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::UpscaleError;
use crate::app::Localize;

const FIXTURE: &str = r#"{
    "4x-UltraSharp": {
        "name": "4x UltraSharp", "author": "Kim2091", "scale": 4,
        "architecture": {"name": "ESRGAN"}, "format": "pytorch",
        "links": [{"type":"document", "url":"https://openmodeldb.info/models/4x-UltraSharp"}]
    },
    "2x-AnimeJaNai": {
        "name": "2x AnimeJaNai", "scale": 2, "architecture": {"name": "Compact"},
        "links": [{"type":"document", "url":"https://openmodeldb.info/models/2x-AnimeJaNai"}]
    }
}"#;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CatalogueQuery {
    q: Option<String>,
    compatible_only: Option<bool>,
    limit: Option<usize>,
}

#[derive(Deserialize)]
struct Record {
    name: String,
    author: Option<String>,
    scale: f64,
    architecture: Architecture,
    format: Option<String>,
    #[serde(alias = "license")]
    licence: Option<Licence>,
    links: Vec<Link>,
}

#[derive(Deserialize)]
struct Architecture {
    name: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Licence {
    Text(String),
    Named { name: String },
}

#[derive(Deserialize)]
struct Link {
    #[serde(rename = "type")]
    kind: String,
    url: String,
}

#[derive(Debug, Serialize)]
struct Reason {
    code: &'static str,
    detail: String,
}

#[derive(Debug, Serialize)]
struct Item {
    id: String,
    name: String,
    author: Option<String>,
    scale: f64,
    architecture: String,
    licence: Option<String>,
    url: Option<String>,
    compatible: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<Reason>,
}

#[derive(Debug, Serialize)]
pub(crate) struct Catalogue {
    source: &'static str,
    mode: &'static str,
    items: Vec<Item>,
}

fn invalid(detail: impl Into<String>) -> UpscaleError {
    UpscaleError::new("upscale_catalogue_invalid", detail)
}

fn parse(document: &str, supported: &[(&str, &str)], query: CatalogueQuery) -> Result<Catalogue, UpscaleError> {
    let limit = query.limit.unwrap_or(30);
    if !(1..=100).contains(&limit) {
        return Err(UpscaleError::new("upscale_request_invalid", "limit: 1..=100"));
    }
    let needle = query.q.as_deref().map(|q| q.trim().to_lowercase());
    let records: BTreeMap<String, Record> = serde_json::from_str(document)
        .map_err(|error| invalid(format!("JSON: {}:{}", error.line(), error.column())))?;
    let mut items = Vec::new();
    for (id, record) in records {
        let architecture = record.architecture.name;
        if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
            || matches!(id.as_str(), "." | "..") || record.name.trim().is_empty() || architecture.trim().is_empty()
            || !record.scale.is_finite() || record.scale <= 0.0
        {
            return Err(invalid(format!("{id}: id / name / architecture.name / scale")));
        }
        let mut document_link = None;
        for link in record.links {
            let parsed = reqwest::Url::parse(&link.url).map_err(|_| invalid(format!("{id}: links.url")))?;
            if link.kind.trim().is_empty() || !matches!(parsed.scheme(), "https" | "http") || parsed.host_str().is_none() {
                return Err(invalid(format!("{id}: links.type / links.url")));
            }
            if link.kind == "document" && document_link.is_none() {
                document_link = Some(link.url);
            }
        }
        let compatible = record.format.as_deref().is_some_and(|format| supported.contains(&(architecture.as_str(), format)));
        if (query.compatible_only == Some(true) && !compatible) || needle.as_ref().is_some_and(|needle| {
            ![Some(id.as_str()), Some(record.name.as_str()), record.author.as_deref(), Some(architecture.as_str())]
                .into_iter().flatten().any(|text| text.to_lowercase().contains(needle))
        }) {
            continue;
        }
        let reason = (!compatible).then(|| {
            let error = UpscaleError::new("upscale_catalogue_unsupported", &architecture);
            Reason { code: error.code, detail: error.localize() }
        });
        let licence = record.licence.map(|licence| match licence {
            Licence::Text(name) | Licence::Named { name } => name,
        });
        let url = document_link;
        items.push(Item { id, name: record.name, author: record.author, scale: record.scale, architecture, licence, url, compatible, reason });
    }
    items.truncate(limit);
    Ok(Catalogue { source: "openmodeldb", mode: "fixture", items })
}

pub(crate) fn catalogue(query: CatalogueQuery) -> Result<Catalogue, UpscaleError> {
    // The engine contract has no verified OpenModelDB import capability, even when an engine can upscale.
    parse(FIXTURE, &[], query)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SUPPORTED_CARD: &str = r#"{
        "4x-UltraSharp": {
            "name":"4x UltraSharp", "author":"Kim2091", "scale":4, "architecture":{"name":"ESRGAN"},
            "format":"pytorch", "licence":{"name":"CC-BY-NC-SA-4.0"},
            "links":[{"type":"download","url":"https://example.org/4x-UltraSharp.pth"},
                     {"type":"document","url":"https://openmodeldb.info/models/4x-UltraSharp"}]
        },
        "4x-ClearReality": {
            "name":"4x ClearReality", "scale":4, "architecture":{"name":"ESRGAN"},
            "links":[{"type":"download","url":"https://example.org/4x-ClearReality.pth"}]
        }
    }"#;
    const UNSUPPORTED_ARCHITECTURE: &str = r#"{
        "2x-AnimeJaNai": {
            "name":"AnimeJaNai", "scale":2, "architecture":{"name":"Compact"}, "format":"pytorch",
            "links":[{"type":"download", "url":"https://example.org/2x-AnimeJaNai.pth"}]
        }
    }"#;
    const MALFORMED_ENVELOPE: &str = r#"{"models":[{"name":"4x UltraSharp","scale":4}]}"#;

    fn query(q: Option<&str>, compatible_only: bool, limit: Option<usize>) -> CatalogueQuery {
        CatalogueQuery { q: q.map(str::to_owned), compatible_only: Some(compatible_only), limit }
    }

    #[test]
    fn only_declared_pairs_match_and_document_links_and_licences_survive() {
        let imports = [("ESRGAN", "pytorch")];
        let listed = parse(SUPPORTED_CARD, &imports, query(None, false, None)).unwrap();
        let [unverified, verified] = listed.items.as_slice() else { panic!("{listed:?}") };
        assert_eq!(unverified.id, "4x-ClearReality");
        assert!(!unverified.compatible);
        assert!(verified.compatible);
        assert!(verified.reason.is_none());
        assert_eq!(verified.author.as_deref(), Some("Kim2091"));
        assert_eq!(verified.licence.as_deref(), Some("CC-BY-NC-SA-4.0"));
        assert_eq!(verified.url.as_deref(), Some("https://openmodeldb.info/models/4x-UltraSharp"));
        assert!(unverified.url.is_none());
        assert_eq!(parse(SUPPORTED_CARD, &imports, query(Some(" KIM "), true, Some(1))).unwrap().items.len(), 1);
        assert!(parse(UNSUPPORTED_ARCHITECTURE, &imports, query(None, true, None)).unwrap().items.is_empty());
        let unsupported = parse(UNSUPPORTED_ARCHITECTURE, &imports, query(None, false, None)).unwrap().items.remove(0);
        assert_eq!(unsupported.reason.unwrap().code, "upscale_catalogue_unsupported");
        assert_eq!(parse(MALFORMED_ENVELOPE, &imports, query(None, false, None)).unwrap_err().code, "upscale_catalogue_invalid");
        assert_eq!(parse(&SUPPORTED_CARD.replace("\"scale\":4", "\"scale\":0"), &imports, query(None, false, Some(1))).unwrap_err().code, "upscale_catalogue_invalid");
        let fixture = catalogue(query(None, false, Some(1))).unwrap();
        assert_eq!((fixture.source, fixture.mode), ("openmodeldb", "fixture"));
        assert_eq!(fixture.items.len(), 1);
        assert!(!fixture.items[0].compatible);
    }
}
