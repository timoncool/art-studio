//! The library: every picture the program made is a work - an image file with its recipe inside, a sidecar
//! beside it and a row of the index. Nothing here is overwritten: a new result is a new work.

mod files;
mod index;
mod inputs;
mod work;

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

#[cfg(test)]
use art_engine_api::Pixels;
use rusqlite::Connection;
use serde::Serialize;

pub(crate) use files::read_pixels;
pub(crate) use index::Query;
pub(crate) use inputs::Input;
pub(crate) use work::{LibraryError, NewWork, Origin, Parent, Summary, Work};

/// The widths a thumbnail is kept at; a request gets the first that is not smaller than it asked for.
const THUMB_WIDTHS: [u32; 4] = [192, 384, 768, 1536];

pub(crate) struct Library {
    data: PathBuf,
    index: Mutex<Option<Connection>>,
}

/// A work with what the index knows beside its sidecar.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Shown {
    #[serde(flatten)]
    pub(crate) work: Work,
    pub(crate) favorite: bool,
    pub(crate) disliked: bool,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Page {
    pub(crate) works: Vec<Summary>,
    /// The cursor of the next page; absent on the last one.
    pub(crate) next: Option<i64>,
}

fn io(path: &Path, error: impl std::fmt::Display) -> LibraryError {
    LibraryError::Io(format!("{}: {error}", path.display()))
}

impl Library {
    /// The library of a data folder (`<root>/data`). Nothing is opened until the first use.
    pub(crate) fn new(data: PathBuf) -> Self {
        Library { data, index: Mutex::new(None) }
    }

    fn works(&self) -> PathBuf {
        self.data.join("works")
    }

    fn thumbs(&self) -> PathBuf {
        self.data.join("cache").join("thumbs")
    }

