//! The library: every picture the program made is a work - an image file with its recipe inside, a sidecar
//! beside it and a row of the index. Nothing here is overwritten: a new result is a new work.

mod display;
mod exact_duplicate_fingerprint;
mod exact_duplicates;
#[cfg_attr(not(test), expect(dead_code, reason = "wired by art-r26-work-format-extensions"))]
mod export_name;
mod files;
mod output_folder;
pub(crate) use output_folder::OutputFolder;
#[cfg_attr(not(test), expect(dead_code, reason = "wired by art-library-svc"))]
mod foreign;
mod index;
mod inputs;
mod legacy_fingerprints;
#[cfg_attr(not(test), allow(dead_code, reason = "wired by art-library-svc"))]
mod metadata_overlay;
pub(crate) mod work_chat;
mod prompt_similarity;
mod search_expression;
mod thumb_cache;
mod conversion;
mod batch_grid;
mod metrics;
mod work;

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use art_engine_api::Pixels;
use rusqlite::{Connection, TransactionBehavior};
use serde::Serialize;

pub(crate) use exact_duplicates::{ExactDuplicateCursor, ExactDuplicateGroupsPage};
#[cfg_attr(not(test), allow(unused_imports, reason = "wired by art-r26-work-format-extensions"))]
pub(crate) use export_name::{render as render_export_name, ExportFormat, ExportNameError};
pub(crate) use files::{read_pixels,open_picture,dimensions};
pub(crate) use index::{ColorFilter, ColorIndexing, Facets, Query, RandomOrder, RandomPagingError, SortOrder};
pub(crate) use inputs::Input;
pub(crate) use legacy_fingerprints::{LegacyFingerprintPage, LegacyFingerprintReadiness};
#[cfg_attr(not(test), allow(unused_imports, reason = "wired by art-library-svc"))]
pub(crate) use metadata_overlay::{MetadataOverlay, MetadataOverlayError, PromptEdit};
pub(crate) use prompt_similarity::MAX_PROMPT_SIMILARITY_SCORE;
pub(crate) use search_expression::{SearchExpressionError, SearchExpressionErrorKind};
pub(crate) use work::{LibraryError, NewWork, Origin, Parent, Summary, Work};

/// A checked expression over bound FTS5 membership predicates.
#[derive(Clone)]
pub(crate) struct WorksExpression(search_expression::CompiledExpression);

impl std::fmt::Debug for WorksExpression {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Group cursors hash Query's debug representation.
        let mut tuple = formatter.debug_tuple("WorksExpression");
        match self.0.matches.as_slice() {
            [matching] if self.0.predicate == search_expression::MATCH_MEMBERSHIP => tuple.field(matching),
            _ => tuple.field(&self.0),
        };
        tuple.finish()
    }
}

impl WorksExpression {
    pub(crate) fn parse(text: &str) -> Result<Option<Self>, SearchExpressionError> {
        search_expression::parse_search_expression(text).map(|compiled| compiled.map(Self))
    }
}

