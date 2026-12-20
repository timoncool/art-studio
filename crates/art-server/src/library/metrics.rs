//! Bounded technical measurements, not a learned aesthetic rating.
use super::*;
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Metrics {
    version: u8,
    pub(super) detail: u8,
    brightness: u8,
    saturation: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) score: Option<u8>,
    pub(super) tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) prompt_tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    semantic: Option<Semantic>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) detector: Option<serde_json::Value>,
    /// Reports of every preset scanned for this work, keyed by preset id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) detectors: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) artifacts: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Semantic {
    model: String,
    score: u8,
    tags: Vec<String>,
}

impl Metrics {
    pub(super) fn embedded_review(&self) -> Option<serde_json::Value> {
        self.semantic.as_ref().map(|review| serde_json::json!(review))
    }

    pub(super) fn visual_score(&self) -> Option<u8> {
        self.semantic.as_ref().map(|s| s.score).filter(|&s| s <= 100)
    }

    pub(super) fn artifact_flags(&self) -> Option<String> {
        (!self.artifacts.is_empty()).then(|| serde_json::to_string(&self.artifacts).unwrap_or_else(|_| "[]".into()))
    }

    pub(super) fn indexed_tags(&self) -> String {
        let mut tags = self.tags.clone();
        if let Some(review) = &self.semantic { tags.extend(review.tags.iter().cloned()); }
        let reports = detector_reports(self.detector.as_ref(), self.detectors.as_ref());
        add_detector_tags(&reports, &mut tags);
        serde_json::json!({"studio_tags":1, "image":tags, "prompt":self.prompt_tags}).to_string()
    }
}

/// Reports stored either as the legacy single report or as the per-preset map.
pub(super) fn detector_reports<'a>(single: Option<&'a serde_json::Value>, map: Option<&'a serde_json::Value>) -> Vec<&'a serde_json::Value> {
    let mut reports: Vec<&serde_json::Value> = map.and_then(|value| value.as_object())
        .map(|map| map.values().filter(|value| value.is_object()).collect())
        .unwrap_or_default();
    if reports.is_empty() {
        if let Some(single) = single.filter(|value| value.is_object()) { reports.push(single); }
    }
    reports
}

// Early Library reports merged every vocabulary from the shared 2026.11.2
// matrix. Project only those reports: a custom label can have any name,
// including one also present in a non-Studio vocabulary. Never use the
// current preset, a word blacklist, or the safety rating to reclassify it.
fn legacy_library(report: &serde_json::Value) -> bool {
    report["labels_version"] == "2026.11.2" && report["preset"] == "library"
        && report.get("tag_vocabulary").is_none()
}

fn studio_hit(hit: &serde_json::Value) -> bool {
    matches!((hit["facet"].as_str(), hit["tag"].as_str()),
        (Some("quality"), Some("weird"))
        | (Some("style"), Some("anime" | "comic" | "watercolor" | "sketch" | "poster"))
        | (Some("content"), Some("portrait" | "landscape" | "city" | "architecture" | "vehicle"))
        | (Some("genre"), Some("cyberpunk"))
    )
}

impl super::Work {
    /// Only on the response copy, never the sidecar used by saves or exports.
    pub(crate) fn project_studio_tags(&mut self) {
        fn project(report: &mut serde_json::Value) {
            if legacy_library(report) {
                if let Some(tags) = report.get_mut("tags").and_then(serde_json::Value::as_array_mut) {
                    tags.retain(studio_hit);
                }
            }
        }
        fn reports(single: &mut Option<serde_json::Value>, map: &mut Option<serde_json::Value>) {
            if let Some(report) = single { project(report); }
            if let Some(map) = map.as_mut().and_then(serde_json::Value::as_object_mut) {
                for report in map.values_mut() { project(report); }
            }
        }
        reports(&mut self.detector, &mut self.detectors);
        if let Some(metrics) = &mut self.metrics {
            reports(&mut metrics.detector, &mut metrics.detectors);
        }
    }

    /// Remove only keys proven to originate solely from a foreign auto-hit.
    /// Preserve reviews, custom sets, technical and prompt tags, unknown fields.
    pub(super) fn migrate_studio_tags(&self, indexed: &mut serde_json::Value) {
        let mut keep = Vec::new();
        let mut obsolete = Vec::new();
        let mut inspect = |reports: Vec<&serde_json::Value>| {
            add_detector_tags(&reports, &mut keep);
            for report in reports {
                if !legacy_library(report) { continue; }
                if let Some(tags) = report["tags"].as_array() {
                    for hit in tags.iter().filter(|tag| !studio_hit(tag)) {
                        if let Some(key) = hit["tag"].as_str() { obsolete.push(key.trim().to_lowercase()); }
                    }
                }
            }
        };
        inspect(detector_reports(self.detector.as_ref(), self.detectors.as_ref()));
        if let Some(metrics) = &self.metrics {
            inspect(detector_reports(metrics.detector.as_ref(), metrics.detectors.as_ref()));
            keep.extend(metrics.tags.iter().cloned());
            if let Some(review) = &metrics.semantic { keep.extend(review.tags.iter().cloned()); }
        }
        if let Some(tags) = indexed.get_mut("image").and_then(serde_json::Value::as_array_mut) {
            tags.retain(|value| !value.as_str().is_some_and(|key| {
                obsolete.iter().any(|item| item == key) && !keep.iter().any(|item| item == key)
            }));
            indexed["studio_tags"] = serde_json::json!(1);
        }
    }
}

fn add_detector_tags(reports: &[&serde_json::Value], tags: &mut Vec<String>) {
    for detector in reports {
        if let Some(found) = detector["tags"].as_array() {
            let project = legacy_library(detector);
            for entry in found {
                if project && !studio_hit(entry) { continue; }
                if let Some(tag) = entry["tag"].as_str() {
                    let tag = tag.trim().to_lowercase();
                    if !tag.is_empty() && tag.len() <= 80 && tag.chars().all(|c| c.is_alphanumeric() || " -_.".contains(c)) && !tags.contains(&tag) {
                        tags.push(tag);
                    }
                }
            }
        }
    }
}

/// Summary over every stored preset: highest rating level, union of categories and best quality.
pub(super) fn detector_summary_over(reports: &[&serde_json::Value]) -> (Option<i64>, Option<String>, Option<i64>) {
    let mut level: Option<i64> = None;
    let mut quality: Option<i64> = None;
    let mut categories: Vec<String> = Vec::new();
    for report in reports {
        let (report_level, report_categories, report_quality) = detector_summary(report);
        if let Some(value) = report_level { level = Some(level.map_or(value, |old| old.max(value))); }
        if let Some(value) = report_quality { quality = Some(quality.map_or(value, |old| old.max(value))); }
        if let Some(names) = report_categories.and_then(|text| serde_json::from_str::<Vec<String>>(&text).ok()) {
            for name in names { if !categories.contains(&name) { categories.push(name); } }
        }
    }
    let categories = (!reports.is_empty()).then(|| serde_json::to_string(&categories).unwrap_or_else(|_| "[]".into()));
    (level, categories, quality)
}

