//! The engine's builds on the disk as the Engines screen manages them: a build held back from updates, the copy of
//! the build an update replaced (to go back to), and a folder of the person's own. The engine's library stays
//! loaded in the process, so a swap of folders is staged and done at the next start, before anything loads it.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use art_engine_api::BackendId;
use serde::{Deserialize, Serialize};

use crate::families::Doc;


pub(crate) const FILE: &str = "engines.json";

/// A build of an engine the program downloads: the manifest component, what it computes on, where it lies and the
/// folders of the runtimes it loads its libraries from. The builds come from the catalogue in use.
#[derive(Debug)]
pub(crate) struct Build {
    pub(crate) engine: &'static str,
    pub(crate) component: &'static str,
    pub(crate) backend: BackendId,
    pub(crate) dir: &'static str,
    pub(crate) beside: &'static [&'static str],
    pub(crate) needs: &'static [&'static str],
    /// The release of the catalogue this build is of.
    pub(crate) version: &'static str,
}

/// The builds of this platform the catalogue in use publishes.
pub(crate) fn builds() -> &'static [Build] {
    &crate::families::current().builds
}

/// The protocols of an engine's library this program's adapter speaks: a release of another protocol is passed over.
pub(crate) fn protocols(engine: &str) -> &'static [&'static str] {
    match engine {
        art_engine_sdcpp::ENGINE_ID => art_engine_sdcpp::PROTOCOLS,
        _ => &[],
    }
}

/// The kind of computing a build's `accelerator` names; none for one this program does not know.
pub(crate) fn backend_of(accelerator: &str) -> Option<BackendId> {
    serde_json::from_value(serde_json::Value::String(accelerator.to_string())).ok().filter(|backend| !matches!(backend, BackendId::Remote | BackendId::Synthetic))
}

#[cfg(test)]
#[derive(Clone, Copy)]
struct BundleSelection<'a> {
    platform: &'a str,
    backend: BackendId,
    protocol: &'a str,
    version: &'a str,
}

#[cfg(test)]
struct BundlePin<'a> {
    engine: &'a str,
    selection: BundleSelection<'a>,
    bytes: u64,
    sha256: &'a str,
    min_memory_bytes: u64,
}

#[cfg(test)]
#[derive(Clone, Copy)]
struct BundleHost {
    cuda: Option<CudaCapability>,
    vulkan_validated: bool,
    budget: art_engine_api::MemoryBudget,
}

#[cfg(test)]
#[derive(Clone, Copy)]
struct CudaCapability {
    compute: (u32, u32),
    driver_api: u32,
}

#[cfg(test)]
#[derive(Debug, PartialEq, Eq)]
enum BundleRefusal {
    Platform,
    Backend,
    Version,
    Protocol,
    UnreadableFile(std::io::ErrorKind),
    Length { expected: u64, actual: u64 },
    Digest,
    UnsupportedDriver,
    UnsupportedCompute,
    MissingCapability(BackendId),
    InsufficientMemory { required: u64, available: u64 },
}

#[cfg(test)]
fn evaluate_local_bundle(
    request: BundleSelection<'_>,
    pin: &BundlePin<'_>,
    file: &Path,
    host: BundleHost,
) -> Result<(), BundleRefusal> {
    use super::hw::{cuda13_verdict, cuda_build, CUDA12_OLDEST, CUDA13_OLDEST};
    use std::io::ErrorKind;

    if request.platform != pin.selection.platform {
        return Err(BundleRefusal::Platform);
    }
    if request.backend != pin.selection.backend {
        return Err(BundleRefusal::Backend);
    }
    if request.version != pin.selection.version {
        return Err(BundleRefusal::Version);
    }
    if request.protocol != pin.selection.protocol || !protocols(pin.engine).contains(&request.protocol) {
        return Err(BundleRefusal::Protocol);
    }

    let metadata = file.metadata().map_err(|e| BundleRefusal::UnreadableFile(e.kind()))?;
    if !metadata.is_file() {
        return Err(BundleRefusal::UnreadableFile(ErrorKind::InvalidInput));
    }
    let actual = metadata.len();
    if actual != pin.bytes {
        return Err(BundleRefusal::Length { expected: pin.bytes, actual });
    }
    let digest = crate::setup::sha256_file(file, &|| false)
        .map_err(|e| BundleRefusal::UnreadableFile(e.kind()))?
        .ok_or(BundleRefusal::UnreadableFile(ErrorKind::Interrupted))?;
    if digest != pin.sha256 {
        return Err(BundleRefusal::Digest);
    }

    let missing = BundleRefusal::MissingCapability(request.backend);
    match request.backend {
        BackendId::Cuda12 | BackendId::Cuda13 => {
            let cuda = host.cuda.ok_or(BundleRefusal::MissingCapability(request.backend))?;
            let (supported, oldest) = if request.backend == BackendId::Cuda13 {
                (cuda13_verdict(cuda.compute, cuda.driver_api).is_ok(), CUDA13_OLDEST)
            } else {
                // The preferred CUDA 13 build also implies CUDA 12 compatibility.
                (cuda_build(cuda.compute, cuda.driver_api).is_some(), CUDA12_OLDEST)
            };
            if !supported {
                return Err(if cuda.compute < oldest {
                    BundleRefusal::UnsupportedCompute
                } else {
                    BundleRefusal::UnsupportedDriver
                });
            }
        }
        BackendId::Vulkan if !host.vulkan_validated => return Err(missing),
        BackendId::Vulkan | BackendId::Cpu => {}
        BackendId::Metal | BackendId::Remote | BackendId::Synthetic => return Err(BundleRefusal::Backend),
    }

    let available = if request.backend == BackendId::Cpu {
        host.budget.ram_bytes
    } else {
        host.budget.vram_bytes.ok_or(missing)?
    };
    if available < pin.min_memory_bytes {
        return Err(BundleRefusal::InsufficientMemory { required: pin.min_memory_bytes, available });
    }
    Ok(())
}