pub(crate) struct Library {
    data: PathBuf,
    index: Mutex<Option<Connection>>,
    thumb_lock: Mutex<()>,
    preview_cache: Mutex<thumb_cache::Recent>,
    palette_cache: index::PaletteCache,
    on_measured: std::sync::OnceLock<Box<dyn Fn(&str) + Send + Sync>>,
    on_added: std::sync::OnceLock<Box<dyn Fn(&str) + Send + Sync>>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct ThumbPrune {
    pub(crate) removed: usize,
    pub(crate) bytes: u64,
}

/// A work with what the index knows beside its sidecar.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Shown {
    #[serde(flatten)]
    pub(crate) work: Work,
    pub(crate) favorite: bool,
    pub(crate) disliked: bool,
    pub(crate) kept: bool,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Page {
    pub(crate) works: Vec<Summary>,
    /// The cursor of the next page; absent on the last one.
    pub(crate) next: Option<i64>,
    /// Omitted for numeric paging, null on the last opaque-cursor page.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) next_cursor: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) facets: Option<Facets>,
}

#[derive(Debug)]
#[allow(dead_code, reason = "sorted paging is internal until the route is wired")]
pub(crate) enum DatePagingError {
    InvalidCursor,
    Mismatch,
    Library(LibraryError),
}

impl From<LibraryError> for DatePagingError {
    fn from(error: LibraryError) -> Self {
        Self::Library(error)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct PromptGroup {
    pub(crate) prompt: String,
    pub(crate) count: i64,
}

#[derive(Debug, Serialize)]
pub(crate) struct PromptGroupsPage {
    pub(crate) prompts: Vec<PromptGroup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) next: Option<PromptGroup>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct SimilarPromptGroup {
    pub(crate) prompt: String,
    pub(crate) count: i64,
    pub(crate) score: u16,
}

#[derive(Debug)]
pub(crate) enum PromptSimilarityError {
    TooBroad,
    InvalidThreshold,
    Library(LibraryError),
}

impl From<LibraryError> for PromptSimilarityError {
    fn from(error: LibraryError) -> Self {
        Self::Library(error)
    }
}

fn io(path: &Path, error: impl std::fmt::Display) -> LibraryError {
    LibraryError::Io(format!("{}: {error}", path.display()))
}

impl Library {
    /// The library of a data folder (`<root>/data`). Nothing is opened until the first use.
    pub(crate) fn new(data: PathBuf) -> Self {
        Library { data, index: Mutex::new(None), thumb_lock: Mutex::new(()), preview_cache: Mutex::default(), palette_cache: Default::default(), on_measured: Default::default(), on_added: Default::default() }
    }

    fn works(&self) -> PathBuf {
        self.data.join("works")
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
        let settings = crate::engines::selection::load_selection(&crate::app::models_root(self.data.parent().unwrap_or(&self.data)));
        let work = Work {
            metrics: if new.purpose.is_none() && settings["image_metrics"] == "on" {metrics::measure(&new.image, &new.prompt)} else {None},
            detector: None,
            detectors: None,
            id: uuid::Uuid::new_v4().simple().to_string(),
            created_at: crate::platform::time::unix_seconds(),
            file: self.next_file(&new.prompt, &new.image, &settings, &new.origin.model, crate::app::output_folder())?,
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
        work.negative_prompt()?;
        let digest = files::write_work(&self.works(), &work, &new.image, &new.shared_text)?;
        index::upsert(conn, &work, digest.as_deref(), Some(&new.image))?;
        drop(guard);
        if work.metrics.is_some() {
            if let Some(notify) = self.on_measured.get() { notify(&work.id); }
        }
        if let Some(notify) = self.on_added.get() { notify(&work.id); }
        Ok(work)
    }

    /// The file a picture made now gets, relative to the works folder: the selected folder, the next number, the prompt.
    fn next_file(&self, prompt: &str, image: &Pixels, settings: &serde_json::Value, model: &str, folder: OutputFolder) -> Result<String, LibraryError> {
        let day = folder.resolve(&self.works(), prompt, model)?;
        let number = files::next_number(&self.works().join(&day))?;
        let ext = match settings["storage_format"].as_str() {
            Some("webp") if image.width.max(image.height)<=art_media::MAX_WEBP_SIDE => "webp",
            Some("jxl") if image.width.min(image.height)>=2 => "jxl",
            _ => "jph",
        };
        Ok(format!("{day}/{number:04}-{}.{ext}", files::slug(prompt)))
    }

    /// Checks a work and its image before an archive import starts publishing files.
    pub(crate) fn check_import(work: &Work, png: &[u8]) -> Result<(), LibraryError> {
        files::decode_png(png)?;
        work.negative_prompt()?;
        Ok(())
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
        let root = crate::app::models_root(self.data.parent().unwrap_or(&self.data));
        let settings = crate::engines::selection::load_selection(&root);
        work.file = self.next_file(&work.prompt, &image, &settings, &work.origin.model, OutputFolder::Day)?;
        work.width = image.width;
        work.height = image.height;
        work.negative_prompt()?;
        let digest = files::write_work(&self.works(), &work, &image, &shared_text)?;
        index::upsert(conn, &work, digest.as_deref(), Some(&image))?;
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

    // Publish only while the original is still indexed. Serialize with trash and never replace a file.
    pub(crate) fn publish_progress(&self, id: &str, tmp: tempfile::NamedTempFile) -> Result<(), LibraryError> {
        let guard = self.index()?;
        let image = self.image_of(guard.as_ref().expect("opened above"), id)?;
        if !id.bytes().all(|b| b.is_ascii_hexdigit()) { return Err(LibraryError::NotFound(id.into())); }
        let dest = image.with_extension(format!("progress-{id}.apng"));
        tmp.persist_noclobber(&dest).map_err(|e| io(&dest, e.error))?;
        Ok(())
    }

    /// The image file of a work.
    pub(crate) fn image(&self, id: &str) -> Result<PathBuf, LibraryError> {
        let guard = self.index()?;
        self.image_of(guard.as_ref().expect("opened above"), id)
    }

    /// Only late image analysis lives outside the immutable original. A parameterized
    /// copy includes it, but must never copy arbitrary fields from a companion file.
    pub(crate) fn has_visual_review(&self, id: &str) -> Result<bool, LibraryError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        conn.query_row("SELECT EXISTS(SELECT 1 FROM works WHERE id = ? AND visual_score IS NOT NULL)", [id], |r| r.get(0))
            .map_err(index::failed)
    }

    /// Keep the library master intact. PNG-only consumers and explicit downloads get their own bytes.
    pub(crate) fn export_raster(&self, id: &str, format: art_media::Format, params: bool) -> Result<Vec<u8>, LibraryError> {
        let path = self.image(id)?;
        let file = std::fs::File::open(&path).map_err(|e| io(&path,e))?;
        let (pixels, text, mut metadata) = files::read_managed(file,id)?;
        if params {
            if self.has_visual_review(id)? {
                let work = self.get(id)?.work;
                if work.id != id || self.works().join(&work.file) != path || !metadata["metrics"].is_object() {
                    return Err(LibraryError::Io("stale work metadata".into()));
                }
                let review = work.metrics.as_ref().and_then(|m| m.embedded_review())
                    .ok_or_else(|| LibraryError::Io("missing visual review".into()))?;
                metadata["metrics"]["semantic"] = review;
            }
            art_media::encode(&pixels,format,Some(art_media::Recipe { parameters: &text,embedded: &metadata })).map_err(LibraryError::Image)
        } else {
            art_media::encode(&pixels,format,None).map_err(LibraryError::Image)
        }
    }

    pub(crate) fn png_for_archive(path: &Path, id: &str) -> Result<Vec<u8>, LibraryError> {
        if matches!(path.extension().and_then(|s|s.to_str()),Some("webp"|"jxl"|"jph")) {
            let file = std::fs::File::open(path).map_err(|e|io(path,e))?;
            let (pixels,text,recipe) = art_media::read_master(std::io::BufReader::new(file),Some(id)).map_err(LibraryError::NotPicture)?;
            return files::encode_png(&pixels,&text,&recipe);
        }
        std::fs::read(path).map_err(|e|io(path,e))
    }

    /// Produces a new PNG from the managed raster without copying the recorded recipe.
    pub(crate) fn clean_png(&self, id: &str) -> Result<Vec<u8>, LibraryError> {
        let image = self.image(id)?;
        let file = std::fs::File::open(&image)
            .map_err(|error| LibraryError::Io(format!("{}: {error}", image.display())))?;
        let pixels = files::decode_managed_png(file, id)?;
        files::encode_clean_png(&pixels)
    }

    pub(crate) fn get(&self, id: &str) -> Result<Shown, LibraryError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let image = self.image_of(conn, id)?;
        let (favorite, disliked, kept) = index::marks(conn, id)?;
        Ok(Shown { work: files::read_sidecar(&files::sidecar_of(&image))?, favorite, disliked, kept })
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
        self.review(id, favorite, disliked, None)
    }

    pub(crate) fn review(&self, id: &str, favorite: Option<bool>, disliked: Option<bool>, kept: Option<bool>) -> Result<Shown, LibraryError> {
        {
            let guard = self.index()?;
            let conn = guard.as_ref().expect("opened above");
            index::file_of(conn, id)?.ok_or_else(|| LibraryError::NotFound(id.to_string()))?;
            index::set_marks(conn, id, favorite, disliked, kept)?;
        }
        self.get(id)
    }

    #[cfg_attr(not(test), expect(dead_code, reason = "view tracking is not wired to a route"))]
    pub(crate) fn mark_viewed(&self, id: &str) -> Result<(), LibraryError> {
        let guard = self.index()?;
        let viewed_at = crate::platform::time::unix_seconds() as i64;
        index::mark_viewed(guard.as_ref().expect("opened above"), id, viewed_at)
    }

    pub(crate) fn list(&self, query: &Query) -> Result<Page, LibraryError> {
        let guard = self.index()?;
        let (works, next) = index::list(guard.as_ref().expect("opened above"), query)?;
        Ok(Page { works, next, next_cursor: None, facets: None })
    }

    pub(crate) fn query_works(
        &self,
        query: &Query,
        random: Option<&RandomOrder>,
        with_facets: bool,
    ) -> Result<Result<Page, ColorIndexing>, LibraryError> {
        self.with_work_colors(query, with_facets, false, |conn| {
            let mut page = match random {
                Some(order) => {
                    let (works, next_cursor) = index::list_random(conn, query, order)?;
                    Page { works, next: None, next_cursor: Some(next_cursor), facets: None }
                }
                None => {
                    let (works, next) = index::list(conn, query)?;
                    Page { works, next, next_cursor: None, facets: None }
                }
            };
            if with_facets {
                page.facets = Some(index::cached_facets(conn, query, &self.palette_cache)?);
            }
            Ok(page)
        })
    }

    fn with_work_colors<T, E: From<LibraryError>>(
        &self,
        query: &Query,
        with_facets: bool,
        duplicates: bool,
        read: impl FnOnce(&Connection) -> Result<T, E>,
    ) -> Result<Result<T, ColorIndexing>, E> {
        let mut guard = self.index()?;
        let conn = guard.as_mut().expect("opened above");
        let active = query.color.is_some();
        let behavior = if active { TransactionBehavior::Immediate } else { TransactionBehavior::Deferred };
        let transaction = conn.transaction_with_behavior(behavior).map_err(index::failed)?;
        let indexing = if active {
            index::advance_color_index(&transaction, &self.works(), query, with_facets, duplicates)?
        } else {
            None
        };
        let response = match indexing {
            Some(indexing) => Err(indexing),
            None => Ok(read(&transaction)?),
        };
        transaction.commit().map_err(index::failed)?;
        Ok(response)
    }

    #[cfg_attr(not(test), expect(dead_code, reason = "internal date paging is not wired to a route"))]
    pub(crate) fn list_date(&self, query: &Query, cursor: Option<&str>) -> Result<Page, DatePagingError> {
        self.list_ordered(query, SortOrder::Date, cursor, true)
    }

    pub(crate) fn query_sorted(
        &self,
        query: &Query,
        order: SortOrder,
        cursor: Option<&str>,
        with_facets: bool,
    ) -> Result<Result<Page, ColorIndexing>, DatePagingError> {
        self.with_work_colors(query, with_facets, false, |conn| {
            let (works, next_cursor) = index::list_sorted(conn, query, order, cursor, false)?;
            let facets = with_facets.then(|| index::cached_facets(conn, query, &self.palette_cache)).transpose()?;
            Ok(Page { works, next: None, next_cursor: Some(next_cursor), facets })
        })
    }

    #[cfg(test)]
    pub(crate) fn list_sorted(
        &self,
        query: &Query,
        order: SortOrder,
        cursor: Option<&str>,
    ) -> Result<Page, DatePagingError> {
        self.list_ordered(query, order, cursor, false)
    }

    fn list_ordered(
        &self,
        query: &Query,
        order: SortOrder,
        cursor: Option<&str>,
        date_cursor_only: bool,
    ) -> Result<Page, DatePagingError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let (works, next_cursor) = index::list_sorted(conn, query, order, cursor, date_cursor_only)?;
        let facets = index::cached_facets(conn, query, &self.palette_cache)?;
        Ok(Page { works, next: None, next_cursor: Some(next_cursor), facets: Some(facets) })
    }

    pub(crate) fn prompt_groups(&self, query: &Query, after: Option<&PromptGroup>) -> Result<PromptGroupsPage, LibraryError> {
        let guard = self.index()?;
        index::prompt_groups(guard.as_ref().expect("opened above"), query, after)
    }

    #[cfg(test)]
    pub(crate) fn exact_duplicate_groups(
        &self,
        query: &Query,
        after: Option<&ExactDuplicateCursor>,
    ) -> Result<ExactDuplicateGroupsPage, LibraryError> {
        let guard = self.index()?;
        index::exact_duplicate_groups(guard.as_ref().expect("opened above"), query, after)
    }

    pub(crate) fn query_duplicate_groups(
        &self,
        query: &Query,
        after: Option<&ExactDuplicateCursor>,
    ) -> Result<Result<ExactDuplicateGroupsPage, ColorIndexing>, LibraryError> {
        self.with_work_colors(query, false, true, |conn| index::exact_duplicate_groups(conn, query, after))
    }

    pub(crate) fn similar_prompt_groups(
        &self,
        query: &Query,
        anchor: &str,
        min_score: u16,
    ) -> Result<Vec<SimilarPromptGroup>, PromptSimilarityError> {
        if min_score > MAX_PROMPT_SIMILARITY_SCORE {
            return Err(PromptSimilarityError::InvalidThreshold);
        }
        let candidates = {
            let guard = self.index()?;
            index::prompt_similarity_candidates(guard.as_ref().expect("opened above"), query, anchor)?
        };
        // Scoring releases the library index lock before doing CPU work.
        let similarity = prompt_similarity::PromptSimilarity::new(anchor);
        let mut ranked: Vec<_> = candidates.into_iter().filter_map(|group| {
            let score = similarity.score(&group.prompt);
            (score >= min_score).then_some(SimilarPromptGroup {
                prompt: group.prompt,
                count: group.count,
                score,
            })
        }).collect();
        ranked.sort_unstable_by(|a, b| {
            b.score.cmp(&a.score)
                .then_with(|| b.count.cmp(&a.count))
                .then_with(|| a.prompt.as_bytes().cmp(b.prompt.as_bytes()))
        });
        Ok(ranked)
    }

    /// The pixels of a work, as an engine takes a source picture.
    #[cfg(test)]
    pub(crate) fn pixels(&self, id: &str) -> Result<Pixels, LibraryError> {
        read_pixels(&self.image(id)?, 3)
    }

    /// Moves a work to the system trash: its image and its sidecar, and drops its row and thumbnails.
    pub(crate) fn trash(&self, id: &str) -> Result<(), LibraryError> {
        let thumbs = self.lock_thumbs()?;
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let file = index::file_of(conn, id)?.ok_or_else(|| LibraryError::NotFound(id.to_string()))?;
        self.remove_thumbs(&thumbs, id)?;
        let image = self.works().join(&file);
        let mut gone: Vec<PathBuf> = [image.clone(), files::sidecar_of(&image)].into_iter().filter(|path| path.exists()).collect();
        if id.bytes().all(|b| b.is_ascii_hexdigit()) {
            for ext in ["apng", "gif"] {
                let clip = image.with_extension(format!("progress-{id}.{ext}"));
                if clip.is_file() { gone.push(clip); }
            }
        }
        if !gone.is_empty() {
            trash::delete_all(&gone).map_err(|error| io(&image, error))?;
        }
        index::remove_trashed(conn, id)?;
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
    fn restored_master_and_sidecar_rejoin_the_library_only_as_a_matching_pair() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let lib = Library::new(data.clone());
        let work = lib.add(new_work("restore test", 1)).unwrap();
        lib.review(&work.id, None, None, Some(true)).unwrap();
        let path = lib.image(&work.id).unwrap();
        let side = files::sidecar_of(&path);
        let saved = std::fs::read(&side).unwrap();
        index::remove_trashed(lib.index().unwrap().as_ref().unwrap(), &work.id).unwrap();
        drop(lib);
        // Simulate the OS returning the image before the JSON record, without touching the user's bin.
        std::fs::rename(&side, root.path().join("saved.json")).unwrap();
        assert!(Library::new(data.clone()).get(&work.id).is_err());
        let mut wrong: serde_json::Value = serde_json::from_slice(&saved).unwrap();
        wrong["id"] = json!("somebody-else");
        std::fs::write(&side, wrong.to_string()).unwrap();
        assert!(Library::new(data.clone()).get(&work.id).is_err());
        std::fs::write(&side, saved).unwrap();
        let lib = Library::new(data.clone());
        let back = lib.get(&work.id).unwrap();
        assert!(back.kept && !back.disliked && !back.favorite);
        assert_eq!(back.work.recipe, work.recipe);
        lib.review(&work.id, None, None, Some(false)).unwrap();
        drop(lib);
        let lib = Library::new(data);
        assert!(!lib.get(&work.id).unwrap().kept);
        assert_eq!(lib.list(&Query { limit: 3, ..Default::default() }).unwrap().works.len(), 1);
    }

    #[test]
    fn work_chat_follows_only_the_selected_generation_and_rejects_stale_writes() {
        use super::work_chat::{Change::*, Error};
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let library = Library::new(data.clone());
        let a = library.add(new_work("A", 1)).unwrap();
        let b = library.add(new_work("B", 2)).unwrap();
        let append = || Append { revision: 0, question: "Q".into(), answer: "A".into() };
        assert!(matches!(library.work_chat("missing", append()), Err(Error::Missing)));
        let saved = library.work_chat(&a.id, append()).unwrap();
        drop(library);
        let library = Library::new(data);
        assert_eq!(library.work_chat(&a.id, Read).unwrap().pairs, saved.pairs);
        assert!(library.work_chat(&b.id, Read).unwrap().pairs.is_empty());
        assert!(matches!(library.work_chat(&a.id, append()), Err(Error::Conflict)));
        let cleared = library.work_chat(&a.id, Clear { revision: 1 }).unwrap();
        assert_eq!(cleared.revision, 2);
        assert!(cleared.pairs.is_empty());
        assert!(matches!(library.work_chat(&a.id, append()), Err(Error::Conflict)));
    }

    #[test]
    fn metadata_overlay_persists_without_rewriting_the_work() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let library = Library::new(data.clone());
        let work = library.add(new_work("A red kite", 7)).unwrap();
        let image = library.image(&work.id).unwrap();
        let sidecar = files::sidecar_of(&image);
        let original_png = std::fs::read(&image).unwrap();
        let original_sidecar = std::fs::read(&sidecar).unwrap();

        let empty = MetadataOverlay::default();
        assert_eq!(library.metadata_overlay(&work).unwrap(), empty);
        assert_eq!(library.update_metadata_overlay(&work, 0, PromptEdit::Clear).unwrap(), empty);
        let edited = MetadataOverlay { revision: 1, prompt_override: Some("A blue kite".into()) };
        assert_eq!(
            library.update_metadata_overlay(&work, 0, PromptEdit::Set("A blue kite")).unwrap(),
            edited
        );
        drop(library);

        let library = Library::new(data.clone());
        assert_eq!(library.metadata_overlay(&work).unwrap(), edited);
        for edit in [PromptEdit::Unchanged, PromptEdit::Set("A blue kite")] {
            assert_eq!(library.update_metadata_overlay(&work, 1, edit).unwrap(), edited);
        }
        let cleared = MetadataOverlay { revision: 2, prompt_override: None };
        assert_eq!(library.update_metadata_overlay(&work, 1, PromptEdit::Clear).unwrap(), cleared);
        drop(library);

        let library = Library::new(data);
        assert!(matches!(
            library.update_metadata_overlay(&work, 1, PromptEdit::Set("A green kite")),
            Err(MetadataOverlayError::Conflict { current_revision: 2 })
        ));
        assert_eq!(library.metadata_overlay(&work).unwrap(), cleared);
        assert_eq!(std::fs::read(&image).unwrap(), original_png);
        assert_eq!(std::fs::read(&sidecar).unwrap(), original_sidecar);
        assert_eq!(library.get(&work.id).unwrap().work, work);

        {
            let guard = library.index().unwrap();
            index::remove(guard.as_ref().unwrap(), &work.id).unwrap();
        }
        assert!(matches!(
            library.metadata_overlay(&work),
            Err(LibraryError::NotFound(id)) if id == work.id
        ));
        assert!(matches!(
            library.update_metadata_overlay(&work, 2, PromptEdit::Set("A green kite")),
            Err(MetadataOverlayError::Library(LibraryError::NotFound(id))) if id == work.id
        ));
        {
            let guard = library.index().unwrap();
            index::upsert(guard.as_ref().unwrap(), &work, None, None).unwrap();
        }
        assert_eq!(library.metadata_overlay(&work).unwrap(), cleared);
    }

