//! A project with its pictures moved: copied into a new project, or packed into one file and unpacked from one.
//!
//! The file is a zip: `manifest.json` (format, version, the project, and one row per picture with its sidecar and
//! marks) and the pictures as `works/<number>.png`, numbered by their row. Entry names are never read as paths.
//! Every picture comes in under a new id, so a copy or a second import never meets the rows of the first.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::canvas::{canvas_media, canvas_work_ids, check_canvas_index, CANVAS_BYTES_MAX, CANVAS_INDEX_MAX, CANVAS_MEDIA_MAX};
use super::error::ProjectError;
use super::model::{Board, Project, Shown, HISTORY_KEPT, NAME_MAX, VERSION};
use super::store::{clean_name, now, Projects, SETTINGS_MAX_BYTES};
use crate::documents::{self, CanvasHistory, MAX_PNG_BYTES};
use crate::library::{Library, LibraryError, Parent, Query, Work};

const FORMAT: &str = "art-studio-project";
const ARCHIVE_VERSION: u32 = 1;
const CANVAS_ARCHIVE_VERSION: u32 = 2;
const MANIFEST: &str = "manifest.json";
const MANIFEST_MAX_BYTES: u64 = 32 << 20;
const PICTURE_MAX_BYTES: u64 = 256 << 20;
const WORKS_MAX: usize = 100_000;
const CANVAS_VERSION: u32 = 1;
const CANVAS_ARCHIVE_MANIFEST_MAX: u64 = MANIFEST_MAX_BYTES + CANVAS_INDEX_MAX + 4096;
/// What an export into a folder is called: the project's id and this.
const FILE_SUFFIX: &str = ".art-project.zip";

#[derive(Serialize, Deserialize)]
struct Manifest {
    format: String,
    version: u32,
    exported_at: u64,
    project: Project,
    works: Vec<Packed>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    canvas: Option<CanvasManifest>,
    #[serde(default)]
    missing: usize,
}

#[derive(Serialize, Deserialize)]
struct CanvasManifest {
    version: u32,
    documents: BTreeMap<String, CanvasHistory>,
}

/// One picture of the file: its sidecar as the library keeps it, and what the person marked. The picture is the
/// entry `works/<row number>.png`.
#[derive(Serialize, Deserialize)]
struct Packed {
    work: Work,
    #[serde(default)]
    favorite: bool,
    #[serde(default)]
    disliked: bool,
}

fn entry_of(row: usize) -> String {
    format!("works/{row:05}.png")
}

/// A work on its way into a new project; `slot` says where its picture is (the row of a file, or the order it was
/// gathered in).
struct Carried {
    slot: usize,
    work: Work,
    favorite: bool,
    disliked: bool,
}

/// What a copy or an import made.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub(crate) struct Brought {
    pub(crate) project: Shown,
    /// How many pictures the new project holds.
    pub(crate) works: usize,
    /// Pictures the source named (on a board) that the library no longer has: not carried.
    pub(crate) missing: usize,
}

/// Where an export wrote.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub(crate) struct Exported {
    pub(crate) path: String,
    pub(crate) works: usize,
    pub(crate) missing: usize,
}

fn works(error: LibraryError) -> ProjectError {
    ProjectError::Works(error)
}

fn io(path: &Path, error: impl std::fmt::Display) -> ProjectError {
    ProjectError::Io(format!("{}: {error}", path.display()))
}

/// The works of a project: those stamped with it, then those only its boards name, oldest first. The count is of
/// the board entries the library no longer has.
fn gather(library: &Library, pid: &str, source: &Project) -> Result<(Vec<Carried>, usize), ProjectError> {
    let mut ids: Vec<String> = Vec::new();
    let mut before = None;
    loop {
        let page = library.list(&Query { limit: 200, before, project: Some(pid.to_string()), ..Default::default() }).map_err(works)?;
        ids.extend(page.works.into_iter().map(|work| work.id));
        match page.next {
            Some(next) => before = Some(next),
            None => break,
        }
    }
    ids.reverse();
    let stamped: HashSet<String> = ids.iter().cloned().collect();
    for id in source.boards.iter().flat_map(|board| board.works.iter().map(String::as_str)).chain(canvas_work_ids(source)) {
        if !stamped.contains(id) && !ids.iter().any(|candidate| candidate == id) {
            ids.push(id.to_owned());
        }
    }
    let mut missing = 0;
    let mut carried = Vec::new();
    for id in ids {
        match library.get(&id) {
            Ok(shown) => carried.push(Carried { slot: carried.len(), work: shown.work, favorite: shown.favorite, disliked: shown.disliked }),
            Err(LibraryError::NotFound(_) | LibraryError::FileMissing(_)) => missing += 1,
            Err(error) => return Err(works(error)),
        }
    }
    if carried.len() > WORKS_MAX {
        return Err(ProjectError::ArchiveInvalid(format!("{} pictures is more than a project file holds ({WORKS_MAX})", carried.len())));
    }
    Ok((carried, missing))
}

