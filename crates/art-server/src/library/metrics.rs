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
        serde_json::json!({"image":tags, "prompt":self.prompt_tags}).to_string()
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

fn add_detector_tags(reports: &[&serde_json::Value], tags: &mut Vec<String>) {
    for detector in reports {
        if let Some(found) = detector["tags"].as_array() {
            for entry in found {
                if let Some(tag) = entry["tag"].as_str() {
                    let tag = tag.trim().to_lowercase();
                    if !tag.is_empty() && tag.len() <= 80 && tag.chars().all(|c| c.is_alphanumeric() || " -_".contains(c)) && !tags.contains(&tag) {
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
        let (level, categories, quality) = detector_summary_over(&report_refs);
        let mut artifact_flags = row["metrics"].get("artifacts").and_then(|value| value.as_array())
            .map(|items| items.iter().filter_map(|item| item.as_str().map(str::to_owned)).collect::<Vec<_>>())
            .unwrap_or_default();
        artifact_flags.extend(detector_artifacts_over(&report_refs));
        normalize_artifacts(&mut artifact_flags);
        let artifact_json = serde_json::to_string(&artifact_flags).unwrap_or_else(|_| "[]".into());
        let indexed = if has_metrics {
            let mut metrics: Metrics = serde_json::from_value(row["metrics"].clone()).map_err(|err| io(&path, err))?;
            metrics.detectors = Some(map_value.clone());
            if let Some(primary) = &primary_report { metrics.detector = Some(primary.clone()); }
            metrics.artifacts = artifact_flags;
            row["metrics"]["detector"] = metrics.detector.clone().unwrap_or(serde_json::Value::Null);
            row["metrics"]["detectors"] = metrics.detectors.clone().unwrap_or(serde_json::Value::Null);
            row["metrics"]["artifacts"] = serde_json::json!(metrics.artifacts);
            metrics.indexed_tags()
        } else {
            row["detectors"] = map_value.clone();
            if let Some(primary) = &primary_report { row["detector"] = primary.clone(); }
            let mut tags: Vec<String> = Vec::new();
            add_detector_tags(&report_refs, &mut tags);
            serde_json::json!({"image":tags, "prompt":[]}).to_string()
        };
        let bytes = serde_json::to_vec_pretty(&row).map_err(|err| io(&path, err))?;
        let tx = conn.unchecked_transaction().map_err(index::failed)?;
        tx.execute("UPDATE works SET metric_tags = ?1, detector_level = coalesce(?2, detector_level), detector_categories = coalesce(?3, detector_categories), quality_score = coalesce(?4, quality_score), artifact_flags = ?6 WHERE id = ?5",
            rusqlite::params![indexed, level, categories, quality, id, artifact_json]).map_err(index::failed)?;
        let embedding: Option<Vec<u8>> = report_refs.iter().find_map(|report| {
            let values = report.get("embedding").and_then(|value| value.as_array())?;
            if values.is_empty() { return None; }
            let mut bytes = Vec::with_capacity(values.len() * 4);
            for value in values { bytes.extend_from_slice(&(value.as_f64().unwrap_or(0.0) as f32).to_le_bytes()); }
            Some(bytes)
        });
        if let Some(vector) = embedding {
            tx.execute_batch("CREATE TABLE IF NOT EXISTS detector_vectors (work_id TEXT PRIMARY KEY, vector BLOB NOT NULL);").map_err(index::failed)?;
            tx.execute("INSERT OR REPLACE INTO detector_vectors (work_id, vector) VALUES (?, ?)", rusqlite::params![id, vector]).map_err(index::failed)?;
        }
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
            .filter_map(Result::ok).collect();
        Ok(ids)
    }

    /// Works whose companion JSON has no detector report at all.
    pub(crate) fn undetected_ids(&self) -> Result<Vec<String>, LibraryError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let mut statement = conn.prepare("SELECT id FROM works ORDER BY created_at, id").map_err(index::failed)?;
        let ids: Vec<String> = statement.query_map([], |row| row.get::<_, String>(0)).map_err(index::failed)?
            .filter_map(Result::ok).collect();
        let mut missing = Vec::new();
        for id in ids {
            let path = files::sidecar_of(&self.image_of(conn, &id)?);
            let Ok(text) = std::fs::read(&path) else { missing.push(id); continue; };
            let Ok(row) = serde_json::from_slice::<serde_json::Value>(&text) else { missing.push(id); continue; };
            let detected = row.get("metrics").and_then(|m| m.get("detector")).is_some_and(|d| d.is_object())
                || row.get("detector").is_some_and(|d| d.is_object())
                || row.get("metrics").and_then(|m| m.get("detectors")).and_then(|d| d.as_object()).is_some_and(|m| !m.is_empty())
                || row.get("detectors").and_then(|d| d.as_object()).is_some_and(|m| !m.is_empty());
            if !detected { missing.push(id); }
        }
        Ok(missing)
    }

    /// Fills `detector_vectors` from companion JSON reports saved before the vector table existed.
    pub(crate) fn backfill_detector_vectors(&self) -> Result<usize, LibraryError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        conn.execute_batch("CREATE TABLE IF NOT EXISTS detector_vectors (work_id TEXT PRIMARY KEY, vector BLOB NOT NULL);").map_err(index::failed)?;
        let mut ids = conn.prepare("SELECT id FROM works").map_err(index::failed)?;
        let works: Vec<String> = ids.query_map([], |row| row.get::<_, String>(0)).map_err(index::failed)?
            .filter_map(Result::ok).collect();
        let mut added = 0usize;
        for id in works {
            let known: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM detector_vectors WHERE work_id = ?)", [&id], |row| row.get(0)).map_err(index::failed)?;
            if known { continue; }
            let Ok(image) = self.image_of(conn, &id) else { continue; };
            let Ok(bytes) = std::fs::read(files::sidecar_of(&image)) else { continue; };
            let Ok(row) = serde_json::from_slice::<serde_json::Value>(&bytes) else { continue; };
            let report = row.get("metrics").and_then(|m| m.get("detector")).filter(|v| v.is_object()).unwrap_or(&row["detector"]);
            if report.is_object() {
                let (level, categories, quality) = detector_summary(report);
                let row_metrics = row.get("metrics").and_then(|m| m.as_object());
                let mut flags = detector_artifacts(report);
                if let Some(metrics) = row_metrics {
                    if let Some(saved) = metrics.get("artifacts").and_then(|v| v.as_array()) {
                        flags.extend(saved.iter().filter_map(|v| v.as_str()).map(str::to_owned));
                    }
                }
                normalize_artifacts(&mut flags);
                if level.is_some() || categories.is_some() || quality.is_some() || !flags.is_empty() {
                    let artifact_json = serde_json::to_string(&flags).unwrap_or_else(|_| "[]".into());
                    conn.execute("UPDATE works SET detector_level = coalesce(?1, detector_level), detector_categories = coalesce(?2, detector_categories), quality_score = coalesce(?3, quality_score), artifact_flags = ?5 WHERE id = ?4",
                        rusqlite::params![level, categories, quality, id, artifact_json]).map_err(index::failed)?;
                }
            }
            let Some(values) = report.get("embedding").and_then(|v| v.as_array()) else { continue; };
            let mut vector = Vec::with_capacity(values.len() * 4);
            for value in values { vector.extend_from_slice(&(value.as_f64().unwrap_or(0.0) as f32).to_le_bytes()); }
            if vector.is_empty() { continue; }
            conn.execute("INSERT OR REPLACE INTO detector_vectors (work_id, vector) VALUES (?, ?)", rusqlite::params![id, vector]).map_err(index::failed)?;
            added += 1;
        }
        Ok(added)
    }

    /// Works nearest to a free-text detector embedding, filtered by the same query clauses.
    pub(crate) fn semantic_search(&self, query: &Query, target: &[f32], with_facets: bool) -> Result<Page, LibraryError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let works = index::semantic_list(conn, query, target, query.limit as usize)?;
        let facets = with_facets.then(|| index::facets(conn, query)).transpose()?;
        Ok(Page { works, next: None, next_cursor: None, facets })
    }

    /// Nearest works by the detector vector stored in the index (cosine, descending).
    pub(crate) fn detector_similar(&self, id: &str, limit: usize) -> Result<Vec<(String, f32)>, LibraryError> {
        let guard = self.index()?;
        let conn = guard.as_ref().expect("opened above");
        let read = |blob: Vec<u8>| -> Vec<f32> { blob.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect() };
        let target: Vec<f32> = match conn.query_row("SELECT vector FROM detector_vectors WHERE work_id = ?", [id], |row| row.get::<_, Vec<u8>>(0)) {
            Ok(blob) => read(blob),
            Err(rusqlite::Error::QueryReturnedNoRows) => return Err(LibraryError::NotFound(id.to_string())),
            Err(error) => return Err(index::failed(error)),
        };
        let mut statement = conn.prepare("SELECT v.work_id, v.vector FROM detector_vectors v JOIN works w ON w.id = v.work_id WHERE v.work_id <> ?").map_err(index::failed)?;
        let rows = statement.query_map([id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))).map_err(index::failed)?;
        let norm = |v: &[f32]| v.iter().map(|x| x * x).sum::<f32>().sqrt();
        let nt = norm(&target);
        let mut ranked = Vec::new();
        for row in rows {
            let (other, blob) = row.map_err(index::failed)?;
            let vector = read(blob);
            if vector.len() != target.len() || nt <= 0.0 { continue; }
            let no = norm(&vector);
            if no <= 0.0 { continue; }
            let dot: f32 = target.iter().zip(&vector).map(|(a, b)| a * b).sum();
            ranked.push((other, dot / (nt * no)));
        }
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
        ranked.truncate(limit);
        Ok(ranked)
    }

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
    let mut artifacts = Vec::new();
    if brightness >= 205 {
        artifacts.push("overexposed".into());
    } else if brightness <= 35 {
        artifacts.push("underexposed".into());
    }
    if saturation >= 130 { artifacts.push("oversaturated".into()); }
    if detail <= 3 { artifacts.push("blurry".into()); }
    normalize_artifacts(&mut artifacts);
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
        color: Some(ColorFilter { rgb: [23; 3], distance: 1 }),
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
        "tags": [{"facet": "animals", "tag": "sheep", "score": 0.6}],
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
    assert!(tags.contains("sheep") && tags.contains("realistic"), "{tags}");
    assert!(!lib.undetected_ids().unwrap().contains(&work.id));
}

#[test]
fn undetected_ids_lists_only_works_without_a_detector_report() {
    let root = tempfile::tempdir().unwrap();
    let lib = Library::new(root.path().join("data"));
    let first = lib.add(super::tests::new_work("first", 1)).unwrap();
    let second = lib.add(super::tests::new_work("second", 2)).unwrap();
    assert_eq!(lib.all_ids().unwrap().len(), 2);
    assert_eq!(lib.undetected_ids().unwrap().len(), 2);
    lib.save_detector(&first.id, serde_json::json!({"preset": "library", "tags": []})).unwrap();
    assert_eq!(lib.undetected_ids().unwrap(), vec![second.id]);
}