pub(super) fn detector_artifacts_over(reports: &[&serde_json::Value]) -> Vec<String> {
    let mut flags = Vec::new();
    for report in reports { flags.extend(detector_artifacts(report)); }
    normalize_artifacts(&mut flags);
    flags
}

const ARTIFACT_ORDER: [&str; 8] = ["overexposed", "underexposed", "oversaturated", "blurry", "noisy", "artifacts", "low_contrast", "weird"];

fn normalize_artifacts(flags: &mut Vec<String>) {
    flags.retain(|flag| ARTIFACT_ORDER.contains(&flag.as_str()));
    flags.sort_by_key(|flag| ARTIFACT_ORDER.iter().position(|known| known == flag).unwrap_or(usize::MAX));
    flags.dedup();
}

/// Visual defects from Lumina v2 (`defects`: blur, noise, artifacts, exposure, contrast, color;
/// `attrs`: brightness, colorfulness, contrast, noisiness, sharpness) and the MOS score.
pub(super) fn detector_artifacts(report: &serde_json::Value) -> Vec<String> {
    let Some(quality) = report.get("quality").filter(|value| value.is_object()) else { return Vec::new(); };
    let defect = |index: usize| quality.get("defects").and_then(|v| v.get(index)).and_then(|v| v.as_f64());
    let attr = |index: usize| quality.get("attrs").and_then(|v| v.get(index)).and_then(|v| v.as_f64());
    let mut flags = Vec::new();
    if defect(0).is_some_and(|v| v >= 0.55) || attr(4).is_some_and(|v| v <= 30.0) { flags.push("blurry".into()); }
    if defect(1).is_some_and(|v| v >= 0.45) { flags.push("noisy".into()); }
    if defect(2).is_some_and(|v| v >= 0.45) { flags.push("artifacts".into()); }
    let exposure = defect(3).is_some_and(|v| v >= 0.55);
    let brightness = attr(0);
    if brightness.is_some_and(|v| v >= 65.0) || (exposure && brightness.is_none_or(|v| v >= 45.0)) {
        flags.push("overexposed".into());
    } else if brightness.is_some_and(|v| v <= 20.0) || exposure {
        flags.push("underexposed".into());
    }
    if defect(4).is_some_and(|v| v >= 0.55) { flags.push("low_contrast".into()); }
    if quality.get("mos").and_then(|v| v.as_f64()).is_some_and(|mos| mos <= 35.0) { flags.push("weird".into()); }
    if attr(1).is_some_and(|v| v >= 62.0) { flags.push("oversaturated".into()); }
    normalize_artifacts(&mut flags);
    flags
}

/// Rating bucket (0 safe, 1 sensitive, 2 mature, 3 explicit), JSON list of detected categories and
/// rounded quality score (0..100) for the index.
pub(super) fn detector_summary(report: &serde_json::Value) -> (Option<i64>, Option<String>, Option<i64>) {
    let level = report.get("nsfw").and_then(|nsfw| {
        if !nsfw.is_object() { return None; }
        let value = |key: &str| nsfw.get(key).and_then(|v| v.as_f64()).unwrap_or(0.0);
        let (light, medium, explicit) = (value("light"), value("medium"), value("explicit"));
        if value("safe") + light + medium + explicit <= 0.0 { return None; }
        Some(if explicit >= 0.5 { 3 } else if medium + explicit >= 0.5 { 2 } else if light + medium + explicit >= 0.3 { 1 } else { 0 })
    });
    let categories = report.get("categories").and_then(|value| value.as_array()).map(|items| {
        let names: Vec<&str> = items.iter()
            .filter(|entry| entry.get("detected").and_then(|v| v.as_bool()) == Some(true))
            .filter_map(|entry| entry.get("category").and_then(|v| v.as_str()))
            .collect();
        serde_json::to_string(&names).unwrap_or_else(|_| "[]".into())
    });
    let quality = report.get("quality").and_then(|quality| quality.get("mos")).and_then(|value| value.as_f64())
        .map(|mos| mos.round().clamp(0.0, 100.0) as i64);
    (level, categories, quality)
}

