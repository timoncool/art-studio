//! Which catalogue document is in use: the copy shipped with the build, or a newer one fetched from the network
//! and kept in the data folder. A fetched document replaces the one in use only after `doc::parse` took it and
//! only with a higher revision; a refused one changes nothing.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, RwLock};

use serde::Serialize;

use super::doc::{self, Doc, Earlier, PartRole, Program, Refused, Unpack};
use super::signature;
use crate::engines::builds::Build;
use crate::setup::{Extract, FileSpec, Marker};

const SHIPPED: &str = include_str!("../../../../docs/components/1/components.json");
const SHIPPED_SIGNATURE: &str = include_str!("../../../../docs/components/1/components.json.sig");
/// Where the document is published, tried in order. The `1` is the format: a document older programs cannot read
/// is published under `2/`, and `1/` keeps being served for them.
pub(crate) const DEFAULT_URLS: &[&str] = &[
    "https://timoncool.github.io/art-studio/components/1/components.json",
    "https://raw.githubusercontent.com/timoncool/art-studio/main/docs/components/1/components.json",
];
pub(crate) const DEFAULT_URL: &str = DEFAULT_URLS[0];
/// The fetched document as it came, with its signature, so it is checked again at every start.
const KEPT: &str = "data/components/1/components.json";
const KEPT_SIGNATURE: &str = "data/components/1/components.json.sig";
/// The earlier pins of the files of the kept document (`carry_earlier`): not signed, they only tell an outdated
/// copy from a stranger.
const KEPT_EARLIER: &str = "data/components/1/earlier.json";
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
    /// The engine builds of this platform from each engine's newest release this program speaks the protocol of,
    /// and the runtimes they need.
    pub(crate) programs: Vec<ProgramDownload>,
    pub(crate) builds: Vec<Build>,
    /// Every release this program may load, by engine: `(engine, version)`.
    pub(crate) accepted: Vec<(&'static str, &'static str)>,
}

/// An engine build or runtime as the download manifest lists it.
pub(crate) struct ProgramDownload {
    pub(crate) program: &'static Program,
    pub(crate) files: &'static [FileSpec],
    pub(crate) markers: &'static [Marker],
}

/// A built-in optional download, not a change to the signed bytes. Never replace
/// a publisher's entry or claim an existing destination on an updated catalogue.
fn add_krea_style(doc: &mut Doc) {
    let id = super::KREA_STYLE;
    let dest = "models/image/krea2_style_reference.safetensors";
    if doc.files.iter().any(|f| f.id == id || f.dest.eq_ignore_ascii_case(dest)) {
        return;
    }
    let Some(krea) = doc.families.iter_mut().find(|f| f.id == "krea2-turbo" && f.engine == "sdcpp") else { return };
    if !krea.extras.iter().any(|extra| extra.file == super::KREA_PROJECTOR) {
        return;
    }
    doc.files.push(doc::FileEntry {
        id: id.into(),
        name: "Krea 2 Turbo Style Reference (Ostris)".into(),
        role: PartRole::Lora,
        quant: None,
        url: "https://huggingface.co/ostris/krea2_turbo_style_reference/resolve/269e1e4266b89bbabdc64a4f8cebfa0b7254078a/krea2_style_reference.safetensors".into(),
        bytes: 457_111_760,
        sha256: "f50df5a9e62e4be8aa926a63dd5bb1a64770c4004f763c1208007ae13daa82b8".into(),
        dest: dest.into(),
        replaces: Vec::new(),
    });
    krea.extras.push(doc::Extra { file: id.into(), default: false });
}

/// Older signed catalogues opted into standalone LoRAs and assistant/reference projectors.
/// Keep every verified pin selectable, but never add these to a normal generation install.
fn separate_accessories(doc: &mut Doc) {
    for family in &mut doc.families {
        for extra in &mut family.extras {
            if doc.files.iter().any(|file| file.id == extra.file && matches!(file.role, PartRole::Lora | PartRole::Projector)) {
                extra.default = false;
            }
        }
        // Do not change dedicated edit checkpoints (Fibo 2 Edit needs vision), or a mandatory slot.
        if family.engine == "sdcpp" && matches!(family.id.as_str(), "qwen-image-21" | "qwen-image-21-turbo" | "qwen-image-21-uncensored" | "p-h3-image" | "fibo2-dev") {
            for slot in &mut family.slots {
                if slot.role == PartRole::Projector && !slot.required && slot.one_of.is_none() {
                    slot.default = false;
                }
            }
        }
    }
}