pub(crate) fn build_of(component: &str) -> Option<&'static Build> {
    builds().iter().find(|build| build.component == component)
}

/// The revision of a component's build on the disk: the one a rollback left, else the one its install record names
/// (an older build of an earlier release has its own address there, whatever the manifest lists now).
pub(crate) fn installed_commit(root: &Path, component: &str, settings: &Settings) -> Option<String> {
    settings.active.get(component).cloned().or_else(|| {
        let listed = crate::setup::manifest().into_iter().find(|c| c.id == component)?;
        let file = listed.files.first()?;
        crate::setup::recorded_url(root, file).and_then(|url| commit_of_url(&url))
    })
}

pub(super) fn runtime_installation(
    doc: &Doc,
    platform: &str,
    build: &Build,
    root: &Path,
    settings: &Settings,
) -> Result<(PathBuf, Vec<PathBuf>), String> {
    let context = |reason: &str| format!("{} on {platform}: {reason}", build.component);
    let engine = doc.engines.get(build.engine).ok_or_else(|| context("engine is absent from the catalogue"))?;
    let candidates = engine.releases.iter().flat_map(|release| {
        release.builds.iter().map(move |candidate| (release, candidate))
    }).filter(|(_, candidate)| {
        candidate.platform == platform
            && candidate.program.id == build.component
            && backend_of(&candidate.accelerator) == Some(build.backend)
    });
    let current_dir = Path::new(build.dir);
    let (revision, dir) = if let Some(active) = settings.active.get(build.component) {
        // Legacy overrides store only a revision: they are usable only when both releases agree on placement.
        (active.clone(), current_dir)
    } else {
        let dirs: BTreeSet<_> = candidates.clone()
            .filter_map(|(_, candidate)| Path::new(&candidate.program.dest).parent())
            .chain(std::iter::once(current_dir))
            .collect();
        let Some((dir, url)) = install_record(root, dirs).map_err(|e| context(&e))? else {
            return Ok((root.join(current_dir), build.beside.iter().map(|folder| root.join(folder)).collect()));
        };
        let mut versions = candidates.clone()
            .filter(|(_, candidate)| candidate.program.url == url)
            .map(|(release, _)| release.version.as_str());
        let revision = match versions.next() {
            Some(version) => version,
            None => revision_in_url(&url).ok_or_else(|| context(&format!("unknown install record URL {url:?}")))?,
        };
        if versions.any(|version| version != revision) {
            return Err(context("ambiguous published revision for the install record URL"));
        }
        (revision.to_owned(), dir)
    };

    let revision = revision.as_str();
    let error = |reason: &str| context(&format!("revision {revision:?}: {reason}"));
    if revision.is_empty() || !revision.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(error("invalid installed revision"));
    }
    let exact = candidates.clone().any(|(release, _)| release.version == revision);
    let mut matches = candidates.filter(|(release, _)| {
        let version = release.version.as_str();
        if exact {
            version == revision
        } else {
            version.starts_with(revision) || revision.starts_with(version)
        }
    });
    let (release, matched) = matches.next().ok_or_else(|| error("no compatible published build"))?;
    if matches.next().is_some() {
        return Err(error("ambiguous published build or revision"));
    }
    if release.withdrawn || !protocols(build.engine).contains(&release.protocol.as_str()) {
        return Err(error("no compatible published build: identified release is withdrawn or uses an unsupported protocol"));
    }
    if Path::new(&matched.program.dest).parent() != Some(dir) {
        return Err(error(&format!("installation directory {} does not match catalogue destination {}", dir.display(), matched.program.dest)));
    }
    let beside = matched.needs.iter()
        .map(|need| {
            let runtime = engine.runtimes.iter().find(|runtime| &runtime.id == need)
                .ok_or_else(|| error(&format!("runtime {need} is absent from the catalogue")))?;
            let folder = Path::new(&runtime.dest).parent().filter(|folder| !folder.as_os_str().is_empty())
                .ok_or_else(|| error(&format!("runtime {need} has no destination folder")))?;
            Ok(root.join(folder))
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok((root.join(dir), beside))
}

fn install_record<'a>(root: &Path, dirs: BTreeSet<&'a Path>) -> Result<Option<(&'a Path, String)>, String> {
    #[derive(Deserialize)]
    struct InstallRecord {
        url: String,
    }

    let mut record = None;
    for dir in dirs {
        let folder = root.join(dir);
        let entries = match std::fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format!("{}: {e}", folder.display())),
        };
        for entry in entries {
            let entry = entry.map_err(|e| format!("{}: {e}", folder.display()))?;
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if ![".zip.json", ".whl.json", ".tar.gz.json", ".tar.xz.json"].iter().any(|suffix| name.ends_with(*suffix)) {
                continue;
            }
            let path = entry.path();
            let json = std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            let found: InstallRecord = serde_json::from_str(&json).map_err(|e| format!("{}: {e}", path.display()))?;
            let evidence = (dir, found.url);
            if record.as_ref().is_some_and(|prior| prior != &evidence) {
                return Err(format!("conflicting install records at {}", path.display()));
            }
            record = Some(evidence);
        }
    }
    Ok(record)
}