    #[test]
    fn prompt_similarity_snapshot_filters_before_grouping_and_preserves_exact_ties() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let add = |prompt, project: &str, seed, steps, purpose: Option<&str>| {
            let mut work = new_work(prompt, seed);
            work.project = Some(project.into());
            work.purpose = purpose.map(str::to_owned);
            work.recipe["steps"] = json!(steps);
            library.add(work).unwrap();
        };
        let anchor = "soft golden light over red fox in snow";
        let upper = "SOFT golden light over red fox in snow";
        let initial_upper = "Soft golden light over red fox in snow";
        let spaced = "soft golden light over red fox in snow ";
        let blue = "soft golden light over blue fox in snow";
        let outlier = "a cartoon of a blue fox";
        for prompt in [anchor, anchor, upper, initial_upper, spaced, spaced, blue, outlier] {
            add(prompt, "p1", 4, 20, None);
        }
        add(blue, "p2", 4, 20, None);
        add(blue, "p1", 5, 20, None);
        add(blue, "p1", 4, 30, None);
        add(blue, "p1", 4, 20, Some("style_preview"));
        add("industrial harbor", "p1", 4, 20, None);

        let query = Query {
            project: Some("p1".into()),
            expression: WorksExpression::parse(r#""red fox"|"blue fox""#).unwrap(),
            seed: Some(4),
            steps: Some((20, 20)),
            before: Some(1),
            limit: 1,
            ..Default::default()
        };
        let at = |threshold| library.similar_prompt_groups(&query, anchor, threshold).unwrap();
        let groups = at(8_571);
        let result: Vec<_> = groups.iter()
            .map(|group| (group.prompt.as_str(), group.count, group.score))
            .collect();
        assert_eq!(result, [
            (spaced, 2, 10_000),
            (upper, 1, 10_000),
            (initial_upper, 1, 10_000),
            (blue, 1, 8_571),
        ]);
        assert_eq!(at(8_572), groups[..3]);
        assert_eq!(at(MAX_PROMPT_SIMILARITY_SCORE), groups[..3]);
        let all = at(0);
        assert_eq!(all.len(), 5);
        assert_eq!(all.last().unwrap().prompt, outlier);
        assert!(matches!(
            library.similar_prompt_groups(&query, anchor, MAX_PROMPT_SIMILARITY_SCORE + 1),
            Err(PromptSimilarityError::InvalidThreshold)
        ));
    }