fn load(mut doc: Doc, origin: Origin) -> &'static Loaded {
    separate_accessories(&mut doc);
    add_krea_style(&mut doc);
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
    let (programs, builds, accepted) = engines_of(doc);
    Box::leak(Box::new(Loaded { doc, origin, downloads, programs, builds, accepted }))
}

/// The folder an archive is unpacked into.
fn folder_of(dest: &'static str) -> &'static str {
    dest.rsplit_once('/').map_or(dest, |(folder, _)| folder)
}


/// Whether `doc` publishes a build of `engine` for `platform` in a release whose protocol this program speaks.
fn has_build(doc: &Doc, engine: &str, platform: &str) -> bool {
    let speaks = crate::engines::builds::protocols(engine);
    doc.engines.get(engine).is_some_and(|published| {
        published.releases.iter().any(|release| !release.withdrawn && speaks.contains(&release.protocol.as_str()) && release.builds.iter().any(|build| build.platform == platform))
    })
}


/// Whether the shipped catalogue has an engine build for this platform.
#[cfg(test)]
pub(crate) fn shipped_builds_here() -> bool {
    !shipped().builds.is_empty()
}

fn program_download(program: &'static Program) -> ProgramDownload {
    let extract = match program.unpack {
        Unpack::Flat => Extract::Flat,
        Unpack::Libs => Extract::Libs,
    };
    let files: &'static [FileSpec] = Box::leak(Box::new([FileSpec { url: &program.url, dest_rel: &program.dest, size: program.bytes, sha256: &program.sha256, extract }]));
    let markers: &'static [Marker] = Box::leak(Box::new([Marker { rel: &program.marker, expect: program.marker_bytes }]));
    ProgramDownload { program, files, markers }
}

/// What the document's engines give this program on this platform. A build for a kind of computing this program
/// does not know is said in the log and passed over.
fn engines_of(doc: &'static Doc) -> (Vec<ProgramDownload>, Vec<Build>, Vec<(&'static str, &'static str)>) {
    let here = super::platform();
    let (mut programs, mut builds, mut accepted) = (Vec::<ProgramDownload>::new(), Vec::new(), Vec::new());
    for (engine, published) in &doc.engines {
        let speaks = crate::engines::builds::protocols(engine);
        let usable: Vec<_> = published.releases.iter().filter(|release| !release.withdrawn && speaks.contains(&release.protocol.as_str())).collect();
        accepted.extend(usable.iter().map(|release| (engine.as_str(), release.version.as_str())));
        // each kind of computing of this platform from the newest release that has a build of it: a release made for
        // one platform or one card does not take the engine away from the others
        let mut taken: Vec<&str> = Vec::new();
        for (release, build) in usable.iter().flat_map(|release| release.builds.iter().map(move |build| (*release, build))) {
            if build.platform != here || taken.contains(&build.accelerator.as_str()) {
                continue;
            }
            taken.push(build.accelerator.as_str());
            let Some(backend) = crate::engines::builds::backend_of(&build.accelerator) else {
                tracing::warn!("[ERROR] {} of {engine} {} computes on {}, which this program does not know; it is passed over", build.program.id, release.version, build.accelerator);
                continue;
            };
            let needs: Vec<&'static Program> = build.needs.iter().filter_map(|id| published.runtimes.iter().find(|runtime| runtime.id == *id)).collect();
            let mut beside_dirs: Vec<&'static str> = Vec::new();
            for runtime in &needs {
                let dir = folder_of(&runtime.dest);
                if !beside_dirs.contains(&dir) {
                    beside_dirs.push(dir);
                }
            }
            let beside: &'static [&'static str] = Box::leak(beside_dirs.into_boxed_slice());
            let need_ids: &'static [&'static str] = Box::leak(needs.iter().map(|runtime| runtime.id.as_str()).collect::<Vec<_>>().into_boxed_slice());
            builds.push(Build { engine: engine.as_str(), component: build.program.id.as_str(), backend, dir: folder_of(&build.program.dest), beside, needs: need_ids, version: release.version.as_str() });
            for program in std::iter::once(&build.program).chain(needs) {
                if !programs.iter().any(|known| known.program.id == program.id) {
                    programs.push(program_download(program));
                }
            }
        }
    }
    (programs, builds, accepted)
}

