use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

use super::error::PromptError;
use super::expand::{Line, Source};
use super::import;
use super::syntax::{parse_value, valid_name};
use crate::app::Localize;
use crate::assets::{Bin, SystemBin};

/// The wildcards a person keeps: `<root>/<name>.txt`, one value per line, a name may hold folders. A line of the
/// file is a value as `{a|b}` would be, so it may hold the syntax of a prompt; a line that starts with `#` is a
/// note of the file.
pub(crate) struct Wildcards {
    root: PathBuf,
    bin: Arc<dyn Bin>,
    write: Mutex<()>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Summary {
    pub(crate) name: String,
    pub(crate) count: usize,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Listing {
    pub(crate) wildcards: Vec<Summary>,
    /// How many match; `wildcards` holds the first of them up to the limit.
    pub(crate) total: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Wildcard {
    pub(crate) name: String,
    pub(crate) values: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Saved {
    pub(crate) name: String,
    pub(crate) count: usize,
    pub(crate) created: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Deleted {
    pub(crate) deleted: Vec<String>,
    /// Names nothing was kept under.
    pub(crate) missing: Vec<String>,
}

/// What an import does with a name that is taken.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Conflict {
    #[default]
    Skip,
    Replace,
    KeepBoth,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Renamed {
    pub(crate) from: String,
    pub(crate) to: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Failed {
    pub(crate) file: String,
    pub(crate) name: Option<String>,
    pub(crate) code: &'static str,
    pub(crate) detail: String,
}

/// What an import did with every file and every name it found.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub(crate) struct Imported {
    pub(crate) created: Vec<String>,
    pub(crate) replaced: Vec<String>,
    pub(crate) skipped: Vec<String>,
    pub(crate) renamed: Vec<Renamed>,
    pub(crate) failed: Vec<Failed>,
    /// Files of the folder that are not txt, yaml or json.
    pub(crate) ignored: Vec<String>,
}

fn io(path: &Path, error: impl std::fmt::Display) -> PromptError {
    PromptError::Io(format!("{}: {error}", path.display()))
}

impl Wildcards {
    pub(crate) fn new(root: PathBuf) -> Self {
        Wildcards::with_bin(root, Arc::new(SystemBin))
    }

    pub(crate) fn with_bin(root: PathBuf, bin: Arc<dyn Bin>) -> Self {
        Wildcards { root, bin, write: Mutex::new(()) }
    }

    fn locked(&self) -> MutexGuard<'_, ()> {
        self.write.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// A name as it is kept: lowercase, and refused when it could leave the folder or is read as something else.
    pub(crate) fn normalize(name: &str) -> Result<String, PromptError> {
        let kept = name.trim().to_lowercase();
        if valid_name(&kept) {
            Ok(kept)
        } else {
            Err(PromptError::WildcardBadName(name.trim().to_string()))
        }
    }

    fn path_of(&self, name: &str) -> PathBuf {
        let mut path = self.root.clone();
        let mut segments = name.split('/').peekable();
        while let Some(segment) = segments.next() {
            path.push(if segments.peek().is_some() { segment.to_string() } else { format!("{segment}.txt") });
        }
        path
    }

    fn files(&self) -> Result<Vec<(String, PathBuf)>, PromptError> {
        let mut found = Vec::new();
        let mut stack = vec![self.root.clone()];
        while let Some(dir) = stack.pop() {
            let entries = match std::fs::read_dir(&dir) {
                Ok(entries) => entries,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(io(&dir, error)),
            };
            for entry in entries {
                let path = entry.map_err(|error| io(&dir, error))?.path();
                if path.is_dir() {
                    stack.push(path);
                } else if path.extension().is_some_and(|ext| ext == "txt") {
                    let relative = path.strip_prefix(&self.root).expect("under the root").with_extension("");
                    let name = relative.components().map(|part| part.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/");
                    found.push((name, path));
                }
            }
        }
        found.sort();
        Ok(found)
    }

    fn values_in(&self, name: &str, path: &Path) -> Result<Vec<(u32, String)>, PromptError> {
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Err(PromptError::WildcardNotFound(name.to_string())),
            Err(error) => return Err(io(path, error)),
        };
        let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
        Ok(text.lines().enumerate().map(|(at, line)| (at as u32 + 1, line.trim())).filter(|(_, line)| !line.is_empty() && !line.starts_with('#')).map(|(number, line)| (number, line.to_string())).collect())
    }

    pub(crate) fn list(&self, text: Option<&str>, limit: usize) -> Result<Listing, PromptError> {
        let wanted = text.map(|text| text.trim().to_lowercase()).filter(|text| !text.is_empty());
        let mut matching = Vec::new();
        for (name, path) in self.files()? {
            let values = self.values_in(&name, &path)?;
            if wanted.as_ref().is_none_or(|wanted| name.contains(wanted.as_str()) || values.iter().any(|(_, value)| value.to_lowercase().contains(wanted.as_str()))) {
                matching.push(Summary { name, count: values.len() });
            }
        }
        let total = matching.len();
        matching.truncate(limit);
        Ok(Listing { wildcards: matching, total })
    }

    pub(crate) fn get(&self, name: &str) -> Result<Wildcard, PromptError> {
        let name = Self::normalize(name)?;
        let values = self.values_in(&name, &self.path_of(&name))?;
        Ok(Wildcard { name, values: values.into_iter().map(|(_, value)| value).collect() })
    }

    /// The values as they will be kept: trimmed, none empty, each readable as a prompt.
    fn cleaned(name: &str, values: &[String]) -> Result<Vec<String>, PromptError> {
        let kept: Vec<String> = values.iter().map(|value| value.trim().to_string()).filter(|value| !value.is_empty()).collect();
        if kept.is_empty() {
            return Err(PromptError::WildcardEmpty(name.to_string()));
        }
        for (at, value) in kept.iter().enumerate() {
            let line = at as u32 + 1;
            if value.starts_with('#') || value.starts_with("//") {
                return Err(PromptError::WildcardValue { name: name.to_string(), line });
            }
            parse_value(value).map_err(|inner| PromptError::InWildcard { name: name.to_string(), line, inner: Box::new(inner) })?;
        }
        Ok(kept)
    }

    fn write_values(&self, name: &str, values: &[String]) -> Result<(), PromptError> {
        let path = self.path_of(name);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| io(parent, error))?;
        }
        let mut text = values.join("\n");
        text.push('\n');
        crate::platform::fs::write_atomic(&path, text.as_bytes()).map_err(PromptError::Io)
    }

    /// Creates a wildcard or replaces the values of the one that is there.
    pub(crate) fn put(&self, name: &str, values: &[String]) -> Result<Saved, PromptError> {
        let name = Self::normalize(name)?;
        let values = Self::cleaned(&name, values)?;
        let _write = self.locked();
        let created = !self.path_of(&name).is_file();
        self.write_values(&name, &values)?;
        Ok(Saved { name, count: values.len(), created })
    }

    /// Moves wildcards to the system's bin. A name nothing was kept under is reported, not an error.
    pub(crate) fn delete(&self, names: &[String]) -> Result<Deleted, PromptError> {
        let _write = self.locked();
        let (mut deleted, mut missing, mut paths) = (Vec::new(), Vec::new(), Vec::new());
        for asked in names {
            let name = Self::normalize(asked)?;
            let path = self.path_of(&name);
            if path.is_file() {
                if !deleted.contains(&name) {
                    paths.push(path);
                    deleted.push(name);
                }
            } else {
                missing.push(name);
            }
        }
        if !paths.is_empty() {
            self.bin.discard(&paths).map_err(PromptError::Io)?;
        }
        Ok(Deleted { deleted, missing })
    }

    /// Takes wildcards from a file, or from the files of a folder and its subfolders (a subfolder is a folder of
    /// names). `txt` is one value per line; `yaml` and `json` are a list, or names that hold lists.
    pub(crate) fn import(&self, source: &Path, conflict: Conflict) -> Result<Imported, PromptError> {
        let shown = source.display().to_string();
        let meta = std::fs::metadata(source).map_err(|error| if error.kind() == std::io::ErrorKind::NotFound { PromptError::ImportNotFound(shown.clone()) } else { io(source, error) })?;
        let mut found: Vec<(PathBuf, String)> = Vec::new();
        let mut report = Imported::default();
        if meta.is_file() {
            if source.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("zip")) {
                return self.import_zip(source, conflict);
            }
            if !import::is_importable(source) {
                return Err(PromptError::ImportNothing(shown));
            }
            found.push((source.to_path_buf(), String::new()));
        } else {
            let mut stack = vec![source.to_path_buf()];
            while let Some(dir) = stack.pop() {
                for entry in std::fs::read_dir(&dir).map_err(|error| io(&dir, error))? {
                    let path = entry.map_err(|error| io(&dir, error))?.path();
                    if path.is_dir() {
                        stack.push(path);
                        continue;
                    }
                    let relative = path.strip_prefix(source).expect("under the folder");
                    if import::is_importable(&path) {
                        let folders: Vec<String> = relative.parent().into_iter().flat_map(|parent| parent.components()).map(|part| part.as_os_str().to_string_lossy().to_lowercase()).collect();
                        found.push((path.clone(), folders.join("/")));
                    } else {
                        report.ignored.push(relative.to_string_lossy().replace('\\', "/"));
                    }
                }
            }
            found.sort();
            report.ignored.sort();
        }
        if found.is_empty() {
            return Err(PromptError::ImportNothing(shown));
        }
        let _write = self.locked();
        for (file, prefix) in found {
            let label = file.strip_prefix(source).ok().filter(|relative| !relative.as_os_str().is_empty()).unwrap_or(&file).to_string_lossy().replace('\\', "/");
            let entries = match import::read(&file) {
                Ok(entries) => entries,
                Err(fault) => {
                    report.failed.push(failure(&label, None, &PromptError::ImportFile { file: label.clone(), fault }));
                    continue;
                }
            };
            for (raw, values) in entries {
                let joined = if prefix.is_empty() { raw.clone() } else { format!("{prefix}/{raw}") };
                if let Err(error) = self.take(&joined, &values, conflict, &mut report) {
                    report.failed.push(failure(&label, Some(joined), &error));
                }
            }
        }
        Ok(report)
    }

    fn import_zip(&self, source: &Path, conflict: Conflict) -> Result<Imported, PromptError> {
        const MAX_FILES: usize = 2000;
        const MAX_TOTAL_BYTES: u64 = 100 * 1024 * 1024;
        let file = std::fs::File::open(source).map_err(|error| io(source, error))?;
        let mut archive = zip::ZipArchive::new(file).map_err(|error| PromptError::ImportFile {
            file: source.display().to_string(),
            fault: super::error::FileFault::Read(error.to_string()),
        })?;
        let temp = tempfile::tempdir().map_err(|error| io(source, error))?;
        let mut extracted_files = 0usize;
        let mut extracted_bytes = 0u64;
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).map_err(|error| PromptError::ImportFile {
                file: source.display().to_string(),
                fault: super::error::FileFault::Read(error.to_string()),
            })?;
            let Some(enclosed) = entry.enclosed_name() else {
                return Err(PromptError::ImportFile {
                    file: source.display().to_string(),
                    fault: super::error::FileFault::Read("unsafe path inside zip archive".into()),
                });
            };
            let first = enclosed.components().next().and_then(|c| c.as_os_str().to_str());
            if first == Some("__MACOSX") || entry.is_dir() {
                continue;
            }
            extracted_files += 1;
            if extracted_files > MAX_FILES {
                return Err(PromptError::ImportFile {
                    file: source.display().to_string(),
                    fault: super::error::FileFault::Read(format!("too many files in zip (>{MAX_FILES})")),
                });
            }
            let out_path = temp.path().join(&enclosed);
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent).map_err(|error| io(parent, error))?;
            }
            let mut out = std::fs::File::create(&out_path).map_err(|error| io(&out_path, error))?;
            let mut buf = [0u8; 8192];
            loop {
                let n = std::io::Read::read(&mut entry, &mut buf).map_err(|error| io(&out_path, error))?;
                if n == 0 {
                    break;
                }
                extracted_bytes = extracted_bytes.saturating_add(n as u64);
                if extracted_bytes > MAX_TOTAL_BYTES {
                    return Err(PromptError::ImportFile {
                        file: source.display().to_string(),
                        fault: super::error::FileFault::Read("zip contents exceed 100 MB".into()),
                    });
                }
                std::io::Write::write_all(&mut out, &buf[..n]).map_err(|error| io(&out_path, error))?;
            }
        }
        let mut root = temp.path().to_path_buf();
        for _ in 0..2 {
            let entries: Vec<PathBuf> = std::fs::read_dir(&root)
                .map_err(|error| io(&root, error))?
                .filter_map(Result::ok)
                .map(|e| e.path())
                .filter(|p| !p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with('.')))
                .collect();
            let has_importable = entries.iter().any(|p| p.is_file() && import::is_importable(p));
            let dirs: Vec<PathBuf> = entries.iter().filter(|p| p.is_dir()).cloned().collect();
            if !has_importable && dirs.len() == 1 {
                root = dirs[0].clone();
            } else if !has_importable {
                if let Some(wc) = dirs.iter().find(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.eq_ignore_ascii_case("wildcards"))) {
                    root = wc.clone();
                } else {
                    break;
                }
            } else {
                break;
            }
        }
        self.import(&root, conflict)
    }

    fn take(&self, raw: &str, values: &[String], conflict: Conflict, report: &mut Imported) -> Result<(), PromptError> {
        let name = Self::normalize(raw)?;
        let values = Self::cleaned(&name, values)?;
        let taken = |name: &str, report: &Imported| self.path_of(name).is_file() || report.created.iter().any(|made| made == name);
        if !taken(&name, report) {
            self.write_values(&name, &values)?;
            report.created.push(name);
            return Ok(());
        }
        match conflict {
            Conflict::Skip => report.skipped.push(name),
            Conflict::Replace => {
                self.write_values(&name, &values)?;
                report.replaced.push(name);
            }
            Conflict::KeepBoth => {
                let to = (2..).map(|n| format!("{name}-{n}")).find(|candidate| !taken(candidate, report)).expect("a free name");
                self.write_values(&to, &values)?;
                report.renamed.push(Renamed { from: name, to: to.clone() });
                report.created.push(to);
            }
        }
        Ok(())
    }
}

