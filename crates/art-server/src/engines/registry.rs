//! The engines the program runs. An adapter crate is named here and nowhere else: a new engine is a new crate
//! and one more entry of `build`. The order is the order the window shows them in.

use std::sync::Arc;
use std::time::Duration;

use art_engine_api::{Engine, ModelSet};

pub(crate) struct Entry {
    pub(crate) id: String,
    pub(crate) engine: Arc<dyn Engine>,
    /// Model sets the engine brings itself, with no files of the catalogue.
    pub(crate) own_sets: Vec<ModelSet>,
}

/// The test engine is for development and tests: a release build registers it only when asked by the
/// environment, and nothing offers it to a user.
fn test_engine_wanted() -> bool {
    cfg!(debug_assertions) || std::env::var("ART_STUDIO_MOCK_ENGINE").is_ok_and(|value| value == "1")
}

pub(super) fn build() -> Vec<Entry> {
    let mut all = Vec::new();
    if test_engine_wanted() {
        let step = Duration::from_millis(if cfg!(test) { 2 } else { 160 });
        all.push(Entry {
            id: art_engine_mock::ENGINE_ID.to_string(),
            engine: Arc::new(art_engine_mock::MockEngine::new(step)),
            own_sets: vec![art_engine_mock::MockEngine::set()],
        });
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_engine_is_registered_under_the_id_it_describes_itself_with() {
        let mut seen = std::collections::HashSet::new();
        for entry in build() {
            assert_eq!(entry.engine.describe().id, entry.id);
            assert!(seen.insert(entry.id.clone()), "{} is registered twice", entry.id);
        }
    }

    #[test]
    fn an_engine_s_own_sets_are_of_families_it_knows() {
        for entry in build() {
            let manifest = entry.engine.describe();
            for set in &entry.own_sets {
                assert!(manifest.family(&set.family).is_some(), "{}: {} is not a family of {}", set.id, set.family, entry.id);
            }
        }
    }
}
