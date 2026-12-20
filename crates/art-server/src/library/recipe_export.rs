use std::collections::HashSet;

use serde_json::{json, Map, Value};

use super::work::{LibraryError, Work};
use crate::create::Recipe;
use crate::platform::workspace::is_pid;

const MAX_STEPS: usize = 64;
const UNKNOWN: &str = "unknown";

#[derive(Debug, PartialEq)]
pub(crate) enum RecipeExportError {
    Work(LibraryError),
    Invalid(&'static str),
}

/// Evidence from the saved run, not the model selection or the catalogue currently in use.
pub(crate) struct RecordedComponent<'a> {
    pub(crate) work: &'a str,
    pub(crate) slot: &'a str,
    pub(crate) identity: &'a str,
    pub(crate) revision: &'a str,
}

pub(crate) struct PinnedComponent<'a> {
    pub(crate) identity: &'a str,
    pub(crate) revision: &'a str,
    pub(crate) licence: Option<&'a str>,
}

/// Plans only metadata. The caller supplies saved public works and publishes the finished PNG.
pub(crate) fn plan_recipe_export(
    leaf: &str,
    mut lookup: impl FnMut(&str) -> Result<Work, LibraryError>,
    recorded: &[RecordedComponent<'_>],
    pins: &[PinnedComponent<'_>],
) -> Result<Value, RecipeExportError> {
    let mut id = leaf.to_owned();
    let mut seen = HashSet::new();
    let mut steps = Vec::new();
    loop {
        if !is_pid(&id) {
            return Err(RecipeExportError::Work(LibraryError::NotFound(id)));
        }
        if steps.len() == MAX_STEPS || !seen.insert(id.clone()) {
            return Err(RecipeExportError::Invalid("cyclic or too long work lineage"));
        }
        let work = lookup(&id).map_err(RecipeExportError::Work)?;
        if work.id != id || work.purpose.is_some() {
            return Err(RecipeExportError::Work(LibraryError::NotFound(id)));
        }
        steps.push(project_step(&work, recorded, pins)?);
        match work.parent {
            Some(parent) => id = parent.work,
            None => break,
        }
    }
    steps.reverse();
    let leaf = steps.last().expect("a successful lineage contains the requested work");
    Ok(json!({
        "id": leaf["id"], "recipe": leaf["recipe"], "origin": leaf["origin"], "parent": leaf["parent"],
        "recipe_export": { "version": 1, "steps": steps }
    }))
}

fn project_step(
    work: &Work,
    recorded: &[RecordedComponent<'_>],
    pins: &[PinnedComponent<'_>],
) -> Result<Value, RecipeExportError> {
    let saved = work.recipe.as_object().ok_or(RecipeExportError::Invalid("recipe is not an object"))?;
    if !matches!(work.operation.as_str(), "create" | "refine" | "fill" | "edit" | "upscale" | "extend")
        || saved.contains_key("source_work")
    {
        return Err(RecipeExportError::Invalid("unsupported recipe wire"));
    }
    let mut recipe = fields(saved, &[
        "model", "operation", "prompt", "negative", "width", "height", "steps", "seed", "guidance",
        "sampler", "scheduler", "count", "loopback_count", "source", "mask", "upscale", "extend",
        "references", "loras", "styles", "variants", "template", "raw",
    ]);
    if let Some(raw) = recipe.get("raw").and_then(Value::as_object) {
        const RAW: &[&str] = &["detail", "hires_scale", "hires_denoise", "hires_steps", "cache_mode", "cache_threshold"];
        if raw.iter().any(|(key, value)| !RAW.contains(&key.as_str()) || value.is_object() || value.is_array()) {
            return Err(RecipeExportError::Invalid("unapproved replay parameter"));
        }
    }
    let parsed: Recipe = serde_json::from_value(Value::Object(recipe.clone()))
        .map_err(|_| RecipeExportError::Invalid("invalid saved Create recipe"))?;
    if parsed.operation.name() != work.operation {
        return Err(RecipeExportError::Invalid("saved operation does not match recipe"));
    }
    let source_ids = parsed.source.iter().flat_map(|source| {
        [source.work.as_deref(), source.input.as_deref(), source.of.as_deref()].into_iter().flatten()
    });
    let picture_ids = parsed.mask.iter().chain(&parsed.references).flat_map(|picture| {
        [picture.work.as_deref(), picture.input.as_deref()].into_iter().flatten()
    });
    if source_ids.chain(picture_ids).any(|id| !is_pid(id)) {
        return Err(RecipeExportError::Invalid("recipe has a non-library picture reference"));
    }
    if let Some(extend) = recipe.get_mut("extend").and_then(Value::as_object_mut) {
        extend.retain(|key, _| matches!(key.as_str(), "left" | "right" | "top" | "bottom"));
    }

    let settings = project_settings(&work.origin.settings);
    let mut step = json!({
        "id": work.id, "recipe": recipe, "parent": work.parent, "prompt": work.prompt,
        "origin": {
            "engine": work.origin.engine, "engine_version": work.origin.engine_version,
            "model": work.origin.model, "family": work.origin.family, "place": work.origin.place,
            "seed": work.origin.seed, "settings": settings,
        },
        "components": components(&work.id, &parsed, recorded, pins)?,
    });
    if let Some(hint) = saved.get("hint") {
        if !hint.is_string() && !hint.is_null() {
            return Err(RecipeExportError::Invalid("invalid saved hint"));
        }
        step["hint"] = hint.clone();
    }
    if contains_private_value(&step) {
        return Err(RecipeExportError::Invalid("recipe requires private data"));
    }
    Ok(step)
}

fn fields(source: &Map<String, Value>, keys: &[&str]) -> Map<String, Value> {
    keys.iter().filter_map(|&key| source.get(key).map(|value| (key.to_owned(), value.clone()))).collect()
}

fn scalar_fields(source: &Map<String, Value>, keys: &[&str]) -> Map<String, Value> {
    let mut projected = fields(source, keys);
    projected.retain(|_, value| !value.is_array() && !value.is_object());
    projected
}

fn project_settings(source: &Map<String, Value>) -> Map<String, Value> {
    let mut settings = scalar_fields(source, &[
        "engine_commit", "steps", "requested_steps", "scheduled_steps", "sampler", "scheduler", "cfg_scale",
        "distilled_guidance", "flow_shift", "strength", "engine_strength", "references", "detail",
        "factor", "provider", "model",
    ]);
    if let Some(sigmas) = source.get("sigmas").filter(|value| value.as_array().is_some_and(|items| items.iter().all(Value::is_number))) {
        settings.insert("sigmas".into(), sigmas.clone());
    }
    match source.get("loras") {
        Some(Value::Array(loras)) if loras.iter().all(Value::is_object) => {
            let loras = loras.iter().filter_map(Value::as_object).map(|lora| {
                Value::Object(scalar_fields(lora, &["file", "weight", "tensors_applied", "tensors_total"]))
            }).collect();
            settings.insert("loras".into(), Value::Array(loras));
        }
        Some(Value::Null) => { settings.insert("loras".into(), Value::Null); }
        _ => {}
    }
    for (key, allowed) in [
        ("hires", &["width", "height", "denoise", "steps"][..]),
        ("cache", &["mode", "threshold"][..]),
        ("upscale", &["model", "model_scale", "passes", "factor"][..]),
        ("resolved", &["schema", "seed", "width", "height", "batch_count"][..]),
    ] {
        match source.get(key) {
            Some(Value::Object(value)) => {
                let mut projected = scalar_fields(value, allowed);
                if key == "resolved" {
                    if let Some(Value::Object(sample)) = value.get("sample_params") {
                        projected.insert("sample_params".into(), Value::Object(scalar_fields(sample, &[
                            "sample_method", "sample_steps", "scheduler", "eta", "shift",
                            "cfg_scale", "distilled_guidance",
                        ])));
                    }
                }
                settings.insert(key.into(), Value::Object(projected));
            }
            Some(Value::Null) => { settings.insert(key.into(), Value::Null); }
            _ => {}
        }
    }
    settings
}

fn components(
    work: &str,
    recipe: &Recipe,
    recorded: &[RecordedComponent<'_>],
    pins: &[PinnedComponent<'_>],
) -> Result<Vec<Value>, RecipeExportError> {
    let mut slots = vec![("model", UNKNOWN)];
    for lora in &recipe.loras {
        slots.push(("lora", lora.asset.as_str()));
    }
    for component in recorded.iter().filter(|component| component.work == work && component.slot != "lora") {
        if !slots.iter().any(|&(slot, _)| slot == component.slot) {
            slots.push((component.slot, UNKNOWN));
        }
    }
    slots[1 + recipe.loras.len()..].sort_unstable();
    slots.into_iter().map(|(slot, requested)| {
        let mut evidence = recorded.iter().filter(|binding| {
            binding.work == work && binding.slot == slot && (slot != "lora" || binding.identity == requested)
        });
        let (identity, revision, licence) = match (evidence.next(), evidence.next()) {
            (Some(binding), None) => {
                let mut matches = pins.iter().filter(|pin| pin.identity == binding.identity && pin.revision == binding.revision);
                let licence = match (matches.next(), matches.next()) {
                    (Some(pin), None) => pin.licence.unwrap_or(UNKNOWN),
                    _ => UNKNOWN,
                };
                (binding.identity, binding.revision, licence)
            }
            _ => (requested, UNKNOWN, UNKNOWN),
        };
        if [slot, identity, revision, licence].iter().any(|value| value.trim().is_empty()) {
            return Err(RecipeExportError::Invalid("invalid component evidence"));
        }
        Ok(json!({ "slot": slot, "identity": identity, "revision": revision, "licence": licence }))
    }).collect()
}

fn contains_private_value(value: &Value) -> bool {
    match value {
        Value::Object(fields) => fields.values().any(contains_private_value),
        Value::Array(items) => items.iter().any(contains_private_value),
        Value::String(text) => text.contains('\0') || text.split(|ch: char| {
            ch.is_whitespace() || matches!(ch, '"' | '\'' | '(' | ')' | '[' | ']' | '<' | '>' | '=')
        }).any(|word| {
            let lower = word.to_ascii_lowercase();
            word.starts_with(['/', '\\']) || word.starts_with("./") || word.starts_with("../")
                || word.starts_with("~/")
                || matches!(word.as_bytes(), [b'A'..=b'Z' | b'a'..=b'z', b':', ..])
                || lower.starts_with("file:")
                || lower.starts_with("sk-") || lower.starts_with("hf_")
                || word.split_once("://").is_some_and(|(_, rest)| rest.contains(['@', '?']))
        }),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn work(id: &str, parent: Option<&str>, recipe: Value) -> Work {
        serde_json::from_value(json!({
            "id": id, "created_at": 0, "file": "private/image.png", "width": 32, "height": 32,
            "prompt": "a kite", "operation": "create", "recipe": recipe,
            "parent": parent.map(|work| json!({ "work": work, "relation": "variation" })),
            "origin": {
                "engine": "mock", "engine_version": "1", "model": "mock", "family": "mock",
                "place": "local", "seed": 42,
                "settings": { "steps": 7, "private_path": "/home/me/image.png", "resolved": null },
            }
        })).unwrap()
    }

    #[test]
    fn work_recipe_export_plan_preserves_saved_intent_and_projects_metadata() {
        let root = work("root", None, json!({ "model": "mock", "steps": 7, "negative": null }));
        let leaf = work("leaf", Some("root"), json!({
            "model": "mock", "steps": 19, "hint": "portability",
            "loras": [{ "asset": "lora1", "weight": 0.7 }], "private_path": "/home/me/image.png",
        }));
        let recorded = [RecordedComponent { work: "leaf", slot: "model", identity: "mock-weights", revision: "r1" }];
        let pins = [PinnedComponent { identity: "mock-weights", revision: "r1", licence: Some("MIT") }];
        let plan = plan_recipe_export("leaf", |id| match id {
            "root" => Ok(root.clone()),
            "leaf" => Ok(leaf.clone()),
            _ => Err(LibraryError::NotFound(id.into())),
        }, &recorded, &pins).unwrap();
        let steps = plan["recipe_export"]["steps"].as_array().unwrap();
        assert_eq!(steps[0]["id"], "root");
        assert_eq!(steps[0]["recipe"]["steps"], 7);
        assert_eq!(steps[0]["recipe"].get("negative"), Some(&Value::Null));
        assert_eq!(steps[1]["recipe"]["steps"], 19);
        assert!(steps[1]["recipe"].get("negative").is_none());
        assert_eq!(steps[1]["hint"], "portability");
        assert_eq!(steps[1]["components"][0]["licence"], "MIT");
        assert_eq!(steps[1]["components"][1]["licence"], UNKNOWN);
        assert_eq!(plan["recipe"], steps[1]["recipe"]);
        assert_eq!(plan["origin"]["settings"].get("resolved"), Some(&Value::Null));
        assert!(!plan.to_string().contains("private"));
    }

    #[test]
    fn work_recipe_export_plan_refuses_bad_lineage_and_private_replay() {
        let mut leaf = work("leaf", Some("leaf"), json!({ "model": "mock" }));
        assert!(matches!(
            plan_recipe_export("leaf", |_| Ok(leaf.clone()), &[], &[]),
            Err(RecipeExportError::Invalid("cyclic or too long work lineage"))
        ));

        leaf.parent = None;
        leaf.recipe["raw"] = json!({ "path": "/home/me/model.gguf" });
        assert!(matches!(
            plan_recipe_export("leaf", |_| Ok(leaf.clone()), &[], &[]),
            Err(RecipeExportError::Invalid("unapproved replay parameter"))
        ));

        leaf.purpose = Some("style_preview".into());
        assert!(matches!(
            plan_recipe_export("leaf", |_| Ok(leaf.clone()), &[], &[]),
            Err(RecipeExportError::Work(LibraryError::NotFound(_)))
        ));
    }
}