fn failure(file: &str, name: Option<String>, error: &PromptError) -> Failed {
    Failed { file: file.to_string(), name, code: error.code(), detail: error.localize() }
}

impl Source for Wildcards {
    fn lines(&self, name: &str) -> Result<Option<Arc<Vec<Line>>>, PromptError> {
        let path = self.path_of(name);
        if !path.is_file() {
            return Ok(None);
        }
        let values = self.values_in(name, &path)?;
        if values.is_empty() {
            return Err(PromptError::WildcardEmpty(name.to_string()));
        }
        let mut lines = Vec::with_capacity(values.len());
        for (number, value) in values {
            let (weight, template) = parse_value(&value).map_err(|inner| PromptError::InWildcard { name: name.to_string(), line: number, inner: Box::new(inner) })?;
            lines.push(Line { weight, number, nodes: template.nodes });
        }
        Ok(Some(Arc::new(lines)))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::assets::tests::FakeBin;

    fn store(root: &Path) -> (Wildcards, Arc<FakeBin>) {
        let bin = Arc::new(FakeBin { dir: root.join("bin"), refuses: false, took: Mutex::new(Vec::new()) });
        (Wildcards::with_bin(root.join("wildcards"), bin.clone()), bin)
    }

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn a_wildcard_is_created_read_listed_found_and_replaced() {
        let root = tempfile::tempdir().unwrap();
        let (store, _) = store(root.path());
        assert!(store.list(None, 10).unwrap().wildcards.is_empty());
        let saved = store.put(" Animals ", &strings(&[" cat ", "", "2::dog", "{fox|wolf}"])).unwrap();
        assert_eq!(saved, Saved { name: "animals".into(), count: 3, created: true });
        store.put("scenes/Winter", &strings(&["snow", "ice"])).unwrap();
        assert_eq!(store.get("ANIMALS").unwrap().values, ["cat", "2::dog", "{fox|wolf}"]);
        assert_eq!(store.list(None, 10).unwrap().wildcards, [Summary { name: "animals".into(), count: 3 }, Summary { name: "scenes/winter".into(), count: 2 }]);
        assert_eq!(store.list(Some("WOLF"), 10).unwrap().wildcards.len(), 1, "a search looks into the values");
        assert_eq!(store.list(Some("winter"), 10).unwrap().wildcards[0].name, "scenes/winter");
        let limited = store.list(None, 1).unwrap();
        assert_eq!((limited.wildcards.len(), limited.total), (1, 2));
        let again = store.put("animals", &strings(&["only"])).unwrap();
        assert_eq!((again.created, again.count), (false, 1));
        assert_eq!(store.get("animals").unwrap().values, ["only"]);
        assert_eq!(store.get("nothing").unwrap_err(), PromptError::WildcardNotFound("nothing".into()));
    }

    #[test]
    fn a_name_that_leaves_the_folder_and_a_value_that_cannot_be_read_back_are_refused() {
        let root = tempfile::tempdir().unwrap();
        let (store, _) = store(root.path());
        for bad in ["../x", "/abs", "a\\b", "c:x", "a/../b", "con", "", "a__b"] {
            assert_eq!(store.put(bad, &strings(&["x"])).unwrap_err().code(), "wildcard_bad_name", "{bad}");
        }
        assert_eq!(store.put("a", &strings(&["", "  "])).unwrap_err().code(), "wildcard_empty");
        assert_eq!(store.put("a", &strings(&["fine", "# a note"])).unwrap_err(), PromptError::WildcardValue { name: "a".into(), line: 2 });
        let broken = store.put("a", &strings(&["fine", "{open"])).unwrap_err();
        assert_eq!((broken.code(), broken.details()["value_line"].as_u64()), ("wildcard_syntax", Some(2)));
        assert!(!root.path().join("wildcards").exists() || store.list(None, 10).unwrap().wildcards.is_empty());
    }

    #[test]
    fn deleting_many_goes_to_the_bin_and_names_what_was_not_there() {
        let root = tempfile::tempdir().unwrap();
        let (store, bin) = store(root.path());
        for name in ["a", "b", "dir/c"] {
            store.put(name, &strings(&["x"])).unwrap();
        }
        let done = store.delete(&strings(&["A", "dir/c", "ghost", "a"])).unwrap();
        assert_eq!(done, Deleted { deleted: strings(&["a", "dir/c"]), missing: strings(&["ghost"]) });
        assert_eq!(bin.took.lock().unwrap().len(), 2);
        assert_eq!(store.list(None, 10).unwrap().wildcards.iter().map(|found| found.name.as_str()).collect::<Vec<_>>(), ["b"]);
        assert_eq!(store.delete(&strings(&["../b"])).unwrap_err().code(), "wildcard_bad_name");
    }

    #[test]
    fn a_wildcard_is_a_source_of_weighted_parsed_lines() {
        let root = tempfile::tempdir().unwrap();
        let (store, _) = store(root.path());
        store.put("colors", &strings(&["3::red", "blue {dark|pale}"])).unwrap();
        let lines = store.lines("colors").unwrap().unwrap();
        assert_eq!((lines.len(), lines[0].weight, lines[1].weight, lines[1].number), (2, 3.0, 1.0, 2));
        assert!(store.lines("ghost").unwrap().is_none());
        std::fs::write(root.path().join("wildcards/hand.txt"), "# header\n\nfine\n{open\n").unwrap();
        let error = store.lines("hand").unwrap_err();
        assert_eq!((error.code(), error.details()["value_line"].as_u64()), ("wildcard_syntax", Some(4)));
        std::fs::write(root.path().join("wildcards/blank.txt"), "# nothing\n").unwrap();
        assert_eq!(store.lines("blank").unwrap_err().code(), "wildcard_empty");
    }

    fn files(folder: &Path, entries: &[(&str, &str)]) {
        for (name, text) in entries {
            let path = folder.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
    }

    #[test]
    fn txt_yaml_and_json_files_and_folders_are_imported_under_one_format() {
        let root = tempfile::tempdir().unwrap();
        let (store, _) = store(root.path());
        let from = root.path().join("from");
        files(
            &from,
            &[
                ("cats.txt", "tabby\nsiamese\n"),
                ("colors.yaml", "warm:\n  - red\n  - orange\ncold: [blue, \"sky blue\"]\n"),
                ("deep/tones.json", r#"{"light": ["pale"], "dark": {"ink": ["black"]}}"#),
                ("deep/Plain.TXT", "one\n"),
                ("notes.md", "not a wildcard"),
                ("broken.yaml", "a:\n  - x\nb: oops\n"),
                ("bad name!.txt", "x\n"),
                ("empty.txt", "# only a note\n"),
            ],
        );
        let report = store.import(&from, Conflict::Skip).unwrap();
        let mut created = report.created.clone();
        created.sort();
        assert_eq!(created, ["cats", "cold", "deep/dark/ink", "deep/light", "deep/plain", "warm"]);
        assert_eq!(report.ignored, ["notes.md"]);
        let failed: Vec<(&str, Option<&str>, &str)> = report.failed.iter().map(|failed| (failed.file.as_str(), failed.name.as_deref(), failed.code)).collect();
        assert!(failed.contains(&("broken.yaml", None, "import_bad_file")), "{failed:?}");
        assert!(failed.contains(&("bad name!.txt", Some("bad name!"), "wildcard_bad_name")), "{failed:?}");
        assert!(failed.contains(&("empty.txt", Some("empty"), "wildcard_empty")), "{failed:?}");
        assert_eq!(store.get("cold").unwrap().values, ["blue", "sky blue"]);
        assert_eq!(store.get("deep/dark/ink").unwrap().values, ["black"]);
        assert!(store.import(&root.path().join("nothing"), Conflict::Skip).unwrap_err().code() == "import_not_found");
        assert_eq!(store.import(&from.join("notes.md"), Conflict::Skip).unwrap_err().code(), "import_nothing");
    }

    #[test]
    fn a_taken_name_is_skipped_replaced_or_kept_beside_as_asked() {
        let root = tempfile::tempdir().unwrap();
        let (store, _) = store(root.path());
        store.put("cats", &strings(&["old"])).unwrap();
        let from = root.path().join("cats.txt");
        std::fs::write(&from, "new\n").unwrap();

        let skipped = store.import(&from, Conflict::Skip).unwrap();
        assert_eq!((skipped.skipped.clone(), skipped.created.len()), (strings(&["cats"]), 0));
        assert_eq!(store.get("cats").unwrap().values, ["old"]);

        let replaced = store.import(&from, Conflict::Replace).unwrap();
        assert_eq!(replaced.replaced, ["cats"]);
        assert_eq!(store.get("cats").unwrap().values, ["new"]);

        std::fs::write(&from, "third\n").unwrap();
        store.import(&from, Conflict::KeepBoth).unwrap();
        let both = store.import(&from, Conflict::KeepBoth).unwrap();
        assert_eq!(both.renamed, [Renamed { from: "cats".into(), to: "cats-3".into() }]);
        assert_eq!((store.get("cats").unwrap().values, store.get("cats-2").unwrap().values), (strings(&["new"]), strings(&["third"])));
    }

    #[test]
    fn imports_wildcards_from_zip_and_rejects_zip_slip() {
        use std::io::Write;
        let root = tempfile::tempdir().unwrap();
        let (store, _) = store(root.path());
        let zip_path = root.path().join("pack.zip");
        {
            let file = std::fs::File::create(&zip_path).unwrap();
            let mut zw = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("repo-main/wildcards/hair.txt", opts).unwrap();
            zw.write_all(b"blonde\nredhead\n").unwrap();
            zw.start_file("repo-main/wildcards/scenes/mood.txt", opts).unwrap();
            zw.write_all(b"cozy\ndramatic\n").unwrap();
            zw.finish().unwrap();
        }
        let report = store.import(&zip_path, Conflict::Skip).unwrap();
        let mut created = report.created.clone();
        created.sort();
        assert_eq!(created, ["hair", "scenes/mood"]);
        assert_eq!(store.get("hair").unwrap().values, ["blonde", "redhead"]);
        assert_eq!(store.get("scenes/mood").unwrap().values, ["cozy", "dramatic"]);

        let bad_zip = root.path().join("slip.zip");
        {
            let file = std::fs::File::create(&bad_zip).unwrap();
            let mut zw = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("../evil.txt", opts).unwrap();
            zw.write_all(b"nope\n").unwrap();
            zw.finish().unwrap();
        }
        let err = store.import(&bad_zip, Conflict::Skip).unwrap_err();
        assert_eq!(err.code(), "import_bad_file");
    }
}
