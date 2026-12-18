//! Comparison grids (H2, H3, H4; R4): one recipe made again along up to three axes, each cell an ordinary task of
//! the queue. A grid keeps nothing of its own in the queue: pause, stop, continue after a restart and repeat are
//! the tasks'. Its record (`data/grids/<id>.json`) ties the cells to their tasks and keeps the axes and labels.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(crate) const MOST_AXES: usize = 3;
pub(crate) const MOST_VALUES: usize = 12;
pub(crate) const MOST_CELLS: usize = 256;
pub(crate) const MOST_FRAGMENTS: usize = 5;

/// One axis of a grid, as the window or an agent asks for it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Axis {
    /// A field of the recipe: `steps`, `guidance`, `seed`, `sampler`, `scheduler`, `width`, `height`, `size`
    /// (`"1024x768"`) or `raw.<key>` of the engine; a list of values or a range.
    Value {
        field: String,
        #[serde(default)]
        values: Vec<Value>,
        #[serde(default)]
        range: Option<Range>,
    },
    /// Models by id, on the same prompt and seed (H3).
    Model { values: Vec<String> },
    /// The weight of one LoRA of the recipe, by its asset id.
    LoraWeight {
        asset: String,
        #[serde(default)]
        values: Vec<f64>,
        #[serde(default)]
        range: Option<Range>,
    },
    /// Words of the prompt replaced: `find` as it is, then each of `values` in its place.
    Replace { find: String, values: Vec<String> },
    /// The prompt matrix (H4): every combination of the fragments added to the prompt, none to all.
    Matrix { fragments: Vec<String> },
    /// "Check every word" (H4): the prompt as it is, then with each fragment taken out of it.
    Drop { fragments: Vec<String> },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Range {
    pub(crate) from: f64,
    pub(crate) to: f64,
    pub(crate) step: f64,
}

/// What one value of an axis does to the recipe.
#[derive(Clone, Debug, PartialEq)]
enum Change {
    Field { field: String, value: Value },
    Lora { asset: String, weight: f64 },
    Replace { find: String, with: String },
    Add(Vec<String>),
    Drop(String),
}

/// One value of an axis: what the grid's header says and what it does.
#[derive(Clone, Debug, PartialEq)]
struct Step {
    label: String,
    change: Change,
}

/// A cell: where it stands on the axes and the recipe it makes.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Cell {
    pub(crate) at: Vec<usize>,
    pub(crate) recipe: Value,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Expanded {
    /// The base recipe with the seed every cell shares.
    pub(crate) base: Value,
    /// Fields of the base a model axis left to each model's own defaults.
    pub(crate) reset: Vec<String>,
    /// The header of each axis: one label per value.
    pub(crate) labels: Vec<Vec<String>>,
    pub(crate) cells: Vec<Cell>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct GridError {
    pub(crate) code: &'static str,
    pub(crate) detail: String,
}

impl GridError {
    fn new(code: &'static str, detail: impl Into<String>) -> Self {
        GridError { code, detail: detail.into() }
    }
}

const FIELDS: &[&str] = &["steps", "guidance", "seed", "sampler", "scheduler", "width", "height", "size"];
/// Fields whose good values depend on the model.
const MODEL_FIELDS: &[&str] = &["steps", "guidance", "sampler", "scheduler", "width", "height", "raw"];

/// The fields of the recipe an axis changes.
fn touches(axis: &Axis) -> Vec<&str> {
    match axis {
        Axis::Value { field, .. } if field == "size" => vec!["width", "height"],
        Axis::Value { field, .. } => vec![field.as_str()],
        Axis::Model { .. } => vec!["model"],
        Axis::LoraWeight { asset, .. } => vec![asset.as_str()],
        Axis::Replace { .. } | Axis::Matrix { .. } | Axis::Drop { .. } => vec!["prompt"],
    }
}

/// The values of a range, `to` included when a step lands on it; a step that does not move or too many values is
/// refused.
fn range_values(range: &Range) -> Result<Vec<f64>, GridError> {
    if !(range.step.is_finite() && range.step > 0.0 && range.from.is_finite() && range.to.is_finite()) {
        return Err(GridError::new("bad_range", format!("{} to {} by {}", range.from, range.to, range.step)));
    }
    let (low, high) = if range.from <= range.to { (range.from, range.to) } else { (range.to, range.from) };
    let count = ((high - low) / range.step + 1e-9).floor() as usize + 1;
    if count > MOST_VALUES {
        return Err(GridError::new("too_many_values", format!("{count} values, at most {MOST_VALUES}")));
    }
    let digits = decimals(range.step).max(decimals(range.from));
    let round = |value: f64| (value * 10f64.powi(digits)).round() / 10f64.powi(digits);
    let values: Vec<f64> = (0..count).map(|at| round(low + range.step * at as f64)).collect();
    Ok(if range.from <= range.to { values } else { values.into_iter().rev().collect() })
}

/// How many decimals a number shows, up to four.
fn decimals(value: f64) -> i32 {
    (0..=4).find(|digits| ((value * 10f64.powi(*digits)).round() - value * 10f64.powi(*digits)).abs() < 1e-6).unwrap_or(4)
}

fn number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        json!(value as i64)
    } else {
        json!(value)
    }
}