pub(super) fn index_reports(
    conn: &Connection,
    id: &str,
    metrics: Option<&Metrics>,
    reports: &[&serde_json::Value],
) -> Result<bool, LibraryError> {
    let (level, categories, quality) = detector_summary_over(reports);
    let mut flags = metrics.map(|m| technical_flags(m.brightness, m.saturation, m.detail)).unwrap_or_default();
    flags.extend(detector_artifacts_over(reports));
    normalize_artifacts(&mut flags);
    let tags = if let Some(metrics) = metrics {
        metrics.indexed_tags()
    } else {
        let mut tags = Vec::new();
        add_detector_tags(reports, &mut tags);
        serde_json::json!({"studio_tags":1, "image":tags, "prompt":[]}).to_string()
    };
    conn.execute("UPDATE works SET metric_tags = ?1, detector_level = ?2, detector_categories = ?3,
        quality_score = ?4, artifact_flags = ?5 WHERE id = ?6",
        rusqlite::params![tags, level, categories, quality, serde_json::json!(flags).to_string(), id]).map_err(index::failed)?;
    let embedding = reports.iter().find_map(|report| {
        let values = report.get("embedding")?.as_array()?;
        if values.is_empty() { return None; }
        let mut bytes = Vec::with_capacity(values.len() * 4);
        for value in values {
            let v = value.as_f64()? as f32;
            if !v.is_finite() { return None; }
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        Some(bytes)
    });
    if let Some(vector) = embedding {
        conn.execute("INSERT OR REPLACE INTO detector_vectors (work_id, vector) VALUES (?, ?)",
            rusqlite::params![id, vector]).map_err(index::failed)?;
        Ok(true)
    } else {
        conn.execute("DELETE FROM detector_vectors WHERE work_id = ?", [id]).map_err(index::failed)?;
        Ok(false)
    }
}

impl Library {
    pub(crate) fn watch_measured(&self, notify: impl Fn(&str) + Send + Sync + 'static) {
        assert!(self.on_measured.set(Box::new(notify)).is_ok());
    }

    /// Called for every newly saved work, independently of image metrics.
    pub(crate) fn watch_added(&self, notify: impl Fn(&str) + Send + Sync + 'static) {
        assert!(self.on_added.set(Box::new(notify)).is_ok());
    }

    /// The generated original never changes. A late review updates the companion JSON and tag index.
    pub(crate) fn save_semantic_review(&self, id: &str, model: String, score: u8, tags: Vec<String>) -> Result<(), LibraryError> {
        if score > 100 || model.is_empty() || tags.is_empty() || tags.len() > 24 {
            return Err(LibraryError::Io("invalid semantic review".into()));
        }
        let mut normalized = Vec::new();
        for tag in tags {
            let tag = tag.trim().to_lowercase();
            if tag.is_empty() || tag.len() > 80 || !tag.chars().all(|c| c.is_alphanumeric() || " -_".contains(c)) {
                return Err(LibraryError::Io("invalid visual tag".into()));
            }
            if !normalized.contains(&tag) { normalized.push(tag); }
        }
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let path = files::sidecar_of(&self.image_of(conn, id)?);
        let original = std::fs::read(&path).map_err(|err| io(&path, err))?;
        let mut row: serde_json::Value = serde_json::from_slice(&original).map_err(|err| io(&path, err))?;
        if row["id"] != id || !row["metrics"].is_object() || !row["metrics"]["semantic"].is_null() {
            return Err(LibraryError::Io("missing or stale metrics".into()));
        }
        let mut metrics: Metrics = serde_json::from_value(row["metrics"].clone()).map_err(|err| io(&path,err))?;
        metrics.semantic = Some(Semantic { model, score, tags: normalized });
        row["metrics"]["semantic"] = serde_json::json!(metrics.semantic);
        let bytes = serde_json::to_vec_pretty(&row).map_err(|err| io(&path, err))?;
        let tx = conn.unchecked_transaction().map_err(index::failed)?;
        tx.execute("UPDATE works SET metric_tags = ?, visual_score = ? WHERE id = ?", rusqlite::params![metrics.indexed_tags(), score, id]).map_err(index::failed)?;
        crate::platform::fs::write_atomic(&path, &bytes).map_err(LibraryError::Io)?;
        if let Err(err) = tx.commit() {
            crate::platform::fs::write_atomic(&path, &original).map_err(LibraryError::Io)?;
            return Err(index::failed(err));
        }
        Ok(())
    }

    /// Stores a detector report in the companion JSON and refreshes indexed tags.
    #[cfg(test)]
    pub(crate) fn save_detector(&self, id: &str, report: serde_json::Value) -> Result<(), LibraryError> {
        let preset = report.get("preset").and_then(|value| value.as_str()).unwrap_or("library").to_string();
        self.save_detector_reports(id, vec![(preset, report)])
    }

    /// Stores one report per active preset, keeping earlier reports of other presets, and refreshes the index summary.
    pub(crate) fn save_detector_reports(&self, id: &str, reports: Vec<(String, serde_json::Value)>) -> Result<(), LibraryError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let path = files::sidecar_of(&self.image_of(conn, id)?);
        let original = std::fs::read(&path).map_err(|err| io(&path, err))?;
        let mut row: serde_json::Value = serde_json::from_slice(&original).map_err(|err| io(&path, err))?;
        if row["id"] != id {
            return Err(LibraryError::Io("missing work for detector".into()));
        }
        let has_metrics = row["metrics"].is_object();
        let (old_single, old_map) = if has_metrics {
            (row["metrics"]["detector"].is_object().then(|| row["metrics"]["detector"].clone()),
             row["metrics"]["detectors"].as_object().map(|map| serde_json::Value::Object(map.clone())))
        } else {
            (row["detector"].is_object().then(|| row["detector"].clone()),
             row["detectors"].as_object().map(|map| serde_json::Value::Object(map.clone())))
        };
        let mut map = old_map.and_then(|value| value.as_object().cloned()).unwrap_or_default();
        if map.is_empty() {
            if let Some(single) = &old_single {
                let preset = single.get("preset").and_then(|value| value.as_str()).unwrap_or("library").to_string();
                map.insert(preset, single.clone());
            }
        }
        let primary_report = reports.first().map(|(_, report)| report.clone());
        for (preset, report) in &reports { map.insert(preset.clone(), report.clone()); }
        let map_value = serde_json::Value::Object(map);
        let report_refs: Vec<&serde_json::Value> = map_value.as_object().map(|map| map.values().collect()).unwrap_or_default();
        let metrics = if has_metrics {
            let mut metrics: Metrics = serde_json::from_value(row["metrics"].clone()).map_err(|err| io(&path, err))?;
            metrics.detectors = Some(map_value.clone());
            if let Some(primary) = &primary_report { metrics.detector = Some(primary.clone()); }
            metrics.artifacts = technical_flags(metrics.brightness, metrics.saturation, metrics.detail);
            metrics.artifacts.extend(detector_artifacts_over(&report_refs));
            normalize_artifacts(&mut metrics.artifacts);
            row["metrics"]["detector"] = metrics.detector.clone().unwrap_or(serde_json::Value::Null);
            row["metrics"]["detectors"] = map_value.clone();
            row["metrics"]["artifacts"] = serde_json::json!(metrics.artifacts);
            Some(metrics)
        } else {
            row["detectors"] = map_value.clone();
            if let Some(primary) = &primary_report { row["detector"] = primary.clone(); }
            None
        };
        let bytes = serde_json::to_vec_pretty(&row).map_err(|err| io(&path, err))?;
        let tx = conn.unchecked_transaction().map_err(index::failed)?;
        index_reports(&tx, id, metrics.as_ref(), &report_refs)?;
        crate::platform::fs::write_atomic(&path, &bytes).map_err(LibraryError::Io)?;
        if let Err(err) = tx.commit() {
            crate::platform::fs::write_atomic(&path, &original).map_err(LibraryError::Io)?;
            return Err(index::failed(err));
        }
        Ok(())
    }

    /// Every work id in the library, oldest first.
    pub(crate) fn all_ids(&self) -> Result<Vec<String>, LibraryError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let mut statement = conn.prepare("SELECT id FROM works ORDER BY created_at, id").map_err(index::failed)?;
        let ids: Vec<String> = statement.query_map([], |row| row.get::<_, String>(0)).map_err(index::failed)?
            .collect::<Result<_, _>>().map_err(index::failed)?;
        Ok(ids)
    }

    /// A prior run of a different preset does not cover a newly enabled vocabulary.
    pub(crate) fn undetected_ids(&self, active: &[&str]) -> Result<Vec<String>, LibraryError> {
        let mut missing = Vec::new();
        for id in self.all_ids()? {
            let path = {
                let guard = self.index()?;
                let conn = guard.as_ref().expect("opened above");
                let Some(file) = index::file_of(conn, &id)? else { continue; };
                files::sidecar_of(&self.works().join(file))
            };
            let Ok(text) = std::fs::read(&path) else { missing.push(id); continue; };
            let Ok(row) = serde_json::from_slice::<serde_json::Value>(&text) else { missing.push(id); continue; };
            let detected = active.iter().all(|&preset| {
                [&row, &row["metrics"]].into_iter().any(|metadata| {
                    let single = &metadata["detector"];
                    metadata["detectors"][preset].is_object()
                        || (single.is_object() && single["preset"].as_str().unwrap_or("library") == preset)
                })
            });
            if !detected { missing.push(id); }
        }
        Ok(missing)
    }

    /// Fills `detector_vectors` from companion JSON reports saved before the vector table existed.
    pub(crate) fn backfill_detector_vectors(&self) -> Result<usize, LibraryError> {
        let ids = {
            let guard = self.index()?;
            let conn = guard.as_ref().expect("opened above");
            let mut statement = conn.prepare("SELECT id FROM works WHERE NOT EXISTS
                (SELECT 1 FROM detector_vectors WHERE work_id = works.id)").map_err(index::failed)?;
            let rows = statement.query_map([], |row| row.get::<_, String>(0)).map_err(index::failed)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(index::failed)?
        };
        let mut added = 0;
        for id in ids {
            let guard = self.index()?;
            let conn = guard.as_ref().expect("opened above");
            let Some(file) = index::file_of(conn, &id)? else { continue; };
            let Ok(work) = files::read_sidecar(&files::sidecar_of(&self.works().join(&file))) else { continue; };
            if work.id != id || work.file != file { continue; }
            let single = work.metrics.as_ref().and_then(|m| m.detector.as_ref()).or(work.detector.as_ref());
            let map = work.metrics.as_ref().and_then(|m| m.detectors.as_ref()).or(work.detectors.as_ref());
            let reports = detector_reports(single, map);
            if reports.is_empty() { continue; }
            let tx = conn.unchecked_transaction().map_err(index::failed)?;
            if index_reports(&tx, &id, work.metrics.as_ref(), &reports)? { added += 1; }
            tx.commit().map_err(index::failed)?;
        }
        Ok(added)
    }

    /// Works nearest to a free-text detector embedding, filtered by the same query clauses.
    pub(crate) fn semantic_search(
        &self,
        query: &Query,
        target: &[f32],
        with_facets: bool,
    ) -> Result<Result<Page, ColorIndexing>, LibraryError> {
        self.with_work_colors(query, with_facets, false, |conn| {
            let works = index::semantic_list(conn, query, target, query.limit as usize)?;
            let facets = with_facets.then(|| index::cached_facets(conn, query, &self.palette_cache)).transpose()?;
            Ok(Page { works, next: None, next_cursor: None, facets })
        })
    }

    /// Nearest works by the detector vector stored in the index (cosine, descending).
    pub(crate) fn detector_similar(&self, id: &str, limit: usize) -> Result<Vec<(String, f32, Option<u8>)>, LibraryError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let read = |blob: Vec<u8>| -> Vec<f32> { blob.as_chunks::<4>().0.iter().map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect() };
        let target: Vec<f32> = match conn.query_row("SELECT vector FROM detector_vectors WHERE work_id = ?", [id], |row| row.get::<_, Vec<u8>>(0)) {
            Ok(blob) => read(blob),
            Err(rusqlite::Error::QueryReturnedNoRows) => return Err(LibraryError::NotFound(id.to_string())),
            Err(error) => return Err(index::failed(error)),
        };
        let mut statement = conn.prepare("SELECT v.work_id, v.vector, w.detector_level FROM detector_vectors v JOIN works w ON w.id = v.work_id WHERE v.work_id <> ?").map_err(index::failed)?;
        let rows = statement.query_map([id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?, row.get::<_, Option<u8>>(2)?))).map_err(index::failed)?;
        let norm = |v: &[f32]| v.iter().map(|x| x * x).sum::<f32>().sqrt();
        let nt = norm(&target);
        let mut ranked = Vec::new();
        for row in rows {
            let (other, blob, level) = row.map_err(index::failed)?;
            let vector = read(blob);
            if vector.len() != target.len() || nt <= 0.0 { continue; }
            let no = norm(&vector);
            if no <= 0.0 { continue; }
            let dot: f32 = target.iter().zip(&vector).map(|(a, b)| a * b).sum();
            ranked.push((other, dot / (nt * no), level));
        }
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
        ranked.truncate(limit);
        Ok(ranked)
    }

}
fn technical_flags(brightness: u8, saturation: u8, detail: u8) -> Vec<String> {
    let mut artifacts = Vec::new();
    if brightness >= 205 {
        artifacts.push("overexposed".into());
    } else if brightness <= 35 {
        artifacts.push("underexposed".into());
    }
    if saturation >= 130 { artifacts.push("oversaturated".into()); }
    if detail <= 3 { artifacts.push("blurry".into()); }
    normalize_artifacts(&mut artifacts);
    artifacts
}

