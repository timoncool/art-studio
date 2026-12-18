mod graph;
mod store;

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Map, Value};

use crate::create::Recipe;

pub(crate) use store::PipelineStore;

pub(crate) const CREATE_BODY_LIMIT: usize = 2 * 1024 * 1024;
const LEGACY_RECORD_LIMIT: usize = CREATE_BODY_LIMIT + 1024;
pub(crate) const MAX_STEPS: usize = 32;
// A v1 record can gain an edge and port signatures per step when echoed.
pub(crate) const UPDATE_BODY_LIMIT: usize = LEGACY_RECORD_LIMIT + MAX_STEPS * 1024;
pub(crate) const MAX_PINS: usize = 32;
pub(crate) const MAX_ITEM_ID: usize = 64;
pub(crate) const MAX_LABEL_BYTES: usize = 200;
pub(crate) const PIN_FIELDS: &[&str] = &[
    "prompt", "negative", "seed", "steps", "guidance", "width", "height",
];

#[derive(Debug)]
pub(crate) enum PipelineError {
    Invalid(&'static str),
    TooLarge,
    Missing,
    Conflict { current: u64 },
    Storage(String),
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub(crate) struct Pipeline {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) revision: u64,
    pub(crate) steps: Vec<Step>,
    pub(crate) pins: Vec<Pin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) layout: Option<Vec<FormItem>>,
    edges: Vec<Edge>,
    ports: BTreeMap<String, Ports>,
    #[serde(skip_serializing_if = "Option::is_none")]
    edges_derived: Option<bool>,
}

impl Pipeline {
    fn from_definition(
        id: String,
        revision: u64,
        definition: Definition,
    ) -> Result<Self, PipelineError> {
        let Definition {
            name,
            steps,
            pins,
            layout,
            edges,
        } = definition;
        let edges_derived = edges.is_none().then_some(true);
        let edges = match edges {
            Some(edges) => edges,
            None => previous_edges(&steps)?,
        };
        let ports = validate_definition(&name, &steps, &pins, layout.as_deref(), &edges)?;
        Ok(Self {
            id,
            name,
            revision,
            steps,
            pins,
            layout,
            edges,
            ports,
            edges_derived,
        })
    }

    fn validate_explicit_markers(&self, saved: Option<&Self>) -> Result<(), PipelineError> {
        for (index, step) in self.steps.iter().enumerate() {
            if !uses_previous_source(&step.recipe) {
                continue;
            }
            let edge = self
                .edges
                .iter()
                .find(|edge| edge.to.step == step.id && edge.to.port == "source")
                .ok_or(PipelineError::Invalid("steps.recipe.source"))?;
            // Only the same marker on the same incoming edge is a saved annotation.
            let retained = saved.is_some_and(|saved| {
                saved.edges.contains(edge)
                    && saved.steps.iter().any(|saved_step| {
                        saved_step.id == step.id && uses_previous_source(&saved_step.recipe)
                    })
            });
            let predecessor = index.checked_sub(1).map(|index| &self.steps[index]);
            if !retained && !predecessor.is_some_and(|step| step.id == edge.from.step) {
                return Err(PipelineError::Invalid("steps.recipe.source"));
            }
        }
        Ok(())
    }

