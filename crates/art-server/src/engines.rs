//! What this computer can run and what runs on it: the registered engines with the one owner of the loaded
//! model, the memory a model may take, the card and its driver, the presets a first run offers, and what the
//! person chose in the settings.

mod advice;
mod arbiter;
pub(crate) mod benchmark;
pub(crate) mod builds;
mod calibration;
mod cloud_entry;
pub(crate) use cloud_entry::{cloud_estimates, read_catalog as read_cloud_catalog};
// The placement waits for a card per load in the engine contract: a process computes on the one card
// `CUDA_VISIBLE_DEVICES` leaves it, so nothing routes a task to another card yet.
#[cfg_attr(not(test), allow(dead_code))]
mod cards;
pub(crate) mod compat;
pub(crate) mod failures;
mod host;
pub(crate) mod hw;
mod layout;
pub(crate) mod presets;
mod registry;
pub(crate) mod runtime;
pub(crate) mod rules;
pub(crate) mod selection;
#[cfg(test)]
pub(crate) mod testing;

/// The whole memory of the card a model is judged against where no engine list is at hand: the card with the
/// limit of the settings, judged by the rule of `Engines::card_for_fit` on the engines `root` holds; 0 without one.
pub(crate) fn card_for_fit(root: &std::path::Path) -> u64 {
    use arbiter::Probe;
    let drawing = arbiter::DrawingFirst { inner: std::sync::Arc::new(arbiter::Drivers), card: arbiter::drawing_card_of(std::env::var("CUDA_VISIBLE_DEVICES").ok().as_deref()) };
    arbiter::card_judged(drawing.now(true), &rules::load(&crate::app::models_root(root)), registry::any_on_a_card(&registry::listed(root)))
}

/// Engines with the heavy test engine of `weights` bytes on a machine with one card of `card` bytes, under
/// the memory rules of the settings in `models_root`.
#[cfg(test)]
pub(crate) fn heavy_bench(weights: u64, card: u64, models_root: &std::path::Path) -> Engines {
    let machine = testing::FakeMachine::new(vec![testing::FakeMachine::card(card, card)], 64 << 30);
    let entry = testing::heavy(std::sync::Arc::new(testing::Heavy::new(machine.clone(), weights)));
    let root = models_root.to_path_buf();
    Engines::on_machine(entry, machine, move || rules::load(&root))
}

pub(crate) use advice::{quant_slot, Exit, Problem, Quant, QUANT_SLOT};
pub(crate) use host::{Advised, Busy, Doing, Engines, LibraryHeld, Measuring, Model};
pub(crate) use registry::{probe_folder, Entry};