/// An engine build of this release that replaces an earlier one on the disk.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Pending {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) reason: String,
    /// What is still to be downloaded, in bytes.
    pub(crate) bytes: u64,
}

/// The builds whose earlier version is on the disk and not held: updates of this release the window offers. A build
/// that is not on the disk at all is a download of the Models screen, not an update.
pub(crate) fn pending_updates(root: &Path, settings: &Settings) -> Vec<Pending> {
    crate::setup::manifest()
        .into_iter()
        .filter(|component| build_of(component.id).is_some() && component.delivery == crate::setup::Delivery::Download && !settings.held.contains(component.id))
        .filter_map(|component| {
            let status = crate::setup::component_status(root, &component);
            (!status.installed && crate::setup::has_earlier_version(root, &component)).then(|| Pending {
                id: component.id.to_string(),
                name: component.name.clone(),
                reason: crate::setup::update_reason(component.id),
                bytes: status.size.saturating_sub(status.bytes_on_disk),
            })
        })
        .collect()
}

/// The release the catalogue in use lists for a component.
pub(crate) fn listed_commit(component: &str) -> Option<String> {
    build_of(component).map(|build| build.version.to_string())
}

/// A folder of the person's own that holds an engine's library.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct OwnFolder {
    pub(crate) backend: BackendId,
    pub(crate) dir: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Settings {
    /// Components held where they are: an update of them is not offered.
    #[serde(default)]
    pub(crate) held: BTreeSet<String>,
    /// Component id to the revision of the build on the disk, where it is not the one the manifest lists (after
    /// going back).
    #[serde(default)]
    pub(crate) active: BTreeMap<String, String>,
    /// Engine id to the folder the person pointed it at.
    #[serde(default)]
    pub(crate) folders: BTreeMap<String, OwnFolder>,
    /// Components whose earlier build is swapped in at the next start.
    #[serde(default)]
    pub(crate) rollback: Vec<String>,
}

impl Settings {
    /// The settings on disk; a file that does not parse is an error, not an empty state.
    pub(crate) fn load(root: &Path) -> Result<Settings, String> {
        let path = root.join(FILE);
        match std::fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
            Err(e) => Err(format!("{}: {e}", path.display())),
        }
    }

    pub(crate) fn save(&self, root: &Path) -> Result<(), String> {
        let text = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        crate::platform::fs::write_atomic(&root.join(FILE), &text)
    }
}

