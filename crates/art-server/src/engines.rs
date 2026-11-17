//! What this computer can run and what runs on it: the registered engines with the one owner of the loaded
//! model, the memory a model may take, the card and its driver, the presets a first run offers, and what the
//! person chose in the settings.

mod arbiter;
pub(crate) mod benchmark;
pub(crate) mod builds;
pub(crate) mod compat;
pub(crate) mod failures;
mod host;
pub(crate) mod hw;
pub(crate) mod presets;
mod registry;
pub(crate) mod selection;
#[cfg(test)]
pub(crate) mod testing;

pub(crate) use host::{Busy, Engines, LibraryHeld, Model};
pub(crate) use registry::{probe_folder, Entry};