/// Puts the carried works into the library under new ids as works of project `pid`. `picture(slot)` gives the file
/// of a picture. The answer maps each old id to its new one. When one fails, those already made go to the bin.
fn bring_in(
    library: &Library,
    mut carried: Vec<Carried>,
    pid: &str,
    mut picture: impl FnMut(usize) -> Result<Vec<u8>, ProjectError>,
) -> Result<HashMap<String, String>, ProjectError> {
    let map: HashMap<String, String> = carried.iter().map(|item| (item.work.id.clone(), crate::platform::ids::new_id())).collect();
    carried.sort_by_key(|item| item.work.created_at);
    let mut made: Vec<String> = Vec::new();
    for item in carried {
        let step = (|| {
            let png = picture(item.slot)?;
            let mut work = item.work;
            work.id = map[&work.id].clone();
            work.parent = work.parent.map(|parent| Parent { work: map.get(&parent.work).cloned().unwrap_or(parent.work), relation: parent.relation });
            work.project = Some(pid.to_string());
            let placed = library.import(work, &png).map_err(works)?;
            made.push(placed.id.clone());
            if item.favorite || item.disliked {
                library.mark(&placed.id, Some(item.favorite), Some(item.disliked)).map_err(works)?;
            }
            Ok(())
        })();
        if let Err(error) = step {
            retract(library, &made);
            return Err(error);
        }
    }
    Ok(map)
}

fn retract(library: &Library, ids: &[String]) {
    for id in ids {
        if let Err(error) = library.trash(id) {
            tracing::error!("[ERROR] a picture copied for a project that was not made stays in the library: {id}: {error}");
        }
    }
}

fn copy_name(of: &str) -> String {
    let kept: String = of.chars().take(NAME_MAX - 20).collect();
    t!("project-copy-name", name = kept)
}

/// The file an export writes: `target` itself, or, when it is a folder, `<pid>.art-project.zip` in it.
fn export_file(target: &Path, pid: &str) -> Result<PathBuf, ProjectError> {
    let bad = || ProjectError::BadPath(target.display().to_string());
    if !target.is_absolute() {
        return Err(bad());
    }
    let file = if target.is_dir() { target.join(format!("{pid}{FILE_SUFFIX}")) } else { target.to_path_buf() };
    if !file.parent().is_some_and(Path::is_dir) {
        return Err(bad());
    }
    if file.exists() {
        return Err(ProjectError::ExportExists(file.display().to_string()));
    }
    Ok(file)
}

fn canvas_entry(hash: &str) -> String {
    format!("canvas/{hash}.png")
}

#[allow(clippy::type_complexity)]
fn canvas_assets(source: &Project) -> Result<BTreeMap<&str, Option<(u32, u32)>>, ProjectError> {
    check_canvas_index(source).map_err(|_| ProjectError::ArchiveInvalid("canvas index size".into()))?;
    let media = canvas_media(source).map_err(|_| ProjectError::ArchiveInvalid("canvas documents".into()))?;
    if media.len() > CANVAS_MEDIA_MAX {
        return Err(ProjectError::ArchiveInvalid("canvas media count".into()));
    }
    for step in source.canvas.values().flat_map(CanvasHistory::retained) {
        step.document.reject_credentials().map_err(|_| ProjectError::ArchiveInvalid("canvas metadata credentials".into()))?;
    }
    Ok(media)
}

fn check_canvas_asset(hash: &str, png: &[u8], size: Option<(u32, u32)>, budget: &mut u64) -> Result<(), ProjectError> {
    let invalid = || ProjectError::ArchiveInvalid(canvas_entry(hash));
    *budget = budget.checked_sub(png.len() as u64).ok_or_else(invalid)?;
    if documents::digest(png) != hash {
        return Err(invalid());
    }
    let dimensions = documents::png_dimensions(png).map_err(|_| invalid())?;
    if size.is_some_and(|expected| expected != dimensions) {
        return Err(invalid());
    }
    Ok(())
}