fn shown(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

fn steps_of(axis: &Axis, base: &Value) -> Result<Vec<Step>, GridError> {
    let prompt = base.get("prompt").and_then(Value::as_str).unwrap_or_default();
    let steps: Vec<Step> = match axis {
        Axis::Value { field, values, range } => {
            if !(FIELDS.contains(&field.as_str()) || field.strip_prefix("raw.").is_some_and(|key| !key.is_empty())) {
                return Err(GridError::new("bad_field", field.clone()));
            }
            let values: Vec<Value> = match range {
                Some(range) if values.is_empty() => range_values(range)?.into_iter().map(number).collect(),
                Some(_) => return Err(GridError::new("bad_range", format!("{field}: values and a range at once"))),
                None => values.clone(),
            };
            values.into_iter().map(|value| Step { label: shown(&value), change: Change::Field { field: field.clone(), value } }).collect()
        }
        Axis::Model { values } => values.iter().map(|id| Step { label: id.clone(), change: Change::Field { field: "model".into(), value: json!(id) } }).collect(),
        Axis::LoraWeight { asset, values, range } => {
            let listed = base.get("loras").and_then(Value::as_array).is_some_and(|loras| loras.iter().any(|lora| lora.get("asset").and_then(Value::as_str) == Some(asset)));
            if !listed {
                return Err(GridError::new("lora_not_in_recipe", asset.clone()));
            }
            let weights = match range {
                Some(range) if values.is_empty() => range_values(range)?,
                Some(_) => return Err(GridError::new("bad_range", "LoRA weight: values and a range at once")),
                None => values.clone(),
            };
            if let Some(weight) = weights.iter().find(|weight| !(-4.0..=4.0).contains(*weight)) {
                return Err(GridError::new("bad_range", format!("LoRA weight {weight}: from -4 to 4")));
            }
            weights.into_iter().map(|weight| Step { label: shown(&number(weight)), change: Change::Lora { asset: asset.clone(), weight } }).collect()
        }
        Axis::Replace { find, values } => {
            if find.trim().is_empty() || !prompt.contains(find.as_str()) {
                return Err(GridError::new("find_not_in_prompt", find.clone()));
            }
            std::iter::once(find.clone())
                .chain(values.iter().cloned())
                .map(|with| Step { label: with.clone(), change: Change::Replace { find: find.clone(), with } })
                .collect()
        }
        Axis::Matrix { fragments } => {
            if fragments.len() > MOST_FRAGMENTS {
                return Err(GridError::new("too_many_fragments", format!("{} fragments, at most {MOST_FRAGMENTS}", fragments.len())));
            }
            (0..1usize << fragments.len())
                .map(|mask| {
                    let taken: Vec<String> = fragments.iter().enumerate().filter(|(at, _)| mask & (1 << at) != 0).map(|(_, fragment)| fragment.clone()).collect();
                    Step { label: if taken.is_empty() { "-".into() } else { taken.join(" + ") }, change: Change::Add(taken) }
                })
                .collect()
        }
        Axis::Drop { fragments } => {
            if fragments.len() + 1 > MOST_VALUES {
                return Err(GridError::new("too_many_fragments", format!("{} fragments, at most {}", fragments.len(), MOST_VALUES - 1)));
            }
            if let Some(missing) = fragments.iter().find(|fragment| fragment.trim().is_empty() || !prompt.contains(fragment.as_str())) {
                return Err(GridError::new("find_not_in_prompt", missing.clone()));
            }
            std::iter::once(Step { label: "-".into(), change: Change::Add(Vec::new()) })
                .chain(fragments.iter().map(|fragment| Step { label: format!("- {fragment}"), change: Change::Drop(fragment.clone()) }))
                .collect()
        }
    };
    if steps.is_empty() {
        return Err(GridError::new("no_values", format!("{axis:?}")));
    }
    // the matrix is one axis of every combination of its fragments, up to 2^5
    if steps.len() > MOST_VALUES && !matches!(axis, Axis::Matrix { .. }) {
        return Err(GridError::new("too_many_values", format!("{} values, at most {MOST_VALUES}", steps.len())));
    }
    Ok(steps)
}

fn apply(recipe: &mut Value, change: &Change) {
    let fields = recipe.as_object_mut().expect("a recipe is an object");
    match change {
        Change::Field { field, value } if field == "size" => {
            let (width, height) = shown(value).split_once(['x', 'X', '×']).map_or((None, None), |(width, height)| (width.trim().parse::<u32>().ok(), height.trim().parse::<u32>().ok()));
            fields.insert("width".into(), json!(width));
            fields.insert("height".into(), json!(height));
        }
        Change::Field { field, value } => match field.strip_prefix("raw.") {
            Some(key) => {
                let raw = fields.entry("raw").or_insert_with(|| json!({}));
                if let Some(raw) = raw.as_object_mut() {
                    raw.insert(key.to_string(), value.clone());
                }
            }
            None => {
                fields.insert(field.clone(), value.clone());
            }
        },
        Change::Lora { asset, weight } => {
            if let Some(loras) = fields.get_mut("loras").and_then(Value::as_array_mut) {
                for lora in loras.iter_mut().filter(|lora| lora.get("asset").and_then(Value::as_str) == Some(asset)) {
                    lora["weight"] = json!(weight);
                }
            }
        }
        Change::Replace { find, with } => {
            let prompt = fields.get("prompt").and_then(Value::as_str).unwrap_or_default().replace(find.as_str(), with);
            fields.insert("prompt".into(), json!(prompt));
        }
        Change::Add(taken) => {
            if !taken.is_empty() {
                let prompt = fields.get("prompt").and_then(Value::as_str).unwrap_or_default().trim_end().trim_end_matches(',').to_string();
                let joined = std::iter::once(prompt).filter(|text| !text.is_empty()).chain(taken.iter().cloned()).collect::<Vec<_>>().join(", ");
                fields.insert("prompt".into(), json!(joined));
            }
        }
        Change::Drop(fragment) => {
            let prompt = fields.get("prompt").and_then(Value::as_str).unwrap_or_default().replacen(fragment.as_str(), "", 1);
            let tidy = prompt.split(',').map(str::trim).filter(|part| !part.is_empty()).collect::<Vec<_>>().join(", ");
            fields.insert("prompt".into(), json!(tidy));
        }
    }
}

/// The cells of a grid from the base recipe and its axes. Every cell makes one picture; all of them share the base's
/// seed (a new one when it has none), unless an axis changes the seed.
pub(crate) fn expand(base: &Value, axes: &[Axis], new_seed: impl FnOnce() -> u64) -> Result<Expanded, GridError> {
    if !base.is_object() {
        return Err(GridError::new("bad_recipe", "the base recipe is not an object"));
    }
    if axes.is_empty() || axes.len() > MOST_AXES {
        return Err(GridError::new("too_many_axes", format!("{} axes, one to {MOST_AXES}", axes.len())));
    }
    let mut base = base.clone();
    if ["count", "batch_count", "batch_size"].iter().any(|key| base.get(*key).is_some_and(|n| n.as_u64() != Some(1))) {
        return Err(GridError::new("bad_count", "every cell makes one picture: the base asks for more"));
    }
    if base.get("batch_count").is_none() { base["count"] = json!(1); }
    let touched: Vec<Vec<&str>> = axes.iter().map(touches).collect();
    let mut seen: Vec<&str> = Vec::new();
    for field in touched.iter().flatten() {
        if seen.contains(field) {
            return Err(GridError::new("field_twice", format!("two axes change {field}")));
        }
        seen.push(field);
    }
    if seen.contains(&"prompt") && base.get("template").is_some_and(|template| !template.is_null()) {
        return Err(GridError::new("prompt_final", "the base's prompt is final (it has a template): its words cannot be changed by an axis"));
    }
    if !seen.contains(&"seed") && base.get("seed").is_none_or(Value::is_null) {
        base["seed"] = json!(new_seed());
    }
    // a model axis compares each model on its own defaults: what the base set for the model in the form is dropped,
    // unless another axis sets it
    let mut reset = Vec::new();
    if seen.contains(&"model") {
        for field in MODEL_FIELDS.iter().filter(|field| !seen.contains(field)) {
            if base.as_object_mut().is_some_and(|fields| fields.remove(*field).is_some()) {
                reset.push((*field).to_string());
            }
        }
    }
    let steps: Vec<Vec<Step>> = axes.iter().map(|axis| steps_of(axis, &base)).collect::<Result<_, _>>()?;
    let total: usize = steps.iter().map(Vec::len).product();
    if total > MOST_CELLS {
        return Err(GridError::new("too_many_cells", format!("{total} cells, at most {MOST_CELLS}")));
    }
    let mut cells = Vec::with_capacity(total);
    for flat in 0..total {
        let mut rest = flat;
        let at: Vec<usize> = steps.iter().map(|axis| {
            let here = rest % axis.len();
            rest /= axis.len();
            here
        }).collect();
        let mut recipe = base.clone();
        for (axis, place) in steps.iter().zip(&at) {
            apply(&mut recipe, &axis[*place].change);
        }
        cells.push(Cell { at, recipe });
    }
    let labels = steps.iter().map(|axis| axis.iter().map(|step| step.label.clone()).collect()).collect();
    Ok(Expanded { base, reset, labels, cells })
}

mod picture;
mod service;

pub(crate) use service::{GridsError, Order};
pub(crate) use service::{create, list, picture, plan, remove, resume, retry, save_picture, stop, view};

#[cfg(test)]
mod tests;
