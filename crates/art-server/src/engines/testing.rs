//! A test engine whose family takes no negative prompt, like every family of the real engine.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use art_engine_api::{CancelFlag, Engine, EngineError, EngineManifest, Loaded, MemoryBudget, ModelFile, ModelSet, Output, Plan, Request, Sink};
use art_engine_mock::MockEngine;

use super::Entry;

/// The id of the model this engine brings.
pub(crate) const MODEL: &str = "mock-plain";

struct Plain(MockEngine);

impl Engine for Plain {
    fn describe(&self) -> EngineManifest {
        let mut manifest = self.0.describe();
        manifest.id = MODEL.into();
        for family in &mut manifest.families {
            family.caps.negative_prompt = false;
        }
        manifest
    }

    fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
        self.0.probe(path)
    }

    fn plan(&self, set: &ModelSet, request: &Request, budget: &MemoryBudget) -> Result<Plan, EngineError> {
        self.0.plan(set, request, budget)
    }

    fn load(&self, set: &ModelSet, budget: &MemoryBudget) -> Result<(), EngineError> {
        self.0.load(set, budget)
    }

    fn unload(&self) {
        self.0.unload()
    }

    fn loaded(&self) -> Option<Loaded> {
        self.0.loaded()
    }

    fn run(&self, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        self.0.run(request, cancel, sink)
    }
}

/// The entry to add to an engine list: one model, `mock-plain`, that takes no negative prompt.
pub(crate) fn without_negative() -> Entry {
    let mut set = MockEngine::set();
    set.id = MODEL.into();
    Entry { id: MODEL.into(), engine: Arc::new(Plain(MockEngine::new(Duration::from_millis(2)))), own_sets: vec![set] }
}