pub(super) fn measure(p: &Pixels, prompt: &str) -> Option<Metrics> {
    let c = p.channels as usize;
    if !matches!(c, 1 | 3 | 4) || p.width == 0 || p.height == 0 {
        return None;
    }
    let sample = |x: u32, y: u32| {
        let pos = (y as usize * p.width as usize + x as usize) * c;
        let v = p.data.get(pos..pos + c)?;
        if c == 4 && v[3] == 0 {
            return None;
        }
        let (r, g, b) = if c == 1 {
            (v[0], v[0], v[0])
        } else {
            (v[0], v[1], v[2])
        };
        let l = ((54 * r as u32 + 183 * g as u32 + 19 * b as u32) >> 8) as u8;
        Some((l, r.max(g).max(b) - r.min(g).min(b)))
    };
    let (mut n, mut lum, mut sat, mut edges, mut pairs) = (0u64, 0u64, 0u64, 0u64, 0u64);
    let mut squares = 0u64;
    for y in (0..p.height).step_by(p.height.div_ceil(128) as usize) {
        for x in (0..p.width).step_by(p.width.div_ceil(128) as usize) {
            let Some((l, s)) = sample(x, y) else { continue };
            n += 1;
            lum += l as u64;
            squares += u64::from(l).pow(2);
            sat += s as u64;
            for (a, b) in [(x + 1, y), (x, y + 1)] {
                if a < p.width && b < p.height {
                    if let Some((other, _)) = sample(a, b) {
                        edges += l.abs_diff(other) as u64;
                        pairs += 1;
                    }
                }
            }
        }
    }
    if n == 0 {
        return None;
    }
    let brightness = (lum / n) as u8;
    let saturation = (sat / n) as u8;
    let detail = (100 * edges / (255 * pairs.max(1))) as u8;
    let mut tags = vec![];
    if brightness < 64 {
        tags.push("dark".into())
    } else if brightness > 191 {
        tags.push("bright".into())
    }
    if saturation < 8 {
        tags.push("monochrome".into())
    } else if saturation > 96 {
        tags.push("colorful".into())
    }
    // Tonal spread and local contrast are technical properties, not an aesthetic judgement.
    let spread = ((squares * n - lum * lum) as f64).sqrt() / n as f64;
    let score = (50.0 * (spread / 64.0).min(1.0) + 50.0 * (detail as f64 / 12.0).min(1.0)).round() as u8;
    let mut prompt_tags = Vec::new();
    for part in prompt.split([',', ';', '，', '、', '\n']).take(64) {
        let tag = part.trim().to_lowercase();
        if !tag.is_empty() && tag.len() <= 80 && tag.split_whitespace().count() <= 4
            && tag.chars().all(|c| c.is_alphanumeric() || " -_".contains(c))
            && !prompt_tags.contains(&tag) {
            prompt_tags.push(tag);
        }
        if prompt_tags.len() == 16 { break; }
    }
    let artifacts = technical_flags(brightness, saturation, detail);
    Some(Metrics {
        version: 3,
        semantic: None,
        detector: None,
        detectors: None,
        artifacts,
        score: Some(score),
        prompt_tags,
        detail,
        brightness,
        saturation,
        tags,
    })
}
#[test]
fn semantic_review_is_separate_from_technical_metrics_and_survives_reindexing() {
    let root = tempfile::tempdir().unwrap();
    let lib = Library::new(root.path().join("data"));
    let (sent, received) = std::sync::mpsc::channel();
    lib.watch_measured(move |id| sent.send(id.to_string()).unwrap());
    lib.add(super::tests::new_work("off", 1)).unwrap();
    assert!(received.try_recv().is_err());
    crate::engines::selection::set_selection(&root.path().join("models"), "image_metrics", "on").unwrap();
    let work = lib.add(super::tests::new_work("landscape", 2)).unwrap();
    let id = received.try_recv().unwrap();
    assert_eq!(id, work.id);
    let path = lib.image(&id).unwrap();
    let before = std::fs::read(&path).unwrap();
    let tags = vec!["Oak tree".into(), "oak tree".into()];
    assert!(lib.save_semantic_review(&id, "test-model".into(), 101, tags.clone()).is_err());
    assert!(lib.save_semantic_review(&id, "test-model".into(), 35, vec![]).is_err());
    lib.save_semantic_review(&id, "test-model".into(), 35, tags).unwrap();
    index::rescan(lib.index().unwrap().as_ref().unwrap(), &lib.works()).unwrap();
    let after = lib.get(&id).unwrap().work.metrics.unwrap();
    assert_eq!(after.score, work.metrics.unwrap().score);
    assert_eq!(after.semantic.as_ref().unwrap().score, 35);
    assert_eq!(after.semantic.as_ref().unwrap().tags, ["oak tree"]);
    assert_eq!(std::fs::read(path).unwrap(), before);
    let query = Query { limit: 2, metric_tag: Some("oak tree".into()), ..Default::default() };
    assert_eq!(lib.list(&query).unwrap().works[0].id, id);
}