fn pack(
    library: &Library,
    manifest: &Manifest,
    carried: &[Carried],
    source: &Project,
    project_dir: &Path,
    file: &mut std::fs::File,
    target: &Path,
) -> Result<(), ProjectError> {
    let mut zip = zip::ZipWriter::new(file);
    let failed = |error: zip::result::ZipError| io(target, error);
    let packed = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    zip.start_file(MANIFEST, packed).map_err(failed)?;
    let manifest_bytes = serde_json::to_vec(manifest).map_err(|error| ProjectError::Io(error.to_string()))?;
    let limit = if manifest.canvas.is_some() { CANVAS_ARCHIVE_MANIFEST_MAX } else { MANIFEST_MAX_BYTES };
    if manifest_bytes.len() as u64 > limit {
        return Err(ProjectError::ArchiveInvalid(MANIFEST.into()));
    }
    zip.write_all(&manifest_bytes).map_err(|error| io(target, error))?;
    for (row, item) in carried.iter().enumerate() {
        let path = library.image(&item.work.id).map_err(works)?;
        let bytes = Library::png_for_archive(&path,&item.work.id).map_err(works)?;
        zip.start_file(entry_of(row), stored).map_err(failed)?;
        zip.write_all(&bytes).map_err(|error| io(target, error))?;
    }
    let mut budget = CANVAS_BYTES_MAX;
    for (hash, dimensions) in canvas_assets(source)? {
        let bytes = documents::read_media(project_dir, hash).map_err(|_| ProjectError::ArchiveInvalid(canvas_entry(hash)))?;
        check_canvas_asset(hash, &bytes, dimensions, &mut budget)?;
        zip.start_file(canvas_entry(hash), stored).map_err(failed)?;
        zip.write_all(&bytes).map_err(|error| io(target, error))?;
    }
    zip.finish().map_err(failed)?;
    Ok(())
}

fn read_entry<R: Read + std::io::Seek>(archive: &mut zip::ZipArchive<R>, name: &str, cap: u64) -> Result<Vec<u8>, ProjectError> {
    let entry = archive.by_name(name).map_err(|_| ProjectError::ArchiveInvalid(format!("{name} is missing")))?;
    let size = entry.size();
    if size > cap || !entry.is_file() {
        return Err(ProjectError::ArchiveInvalid(name.to_owned()));
    }
    let mut bytes = Vec::new();
    entry.take(size + 1).read_to_end(&mut bytes).map_err(|error| ProjectError::ArchiveInvalid(format!("{name}: {error}")))?;
    if bytes.len() as u64 != size {
        return Err(ProjectError::ArchiveInvalid(name.to_owned()));
    }
    Ok(bytes)
}

fn checked(manifest: &Manifest) -> Result<(), ProjectError> {
    let invalid = |detail: &str| Err(ProjectError::ArchiveInvalid(detail.to_string()));
    if manifest.format != FORMAT {
        return invalid("it is not a project file of this program");
    }
    let expected = if manifest.canvas.is_some() { CANVAS_ARCHIVE_VERSION } else { ARCHIVE_VERSION };
    if manifest.version != expected || manifest.project.version != VERSION {
        return invalid(&format!("format version {} / {} is not one this program reads", manifest.version, manifest.project.version));
    }
    if manifest.works.len() > WORKS_MAX {
        return invalid("it holds more pictures than a project does");
    }
    if manifest.project.prompt_history.len() > HISTORY_KEPT {
        return invalid("its prompt history is longer than the history keeps");
    }
    match serde_json::to_vec(&manifest.project.settings) {
        Ok(bytes) if bytes.len() <= SETTINGS_MAX_BYTES => Ok(()),
        _ => invalid("its settings are too large"),
    }
}

