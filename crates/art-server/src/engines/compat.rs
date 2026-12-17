//! What the program is written against: the builds of the engine whose revision it knows (shown in "About"), the
//! check that an engine's folder asks for ggml by a name of its own, and whether an update of a build is one the
//! program can take.

#[cfg(test)]
use std::path::Path;

use serde::Serialize;

/// The revisions of the engine the adapter accepts: the releases of the catalogue in use whose protocol it speaks,
/// newest first, then the revisions it was written against.
pub(crate) fn accepted() -> Vec<&'static str> {
    let mut all: Vec<&'static str> = crate::families::current().accepted.iter().filter(|(engine, _)| *engine == art_engine_sdcpp::ENGINE_ID).map(|(_, version)| *version).collect();
    for pin in art_engine_sdcpp::PINS {
        if !all.iter().any(|known| known.starts_with(pin) || pin.starts_with(known)) {
            all.push(pin);
        }
    }
    all
}

pub(crate) fn protocol_for(commit: &str) -> Option<&'static str> {
    if commit.is_empty() { return None; }
    let doc = crate::families::doc();
    if let Some(engine) = doc.engines.get(art_engine_sdcpp::ENGINE_ID) {
        let mut matching = engine.releases.iter().filter(|release| commit.starts_with(&release.version));
        if let Some(release) = matching.next() {
            if matching.next().is_some() || release.withdrawn || !art_engine_sdcpp::PROTOCOLS.contains(&release.protocol.as_str()) {
                return None;
            }
            return Some(release.protocol.as_str());
        }
    }
    // Original embedded pins all predate the three-argument log callback.
    art_engine_sdcpp::PINS.iter().any(|pin| commit.starts_with(pin)).then_some("sdcpp-c-1")
}

pub(crate) fn is_accepted(commit: &str) -> bool {
    protocol_for(commit).is_some()
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Row {
    pub(crate) engine: &'static str,
    pub(crate) commit: &'static str,
    /// `shipped` for the build the program brings, `upstream` for the upstream revision it was merged from.
    pub(crate) role: &'static str,
    /// The version of the program this row was checked with.
    pub(crate) program: String,
    /// Whether this is the build on the disk now.
    pub(crate) installed: bool,
}

/// The table of "About": every revision of the engine this program version takes, and which one is on the disk.
pub(crate) fn table(program_version: &str, installed_commit: Option<&str>) -> Vec<Row> {
    accepted()
        .iter()
        .enumerate()
        .map(|(at, commit)| Row {
            engine: art_engine_sdcpp::ENGINE_ID,
            commit,
            role: if at == 0 { "shipped" } else { "upstream" },
            program: program_version.to_string(),
            installed: installed_commit.is_some_and(|installed| installed.starts_with(commit)),
        })
        .collect()
}

/// An update of an engine's build is taken only when the program knows its revision.
pub(crate) fn update_allowed(url: &str) -> Result<String, String> {
    let commit = super::builds::commit_of_url(url).ok_or_else(|| url.to_string())?;
    if is_accepted(&commit) {
        Ok(commit)
    } else {
        Err(commit)
    }
}

/// A binary of an engine folder that asks for ggml by the name every ggml-based engine gives it (`ggml.dll`,
/// `libggml.so.0`): in one process with another ggml-based engine it would be given that engine's. The check is
/// `dub_core::compat::Tree::own_ggml`; what else it finds (AVX-512, unresolved imports) belongs to other gates.
#[cfg(test)]
pub(crate) fn common_ggml_in(folder: &Path) -> Result<Vec<String>, String> {
    let how = dub_core::compat::Tree { own_ggml: &[""], ..Default::default() };
    let found = dub_core::compat::check_tree(folder, &how)?;
    Ok(found
        .into_iter()
        .flat_map(|(path, problems)| {
            let name = path.strip_prefix(folder).unwrap_or(&path).display().to_string();
            problems.into_iter().filter_map(move |problem| match problem {
                dub_core::compat::Problem::CommonGgml(asked) => Some(format!("{name}: {asked}")),
                _ => None,
            })
        })
        .collect())
}

#[cfg(test)]
mod tests;