#[test]
fn detail_is_opt_in_preserved_and_sorted() {
    let temp = tempfile::tempdir().unwrap();
    let lib = Library::new(temp.path().join("data"));
    let old = lib.add(super::tests::new_work("old", 7)).unwrap();
    assert!(old.metrics.is_none());
    crate::engines::selection::set_selection(&temp.path().join("models"), "image_metrics", "on")
        .unwrap();
    let mut new = super::tests::new_work("detail", 8);
    new.image = Pixels::new(
        8,
        8,
        1,
        (0..64).map(|n| if n % 2 == 0 { 0 } else { 255 }).collect(),
    )
    .unwrap();
    let sharp = lib.add(new).unwrap();
    let flat = lib.add(super::tests::new_work("flat", 9)).unwrap();
    assert!(sharp.metrics.as_ref().unwrap().detail > flat.metrics.as_ref().unwrap().detail);
    assert_eq!(lib.get(&sharp.id).unwrap().work.metrics, sharp.metrics);
    let q = Query {
        limit: 2,
        ..Default::default()
    };
    let page = lib.list_sorted(&q, SortOrder::Detail, None).unwrap();
    assert_eq!(page.works[0].id, sharp.id);
    assert_eq!(
        lib.list_sorted(
            &q,
            SortOrder::Detail,
            Some(&page.next_cursor.unwrap().unwrap())
        )
        .unwrap()
        .works[0]
            .id,
        old.id
    );
    let (_, _, meta) = files::read_managed(
        std::fs::File::open(lib.image(&sharp.id).unwrap()).unwrap(),
        &sharp.id,
    )
    .unwrap();
    assert_eq!(
        meta["metrics"],
        serde_json::to_value(&sharp.metrics).unwrap()
    );
}

#[test]
fn score_ties_and_unrated_items_page_once_even_after_reopening() {
    let root = tempfile::tempdir().unwrap();
    let models = root.path().join("models");
    let data = root.path().join("data");
    let library = Library::new(data.clone());
    let mut rated = Vec::new();
    let mut unscored = Vec::new();
    for index in 0..8 {
        let enabled = index % 2 == 0;
        crate::engines::selection::set_selection(&models, "image_metrics", if enabled { "on" } else { "off" }).unwrap();
        let mut input = super::tests::new_work("Winter, BLUE SKY", index);
        input.image = Pixels::filled(16, 16, 3, 23);
        let work = library.add(input).unwrap();
        if enabled { rated.push(work.id); } else { unscored.push(work.id); }
    }
    drop(library);
    let library = Library::new(data);
    let query = Query { limit: 3, ..Default::default() };
    let mut ids = Vec::new();
    let mut cursor = None;
    for _ in 0..3 {
        let page = library.list_sorted(&query, SortOrder::Score, cursor.as_deref()).unwrap();
        ids.extend(page.works.into_iter().map(|row| row.id));
        cursor = page.next_cursor.flatten();
    }
    assert!(cursor.is_none());
    assert_eq!(ids, rated.iter().rev().chain(unscored.iter().rev()).cloned().collect::<Vec<_>>());
    let tagged = Query { metric_tag: Some("dark".into()), prompt_tag: Some("blue sky".into()), ..query.clone() };
    let page = library.list_sorted(&tagged, SortOrder::Score, None).unwrap();
    assert_eq!(page.works.len(), 3);
    let cursor = page.next_cursor.flatten().unwrap();
    assert!(library.list_sorted(&query, SortOrder::Score, Some(&cursor)).is_err());
    let last = library.list_sorted(&tagged, SortOrder::Score, Some(&cursor)).unwrap();
    assert_eq!(last.works.len(), 1);
    assert_eq!(last.works[0].id, rated[0]);
}