impl Projects {
    /// A new project from the files of a source: its own settings, history and boards, and its pictures as new works
    /// of the new project. The caller holds the lock.
    fn settle(
        &self,
        library: &Library,
        name: String,
        source: &Project,
        canvas_source: Option<&Path>,
        carried: Vec<Carried>,
        picture: impl FnMut(usize) -> Result<Vec<u8>, ProjectError>,
    ) -> Result<Brought, ProjectError> {
        let mut made = Vec::new();
        let settled: Result<_, ProjectError> = self.create_locked(Some(&name), |dir, project| {
            let mut budget = CANVAS_BYTES_MAX;
            for (hash, dimensions) in canvas_assets(source)? {
                let canvas_source = canvas_source.ok_or_else(|| ProjectError::ArchiveInvalid(canvas_entry(hash)))?;
                let bytes = documents::read_media(canvas_source, hash).map_err(|_| ProjectError::ArchiveInvalid(canvas_entry(hash)))?;
                check_canvas_asset(hash, &bytes, dimensions, &mut budget)?;
                documents::store_media(dir, hash, &bytes).map_err(|_| ProjectError::Io(canvas_entry(hash)))?;
            }
            let pid = dir.file_name().and_then(|name| name.to_str()).expect("the project id is ASCII");
            let map = bring_in(library, carried, pid, picture)?;
            made.extend(map.values().cloned());
            project.settings = source.settings.clone();
            project.prompt_history = source.prompt_history.clone();
            project.boards = source.boards.iter().map(|board| Board {
                id: crate::platform::ids::new_id(),
                name: board.name.clone(),
                works: board.works.iter().filter_map(|work| map.get(work).cloned()).collect(),
            }).collect();
            project.canvas = source.canvas.clone();
            for history in project.canvas.values_mut() {
                history.head_revision = 0;
                history.source_work = history.source_work.as_ref().and_then(|id| map.get(id).cloned());
                for step in history.retained_mut() {
                    step.document.work_ids = step.document.work_ids.iter().filter_map(|id| map.get(id).cloned()).collect();
                }
            }
            Ok(())
        });
        if settled.is_err() {
            retract(library, &made);
        }
        let (project, ()) = settled?;
        Ok(Brought { project, works: made.len(), missing: 0 })
    }

    /// A copy of a project with its pictures: the settings, history and boards, and every picture as a new work of
    /// the copy. The original and its pictures are not touched. The name is the one given, or "<name> (copy)".
    pub(crate) fn duplicate(&self, library: &Library, pid: &str, name: Option<&str>) -> Result<Brought, ProjectError> {
        let _guard = self.guard();
        let source = self.load(pid)?;
        let name = match name.map(str::trim).filter(|name| !name.is_empty()) {
            Some(name) => clean_name(name)?,
            None => copy_name(&source.name),
        };
        let (carried, missing) = gather(library, pid, &source)?;
        let by_slot: Vec<PathBuf> = carried.iter().map(|item| library.image(&item.work.id).map_err(works)).collect::<Result<_, _>>()?;
        let brought = self.settle(library, name, &source, Some(&self.dir_of(pid)?), carried, |slot| std::fs::read(&by_slot[slot]).map_err(|error| io(&by_slot[slot], error)))?;
        Ok(Brought { missing, ..brought })
    }

    /// Packs a project and its pictures into one file. `target` is a full path of the file to write, or of a folder
    /// to write `<pid>.art-project.zip` into; a file that exists is never overwritten.
    pub(crate) fn export(&self, library: &Library, pid: &str, target: &Path) -> Result<Exported, ProjectError> {
        let _guard = self.guard();
        let source = self.load(pid)?;
        let file = export_file(target, pid)?;
        let (carried, missing) = gather(library, pid, &source)?;
        let mut shown = source.clone();
        shown.version = VERSION;
        shown.revision = 0;
        shown.author = String::new();
        let canvas = (!shown.canvas.is_empty()).then(|| CanvasManifest { version: CANVAS_VERSION, documents: std::mem::take(&mut shown.canvas) });
        let manifest = Manifest {
            format: FORMAT.to_string(),
            version: if canvas.is_some() { CANVAS_ARCHIVE_VERSION } else { ARCHIVE_VERSION },
            exported_at: now(),
            project: shown,
            works: carried.iter().map(|item| Packed { work: item.work.clone(), favorite: item.favorite, disliked: item.disliked }).collect(),
            canvas,
            missing,
        };
        let mut part = tempfile::NamedTempFile::new_in(file.parent().expect("export requires a parent")).map_err(|error| io(&file, error))?;
        pack(library, &manifest, &carried, &source, &self.dir_of(pid)?, part.as_file_mut(), &file)?;
        part.as_file().sync_all().map_err(|error| io(&file, error))?;
        part.into_temp_path().persist_noclobber(&file).map_err(|error| {
            if error.error.kind() == std::io::ErrorKind::AlreadyExists {
                ProjectError::ExportExists(file.display().to_string())
            } else {
                io(&file, error.error)
            }
        })?;
        Ok(Exported { path: file.display().to_string(), works: carried.len(), missing })
    }