    /// The index, opened on the first use. Its lock also keeps two additions from taking one file name.
    fn index(&self) -> Result<MutexGuard<'_, Option<Connection>>, LibraryError> {
        let mut guard = self.index.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.is_none() {
            *guard = Some(index::open(&self.data, &self.works())?);
        }
        Ok(guard)
    }

    pub(crate) fn add(&self, new: NewWork) -> Result<Work, LibraryError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let work = Work {
            id: uuid::Uuid::new_v4().simple().to_string(),
            created_at: crate::platform::time::unix_seconds(),
            file: self.next_file(&new.prompt)?,
            width: new.image.width,
            height: new.image.height,
            recipe: new.recipe,
            prompt: new.prompt,
            operation: new.operation,
            origin: new.origin,
            timings: new.timings,
            parent: new.parent,
            task: new.task,
            project: new.project,
            purpose: new.purpose,
        };
        files::write_work(&self.works(), &work, &new.image, &new.shared_text)?;
        index::upsert(conn, &work)?;
        Ok(work)
    }

    /// The file a picture made now gets, relative to the works folder: today's folder, the next number, the prompt.
    fn next_file(&self, prompt: &str) -> Result<String, LibraryError> {
        let day = chrono::Local::now().format("%Y-%m-%d").to_string();
        let number = files::next_number(&self.works().join(&day))?;
        Ok(format!("{day}/{number:04}-{}.png", files::slug(prompt)))
    }

    /// Brings in a copy of a work made elsewhere (another project's, an exported archive's): `work` is its sidecar
    /// with the id, parent and project the caller chose, `png` the picture file. The id must be new; the file is
    /// placed like a picture made now, the time of making stays the work's own.
    pub(crate) fn import(&self, mut work: Work, png: &[u8]) -> Result<Work, LibraryError> {
        let (image, shared_text) = files::decode_png(png)?;
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        if !crate::platform::workspace::is_pid(&work.id) || index::file_of(conn, &work.id)?.is_some() {
            return Err(LibraryError::Io(format!("{}: not a new work id", work.id)));
        }
        work.file = self.next_file(&work.prompt)?;
        work.width = image.width;
        work.height = image.height;
        files::write_work(&self.works(), &work, &image, &shared_text)?;
        index::upsert(conn, &work)?;
        Ok(work)
    }

    fn image_of(&self, conn: &Connection, id: &str) -> Result<PathBuf, LibraryError> {
        let file = index::file_of(conn, id)?.ok_or_else(|| LibraryError::NotFound(id.to_string()))?;
        let path = self.works().join(&file);
        if !path.is_file() {
            return Err(LibraryError::FileMissing(file));
        }
        Ok(path)
    }

    /// The image file of a work.
    pub(crate) fn image(&self, id: &str) -> Result<PathBuf, LibraryError> {
        let guard = self.index()?;
        self.image_of(guard.as_ref().expect("opened above"), id)
    }

    pub(crate) fn get(&self, id: &str) -> Result<Shown, LibraryError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let image = self.image_of(conn, id)?;
        let (favorite, disliked) = index::marks(conn, id)?;
        Ok(Shown { work: files::read_sidecar(&files::sidecar_of(&image))?, favorite, disliked })
    }

    /// Keeps a picture handed to an operation: a mask, a painted-over copy.
    pub(crate) fn add_input(&self, bytes: &[u8]) -> Result<Input, LibraryError> {
        inputs::put(&self.data.join("inputs"), bytes)
    }

    /// The file of an input picture.
    pub(crate) fn input(&self, id: &str) -> Result<PathBuf, LibraryError> {
        inputs::path(&self.data.join("inputs"), id)
    }

    /// Marks a work as liked or disliked; a mark that is not given stays as it was.
    pub(crate) fn mark(&self, id: &str, favorite: Option<bool>, disliked: Option<bool>) -> Result<Shown, LibraryError> {
        {
            let guard = self.index()?;
            let conn = guard.as_ref().expect("opened above");
            index::file_of(conn, id)?.ok_or_else(|| LibraryError::NotFound(id.to_string()))?;
            index::set_marks(conn, id, favorite, disliked)?;
        }
        self.get(id)
    }

    pub(crate) fn list(&self, query: &Query) -> Result<Page, LibraryError> {
        let guard = self.index()?;
        let (works, next) = index::list(guard.as_ref().expect("opened above"), query)?;
        Ok(Page { works, next })
    }

    /// The pixels of a work, as an engine takes a source picture.
    #[cfg(test)]
    pub(crate) fn pixels(&self, id: &str) -> Result<Pixels, LibraryError> {
        read_pixels(&self.image(id)?, 3)
    }

    /// A smaller copy of a work for lists, made once and kept in the cache.
    pub(crate) fn thumb(&self, id: &str, width: u32) -> Result<PathBuf, LibraryError> {
        let image = self.image(id)?;
        let width = THUMB_WIDTHS.into_iter().find(|kept| *kept >= width).unwrap_or(THUMB_WIDTHS[THUMB_WIDTHS.len() - 1]);
        let path = self.thumbs().join(format!("{id}-{width}.webp"));
        if path.is_file() {
            return Ok(path);
        }
        let full = image::open(&image).map_err(|error| LibraryError::Image(format!("{}: {error}", image.display())))?;
        let small = if full.width() > width { full.thumbnail(width, u32::MAX) } else { full };
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(small.into_rgb8())
            .write_to(&mut bytes, image::ImageFormat::WebP)
            .map_err(|error| LibraryError::Image(error.to_string()))?;
        let dir = self.thumbs();
        std::fs::create_dir_all(&dir).map_err(|error| io(&dir, error))?;
        crate::platform::fs::write_atomic(&path, bytes.get_ref()).map_err(LibraryError::Io)?;
        Ok(path)
    }

    /// Moves a work to the system trash: its image and its sidecar, and drops its row and thumbnails.
    pub(crate) fn trash(&self, id: &str) -> Result<(), LibraryError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let file = index::file_of(conn, id)?.ok_or_else(|| LibraryError::NotFound(id.to_string()))?;
        let image = self.works().join(&file);
        let gone: Vec<PathBuf> = [image.clone(), files::sidecar_of(&image)].into_iter().filter(|path| path.exists()).collect();
        if !gone.is_empty() {
            trash::delete_all(&gone).map_err(|error| io(&image, error))?;
        }
        index::remove(conn, id)?;
        for width in THUMB_WIDTHS {
            let thumb = self.thumbs().join(format!("{id}-{width}.webp"));
            match std::fs::remove_file(&thumb) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => tracing::warn!("[ERROR] {}: {error}", thumb.display()),
            }
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    pub(crate) fn new_work(prompt: &str, seed: u64) -> NewWork {
        let mut image = Pixels::filled(16, 8, 3, 0);
        image.data[0] = seed as u8;
        NewWork {
            image,
            shared_text: format!("{prompt}\nSeed: {seed}"),
            recipe: json!({ "model": "mock", "prompt": prompt, "seed": seed }),
            prompt: prompt.to_string(),
            operation: "create".into(),
            origin: Origin {
                engine: "mock".into(),
                engine_version: "0.1.0".into(),
                model: "mock".into(),
                family: "mock".into(),
                place: "local".into(),
                seed,
                settings: Default::default(),
            },
            timings: Default::default(),
            parent: None,
            task: Some("t1".into()),
            project: None,
            purpose: None,
        }
    }

    #[test]
    fn a_work_is_an_image_with_its_recipe_inside_a_sidecar_and_a_row() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let work = library.add(new_work("A red kite", 7)).unwrap();
        assert!(work.file.ends_with("/0001-a-red-kite.png"), "{}", work.file);

        let image = library.image(&work.id).unwrap();
        let decoder = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(&image).unwrap()));
        let reader = decoder.read_info().unwrap();
        let text = |keyword: &str| reader.info().utf8_text.iter().find(|chunk| chunk.keyword == keyword).unwrap_or_else(|| panic!("no {keyword} in the image")).get_text().unwrap();
        let inside: serde_json::Value = serde_json::from_str(&text(files::RECIPE_KEYWORD)).unwrap();
        assert_eq!(inside["recipe"]["seed"], 7);
        assert_eq!(text(files::SHARED_KEYWORD), "A red kite\nSeed: 7");
        assert!(!std::fs::read_to_string(files::sidecar_of(&image)).unwrap().contains(&root.path().display().to_string()));

        let shown = library.get(&work.id).unwrap();
        assert_eq!(shown.work, work);
        assert_eq!(library.pixels(&work.id).unwrap().pixel(0, 0), &[7, 0, 0]);
    }

    #[test]
    fn works_never_take_each_other_s_file_and_list_newest_first_by_pages() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let ids: Vec<String> = (0..5).map(|seed| library.add(new_work("same words", seed)).unwrap().id).collect();
        let first = library.list(&Query { limit: 2, ..Default::default() }).unwrap();
        assert_eq!(first.works.iter().map(|work| work.id.as_str()).collect::<Vec<_>>(), [&ids[4], &ids[3]]);
        let second = library.list(&Query { limit: 2, before: first.next, ..Default::default() }).unwrap();
        assert_eq!(second.works.iter().map(|work| work.seed).collect::<Vec<_>>(), [2, 1]);
        let last = library.list(&Query { limit: 2, before: second.next, ..Default::default() }).unwrap();
        assert_eq!((last.works.len(), last.next), (1, None));
        assert!(library.list(&Query { limit: 9, task: Some("other".into()), ..Default::default() }).unwrap().works.is_empty());
    }

    #[test]
    fn a_lost_index_is_rebuilt_from_the_sidecars() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let kept = {
            let library = Library::new(data.clone());
            library.add(new_work("first", 1)).unwrap();
            library.add(new_work("second", 2)).unwrap()
        };
        for name in [index::FILE.to_string(), format!("{}-wal", index::FILE), format!("{}-shm", index::FILE)] {
            let path = data.join(name);
            if path.exists() {
                std::fs::remove_file(path).unwrap();
            }
        }
        let library = Library::new(data);
        assert_eq!(library.list(&Query { limit: 9, ..Default::default() }).unwrap().works.len(), 2);
        assert_eq!(library.get(&kept.id).unwrap().work, kept);
    }

    #[test]
    fn a_work_that_is_not_there_is_told_apart_from_one_whose_file_is_gone() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        assert_eq!(library.get("nothing").unwrap_err().code(), "work_not_found");
        let work = library.add(new_work("kite", 3)).unwrap();
        std::fs::remove_file(library.image(&work.id).unwrap()).unwrap();
        assert_eq!(library.image(&work.id).unwrap_err().code(), "work_file_missing");
    }

    #[test]
    fn a_thumbnail_is_made_once_at_a_kept_width() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let work = library.add(new_work("kite", 3)).unwrap();
        let thumb = library.thumb(&work.id, 100).unwrap();
        assert!(thumb.ends_with(format!("{}-192.webp", work.id)));
        assert_eq!(image::image_dimensions(&thumb).unwrap(), (16, 8), "a picture smaller than the thumbnail is not enlarged");
        assert_eq!(library.thumb(&work.id, 150).unwrap(), thumb);
    }

    #[test]
    fn a_like_and_a_dislike_never_stand_together_and_survive_a_rescan() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let work = library.add(new_work("kite", 3)).unwrap();
        assert_eq!((library.get(&work.id).unwrap().favorite, library.get(&work.id).unwrap().disliked), (false, false));
        assert!(library.mark(&work.id, Some(true), None).unwrap().favorite);
        let turned = library.mark(&work.id, None, Some(true)).unwrap();
        assert_eq!((turned.favorite, turned.disliked), (false, true));
        let back = library.mark(&work.id, Some(true), None).unwrap();
        assert_eq!((back.favorite, back.disliked), (true, false));
        {
            let guard = library.index().unwrap();
            index::rescan(guard.as_ref().unwrap(), &library.works()).unwrap();
        }
        assert!(library.list(&Query { limit: 1, ..Default::default() }).unwrap().works[0].favorite);
        assert_eq!(library.mark("nothing", Some(true), None).unwrap_err().code(), "work_not_found");
    }

    #[test]
    fn works_made_for_a_purpose_stay_out_of_lists_unless_asked_and_after_a_rebuild() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let library = Library::new(data.clone());
        let mine = library.add(new_work("a kite", 1)).unwrap();
        let preview = library.add(NewWork { purpose: Some("style_preview".into()), ..new_work("a lighthouse", 2) }).unwrap();
        let ids = |library: &Library, with_purposes: bool| library.list(&Query { limit: 9, with_purposes, ..Default::default() }).unwrap().works.into_iter().map(|work| work.id).collect::<Vec<_>>();
        assert_eq!(ids(&library, false), vec![mine.id.clone()]);
        assert_eq!(ids(&library, true), [preview.id.clone(), mine.id.clone()]);
        assert_eq!(library.list(&Query { limit: 9, with_purposes: true, ..Default::default() }).unwrap().works[0].purpose.as_deref(), Some("style_preview"));
        assert_eq!(library.get(&preview.id).unwrap().work.purpose.as_deref(), Some("style_preview"), "a work is still opened by its id");
        drop(library);
        for name in [index::FILE.to_string(), format!("{}-wal", index::FILE), format!("{}-shm", index::FILE)] {
            let path = data.join(name);
            if path.exists() {
                std::fs::remove_file(path).unwrap();
            }
        }
        let rebuilt = Library::new(data);
        assert_eq!(ids(&rebuilt, false), vec![mine.id.clone()], "the purpose comes back from the sidecar");
        assert_eq!(ids(&rebuilt, true).len(), 2);
    }

    #[test]
    fn an_index_of_schema_two_gets_the_purpose_column() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        {
            let old = rusqlite::Connection::open(data.join(index::FILE)).unwrap();
            old.execute_batch(
                "CREATE TABLE works (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
                    file TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, prompt TEXT NOT NULL, operation TEXT NOT NULL,
                    model TEXT NOT NULL, seed INTEGER NOT NULL, parent TEXT, task TEXT, project TEXT, favorite INTEGER NOT NULL DEFAULT 0,
                    disliked INTEGER NOT NULL DEFAULT 0);
                 INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, favorite)
                    VALUES ('w2', 1, 'day/0001-kite.png', 8, 8, 'kite', 'create', 'mock', 5, 1);
                 PRAGMA user_version = 2;",
            )
            .unwrap();
        }
        let library = Library::new(data.clone());
        let page = library.list(&Query { limit: 9, ..Default::default() }).unwrap();
        assert_eq!((page.works[0].id.as_str(), page.works[0].favorite, page.works[0].purpose.clone()), ("w2", true, None));
        assert!(data.join(format!("{}.schema-2.bak", index::FILE)).is_file());
        library.add(NewWork { purpose: Some("style_preview".into()), ..new_work("x", 9) }).unwrap();
        assert_eq!(library.list(&Query { limit: 9, ..Default::default() }).unwrap().works.len(), 1);
    }

    #[test]
    fn an_index_of_an_older_schema_is_copied_and_then_migrated() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        {
            let old = rusqlite::Connection::open(data.join(index::FILE)).unwrap();
            old.execute_batch(
                "CREATE TABLE works (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
                    file TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, prompt TEXT NOT NULL, operation TEXT NOT NULL,
                    model TEXT NOT NULL, seed INTEGER NOT NULL, parent TEXT, task TEXT, project TEXT, favorite INTEGER NOT NULL DEFAULT 0);
                 INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, favorite)
                    VALUES ('w1', 1, 'day/0001-kite.png', 8, 8, 'kite', 'create', 'mock', 5, 1);
                 PRAGMA user_version = 1;",
            )
            .unwrap();
        }
        let library = Library::new(data.clone());
        let page = library.list(&Query { limit: 9, ..Default::default() }).unwrap();
        assert_eq!((page.works[0].id.as_str(), page.works[0].favorite, page.works[0].disliked), ("w1", true, false));
        assert!(data.join(format!("{}.schema-1.bak", index::FILE)).is_file(), "the older database is kept beside the migrated one");
    }
}