#[test]
fn visual_scores_survive_schema_eleven_and_page_without_mixing_in_technical_scores() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    let lib = Library::new(data.clone());
    crate::engines::selection::set_selection(&root.path().join("models"), "image_metrics", "on").unwrap();
    let mut ids = Vec::new();
    for (i, score) in [Some(0), Some(91), Some(91), None].into_iter().enumerate() {
        let mut input = super::tests::new_work("winter", i as u64);
        input.image = Pixels::filled(16, 16, 3, 23);
        let work = lib.add(input).unwrap();
        if let Some(score) = score {
            lib.save_semantic_review(&work.id, "local".into(), score, vec!["Snow".into()]).unwrap();
        }
        ids.push(work.id);
    }
    let query = Query { limit: 2, ..Default::default() };
    let first = lib.query_sorted(&query, SortOrder::VisualScore, None, false).unwrap().unwrap();
    assert!(first.facets.is_none());
    assert_eq!(first.works[0].id, ids[2]);
    assert_eq!(first.works[0].visual_score, Some(91));
    assert_eq!(first.works[0].score, Some(0));
    assert_eq!(first.works[1].id, ids[1]);
    let cursor = first.next_cursor.flatten().unwrap();
    {
        let guard = lib.index().unwrap();
        guard.as_ref().unwrap().execute_batch(
            "DROP INDEX works_visual_score; DROP TRIGGER color_work_review;
             ALTER TABLE works DROP COLUMN visual_score; PRAGMA user_version=11;",
        ).unwrap();
    }
    drop(lib);
    let reopened = Library::new(data);
    let page = reopened.query_sorted(&query, SortOrder::VisualScore, Some(&cursor), true).unwrap().unwrap();
    assert!(page.facets.is_some());
    assert_eq!(page.works[0].id, ids[0]);
    assert_eq!(page.works[0].visual_score, Some(0));
    assert_eq!(page.works[1].id, ids[3]);
    assert_eq!(page.works[1].visual_score, None);
    assert_eq!(page.next_cursor, Some(None));
    assert!(reopened.query_sorted(&query, SortOrder::Score, Some(&cursor), false).is_err());
    let tagged = Query {
        color: Some(ColorFilter { rgb: vec![[23; 3]], distance: 1 }),
        metric_tag: Some("snow".into()),
        limit: 4,
        ..Default::default()
    };
    let page = reopened.query_sorted(&tagged, SortOrder::VisualScore, None, false).unwrap().unwrap();
    assert_eq!(page.works.iter().map(|row| row.visual_score).collect::<Vec<_>>(), [Some(91), Some(91), Some(0)]);
}

#[test]
fn review_filters_and_technical_scores_are_independent() {
    let temp = tempfile::tempdir().unwrap();
    let lib = Library::new(temp.path().join("data"));
    let old = lib.add(super::tests::new_work("unrated", 12)).unwrap();
    crate::engines::selection::set_selection(&temp.path().join("models"), "image_metrics", "on").unwrap();
    let mut new = super::tests::new_work("Forest, forest, blue sky", 13);
    new.image = Pixels::new(8, 8, 1, vec![0; 64]).unwrap();
    let work = lib.add(new).unwrap();
    let metrics = work.metrics.as_ref().unwrap();
    assert_eq!(metrics.score, Some(0));
    assert_eq!(metrics.prompt_tags, ["forest", "blue sky"]);
    let query = Query { limit: 1, ..Default::default() };
    let first = lib.list_sorted(&query, SortOrder::Score, None).unwrap();
    assert_eq!(first.works[0].id, work.id);
    let token = first.next_cursor.unwrap().unwrap();
    assert_eq!(lib.list_sorted(&query, SortOrder::Score, Some(&token)).unwrap().works[0].id, old.id);
    assert!(lib.list_sorted(&query, SortOrder::Detail, Some(&token)).is_err());
    let filtered = Query { metric_tag: Some("dark".into()), prompt_tag: Some("blue sky".into()), kept: Some(true), ..query.clone() };
    assert!(lib.list(&filtered).unwrap().works.is_empty());
    assert!(lib.review(&work.id, None, None, Some(true)).unwrap().kept);
    assert_eq!(lib.list(&filtered).unwrap().works[0].id, work.id);
    assert!(!lib.mark(&work.id, None, Some(true)).unwrap().kept);
    let restored = lib.mark(&work.id, None, Some(false)).unwrap();
    assert!(!restored.favorite && !restored.disliked && !restored.kept);
}

#[test]
fn rescanning_without_checks_clears_obsolete_detector_index_fields() {
    let root = tempfile::tempdir().unwrap();
    let lib = Library::new(root.path().join("data"));
    let work = lib.add(super::tests::new_work("rescan", 7)).unwrap();
    lib.save_detector(&work.id, serde_json::json!({
        "preset":"library", "nsfw":{"explicit":0.8}, "quality":{"mos":65}, "embedding":[1.0]
    })).unwrap();
    lib.save_detector(&work.id, serde_json::json!({
        "preset":"library", "nsfw":{"safe":0,"light":0,"medium":0,"explicit":0}
    })).unwrap();
    let guard = lib.index().unwrap();
    let clean: bool = guard.as_ref().unwrap().query_row(
        "SELECT detector_level IS NULL AND quality_score IS NULL AND NOT EXISTS
        (SELECT 1 FROM detector_vectors WHERE work_id = ?1) FROM works WHERE id = ?1",
        [&work.id], |row| row.get(0),
    ).unwrap();
    assert!(clean);
}

#[test]
fn detector_summary_maps_nsfw_levels_and_categories() {
    let report = |light: f64, medium: f64, explicit: f64| serde_json::json!({
        "nsfw": {"safe": 0.1, "light": light, "medium": medium, "explicit": explicit},
        "categories": [{"category": "blood", "score": 1.0, "detected": true}, {"category": "celebrity", "score": 0.1, "detected": false}]
    });
    assert_eq!(detector_summary(&report(0.0, 0.0, 0.0)).0, Some(0));
    assert_eq!(detector_summary(&report(0.2, 0.2, 0.0)).0, Some(1));
    assert_eq!(detector_summary(&report(0.0, 0.6, 0.0)).0, Some(2));
    assert_eq!(detector_summary(&report(0.0, 0.0, 0.7)).0, Some(3));
    assert_eq!(detector_summary(&report(0.0, 0.0, 0.0)).1.as_deref(), Some("[\"blood\"]"));
    assert_eq!(detector_summary(&serde_json::json!({})), (None, None, None));
    assert_eq!(detector_summary(&serde_json::json!({"quality":{"mos":53.6}})).2, Some(54));
    assert_eq!(detector_summary(&serde_json::json!({"quality":{"mos":-3.0}})).2, Some(0));
    assert_eq!(detector_summary(&serde_json::json!({"quality":{"mos":130.0}})).2, Some(100));
}

