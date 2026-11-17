//! Which catalogue document is in use: the copy shipped with the build, or a newer one fetched from the network
//! and kept in the data folder. A fetched document replaces the one in use only after `doc::parse` took it and
//! only with a higher revision; a refused one changes nothing.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, RwLock};

use serde::Serialize;

use super::doc::{self, Doc, Earlier, PartRole, Refused};
use crate::setup::{Extract, FileSpec, Marker};

const SHIPPED: &str = include_str!("../../../../catalog/families.json");
/// The document on the repository's main branch.
pub(crate) const DEFAULT_URL: &str = "https://raw.githubusercontent.com/timoncool/art-studio/main/catalog/families.json";
const KEPT: &str = "data/catalog/families.json";
/// No catalogue comes near it; a longer answer is not one.
const MOST_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Origin {
    Shipped,
    Fetched,
}

/// A file of the document as the download manifest lists it.
pub(crate) struct Download {
    pub(crate) id: &'static str,
    pub(crate) name: &'static str,
    pub(crate) role: PartRole,
    pub(crate) files: &'static [FileSpec],
    pub(crate) markers: &'static [Marker],
}

/// A document in use. It lives for the rest of the process: the download manifest borrows its strings.
pub(crate) struct Loaded {
    pub(crate) doc: &'static Doc,
    pub(crate) origin: Origin,
    pub(crate) downloads: Vec<Download>,
}

// A document is leaked once when it comes into use, which happens at start and when a refresh brings a higher
// revision: the manifest's records are `&'static` and are read long after the lock on the store is gone.
fn load(doc: Doc, origin: Origin) -> &'static Loaded {
    let doc: &'static Doc = Box::leak(Box::new(doc));
    let specs: &'static [FileSpec] = Box::leak(
        doc.files.iter().map(|file| FileSpec { url: &file.url, dest_rel: &file.dest, size: file.bytes, sha256: &file.sha256, extract: Extract::None }).collect::<Vec<_>>().into_boxed_slice(),
    );
    let markers: &'static [Marker] = Box::leak(doc.files.iter().map(|file| Marker { rel: &file.dest, expect: file.bytes }).collect::<Vec<_>>().into_boxed_slice());
    let downloads = doc
        .files
        .iter()
        .enumerate()
        .map(|(at, file)| Download { id: &file.id, name: &file.name, role: file.role, files: &specs[at..=at], markers: &markers[at..=at] })
        .collect();
    Box::leak(Box::new(Loaded { doc, origin, downloads }))
}

fn shipped() -> &'static Loaded {
    static SHIPPED_DOC: OnceLock<&'static Loaded> = OnceLock::new();
    SHIPPED_DOC.get_or_init(|| load(doc::parse(SHIPPED).expect("the shipped catalogue passes its own checks"), Origin::Shipped))
}

/// What a refresh did with the document it got.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Taken {
    /// A higher revision: it is in use now.
    Newer,
    /// The revision in use.
    Same,
    /// A lower revision than the one in use: left aside.
    Older,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub(crate) struct Refreshes {
    /// Unix seconds of the last answer that was read, taken or not.
    pub(crate) checked_at: Option<u64>,
    /// Why the last fetched document was not taken; none after one that was.
    pub(crate) refused: Option<Refused>,
}

pub(crate) struct Store {
    /// Where a fetched document is kept; none for a store that keeps nothing.
    kept: Option<PathBuf>,
    current: RwLock<&'static Loaded>,
    refreshes: Mutex<Refreshes>,
}

/// A file whose pin changed keeps the earlier pin, so a copy installed from the earlier document is known as
/// an outdated one and not as a stranger.
fn carry_earlier(next: &mut Doc, current: &Doc) {
    for file in &mut next.files {
        let pin = Earlier { bytes: file.bytes, sha256: file.sha256.clone() };
        let Some(before) = current.file(&file.id) else { continue };
        let earlier = std::iter::once(Earlier { bytes: before.bytes, sha256: before.sha256.clone() }).chain(before.replaces.iter().cloned());
        for one in earlier {
            if one != pin && !file.replaces.contains(&one) {
                file.replaces.push(one);
            }
        }
    }
}

impl Store {
    /// The shipped document and nothing kept.
    pub(crate) fn shipped() -> Store {
        Store { kept: None, current: RwLock::new(shipped()), refreshes: Mutex::default() }
    }