/// The release a build's address is of: the catalogue's release that publishes this address, else the revision the
/// address names (`.../engine-b0d4b74/sd-b0d4b74-...`), as builds installed before the catalogue named releases.
pub(crate) fn commit_of_url(url: &str) -> Option<String> {
    let doc = crate::families::doc();
    let listed = doc.engines.values().flat_map(|engine| &engine.releases).find(|release| release.builds.iter().any(|build| build.program.url == url));
    if let Some(release) = listed {
        return Some(release.version.clone());
    }
    revision_in_url(url).map(str::to_owned)
}

fn revision_in_url(url: &str) -> Option<&str> {
    let tag = url.split('/').find_map(|part| part.strip_prefix("engine-"))?;
    (!tag.is_empty() && tag.chars().all(|c| c.is_ascii_hexdigit())).then_some(tag)
}

fn sibling(dir: &Path, suffix: &str) -> PathBuf {
    let mut name = dir.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(suffix);
    dir.with_file_name(name)
}

const KEPT: &str = "kept.json";

#[derive(Serialize, Deserialize)]
struct Kept {
    commit: String,
}

fn write_kept(folder: &Path, commit: &str) -> Result<(), String> {
    let marker = serde_json::to_vec(&Kept { commit: commit.to_string() }).map_err(|e| e.to_string())?;
    crate::platform::fs::write_atomic(&folder.join(KEPT), &marker)
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// Keeps the build in `dir` (of revision `commit`) as its `.previous` before an update replaces it; the copy that
/// was kept before goes to the system trash. `false` when there is no folder to keep.
pub(crate) fn keep_previous(dir: &Path, commit: &str) -> Result<bool, String> {
    if !dir.is_dir() {
        return Ok(false);
    }
    let previous = sibling(dir, ".previous");
    if previous.exists() {
        trash::delete(&previous).map_err(|e| format!("{}: {e}", previous.display()))?;
    }
    copy_dir(dir, &previous).map_err(|e| format!("{}: {e}", previous.display()))?;
    write_kept(&previous, commit)?;
    Ok(true)
}

/// The revision of the kept earlier build, when there is one.
pub(crate) fn previous_commit(dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(sibling(dir, ".previous").join(KEPT)).ok()?;
    serde_json::from_str::<Kept>(&text).ok().map(|kept| kept.commit)
}

/// Swaps the build in `dir` (of revision `current`) with the kept one: the replaced build becomes the new
/// `.previous`, so going back can be undone. Only before anything loads the library.
pub(crate) fn swap_with_previous(dir: &Path, current: &str) -> Result<(), String> {
    let previous = sibling(dir, ".previous");
    if !previous.is_dir() {
        return Err(format!("{}: no earlier build is kept", previous.display()));
    }
    let swapping = sibling(dir, ".swapping");
    let step = |from: &Path, to: &Path| std::fs::rename(from, to).map_err(|e| format!("{} -> {}: {e}", from.display(), to.display()));
    step(dir, &swapping)?;
    step(&previous, dir)?;
    step(&swapping, &previous)?;
    write_kept(&previous, current)
}

/// Does the swaps the settings stage, once. `current` gives the revision of the build in a component's folder.
/// A swap that failed stays staged and its error is returned.
pub(crate) fn apply_pending(root: &Path, current: &dyn Fn(&str, &Settings) -> Option<String>) -> Result<Vec<String>, String> {
    apply_pending_builds(root, builds(), current)
}

fn apply_pending_builds(root: &Path, builds: &[Build], current: &dyn Fn(&str, &Settings) -> Option<String>) -> Result<Vec<String>, String> {
    let mut settings = Settings::load(root)?;
    if settings.rollback.is_empty() {
        return Ok(Vec::new());
    }
    let (mut done, mut failed) = (Vec::new(), Vec::new());
    for component in std::mem::take(&mut settings.rollback) {
        let Some(build) = builds.iter().find(|build| build.component == component) else { continue };
        let dir = root.join(build.dir);
        let now = current(&component, &settings).unwrap_or_default();
        let back_to = previous_commit(&dir);
        match swap_with_previous(&dir, &now) {
            Ok(()) => {
                match back_to {
                    Some(commit) => settings.active.insert(component.clone(), commit),
                    None => settings.active.remove(&component),
                };
                settings.held.insert(component.clone());
                done.push(component);
            }
            Err(e) => failed.push((component, e)),
        }
    }
    settings.rollback = failed.iter().map(|(component, _)| component.clone()).collect();
    settings.save(root)?;
    match failed.first() {
        Some((_, e)) => Err(e.clone()),
        None => Ok(done),
    }
}

#[cfg(test)]
mod tests;