#[test]
fn detector_reports_of_several_presets_are_kept_and_summarised() {
    let root = tempfile::tempdir().unwrap();
    let lib = Library::new(root.path().join("data"));
    let work = lib.add(super::tests::new_work("labels", 3)).unwrap();
    lib.save_detector(&work.id, serde_json::json!({
        "preset": "library",
        "nsfw": {"safe": 0.9, "light": 0.1, "medium": 0.0, "explicit": 0.0},
        "categories": [],
        "tags": [{"facet": "style", "tag": "realistic", "score": 1.0}],
        "embedding": [1.0, 0.0],
    })).unwrap();
    lib.save_detector_reports(&work.id, vec![("user-animals".into(), serde_json::json!({
        "preset": "user-animals",
        "preset_title": "Animals",
        "nsfw": {"safe": 0.0, "light": 0.0, "medium": 0.0, "explicit": 0.8},
        "categories": [{"category": "blood", "score": 1.0, "detected": true}],
        "tags": [{"facet": "animals", "tag": "sheep", "score": 0.6},
                 {"facet": "animals", "tag": "sheep.black", "score": 0.6}],
        "embedding": [1.0, 0.0],
    }))]).unwrap();
    let shown = lib.get(&work.id).unwrap().work;
    let reports = shown.detectors.as_ref().and_then(|value| value.as_object()).unwrap();
    assert_eq!(reports.len(), 2);
    assert_eq!(reports["library"]["preset"], "library");
    assert_eq!(reports["user-animals"]["tags"][0]["tag"], "sheep");
    assert_eq!(shown.detector.as_ref().unwrap()["preset"], "user-animals");
    let (level, categories, tags): (i64, String, String) = {
        let guard = lib.index().unwrap();
        let conn = guard.as_ref().unwrap();
        conn.query_row(
            "SELECT detector_level, detector_categories, metric_tags FROM works WHERE id = ?", [&work.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).unwrap()
    };
    assert_eq!(level, 3);
    assert!(categories.contains("blood"), "{categories}");
    assert!(tags.contains("sheep.black") && tags.contains("realistic"), "{tags}");
    let neighbor = lib.add(super::tests::new_work("neighbor", 4)).unwrap();
    lib.save_detector(&neighbor.id, serde_json::json!({"embedding":[1.0, 0.0]})).unwrap();
    assert_eq!(lib.detector_similar(&neighbor.id, 1).unwrap(), vec![(work.id.clone(), 1.0, Some(3))]);
    assert!(!lib.undetected_ids(&["library", "user-animals"]).unwrap().contains(&work.id));
    drop(lib);
    std::fs::remove_file(root.path().join("data/library.db")).unwrap();
    let rebuilt = Library::new(root.path().join("data"));
    let page = rebuilt.semantic_search(
        &Query { detector_category: Some("blood".into()), metric_tag: Some("sheep".into()), limit: 4, ..Default::default() },
        &[1.0, 0.0], false,
    ).unwrap().unwrap();
    assert_eq!(page.works.len(), 1);
    assert_eq!(page.works[0].id, work.id);
}

#[test]
fn semantic_search_prepares_missing_palette_before_ranking() {
    let root = tempfile::tempdir().unwrap();
    let lib = Library::new(root.path().join("data"));
    let work = lib.add(super::tests::new_work("black", 0)).unwrap();
    lib.save_detector(&work.id, serde_json::json!({"embedding":[1.0, 0.0]})).unwrap();
    {
        let guard = lib.index().unwrap();
        guard.as_ref().unwrap().execute("UPDATE works SET color_palette = NULL WHERE id = ?", [&work.id]).unwrap();
    }
    let query = Query {
        color: Some(ColorFilter { rgb: vec![[0, 0, 0]], distance: 10 }),
        limit: 20,
        ..Default::default()
    };
    let page = lib.semantic_search(&query, &[1.0, 0.0], true).unwrap().unwrap();
    assert_eq!(page.works.len(), 1);
    assert_eq!(page.works[0].id, work.id);
}

#[test]
fn undetected_ids_lists_only_works_without_a_detector_report() {
    let root = tempfile::tempdir().unwrap();
    let lib = Library::new(root.path().join("data"));
    let first = lib.add(super::tests::new_work("first", 1)).unwrap();
    let second = lib.add(super::tests::new_work("second", 2)).unwrap();
    assert_eq!(lib.all_ids().unwrap().len(), 2);
    assert_eq!(lib.undetected_ids(&["library"]).unwrap().len(), 2);
    lib.save_detector(&first.id, serde_json::json!({"preset": "library", "tags": []})).unwrap();
    assert_eq!(lib.undetected_ids(&["library"]).unwrap(), vec![second.id.clone()]);
    assert_eq!(lib.undetected_ids(&["library", "pets"]).unwrap().len(), 2);
    lib.save_detector(&first.id, serde_json::json!({"preset": "pets", "tags": []})).unwrap();
    assert_eq!(lib.undetected_ids(&["library", "pets"]).unwrap(), vec![second.id]);
}

#[test]
fn legacy_tag_projection_migrates_only_the_index_without_touching_manual_tags_or_ratings() {
    use serde_json::json;
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    let lib = Library::new(data.clone());
    let draft = super::tests::new_work("fixture", 42);
    let mut metrics = measure(&draft.image, &draft.prompt).unwrap();
    metrics.semantic = Some(Semantic { model: "manual".into(), tags: vec!["forest".into()], score: 75 });
    metrics.prompt_tags = vec!["redhead".into()];
    let shared = json!({"facet":"finish","tag":"bukkake","score":0.6});
    let good = json!({"facet":"content","tag":"landscape","score":0.8});
    let legacy = json!({
        "preset":"library","labels_version":"2026.11.2",
        "nsfw":{"safe":0.999,"light":0.0,"medium":0.0,"explicit":0.001},
        "tags":[shared,good,{"facet":"place","tag":"forest"},{"facet":"hair_color","tag":"redhead"},
            {"facet":"gender","tag":"male"}]
    });
    metrics.detector = Some(legacy.clone());
    metrics.detectors = Some(json!({"library":legacy, "user-test":{
        "preset":"user-test","labels_version":"2026.11.2",
        "tags":[{"facet":"gender","tag":"male"}],
        "nsfw":{"safe":0.0,"light":0.0,"medium":0.0,"explicit":1.0}
    }}));
    let work = Work {
        id: format!("{:032x}", 42),
        created_at: 42,
        file: "1970-01-01/0042-fixture.png".into(),
        metrics: Some(metrics),
        detector: None, detectors: None,
        width: draft.image.width, height: draft.image.height,
        prompt: draft.prompt, recipe: draft.recipe, operation: draft.operation,
        origin: draft.origin, timings: draft.timings, task: draft.task,
        parent: draft.parent, project: draft.project, purpose: draft.purpose,
    };
    files::write_work(&lib.works(), &work, &draft.image, &draft.shared_text).unwrap();
    let path = files::sidecar_of(&lib.works().join(&work.file));
    let before = std::fs::read(&path).unwrap();
    let count = |library: &Library, key: &str| library.list(&Query {
        limit: 20, metric_tag: Some(key.into()), ..Default::default()
    }).unwrap().works.len();
    // A fresh rebuild never indexes foreign heads.
    assert_eq!(count(&lib, "bukkake"), 0);
    let mut presented = lib.get(&work.id).unwrap().work;
    presented.project_studio_tags();
    let m = presented.metrics.unwrap();
    assert_eq!(m.detector.unwrap()["tags"], json!([good]));
    let map = m.detectors.unwrap();
    assert_eq!(map["library"]["tags"], json!([good]));
    assert_eq!(map["user-test"]["tags"][0]["tag"], "male");
    assert_eq!(map["user-test"]["nsfw"]["explicit"], 1.0);
    {
        let lock = lib.index().unwrap();
        lock.as_ref().unwrap().execute(
            "UPDATE works SET metric_tags = ?1, favorite = 1 WHERE id = ?2",
            rusqlite::params![json!({"image":["bukkake","landscape","redhead","forest","male","manual"],
                "prompt":["redhead"]}).to_string(), work.id],
        ).unwrap();
    }
    assert_eq!(count(&lib, "bukkake"), 1);
    drop(lib);
    for _ in 0..2 {
        let reopened = Library::new(data.clone());
        for key in ["bukkake", "redhead"] { assert_eq!(count(&reopened, key), 0); }
        for key in ["landscape","forest","male","manual"] { assert_eq!(count(&reopened, key), 1, "{key}"); }
        assert!(reopened.get(&work.id).unwrap().favorite);
        let query = Query { prompt_tag: Some("redhead".into()), limit: 10, ..Default::default() };
        assert_eq!(reopened.list(&query).unwrap().works[0].detector_level, Some(3));
        let guard = reopened.index().unwrap();
        let facets = index::cached_facets(guard.as_ref().unwrap(), &Query::default(), &reopened.palette_cache).unwrap();
        assert!(!facets.metric_tags.iter().any(|row| row.value == "bukkake"));
        assert!(facets.metric_tags.iter().any(|row| row.value == "male"));
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
}

#[test]
fn preset_rescan_preserves_other_reports_and_rebuilds_quality_from_sidecars() {
    const A: &str = "library";
    const B: &str = "user-fixture";
    let root = tempfile::tempdir().unwrap();
    let lib = Library::new(root.path().join("original/data"));
    // Library::add reads the machine's active.json (format and image_metrics).
    // Seed only this temp library with PNGs and both report layouts instead.
    let ids = [1_u64, 2, 3].map(|seed| {
        let draft = super::tests::new_work("fixture", seed);
        let work = Work {
            id: format!("{seed:032x}"),
            created_at: seed,
            file: format!("1970-01-01/{seed:04}-fixture.png"),
            metrics: (seed == 2).then(|| measure(&draft.image, &draft.prompt).unwrap()),
            detector: None,
            detectors: None,
            width: draft.image.width,
            height: draft.image.height,
            prompt: draft.prompt,
            recipe: draft.recipe,
            operation: draft.operation,
            origin: draft.origin,
            timings: draft.timings,
            task: draft.task,
            parent: draft.parent,
            project: draft.project,
            purpose: draft.purpose,
        };
        let _ = files::write_work(&lib.works(), &work, &draft.image, &draft.shared_text).unwrap();
        work.id
    });
    let a = serde_json::json!({
        "preset": A, "embedding": [1.0, 0.0],
        "tags": [{"facet":"style", "tag":"alpha_fixture", "score":0.90}]
    });
    let b = |tag: &str, mos: Option<f64>| serde_json::json!({
        "preset": B, "quality": {"mos":mos},
        "tags":[{"facet":"objects", "tag":tag, "score":0.95}]
    });
    assert_eq!(lib.undetected_ids(&[A]).unwrap().len(), 3);
    for id in &ids {
        lib.save_detector_reports(id, vec![(A.into(), a.clone())]).unwrap();
    }
    assert!(lib.undetected_ids(&[A]).unwrap().is_empty());
    assert_eq!(lib.undetected_ids(&[A, B]).unwrap(), lib.all_ids().unwrap());
    for (i, id) in ids.iter().enumerate() {
        lib.save_detector_reports(id, vec![
            (A.into(), a.clone()), (B.into(), b("stale_fixture", Some(55.0))),
        ]).unwrap();
        assert_eq!(lib.undetected_ids(&[A, B]).unwrap().len(), 2 - i);
    }
    let matches = |db: &Library, tag: &str, min, max| {
        db.list(&Query {
            metric_tag: Some(tag.into()), min_quality: min, max_quality: max,
            limit: 10, ..Default::default()
        }).unwrap().works.into_iter().map(|w| w.id).collect::<Vec<_>>()
    };
    assert_eq!(matches(&lib, "stale_fixture", Some(55), Some(55)).len(), 3);
    // Switching to B alone requires no gap scan. Explicitly rescan B, keeping A.
    assert!(lib.undetected_ids(&[B]).unwrap().is_empty());
    for (id, score) in ids.iter().zip([Some(91.6), Some(0.0), None]) {
        lib.save_detector_reports(id, vec![(B.into(), b("beta_fixture", score))]).unwrap();
    }
    let verify = |db: &Library| {
        assert!(db.undetected_ids(&[A, B]).unwrap().is_empty());
        assert_eq!(db.all_ids().unwrap().len(), 3);
        for id in &ids {
            let work = db.get(id).unwrap().work;
            assert_eq!(work.metrics.is_some(), id == &ids[1]);
            let (primary, map) = match &work.metrics {
                Some(metrics) => (&metrics.detector, &metrics.detectors),
                None => (&work.detector, &work.detectors),
            };
            let reports = map.as_ref().unwrap().as_object().unwrap();
            assert_eq!(reports.len(), 2);
            assert_eq!(reports[A], a);
            assert_eq!(reports[B]["tags"][0]["tag"], "beta_fixture");
            assert_eq!(primary.as_ref().unwrap()["preset"], B);
        }
        assert!(matches(db, "stale_fixture", None, None).is_empty());
        assert_eq!(matches(db, "alpha_fixture", Some(92), None), vec![ids[0].clone()]);
        assert_eq!(matches(db, "beta_fixture", None, Some(0)), vec![ids[1].clone()]);
        let query = Query { limit: 10, ..Default::default() };
        let ordered = db.list_sorted(&query, SortOrder::Quality, None).unwrap();
        let rows = ordered.works.into_iter().map(|w| (w.id, w.quality_score)).collect::<Vec<_>>();
        assert_eq!(rows, vec![
            (ids[0].clone(), Some(92)), (ids[1].clone(), Some(0)), (ids[2].clone(), None),
        ]);
        let semantic = db.semantic_search(
            &Query { metric_tag: Some("beta_fixture".into()), ..query },
            &[1.0, 0.0], false,
        ).unwrap().unwrap();
        assert_eq!(semantic.works.len(), 3);
    };
    verify(&lib);
    // Start from only the synthetic PNG/sidecar pairs. No SQLite file is copied or removed.
    let rebuilt = Library::new(root.path().join("rebuilt/data"));
    let mut copied = Vec::new();
    {
        let guard = lib.index().unwrap();
        for id in &ids {
            let image = lib.image_of(guard.as_ref().unwrap(), id).unwrap();
            for source in [files::sidecar_of(&image), image] {
                let rel = source.strip_prefix(lib.works()).unwrap();
                assert!(rel.components().all(|p| matches!(p, std::path::Component::Normal(_))));
                let dest = rebuilt.works().join(rel);
                std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
                assert!(!dest.exists());
                let original = std::fs::read(source).unwrap();
                std::fs::write(&dest, &original).unwrap();
                copied.push((dest, original));
            }
        }
    }
    verify(&rebuilt);
    for (file, bytes) in copied {
        assert!(std::fs::read(file).unwrap() == bytes, "rebuild changed fixture files");
    }
}