    #[test]
    fn exact_pixel_digest_survives_generated_work_import_reopen_and_rebuild() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let library = Library::new(data.clone());
        let mut gray = new_work("one caption", 0);
        gray.image = Pixels::new(2, 1, 1, vec![64, 255]).unwrap();
        let gray = library.add(gray).unwrap();

        let mut rgba = new_work("a different caption", 0);
        let pixels = [64, 64, 64, 255, 255, 255, 255, 255];
        rgba.image = Pixels::new(2, 1, 4, pixels.to_vec()).unwrap();
        let rgba = library.add(rgba).unwrap();
        let png = |work: &Work| std::fs::read(library.image(&work.id).unwrap()).unwrap();
        assert_ne!(png(&gray), png(&rgba));

        let mut copy = rgba.clone();
        copy.id = uuid::Uuid::new_v4().simple().to_string();
        copy.prompt = "imported copy".into();
        let copy = library.import(copy, &png(&rgba)).unwrap();
        let shown = serde_json::to_value(library.get(&copy.id).unwrap()).unwrap();
        assert!(shown.get("exact_pixel_digest").is_none());

        let expected = exact_duplicate_fingerprint::exact_duplicate_fingerprint(2, 1, &pixels);
        assert!(expected.is_some());
        let assert_index = |library: &Library| {
            let index = library.index().unwrap();
            for id in [&gray.id, &rgba.id, &copy.id] {
                let digest: Option<String> = index.as_ref().unwrap().query_row(
                    "SELECT exact_pixel_digest FROM works WHERE id = ?1",
                    [id],
                    |row| row.get(0),
                ).unwrap();
                assert_eq!(digest, expected);
            }
        };
        assert_index(&library);
        drop(library);