    /// Makes a new project from a file written by `export`. A file that is not one, is damaged or is of a format
    /// this program does not read is refused before anything is made. Importing a file twice makes two projects.
    pub(crate) fn import(&self, library: &Library, source: &Path) -> Result<Brought, ProjectError> {
        if !source.is_absolute() || !source.is_file() {
            return Err(ProjectError::BadPath(source.display().to_string()));
        }
        let unreadable = |error: String| ProjectError::ArchiveUnreadable { path: source.display().to_string(), error };
        let file = std::fs::File::open(source).map_err(|error| unreadable(error.to_string()))?;
        let mut archive = zip::ZipArchive::new(file).map_err(|error| unreadable(error.to_string()))?;
        let manifest_bytes = read_entry(&mut archive, MANIFEST, CANVAS_ARCHIVE_MANIFEST_MAX)?;
        let mut manifest: Manifest = serde_json::from_slice(&manifest_bytes)
            .map_err(|error| ProjectError::ArchiveInvalid(format!("{MANIFEST}: {error}")))?;
        checked(&manifest)?;
        if manifest.version == ARCHIVE_VERSION && manifest_bytes.len() as u64 > MANIFEST_MAX_BYTES {
            return Err(ProjectError::ArchiveInvalid(MANIFEST.into()));
        }
        if !manifest.project.canvas.is_empty() {
            return Err(ProjectError::ArchiveInvalid("unversioned canvas".into()));
        }
        if let Some(canvas) = manifest.canvas {
            if canvas.version != CANVAS_VERSION {
                return Err(ProjectError::ArchiveInvalid("canvas version".into()));
            }
            manifest.project.canvas = canvas.documents;
        }
        let assets = canvas_assets(&manifest.project)?;
        let mut budget = CANVAS_BYTES_MAX;
        let mut sizes = BTreeMap::new();
        let staged = if assets.is_empty() {
            None
        } else {
            let data = self.dir.parent().expect("projects are under the workspace data directory");
            std::fs::create_dir_all(data).map_err(|error| io(data, error))?;
            let staged = tempfile::Builder::new().prefix(".canvas-import-").tempdir_in(data).map_err(|error| io(data, error))?;
            for (hash, dimensions) in assets {
                let entry = canvas_entry(hash);
                let bytes = read_entry(&mut archive, &entry, MAX_PNG_BYTES.min(budget))?;
                if dimensions.is_some() {
                    documents::check_merged_png_header(&bytes).map_err(|_| ProjectError::ArchiveInvalid(entry.clone()))?;
                }
                check_canvas_asset(hash, &bytes, dimensions, &mut budget)?;
                documents::store_media(staged.path(), hash, &bytes).map_err(|_| ProjectError::Io(entry))?;
                sizes.insert(hash, bytes.len() as u64);
            }
            Some(staged)
        };
        for step in manifest.project.canvas.values().flat_map(CanvasHistory::retained) {
            step.document.check_media_budget(|hash| {
                sizes.get(hash).copied().ok_or_else(|| documents::DocumentError::Missing(hash.into()))
            }).map_err(|_| ProjectError::ArchiveInvalid(format!("canvas snapshot {}: media size", step.info.id)))?;
        }
        for (row, packed) in manifest.works.iter().enumerate() {
            let entry = entry_of(row);
            if archive.index_for_name(&entry).is_none() {
                return Err(ProjectError::ArchiveInvalid(format!("{entry} is missing")));
            }
            let png = read_entry(&mut archive, &entry, PICTURE_MAX_BYTES)?;
            Library::check_import(&packed.work, &png).map_err(works)?;
        }
        let _guard = self.guard();
        let name = match manifest.project.name.trim() {
            "" => self.default_name()?,
            name => clean_name(name).map_err(|_| ProjectError::ArchiveInvalid("the name of the project is too long".into()))?,
        };
        let archived_ids: HashSet<_> = manifest.works.iter().map(|packed| packed.work.id.as_str()).collect();
        let unavailable = manifest.project.boards.iter().flat_map(|board| board.works.iter().map(String::as_str))
            .chain(canvas_work_ids(&manifest.project)).filter(|id| !archived_ids.contains(id)).collect::<HashSet<_>>().len();
        let missing = manifest.missing.max(unavailable);
        let carried = manifest
            .works
            .into_iter()
            .enumerate()
            .map(|(slot, packed)| Carried { slot, work: packed.work, favorite: packed.favorite, disliked: packed.disliked })
            .collect();
        let canvas_source = staged.as_ref().map(tempfile::TempDir::path);
        let brought = self.settle(library, name, &manifest.project, canvas_source, carried, |slot| read_entry(&mut archive, &entry_of(slot), PICTURE_MAX_BYTES))?;
        Ok(Brought { missing, ..brought })
    }
}