fn shipped() -> &'static Loaded {
    static SHIPPED_DOC: OnceLock<&'static Loaded> = OnceLock::new();
    SHIPPED_DOC.get_or_init(|| {
        signature::check(SHIPPED.as_bytes(), SHIPPED_SIGNATURE.as_bytes()).expect("the shipped catalogue is signed with the program's key");
        load(doc::parse(SHIPPED).expect("the shipped catalogue passes its own checks"), Origin::Shipped)
    })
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


/// The earlier pins kept beside the kept document, put back on its files.
fn restore_earlier(doc: &mut Doc, earlier: &std::collections::BTreeMap<String, Vec<Earlier>>) {
    for file in &mut doc.files {
        let pin = Earlier { bytes: file.bytes, sha256: file.sha256.clone() };
        for one in earlier.get(&file.id).into_iter().flatten() {
            if *one != pin && !file.replaces.contains(one) {
                file.replaces.push(one.clone());
            }
        }
    }
}

/// Where the signature of the document at `url` is: the same address with `.sig` added to its path.
pub(crate) fn signature_address(url: &str) -> String {
    match url.find(['?', '#']) {
        Some(at) => format!("{}.sig{}", &url[..at], &url[at..]),
        None => format!("{url}.sig"),
    }
}

impl Store {
    /// The shipped document and nothing kept.
    pub(crate) fn shipped() -> Store {
        Store { kept: None, current: RwLock::new(shipped()), refreshes: Mutex::default() }
    }

    /// The kept document of the data folder when its signature holds, it is acceptable and newer than the shipped
    /// one, else the shipped one. A kept document that is not taken is said in the log and left where it is.
    pub(crate) fn open(root: &Path) -> Store {
        let kept = root.join(KEPT);
        let mut current = shipped();
        let read = || -> Result<Option<Doc>, Refused> {
            let text = match std::fs::read_to_string(&kept) {
                Ok(text) => text,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(error) => return Err(Refused { code: "not_kept", detail: format!("{}: {error}", kept.display()) }),
            };
            let signed = std::fs::read(root.join(KEPT_SIGNATURE)).map_err(|error| Refused { code: "unsigned", detail: format!("{}: {error}", root.join(KEPT_SIGNATURE).display()) })?;
            signature::check(text.as_bytes(), &signed)?;
            let mut doc = doc::parse(&text)?;
            if let Ok(earlier) = std::fs::read(root.join(KEPT_EARLIER)) {
                match serde_json::from_slice::<std::collections::BTreeMap<String, Vec<Earlier>>>(&earlier) {
                    Ok(earlier) => restore_earlier(&mut doc, &earlier),
                    Err(error) => tracing::warn!("[ERROR] the earlier pins {} are not read, outdated copies are taken as strangers: {error}", root.join(KEPT_EARLIER).display()),
                }
            }
            Ok(Some(doc))
        };
        match read() {
            Ok(Some(doc)) if doc.revision > current.doc.revision => current = load(doc, Origin::Fetched),
            Ok(_) => {}
            Err(refused) => tracing::warn!("[ERROR] the kept catalogue {} is not used: {refused}", kept.display()),
        }
        Store { kept: Some(root.to_path_buf()), current: RwLock::new(current), refreshes: Mutex::default() }
    }

    pub(crate) fn current(&self) -> &'static Loaded {
        *self.current.read().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Keeps `take` from accepting a revision until the operation using the current document finishes.
    pub(crate) fn with_current_doc<T>(&self, act: impl FnOnce(&Doc) -> T) -> T {
        let current = self.current.read().unwrap_or_else(|poisoned| poisoned.into_inner());
        act(current.doc)
    }

    #[cfg(test)]
    pub(crate) fn assert_refresh_blocked(&self) {
        assert!(
            matches!(self.current.try_write(), Err(std::sync::TryLockError::WouldBlock)),
            "refresh could take the catalogue write lock before publication"
        );
    }