    #[allow(dead_code)]
    fn bind_pin_answers(&self, answers: &Map<String, Value>) -> Result<Vec<Step>, PipelineError> {
        validate_definition(
            &self.name,
            &self.steps,
            &self.pins,
            self.layout.as_deref(),
            &self.edges,
        )?;
        if answers.len() != self.pins.len()
            || self.pins.iter().any(|pin| !answers.contains_key(&pin.id))
        {
            return Err(PipelineError::Invalid("answers"));
        }

        let mut steps = self.steps.clone();
        for pin in &self.pins {
            let answer = &answers[&pin.id];
            let valid = match pin.field.as_str() {
                "prompt" | "negative" => answer.is_string(),
                "seed" => answer.as_u64().is_some(),
                "steps" | "width" | "height" => answer
                    .as_u64()
                    .is_some_and(|number| u32::try_from(number).is_ok()),
                "guidance" => answer
                    .as_f64()
                    .is_some_and(|number| number.abs() <= f64::from(f32::MAX)),
                _ => return Err(PipelineError::Invalid("pins.field")),
            };
            if !valid {
                return Err(PipelineError::Invalid("answers"));
            }
            let step = steps
                .iter_mut()
                .find(|step| step.id == pin.step)
                .ok_or(PipelineError::Invalid("pins.step"))?;
            let recipe = step
                .recipe
                .as_object_mut()
                .ok_or(PipelineError::Invalid("steps.recipe"))?;
            recipe.insert(pin.field.clone(), answer.clone());
        }
        validate_definition(
            &self.name,
            &steps,
            &self.pins,
            self.layout.as_deref(),
            &self.edges,
        )?;
        Ok(steps)
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Definition {
    pub(crate) name: String,
    pub(crate) steps: Vec<Step>,
    #[serde(default)]
    pub(crate) pins: Vec<Pin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) layout: Option<Vec<FormItem>>,
    #[serde(
        default,
        deserialize_with = "deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) edges: Option<Vec<Edge>>,
}

pub(crate) fn deserialize_present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
pub(crate) struct Edge {
    from: PortRef,
    to: PortRef,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
struct PortRef {
    step: String,
    port: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Ports {
    inputs: BTreeMap<String, PortType>,
    outputs: BTreeMap<String, PortType>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum PortType {
    Image,
    Mask,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum FormItem {
    Pin { pin: String },
    Heading { label: String },
    Divider {},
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

fn uses_previous_source(recipe: &Value) -> bool {
    recipe
        .get("source")
        .is_some_and(|source| source == &json!({"previous": true}))
}

fn previous_edges(steps: &[Step]) -> Result<Vec<Edge>, PipelineError> {
    let mut edges = Vec::new();
    for (index, step) in steps.iter().enumerate() {
        if uses_previous_source(&step.recipe) {
            let previous = index
                .checked_sub(1)
                .ok_or(PipelineError::Invalid("steps.recipe.source"))?;
            edges.push(Edge {
                from: PortRef {
                    step: steps[previous].id.clone(),
                    port: "image".into(),
                },
                to: PortRef {
                    step: step.id.clone(),
                    port: "source".into(),
                },
            });
        }
    }
    Ok(edges)
}

fn validate_recipe(
    value: &Value,
    source_connected: bool,
    mask_connected: bool,
) -> Result<Ports, PipelineError> {
    let mut checked = value.clone();
    if uses_previous_source(value) {
        if !source_connected {
            return Err(PipelineError::Invalid("steps.recipe.source"));
        }
        checked["source"] = Value::Null;
    }
    if contains_previous(&checked) {
        return Err(PipelineError::Invalid("steps.recipe.previous"));
    }
    let recipe: Recipe =
        serde_json::from_value(checked).map_err(|_| PipelineError::Invalid("steps.recipe"))?;
    if recipe.model.trim().is_empty() {
        return Err(PipelineError::Invalid("steps.recipe.model"));
    }
    if recipe.count != 1 || recipe.batch_size != 1 {
        return Err(PipelineError::Invalid("steps.recipe.count"));
    }
    let operation = recipe.operation.name();
    let valid_source = match (operation, &recipe.source, source_connected) {
        ("create", None, false) => true,
        ("create", _, _) | (_, Some(_), true) | (_, None, false) => false,
        (_, None, true) => true,
        (_, Some(source), false) => picture_ref(source.work.as_deref(), source.input.as_deref()),
    };
    if !valid_source {
        return Err(PipelineError::Invalid("steps.recipe.source"));
    }
    let valid_mask = match (operation, &recipe.mask, mask_connected) {
        ("fill", Some(mask), false) => picture_ref(mask.work.as_deref(), mask.input.as_deref()),
        ("fill", None, true) => true,
        ("fill", _, _) | (_, Some(_), _) | (_, None, true) => false,
        (_, None, false) => true,
    };
    if !valid_mask {
        return Err(PipelineError::Invalid("steps.recipe.mask"));
    }
    if recipe
        .references
        .iter()
        .any(|reference| !picture_ref(reference.work.as_deref(), reference.input.as_deref()))
    {
        return Err(PipelineError::Invalid("steps.recipe.references"));
    }
    if (operation == "upscale") != recipe.upscale.is_some() {
        return Err(PipelineError::Invalid("steps.recipe.upscale"));
    }
    if (operation == "extend") != recipe.extend.is_some() {
        return Err(PipelineError::Invalid("steps.recipe.extend"));
    }
    let mut inputs = BTreeMap::new();
    if operation != "create" {
        inputs.insert("source".into(), PortType::Image);
    }
    if operation == "fill" {
        inputs.insert("mask".into(), PortType::Mask);
    }
    Ok(Ports {
        inputs,
        outputs: BTreeMap::from([("image".into(), PortType::Image)]),
    })
}

fn validate_definition(
    name: &str,
    steps: &[Step],
    pins: &[Pin],
    layout: Option<&[FormItem]>,
    edges: &[Edge],
) -> Result<BTreeMap<String, Ports>, PipelineError> {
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
    let mut ordered_ids = Vec::with_capacity(steps.len());
    let mut connected_inputs = HashSet::new();
    for edge in edges {
        if !connected_inputs.insert((edge.to.step.as_str(), edge.to.port.as_str())) {
            return Err(PipelineError::Invalid("edges.to"));
        }
    }
    let mut ports = BTreeMap::new();
    for step in steps {
        if !item_id(&step.id) || !step_ids.insert(step.id.as_str()) {
            return Err(PipelineError::Invalid("steps.id"));
        }
        if !label(&step.label) {
            return Err(PipelineError::Invalid("steps.label"));
        }
        let source_connected = connected_inputs.contains(&(step.id.as_str(), "source"));
        let mask_connected = connected_inputs.contains(&(step.id.as_str(), "mask"));
        let signature = match step.kind {
            StepKind::Recipe => validate_recipe(&step.recipe, source_connected, mask_connected)?,
        };
        ports.insert(step.id.clone(), signature);
        ordered_ids.push(step.id.as_str());
    }
    for edge in edges {
        let output = ports
            .get(&edge.from.step)
            .and_then(|signature| signature.outputs.get(&edge.from.port))
            .ok_or(PipelineError::Invalid("edges.from"))?;
        let input = ports
            .get(&edge.to.step)
            .and_then(|signature| signature.inputs.get(&edge.to.port))
            .ok_or(PipelineError::Invalid("edges.to"))?;
        if input != output {
            return Err(PipelineError::Invalid("edges.type"));
        }
    }
    graph::dependency_order(&ordered_ids, edges)?;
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
    validate_layout(pins, layout)?;
    Ok(ports)
}

fn validate_layout(pins: &[Pin], layout: Option<&[FormItem]>) -> Result<(), PipelineError> {
    let Some(layout) = layout else {
        return Ok(());
    };
    let mut placed_pins = HashSet::new();
    for item in layout {
        match item {
            FormItem::Pin { pin } => {
                if !pins.iter().any(|candidate| candidate.id == *pin) {
                    return Err(PipelineError::Invalid("layout.pin"));
                }
                if !placed_pins.insert(pin.as_str()) {
                    return Err(PipelineError::Invalid("layout.pin.duplicate"));
                }
            }
            FormItem::Heading { label: heading } if !label(heading) => {
                return Err(PipelineError::Invalid("layout.label"));
            }
            FormItem::Heading { .. } | FormItem::Divider {} => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bind_pin_answers_materializes_only_valid_answers() {
        let definition: Definition = serde_json::from_value(json!({
            "name": "Replay",
            "steps": [
                {"id": "draft", "label": "Draft", "kind": "recipe", "recipe": {
                    "model": "mock", "prompt": "Old draft", "raw": {"prompt": "keep"}
                }},
                {"id": "edit", "label": "Edit", "kind": "recipe", "recipe": {
                    "model": "mock", "operation": "edit", "source": {"previous": true},
                    "prompt": "Keep edit prompt"
                }}
            ],
            "pins": [
                {"id": "subject", "label": "Subject", "step": "draft", "field": "prompt"},
                {"id": "avoid", "label": "Avoid", "step": "draft", "field": "negative"},
                {"id": "seed", "label": "Seed", "step": "draft", "field": "seed"},
                {"id": "steps", "label": "Steps", "step": "edit", "field": "steps"},
                {"id": "width", "label": "Width", "step": "edit", "field": "width"},
                {"id": "height", "label": "Height", "step": "edit", "field": "height"},
                {"id": "guidance", "label": "Guidance", "step": "edit", "field": "guidance"}
            ]
        }))
        .unwrap();
        let mut pipeline = Pipeline::from_definition("scenario".into(), 7, definition).unwrap();
        let original = pipeline.clone();
        let answers = json!({
            "subject": "New draft", "avoid": "blur", "seed": u64::MAX,
            "steps": 20, "width": 512, "height": 768, "guidance": 3.25
        });
        let answers = answers.as_object().unwrap();
        let mut expected = original.steps.clone();
        expected[0].recipe = json!({
            "model": "mock", "prompt": "New draft", "negative": "blur", "seed": u64::MAX,
            "raw": {"prompt": "keep"}
        });
        expected[1].recipe = json!({
            "model": "mock", "operation": "edit", "source": {"previous": true},
            "prompt": "Keep edit prompt", "steps": 20, "width": 512, "height": 768,
            "guidance": 3.25
        });
        assert_eq!(pipeline.bind_pin_answers(answers).unwrap(), expected);

        let mut invalid = answers.clone();
        let subject = invalid.remove("subject").unwrap();
        assert!(matches!(
            pipeline.bind_pin_answers(&invalid),
            Err(PipelineError::Invalid("answers"))
        ));
        invalid.insert("unknown".into(), subject);
        assert!(matches!(
            pipeline.bind_pin_answers(&invalid),
            Err(PipelineError::Invalid("answers"))
        ));

        for (id, value) in [
            ("subject", json!(7)),
            ("avoid", Value::Null),
            ("seed", json!(-1)),
            ("steps", json!(20.5)),
            ("width", json!(u64::from(u32::MAX) + 1)),
            ("height", json!("768")),
            ("guidance", json!(f64::MAX)),
        ] {
            let mut invalid = answers.clone();
            invalid.insert(id.into(), value);
            assert!(
                matches!(
                    pipeline.bind_pin_answers(&invalid),
                    Err(PipelineError::Invalid("answers"))
                ),
                "accepted invalid answer for {id}"
            );
        }
        assert_eq!(pipeline, original);

        pipeline.pins.clear();
        assert_eq!(
            pipeline.bind_pin_answers(&Map::new()).unwrap(),
            original.steps
        );
    }
}
