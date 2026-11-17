//! A project with its pictures moved: copied into a new project, or packed into one file and unpacked from one.
//!
//! The file is a zip: `manifest.json` (format, version, the project, and one row per picture with its sidecar and
//! marks) and the pictures as `works/<number>.png`, numbered by their row. Entry names are never read as paths.
//! Every picture comes in under a new id, so a copy or a second import never meets the rows of the first.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::error::ProjectError;
use super::model::{Board, Project, Shown, HISTORY_KEPT, NAME_MAX, VERSION};
use super::store::{clean_name, now, Projects, SETTINGS_MAX_BYTES};
use crate::library::{Library, LibraryError, Parent, Query, Work};

const FORMAT: &str = "art-studio-project";
const ARCHIVE_VERSION: u32 = 1;
const MANIFEST: &str = "manifest.json";
const MANIFEST_MAX_BYTES: u64 = 32 << 20;
const PICTURE_MAX_BYTES: u64 = 256 << 20;
const WORKS_MAX: usize = 100_000;
/// What an export into a folder is called: the project's id and this.
const FILE_SUFFIX: &str = ".art-project.zip";

#[derive(Serialize, Deserialize)]
struct Manifest {
    format: String,
    version: u32,
    exported_at: u64,
    project: Project,
    works: Vec<Packed>,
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
    for id in source.boards.iter().flat_map(|board| board.works.iter()) {
        if !stamped.contains(id) && !ids.contains(id) {
            ids.push(id.clone());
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

fn pack(library: &Library, manifest: &Manifest, carried: &[Carried], part: &Path) -> Result<(), ProjectError> {
    let file = std::fs::File::create(part).map_err(|error| io(part, error))?;
    let mut zip = zip::ZipWriter::new(file);
    let failed = |error: zip::result::ZipError| io(part, error);
    let packed = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    zip.start_file(MANIFEST, packed).map_err(failed)?;
    zip.write_all(&serde_json::to_vec_pretty(manifest).map_err(|error| ProjectError::Io(error.to_string()))?).map_err(|error| io(part, error))?;
    for (row, item) in carried.iter().enumerate() {
        let path = library.image(&item.work.id).map_err(works)?;
        let bytes = std::fs::read(&path).map_err(|error| io(&path, error))?;
        zip.start_file(entry_of(row), stored).map_err(failed)?;
        zip.write_all(&bytes).map_err(|error| io(part, error))?;
    }
    zip.finish().map_err(failed)?;
    Ok(())
}

fn read_entry<R: Read + std::io::Seek>(archive: &mut zip::ZipArchive<R>, name: &str, cap: u64) -> Result<Vec<u8>, ProjectError> {
    let entry = archive.by_name(name).map_err(|_| ProjectError::ArchiveInvalid(format!("{name} is missing")))?;
    let mut bytes = Vec::new();
    entry.take(cap + 1).read_to_end(&mut bytes).map_err(|error| ProjectError::ArchiveInvalid(format!("{name}: {error}")))?;
    if bytes.len() as u64 > cap {
        return Err(ProjectError::ArchiveInvalid(format!("{name} is larger than {cap} bytes")));
    }
    Ok(bytes)
}

fn checked(manifest: &Manifest) -> Result<(), ProjectError> {
    let invalid = |detail: &str| Err(ProjectError::ArchiveInvalid(detail.to_string()));
    if manifest.format != FORMAT {
        return invalid("it is not a project file of this program");
    }
    if manifest.version != ARCHIVE_VERSION || manifest.project.version != VERSION {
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
        carried: Vec<Carried>,
        picture: impl FnMut(usize) -> Result<Vec<u8>, ProjectError>,
    ) -> Result<Brought, ProjectError> {
        let pid = self.fresh_pid();
        let map = bring_in(library, carried, &pid, picture)?;
        let made: Vec<String> = map.values().cloned().collect();
        let mut project = Project::fresh(name, now());
        project.settings = source.settings.clone();
        project.prompt_history = source.prompt_history.clone();
        project.boards = source
            .boards
            .iter()
            .map(|board| Board {
                id: crate::platform::ids::new_id(),
                name: board.name.clone(),
                works: board.works.iter().filter_map(|work| map.get(work).cloned()).collect(),
            })
            .collect();
        let dir = self.dir.join(&pid);
        let saved = std::fs::create_dir_all(&dir).map_err(|error| io(&dir, error)).and_then(|()| self.write_revised(&pid, &mut project));
        if let Err(error) = saved {
            retract(library, &made);
            if let Err(cleanup) = std::fs::remove_dir_all(&dir) {
                tracing::error!("[ERROR] {}: {cleanup}", dir.display());
            }
            return Err(error);
        }
        Ok(Brought { project: Shown::of(&pid, project), works: made.len(), missing: 0 })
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
        let brought = self.settle(library, name, &source, carried, |slot| std::fs::read(&by_slot[slot]).map_err(|error| io(&by_slot[slot], error)))?;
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
        shown.revision = 0;
        shown.author = String::new();
        let manifest = Manifest {
            format: FORMAT.to_string(),
            version: ARCHIVE_VERSION,
            exported_at: now(),
            project: shown,
            works: carried.iter().map(|item| Packed { work: item.work.clone(), favorite: item.favorite, disliked: item.disliked }).collect(),
        };
        let part = PathBuf::from(format!("{}.part", file.display()));
        let done = pack(library, &manifest, &carried, &part).and_then(|()| std::fs::rename(&part, &file).map_err(|error| io(&file, error)));
        if let Err(error) = done {
            if let Err(cleanup) = std::fs::remove_file(&part) {
                if cleanup.kind() != std::io::ErrorKind::NotFound {
                    tracing::error!("[ERROR] {}: {cleanup}", part.display());
                }
            }
            return Err(error);
        }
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
        let manifest: Manifest = serde_json::from_slice(&read_entry(&mut archive, MANIFEST, MANIFEST_MAX_BYTES)?)
            .map_err(|error| ProjectError::ArchiveInvalid(format!("{MANIFEST}: {error}")))?;
        checked(&manifest)?;
        for row in 0..manifest.works.len() {
            if archive.index_for_name(&entry_of(row)).is_none() {
                return Err(ProjectError::ArchiveInvalid(format!("{} is missing", entry_of(row))));
            }
        }
        let _guard = self.guard();
        let name = match manifest.project.name.trim() {
            "" => self.default_name()?,
            name => clean_name(name).map_err(|_| ProjectError::ArchiveInvalid("the name of the project is too long".into()))?,
        };
        let carried = manifest
            .works
            .into_iter()
            .enumerate()
            .map(|(slot, packed)| Carried { slot, work: packed.work, favorite: packed.favorite, disliked: packed.disliked })
            .collect();
        self.settle(library, name, &manifest.project, carried, |slot| read_entry(&mut archive, &entry_of(slot), PICTURE_MAX_BYTES))
    }
}