    /// The kept document of the data folder when it is acceptable and newer than the shipped one, else the
    /// shipped one. A kept document that is not acceptable is said in the log and left where it is.
    pub(crate) fn open(root: &Path) -> Store {
        let kept = root.join(KEPT);
        let mut current = shipped();
        match std::fs::read_to_string(&kept) {
            Ok(text) => match doc::parse(&text) {
                Ok(doc) if doc.revision > current.doc.revision => current = load(doc, Origin::Fetched),
                Ok(_) => {}
                Err(refused) => tracing::warn!("[ERROR] the kept catalogue {} is not used: {refused}", kept.display()),
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => tracing::warn!("[ERROR] the kept catalogue {}: {error}", kept.display()),
        }
        Store { kept: Some(kept), current: RwLock::new(current), refreshes: Mutex::default() }
    }

    pub(crate) fn current(&self) -> &'static Loaded {
        *self.current.read().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn refreshes(&self) -> Refreshes {
        self.refreshes.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    fn note(&self, refused: Option<Refused>) {
        let mut refreshes = self.refreshes.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        refreshes.checked_at = Some(crate::platform::time::unix_seconds());
        refreshes.refused = refused;
    }

    /// Puts a document into use when it passes the checks and its revision is higher than the one in use, and
    /// keeps it in the data folder for the next start.
    pub(crate) fn take(&self, text: &str) -> Result<Taken, Refused> {
        let mut next = doc::parse(text)?;
        let mut current = self.current.write().unwrap_or_else(|poisoned| poisoned.into_inner());
        match next.revision.cmp(&current.doc.revision) {
            std::cmp::Ordering::Less => return Ok(Taken::Older),
            std::cmp::Ordering::Equal => return Ok(Taken::Same),
            std::cmp::Ordering::Greater => {}
        }
        carry_earlier(&mut next, current.doc);
        if let Some(kept) = &self.kept {
            let body = serde_json::to_vec_pretty(&next).map_err(|error| Refused { code: "not_kept", detail: error.to_string() })?;
            if let Some(parent) = kept.parent() {
                std::fs::create_dir_all(parent).map_err(|error| Refused { code: "not_kept", detail: format!("{}: {error}", parent.display()) })?;
            }
            crate::platform::fs::write_atomic(kept, &body).map_err(|error| Refused { code: "not_kept", detail: error })?;
        }
        *current = load(next, Origin::Fetched);
        Ok(Taken::Newer)
    }

    /// Asks `url` for the document through `fetch` and takes it. Without the network (`offline`) nothing is
    /// asked. What is refused is written to the log with its code and the document in use stays. The log and
    /// the refusal name the address without its login, query and fragment.
    pub(crate) fn refresh(&self, url: &str, offline: bool, fetch: &dyn Fn(&str) -> Result<String, String>) -> Result<Taken, Refused> {
        let shown = bare_address(url);
        if offline {
            return Err(Refused { code: "offline", detail: shown });
        }
        let outcome = fetch(url).map_err(|error| Refused { code: "unreachable", detail: without_secrets(&error, url) }).and_then(|text| self.take(&text));
        match &outcome {
            Ok(taken) => {
                tracing::info!("[OK] the catalogue of {shown}: {taken:?}, revision {} is in use", self.current().doc.revision);
                self.note(None);
            }
            Err(refused) => {
                tracing::warn!("[ERROR] the catalogue of {shown} is refused ({}): {}; revision {} stays", refused.code, refused.detail, self.current().doc.revision);
                self.note(Some(refused.clone()));
            }
        }
        outcome
    }
}

/// An address as it is shown, logged and answered: without the login, the password, the query and the fragment,
/// the parts of an address that carry a key.
pub(crate) fn bare_address(url: &str) -> String {
    // a text that names no host is not shown at all: what is a key in it cannot be told from the rest
    let Some(mut address) = reqwest::Url::parse(url).ok().filter(reqwest::Url::has_host) else {
        return "(an address that cannot be read)".to_string();
    };
    // an address of a kind that takes no login (file) is not one the catalogue is fetched from
    if address.set_username("").and_then(|()| address.set_password(None)).is_err() {
        return "(an address that cannot be read)".to_string();
    }
    address.set_query(None);
    address.set_fragment(None);
    address.to_string()
}

/// `text` about a request to `url`, with the address bare and its login, password, query and the values of
/// the query gone wherever the text repeats them.
pub(crate) fn without_secrets(text: &str, url: &str) -> String {
    let mut clean = text.replace(url, &bare_address(url));
    if let Ok(address) = reqwest::Url::parse(url) {
        let values: Vec<String> = address.query_pairs().map(|(_, value)| value.into_owned()).collect();
        let parts = [address.password(), address.query(), Some(address.username())].into_iter().flatten().chain(values.iter().map(String::as_str));
        for secret in parts.filter(|secret| !secret.is_empty()) {
            clean = clean.replace(secret, "***");
        }
    }
    clean
}

/// One GET of a text no longer than a catalogue.
pub(crate) fn get(agent: &ureq::Agent, url: &str) -> Result<String, String> {
    let shown = bare_address(url);
    let response = agent.get(url).call().map_err(|error| format!("{shown}: {}", without_secrets(&error.to_string(), url)))?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(format!("{shown}: HTTP {status}"));
    }
    let mut text = String::new();
    let read = response.into_body().into_reader().take(MOST_BYTES + 1).read_to_string(&mut text).map_err(|error| format!("{shown}: {error}"))?;
    if read as u64 > MOST_BYTES {
        return Err(format!("{shown}: the answer is longer than {MOST_BYTES} bytes"));
    }
    Ok(text)
}
