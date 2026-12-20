//! One physical folder under works, not a project or an additional copy.
use super::{io, Library, LibraryError};
use std::{fs, path::Path};

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) enum OutputFolder {
    #[default]
    Day,
    Month,
    Model,
    Words(usize),
    Named(String),
}

fn allowed(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix)
            .is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n))
    });
    !reserved
        && !name.is_empty()
        && name.trim() == name
        && !name.starts_with('.')
        && !name.ends_with('.')
        && name.chars().count() <= 64
        && name.len() <= 240
        && !name
            .chars()
            .any(|c| c.is_control() || "\\/:*?\"<>|".contains(c))
}

impl OutputFolder {
    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "day" => Some(Self::Day),
            "month" => Some(Self::Month),
            "model" => Some(Self::Model),
            "word" => Some(Self::Words(1)),
            "words" => Some(Self::Words(4)),
            _ => {
                let encoded = value.strip_prefix("name:")?;
                let name = percent_encoding::percent_decode_str(encoded)
                    .decode_utf8()
                    .ok()?;
                allowed(&name).then(|| Self::Named(name.into_owned()))
            }
        }
    }

    fn name(&self, prompt: &str, model: &str, today: &str) -> String {
        let value: String = match self {
            Self::Day => return today.to_owned(),
            Self::Month => return today[..7].to_owned(),
            Self::Named(value) => return value.clone(),
            Self::Model => model
                .trim()
                .chars()
                .map(|c| {
                    if c.is_alphanumeric() || "._- ".contains(c) {
                        c
                    } else {
                        '-'
                    }
                })
                .take(48)
                .collect(),
            Self::Words(count) => {
                let caption = if prompt.trim_start().starts_with('{') {
                    serde_json::from_str::<serde_json::Value>(prompt).ok()
                } else {
                    None
                };
                let text = caption
                    .as_ref()
                    .and_then(|v| v.get("high_level_description")?.as_str())
                    .unwrap_or(prompt);
                text.split(|c: char| !c.is_alphanumeric())
                    .filter(|s| !s.is_empty())
                    .take(*count)
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(48)
                    .collect()
            }
        };
        let name = value.trim_matches([' ', '.']);
        if name.is_empty() {
            today.to_owned()
        } else if allowed(name) {
            name.to_owned()
        } else {
            format!("_{name}")
        }
    }

    pub(super) fn resolve(
        &self,
        root: &Path,
        prompt: &str,
        model: &str,
    ) -> Result<String, LibraryError> {
        let name = self.name(
            prompt,
            model,
            &chrono::Local::now().format("%Y-%m-%d").to_string(),
        );
        let path = root.join(&name);
        match fs::symlink_metadata(&path) {
            Ok(meta) if !plain_directory(&meta) => {
                return Err(io(&path, "not a regular work folder"))
            }
            #[cfg(windows)]
            Ok(_) => {
                let real = path.canonicalize().map_err(|e| io(&path, e))?;
                if real.parent() != Some(root.canonicalize().map_err(|e| io(root, e))?.as_path()) {
                    return Err(io(&path, "work folder outside library"));
                }
                if let Some(actual) = real.file_name().and_then(|s| s.to_str()).filter(|s| allowed(s)) {
                    return Ok(actual.to_owned());
                }
                return Err(io(&path, "invalid work folder"));
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(io(&path, e)),
            _ => {}
        }
        Ok(name)
    }
}

fn plain_directory(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.is_dir() && !meta.is_symlink()
}

impl Library {
    pub(crate) fn work_folders(&self) -> Result<Vec<String>, LibraryError> {
        let root = self.works();
        let entries = match fs::read_dir(&root) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(io(&root, e)),
        };
        let mut names = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|e| io(&root, e))?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if allowed(&name) && entry.metadata().is_ok_and(|m| plain_directory(&m)) {
                names.push(name);
            }
        }
        names.sort_unstable_by(|a, b| b.cmp(a));
        Ok(names)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::{carry_job, RequestContext};

    #[test]
    fn safe_work_folders() {
        for bad in [
            "",
            "%2e%2e",
            "A%2FB",
            "dir%5Cfile",
            "C%3A",
            "nul",
            "Lpt1.tmp",
            "Con.",
            "%00",
            "%FF",
            "foo.",
        ] {
            assert_eq!(OutputFolder::parse(&format!("name:{bad}")), None, "{bad}");
        }
        let today = "2026-12-20";
        assert_eq!(OutputFolder::Month.name("", "", today), "2026-12");
        assert_eq!(
            OutputFolder::Words(1).name(" (Синий) лес!", "", today),
            "Синий"
        );
        assert_eq!(
            OutputFolder::Words(4).name("One two three four five", "", today),
            "One two three four"
        );
        assert_eq!(
            OutputFolder::Model.name("", "FLUX.3/Klein", today),
            "FLUX.3-Klein"
        );
        assert_eq!(OutputFolder::Words(1).name("con", "", today), "_con");
    }

    #[tokio::test]
    async fn queued_output_folder_belongs_to_the_request_and_is_always_indexed() {
        let root = tempfile::tempdir().unwrap();
        let lib = std::sync::Arc::new(Library::new(root.path().join("data")));
        let writer = lib.clone();
        let mut request = RequestContext::new("window:one".into(), None);
        request.folder = OutputFolder::parse("name:%D0%98%D1%8E%D0%BB%D1%8C%202").unwrap();
        let job = request
            .run(async {
                carry_job(move |()| writer.add(super::super::tests::new_work("test", 1)).unwrap())
            })
            .await;
        let work = RequestContext::new("window:two".into(), None)
            .run(async { job(()) })
            .await;
        assert!(work.file.starts_with("Июль 2/0001-"), "{}", work.file);
        assert_eq!(work.project, None);
        let second = lib.add(super::super::tests::new_work("two", 2)).unwrap();
        assert!(!second.file.starts_with("Июль 2/"));
        assert_eq!(lib.work_folders().unwrap().len(), 2);
        assert_eq!(
            lib.list(&super::super::Query {
                limit: 10,
                ..Default::default()
            })
            .unwrap()
            .works
            .len(),
            2
        );
        assert!(lib.image(&work.id).unwrap().is_file());
    }
}