    pub(crate) fn refreshes(&self) -> Refreshes {
        self.refreshes.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    fn note(&self, refused: Option<Refused>) {
        let mut refreshes = self.refreshes.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        refreshes.checked_at = Some(crate::platform::time::unix_seconds());
        refreshes.refused = refused;
    }

    /// Puts a document into use when its signature holds, it passes the checks and its sequence is higher than
    /// the one in use, and keeps it in the data folder as it came for the next start.
    pub(crate) fn take(&self, text: &str, signed: &[u8]) -> Result<Taken, Refused> {
        signature::check(text.as_bytes(), signed)?;
        let mut next = doc::parse(text)?;
        // an engine this program runs here keeps a build here: a document that drops it would leave nothing to run on
        let here = super::platform();
        if let Some(engine) = shipped().builds.iter().map(|build| build.engine).find(|engine| !has_build(&next, engine, &here)) {
            return Err(Refused { code: "engine_missing", detail: format!("the document has no build of {engine} for {here} this program can load") });
        }
        let mut current = self.current.write().unwrap_or_else(|poisoned| poisoned.into_inner());
        match next.revision.cmp(&current.doc.revision) {
            std::cmp::Ordering::Less => return Ok(Taken::Older),
            std::cmp::Ordering::Equal => return Ok(Taken::Same),
            std::cmp::Ordering::Greater => {}
        }
        carry_earlier(&mut next, current.doc);
        if let Some(root) = &self.kept {
            let earlier: std::collections::BTreeMap<&str, &Vec<Earlier>> = next.files.iter().filter(|file| !file.replaces.is_empty()).map(|file| (file.id.as_str(), &file.replaces)).collect();
            let earlier = serde_json::to_vec_pretty(&earlier).map_err(|error| Refused { code: "not_kept", detail: error.to_string() })?;
            let folder = root.join(KEPT).parent().map(Path::to_path_buf).unwrap_or_else(|| root.clone());
            std::fs::create_dir_all(&folder).map_err(|error| Refused { code: "not_kept", detail: format!("{}: {error}", folder.display()) })?;
            for (name, body) in [(KEPT_EARLIER, earlier.as_slice()), (KEPT_SIGNATURE, signed), (KEPT, text.as_bytes())] {
                crate::platform::fs::write_atomic(&root.join(name), body).map_err(|error| Refused { code: "not_kept", detail: error })?;
            }
        }
        *current = load(next, Origin::Fetched);
        Ok(Taken::Newer)
    }

    /// Asks each of `urls` in turn for the document and its signature (the address with `.sig`) through `fetch`,
    /// and takes the first that is read. Without the network (`offline`) nothing is asked. What is refused is
    /// written to the log with its code and the document in use stays. The log and the refusal name the address
    /// without its login, query and fragment.
    pub(crate) fn refresh(&self, urls: &[String], offline: bool, fetch: &dyn Fn(&str) -> Result<String, String>) -> Result<Taken, Refused> {
        let shown = urls.iter().map(|url| bare_address(url)).collect::<Vec<_>>().join(", ");
        if offline {
            return Err(Refused { code: "offline", detail: shown });
        }
        let mut outcome = Err(Refused { code: "unreachable", detail: shown.clone() });
        let mut missed = Vec::new();
        for url in urls {
            let read = fetch(url).and_then(|text| fetch(&signature_address(url)).map(|signed| (text, signed)));
            match read {
                Ok((text, signed)) => {
                    outcome = self.take(&text, signed.as_bytes());
                    break;
                }
                Err(error) => missed.push(without_secrets(&error, url)),
            }
        }
        if let Err(refused) = &mut outcome {
            if refused.code == "unreachable" {
                // every site answered that it has no such document: nothing is published there, the network is fine
                if !missed.is_empty() && missed.iter().all(|miss| miss.ends_with("HTTP 404")) {
                    refused.code = "not_published";
                }
                refused.detail = missed.join("; ");
            }
        }
        match &outcome {
            Ok(taken) => {
                tracing::info!("[OK] the catalogue of {shown}: {taken:?}, sequence {} is in use", self.current().doc.revision);
                self.note(None);
            }
            Err(refused) => {
                tracing::warn!("[ERROR] the catalogue of {shown} is refused ({}): {}; sequence {} stays", refused.code, refused.detail, self.current().doc.revision);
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