        let reopened = Library::new(data.clone());
        assert_index(&reopened);
        drop(reopened);
        std::fs::remove_file(data.join(index::FILE)).unwrap();
        assert_index(&Library::new(data));
    }

    #[test]
    fn generated_and_imported_works_commit_color_with_their_index_rows() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let mut draft = new_work("partly visible red", 1);
        draft.image = Pixels::new(2, 1, 4, vec![255, 0, 0, 96, 0, 0, 0, 0]).unwrap();
        let work = library.add(draft).unwrap();
        let mut copy = work.clone();
        copy.id = uuid::Uuid::new_v4().simple().to_string();
        let bytes = std::fs::read(library.image(&work.id).unwrap()).unwrap();
        let imported = library.import(copy, &bytes).unwrap();
        let guard = library.index().unwrap();
        for id in [work.id, imported.id] {
            let palette: String = guard.as_ref().unwrap().query_row(
                "SELECT color_palette FROM works WHERE id = ?1", [id], |row| row.get(0),
            ).unwrap();
            assert_eq!(serde_json::from_str::<serde_json::Value>(&palette).unwrap(), json!([[255.0, 0.0, 0.0]]));
        }
    }

    #[test]
    fn a_work_is_an_image_with_its_recipe_inside_a_sidecar_and_a_row() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let work = library.add(new_work("A red kite", 7)).unwrap();
        assert!(work.file.ends_with("/0001-a-red-kite.jph"), "{}", work.file);

        let image = library.image(&work.id).unwrap();
        let (_,params,record) = art_media::read_master(std::io::BufReader::new(std::fs::File::open(&image).unwrap()),Some(&work.id)).unwrap();
        assert_eq!(record["recipe"]["seed"],7);
        assert_eq!(params,"A red kite\nSeed: 7");
        let decoder = png::Decoder::new(std::io::Cursor::new(library.export_raster(&work.id,art_media::Format::Png,true).unwrap()));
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
    fn clean_png_uses_the_correct_managed_work_without_altering_its_file() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let mut draft = new_work("private text", 7);
        draft.image = Pixels::new(2, 1, 1, vec![64, 255]).unwrap();
        let work = library.add(draft).unwrap();
        let image = library.image(&work.id).unwrap();
        let before = std::fs::read(&image).unwrap();
        let clean = library.clean_png(&work.id).unwrap();
        let (pixels, shared_text) = files::decode_png(&clean).unwrap();
        assert_eq!((pixels.width, pixels.height, pixels.channels), (2, 1, 1));
        assert_eq!(pixels.data, [64, 255]);
        assert!(shared_text.is_empty());
        assert_eq!(std::fs::read(&image).unwrap(), before);
        assert!(matches!(library.clean_png("missing"), Err(LibraryError::NotFound(_))));

        let different = library.add(new_work("different work", 8)).unwrap();
        std::fs::copy(library.image(&different.id).unwrap(), &image).unwrap();
        assert!(matches!(library.clean_png(&work.id), Err(LibraryError::NotPicture(_))));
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
    fn date_pages_seek_by_timestamp_and_row_number_in_the_filter_scope() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let add = |created_at: i64, project: &str, seed| {
            let mut work = new_work("kite", seed);
            work.project = Some(project.into());
            let id = library.add(work).unwrap().id;
            let guard = library.index().unwrap();
            guard.as_ref().unwrap().execute(
                "UPDATE works SET created_at = ? WHERE id = ?",
                rusqlite::params![created_at, id],
            ).unwrap();
            id
        };
        let first_tie = add(20, "p1", 1);
        let oldest = add(10, "p1", 2);
        let last_tie = add(20, "p1", 3);
        let excluded = add(30, "p2", 4);
        let query = Query { limit: 1, project: Some("p1".into()), ..Default::default() };

        assert_eq!(library.list(&Query { limit: 1, ..Default::default() }).unwrap().works[0].id, excluded);
        let mut cursor = None;
        for expected in [&last_tie, &first_tie, &oldest] {
            let page = library.list_date(&query, cursor.as_deref()).unwrap();
            assert_eq!(page.works.iter().map(|work| &work.id).collect::<Vec<_>>(), [expected]);
            assert_eq!(page.facets.unwrap().total, 3);
            assert_eq!(page.next, None);
            cursor = page.next_cursor.unwrap();
            assert_eq!(cursor.is_none(), expected == &oldest);
            if let Some(token) = cursor.as_deref() {
                let incompatible = Query { project: Some("p2".into()), ..query.clone() };
                assert!(matches!(library.list_date(&incompatible, Some(token)), Err(DatePagingError::Mismatch)));
            }
        }
        assert!(matches!(library.list_date(&query, Some("invalid")), Err(DatePagingError::InvalidCursor)));
    }

    #[test]
    fn sorted_pages_keep_the_filtered_order_after_each_boundary_is_deleted() {
        let root = tempfile::tempdir().unwrap();
        let filters = Query {
            limit: 1,
            project: Some("p1".into()),
            model: vec!["mock".into(), "other".into(), "mock".into()],
            ..Default::default()
        };
        let equivalent = Query { model: vec!["other".into(), "mock".into()], ..filters.clone() };
        let different = Query { project: Some("p2".into()), ..filters.clone() };
        for (order, expected) in [
            (SortOrder::Date, ["c", "a", "b", "d", "e"]),
            (SortOrder::Rating, ["c", "a", "e", "b", "d"]),
            (SortOrder::Name, ["c", "b", "e", "d", "a"]),
            (SortOrder::Size, ["a", "c", "b", "e", "d"]),
            (SortOrder::LastViewed, ["c", "a", "d", "e", "b"]),
        ] {
            let data = tempfile::tempdir_in(root.path()).unwrap();
            let library = Library::new(data.path().to_owned());
            {
                let guard = library.index().unwrap();
                guard.as_ref().unwrap().execute_batch(
                    r#"INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed,
                                          project, favorite, disliked, last_viewed_at)
                       VALUES ('a', 20, 'z/é.png', 4294967294, 4294967294, '', 'create', 'mock', 0, 'p1', 1, 0, 100),
                              ('b', 10, 'm/a".png', 4294967295, 4294967293, '', 'create', 'mock', 0, 'p1', 0, 0, NULL),
                              ('c', 20, 'z/a".png', 4294967293, 4294967295, '', 'create', 'mock', 0, 'p1', 1, 0, 100),
                              ('d',  5, 'b/é.png', 1, 1, '', 'create', 'mock', 0, 'p1', 0, 1, 90),
                              ('e',  3, 'a/z.png', 2, 3, '', 'create', 'mock', 0, 'p1', 0, 0, NULL),
                              ('excluded', 30, 'a/0.png', 4294967295, 4294967295, '', 'create', 'mock', 0, 'p2', 1, 0, 300);"#,
                ).unwrap();
            }
            let random = RandomOrder::for_query(&filters, 3, None).ok().unwrap();
            let random_token = library.query_works(&filters, Some(&random), false).unwrap().unwrap().next_cursor.unwrap().unwrap();
            assert!(matches!(
                library.list_date(&filters, Some(&random_token)), Err(DatePagingError::InvalidCursor)
            ));
            assert!(matches!(
                RandomOrder::for_query(&filters, 4, Some(&random_token)), Err(RandomPagingError::Mismatch)
            ));
            assert!(matches!(
                library.list_sorted(&filters, order, Some(&random_token)), Err(DatePagingError::Mismatch)
            ));
            assert!(matches!(
                library.list_sorted(&filters, order, Some("!")), Err(DatePagingError::InvalidCursor)
            ));

            let mut cursor = None;
            for (position, id) in expected.into_iter().enumerate() {
                let query = if position == 0 { &filters } else { &equivalent };
                let page = library.list_sorted(query, order, cursor.as_deref()).unwrap();
                assert_eq!(page.works.iter().map(|work| work.id.as_str()).collect::<Vec<_>>(), [id], "{order:?}");
                assert_eq!(page.facets.unwrap().total, 5 - position as u64);
                assert_eq!(page.next, None);
                cursor = page.next_cursor.unwrap();
                assert_eq!(cursor.is_some(), position < 4);
                if let Some(token) = cursor.as_deref() {
                    let other_order = if order == SortOrder::Date { SortOrder::Rating } else { SortOrder::Date };
                    assert!(matches!(
                        library.list_sorted(query, other_order, Some(token)), Err(DatePagingError::Mismatch)
                    ));
                    assert!(matches!(
                        library.list_sorted(&different, order, Some(token)), Err(DatePagingError::Mismatch)
                    ));
                    assert!(matches!(
                        RandomOrder::for_query(query, 3, Some(token)), Err(RandomPagingError::InvalidCursor)
                    ));
                }
                let guard = library.index().unwrap();
                index::remove(guard.as_ref().unwrap(), id).unwrap();
            }
        }
    }

    #[test]
    fn mark_viewed_uses_service_time_and_refuses_unknown_work() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let work = library.add(new_work("kite", 1)).unwrap();
        let before = crate::platform::time::unix_seconds() as i64;
        library.mark_viewed(&work.id).unwrap();
        let after = crate::platform::time::unix_seconds() as i64;
        assert_eq!(library.mark_viewed("missing"), Err(LibraryError::NotFound("missing".into())));
        let guard = library.index().unwrap();
        let stored: i64 = guard.as_ref().unwrap().query_row(
            "SELECT last_viewed_at FROM works WHERE id = ?", [&work.id], |row| row.get(0),
        ).unwrap();
        assert!((before..=after).contains(&stored));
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
        assert!(thumb.file_name().unwrap().to_str().unwrap().starts_with(&format!("{}-192-", work.id)));
        assert_eq!(thumb.extension().unwrap(), "webp");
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

    #[test]
    fn a_schema_three_index_is_backed_up_and_both_prompts_are_backfilled() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("legacy");
        let source = Library::new(root.path().join("source"));
        let mut new = new_work("cat", 1);
        new.recipe["negative"] = json!("kitten");
        let cat = source.add(new).unwrap();
        let dog = source.add(new_work("dog", 2)).unwrap();
        for work in [&cat, &dog] {
            let sidecar = files::sidecar_of(&data.join("works").join(&work.file));
            std::fs::create_dir_all(sidecar.parent().unwrap()).unwrap();
            std::fs::copy(files::sidecar_of(&source.image(&work.id).unwrap()), &sidecar).unwrap();
        }

        let old = Connection::open(data.join(index::FILE)).unwrap();
        assert_eq!(old.query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0)).unwrap(), "wal");
        old.execute_batch(
            "CREATE TABLE works (
                n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
                file TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, prompt TEXT NOT NULL, operation TEXT NOT NULL,
                model TEXT NOT NULL, seed INTEGER NOT NULL, parent TEXT, task TEXT, project TEXT, favorite INTEGER NOT NULL DEFAULT 0,
                disliked INTEGER NOT NULL DEFAULT 0, purpose TEXT);
             CREATE INDEX works_task ON works(task);
             CREATE INDEX works_project ON works(project);
             PRAGMA user_version = 3;",
        )
        .unwrap();
        for (work, favorite) in [(&cat, true), (&dog, false)] {
            old.execute(
                "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, favorite)
                 VALUES (?1, 1, ?2, 16, 8, ?3, 'create', 'mock', ?4, ?5)",
                rusqlite::params![work.id, work.file, work.prompt, work.origin.seed as i64, favorite],
            )
            .unwrap();
        }

        let library = Library::new(data.clone());
        let all = library.list(&Query { limit: 9, ..Default::default() }).unwrap();
        assert_eq!(all.works.iter().map(|work| work.id.as_str()).collect::<Vec<_>>(), [&dog.id, &cat.id]);
        for (text, id) in [("dog", &dog.id), ("cat kit", &cat.id)] {
            let page = library.list(&Query { limit: 9, text: Some(text.into()), ..Default::default() }).unwrap();
            assert_eq!(page.works.iter().map(|work| &work.id).collect::<Vec<_>>(), [id]);
        }
        assert!(all.works[1].favorite);
        let backup = Connection::open_with_flags(data.join(format!("{}.schema-3.bak", index::FILE)), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert_eq!(backup.query_row("PRAGMA user_version", [], |row| row.get::<_, i32>(0)).unwrap(), 3);
        assert_eq!(backup.query_row("SELECT COUNT(*) FROM works", [], |row| row.get::<_, i64>(0)).unwrap(), 2);
        assert_eq!(old.query_row("PRAGMA user_version", [], |row| row.get::<_, i32>(0)).unwrap(), 15);
        assert_eq!(old.query_row("SELECT SUM(kept) FROM works", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
        let legacy_digests: i64 = old.query_row("SELECT COUNT(exact_pixel_digest) FROM works", [], |row| row.get(0)).unwrap();
        assert_eq!(legacy_digests, 0);
    }

    #[test]
    fn updating_marking_and_removing_a_work_keep_its_search_terms_in_sync() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let mut new = new_work("cat", 1);
        new.recipe["negative"] = json!("kitten");
        let mut work = library.add(new).unwrap();
        let query = |text: &str| Query { limit: 9, text: Some(text.into()), ..Default::default() };
        assert_eq!(library.list(&query("cat kit")).unwrap().works.len(), 1);

        work.prompt = "dog".into();
        work.recipe["negative"] = json!("rabbit");
        {
            let guard = library.index().unwrap();
            index::upsert(guard.as_ref().unwrap(), &work, None, None).unwrap();
        }
        assert!(library.list(&query("cat")).unwrap().works.is_empty());
        assert!(library.list(&query("kit")).unwrap().works.is_empty());
        library.mark(&work.id, Some(true), None).unwrap();
        let page = library.list(&query("dog rab")).unwrap();
        assert_eq!(page.works.len(), 1);
        assert!(page.works[0].favorite);
        {
            let guard = library.index().unwrap();
            let conn = guard.as_ref().unwrap();
            index::remove(conn, &work.id).unwrap();
            let indexed: i64 = conn.query_row("SELECT COUNT(*) FROM works_text WHERE works_text MATCH 'rabbit'", [], |row| row.get(0)).unwrap();
            assert_eq!(indexed, 0);
        }
        assert!(library.list(&query("dog rab")).unwrap().works.is_empty());
    }
}
