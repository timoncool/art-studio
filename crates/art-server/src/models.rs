//! The models the program can make pictures with: each is a set of files and the engine that runs it, shown as
//! a card. Today a set comes from the engine itself; the catalogue of families and the files on disk join here.

use art_engine_api::{Capabilities, Defaults, Family, ParamSpec, Place, SizeRule};
use serde::Serialize;

use crate::engines::{Engines, Entry, Model};

/// A model as the window shows it and as a recipe names it (`id`).
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Card {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) engine: String,
    pub(crate) engine_name: String,
    pub(crate) family: String,
    pub(crate) place: Place,
    /// Why the model cannot run on this computer now, as a code with its detail; absent when it can.
    pub(crate) unavailable: Option<art_engine_api::Unavailable>,
    pub(crate) caps: Capabilities,
    pub(crate) defaults: Defaults,
    pub(crate) size: SizeRule,
    pub(crate) params: Vec<ParamSpec>,
}

/// A model resolved for a run.
#[derive(Clone, Debug)]
pub(crate) struct Resolved {
    pub(crate) model: Model,
    pub(crate) family: Family,
    pub(crate) place: Place,
    pub(crate) engine_version: String,
}

fn of_entry(entry: &Entry) -> Vec<(Card, Resolved)> {
    let manifest = entry.engine.describe();
    let unavailable = match manifest.usable_backend() {
        Some(_) => None,
        None => manifest.backends.iter().find_map(|backend| backend.unavailable.clone()),
    };
    entry
        .own_sets
        .iter()
        .filter_map(|set| {
            let family = manifest.family(&set.family)?.clone();
            let card = Card {
                id: set.id.clone(),
                name: family.name.clone(),
                engine: manifest.id.clone(),
                engine_name: manifest.name.clone(),
                family: family.id.clone(),
                place: manifest.place,
                unavailable: unavailable.clone(),
                caps: family.caps.clone(),
                defaults: family.defaults.clone(),
                size: family.size.clone(),
                params: family.params.clone(),
            };
            let resolved = Resolved {
                model: Model { engine: manifest.id.clone(), set: set.clone() },
                family,
                place: manifest.place,
                engine_version: manifest.version.clone(),
            };
            Some((card, resolved))
        })
        .collect()
}

pub(crate) fn cards(engines: &Engines) -> Vec<Card> {
    engines.entries().iter().flat_map(of_entry).map(|(card, _)| card).collect()
}

/// The model a recipe names; `None` when there is no such model.
pub(crate) fn resolve(engines: &Engines, id: &str) -> Option<Resolved> {
    engines.entries().iter().flat_map(of_entry).find(|(card, _)| card.id == id).map(|(_, resolved)| resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_card_resolves_to_its_engine_and_family() {
        let engines = Engines::new();
        let cards = cards(&engines);
        assert!(!cards.is_empty(), "the test engine brings a model in tests");
        for card in cards {
            let resolved = resolve(&engines, &card.id).unwrap();
            assert_eq!((resolved.model.engine, resolved.family.id), (card.engine, card.family));
        }
        assert!(resolve(&engines, "no-such-model").is_none());
    }
}
