//! What this computer can run and what runs on it: the registered engines with the one owner of the loaded
//! model, the memory a model may take, the card and its driver, the presets a first run offers, and what the
//! person chose in the settings.

mod arbiter;
mod host;
pub(crate) mod hw;
pub(crate) mod presets;
mod registry;
pub(crate) mod selection;
#[cfg(test)]
pub(crate) mod testing;

pub(crate) use host::{Busy, Engines, Model};
pub(crate) use registry::Entry;
