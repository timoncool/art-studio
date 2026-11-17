//! Projects: a folder `<data>/projects/<pid>/` with `project.json` - the settings the project overrides, its prompt
//! history and its boards, saved atomically with a revision and the author of the save (as Speech Studio's projects
//! are). A project that does not open is listed with its reason and never stops the others or the start. The history
//! of all prompts, outside any project, is `<data>/prompt-history.json`.

mod bin;
mod error;
mod exchange;
mod history;
mod listing;
mod model;
mod store;

#[cfg(test)]
pub(crate) use bin::FolderBin;
pub(crate) use error::ProjectError;
pub(crate) use listing::{local_day_start, ListQuery, Sort};
pub(crate) use model::HISTORY_KEPT;
pub(crate) use store::{BoardEdit, Projects};

#[cfg(test)]
mod tests;
