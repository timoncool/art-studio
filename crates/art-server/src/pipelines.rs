mod store;

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::create::Recipe;

pub(crate) use store::PipelineStore;

pub(crate) const BODY_LIMIT: usize = 2 * 1024 * 1024;
pub(crate) const MAX_STEPS: usize = 32;
pub(crate) const MAX_PINS: usize = 32;
pub(crate) const MAX_ITEM_ID: usize = 64;
pub(crate) const MAX_LABEL_BYTES: usize = 200;
pub(crate) const PIN_FIELDS: &[&str] = &[
    "prompt", "negative", "seed", "steps", "guidance", "width", "height",
];

#[derive(Debug)]
pub(crate) enum PipelineError {
    Invalid(&'static str),
    Missing,
    Conflict { current: u64 },
    Storage(String),
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Pipeline {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) revision: u64,
    pub(crate) steps: Vec<Step>,
    pub(crate) pins: Vec<Pin>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Definition {
    pub(crate) name: String,
    pub(crate) steps: Vec<Step>,
    #[serde(default)]
    pub(crate) pins: Vec<Pin>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Step {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) kind: StepKind,
    pub(crate) recipe: Value,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum StepKind {
    Recipe,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Pin {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) step: String,
    pub(crate) field: String,
}

fn item_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ITEM_ID
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

fn label(text: &str) -> bool {
    !text.trim().is_empty() && text.len() <= MAX_LABEL_BYTES
}

fn contains_previous(value: &Value) -> bool {
    match value {
        Value::Object(fields) => {
            fields.contains_key("previous") || fields.values().any(contains_previous)
        }
        Value::Array(items) => items.iter().any(contains_previous),
        _ => false,
    }
}

fn picture_ref(work: Option<&str>, input: Option<&str>) -> bool {
    match (work, input) {
        (Some(id), None) | (None, Some(id)) => !id.trim().is_empty(),
        _ => false,
    }
}

fn validate_recipe(value: &Value, first: bool) -> Result<(), PipelineError> {
    let mut checked = value.clone();
    if checked
        .get("source")
        .is_some_and(|source| source == &json!({"previous": true}))
    {
        if first {
            return Err(PipelineError::Invalid("steps.recipe.source"));
        }
        checked["source"] = json!({ "work": "00000000-0000-4000-8000-000000000001" });
    }
    if contains_previous(&checked) {
        return Err(PipelineError::Invalid("steps.recipe.previous"));
    }
    let recipe: Recipe =
        serde_json::from_value(checked).map_err(|_| PipelineError::Invalid("steps.recipe"))?;
    if recipe.model.trim().is_empty() {
        return Err(PipelineError::Invalid("steps.recipe.model"));
    }
    if recipe.count != 1 {
        return Err(PipelineError::Invalid("steps.recipe.count"));
    }
    match (recipe.operation.name(), &recipe.source) {
        ("create", None) => {}
        ("create", Some(_)) | (_, None) => {
            return Err(PipelineError::Invalid("steps.recipe.source"))
        }
        (_, Some(source)) if !picture_ref(source.work.as_deref(), source.input.as_deref()) => {
            return Err(PipelineError::Invalid("steps.recipe.source"))
        }
        _ => {}
    }
    match (recipe.operation.name(), &recipe.mask) {
        ("fill", Some(mask)) if picture_ref(mask.work.as_deref(), mask.input.as_deref()) => {}
        ("fill", _) | (_, Some(_)) => return Err(PipelineError::Invalid("steps.recipe.mask")),
        _ => {}
    }
    if recipe
        .references
        .iter()
        .any(|reference| !picture_ref(reference.work.as_deref(), reference.input.as_deref()))
    {
        return Err(PipelineError::Invalid("steps.recipe.references"));
    }
    if (recipe.operation.name() == "upscale") != recipe.upscale.is_some() {
        return Err(PipelineError::Invalid("steps.recipe.upscale"));
    }
    if (recipe.operation.name() == "extend") != recipe.extend.is_some() {
        return Err(PipelineError::Invalid("steps.recipe.extend"));
    }
    Ok(())
}

fn validate_definition(name: &str, steps: &[Step], pins: &[Pin]) -> Result<(), PipelineError> {
    if !label(name) {
        return Err(PipelineError::Invalid("name"));
    }
    if steps.len() > MAX_STEPS {
        return Err(PipelineError::Invalid("steps"));
    }
    if pins.len() > MAX_PINS {
        return Err(PipelineError::Invalid("pins"));
    }
    let mut step_ids = HashSet::new();
    for (index, step) in steps.iter().enumerate() {
        if !item_id(&step.id) || !step_ids.insert(step.id.as_str()) {
            return Err(PipelineError::Invalid("steps.id"));
        }
        if !label(&step.label) {
            return Err(PipelineError::Invalid("steps.label"));
        }
        match step.kind {
            StepKind::Recipe => validate_recipe(&step.recipe, index == 0)?,
        }
    }
    let mut pin_ids = HashSet::new();
    let mut targets = HashSet::new();
    for pin in pins {
        if !item_id(&pin.id) || !pin_ids.insert(pin.id.as_str()) {
            return Err(PipelineError::Invalid("pins.id"));
        }
        if !label(&pin.label) {
            return Err(PipelineError::Invalid("pins.label"));
        }
        if !step_ids.contains(pin.step.as_str()) {
            return Err(PipelineError::Invalid("pins.step"));
        }
        if !PIN_FIELDS.contains(&pin.field.as_str())
            || !targets.insert((pin.step.as_str(), pin.field.as_str()))
        {
            return Err(PipelineError::Invalid("pins.field"));
        }
    }
    Ok(())
}
