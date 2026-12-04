use super::recipe::{recheck, Prepared, Recipe, Ways};
use super::CreateError;
use art_engine_api::EngineError;
use crate::prompts::{cfg_ignores_negative, strip_comments, Ask, Launch, PromptError, Prompts};

/// The settings of a recipe's styles fill what the recipe leaves out; what the recipe says is never changed.
pub(super) fn with_style_params(mut asked: Recipe, prompts: &Prompts) -> Result<Recipe, CreateError> {
    asked.negative = asked.negative.filter(|text| !text.trim().is_empty());
    if asked.has_final_text() || asked.styles.is_empty() {
        return Ok(asked);
    }
    for (key, value) in prompts.style_params(&asked.styles)? {
        match key.as_str() {
            "width" => asked.width = asked.width.or(value.as_u64().map(|number| number as u32)),
            "height" => asked.height = asked.height.or(value.as_u64().map(|number| number as u32)),
            "steps" => asked.steps = asked.steps.or(value.as_u64().map(|number| number as u32)),
            "guidance" => asked.guidance = asked.guidance.or(value.as_f64().map(|number| number as f32)),
            "sampler" => asked.sampler = asked.sampler.or_else(|| value.as_str().map(str::to_string)),
            "scheduler" => asked.scheduler = asked.scheduler.or_else(|| value.as_str().map(str::to_string)),
            _ => return Err(PromptError::StyleParam(key).into()),
        }
    }
    Ok(asked)
}

/// The text of each picture, one per seed. Every text is written, and every refusal is raised, before the first
/// picture is queued. A recipe with either template keeps its resolved text.
pub(super) fn texts(prepared: &Prepared, prompts: &Prompts, seeds: &[u64]) -> Result<Vec<Launch>, CreateError> {
    let recipe = &prepared.recipe;
    let family = &prepared.model.family;
    if cfg_ignores_negative(family, recipe.guidance) && recipe.negative.as_deref().is_some_and(|text| !text.trim().is_empty()) {
        return Err(CreateError::Engine(EngineError::Unsupported { family: family.id.clone(), feature: "negative_prompt_at_cfg_one".into() }));
    }
    let written: Vec<Launch> = if recipe.has_final_text() {
        let launch = Launch {
            prompt: recipe.prompt.clone(),
            negative: recipe.negative.clone(),
            template: recipe.template.as_deref().map(strip_comments),
            negative_template: recipe.negative_template.as_deref().map(strip_comments),
            negative_dropped: Vec::new(),
        };
        vec![launch; seeds.len()]
    } else {
        let ask = Ask { prompt: &recipe.prompt, negative: recipe.negative.as_deref(), styles: &recipe.styles, family: Some(family), guidance: recipe.guidance };
        match recipe.variants {
            Ways::Random => prompts.launches(&ask, seeds)?,
            Ways::All => prompts.launches_all(&ask, seeds.len() as u32)?,
        }
    };
    for launch in &written {
        let mut one = prepared.clone();
        apply(&mut one, launch.clone());
        recheck(&one)?;
    }
    Ok(written)
}

pub(super) fn omit_ignored_negative(prepared: &mut Prepared) {
    if cfg_ignores_negative(&prepared.model.family, prepared.recipe.guidance) {
        prepared.recipe.negative = None;
    }
}

/// Puts the text of a picture into its recipe.
pub(super) fn apply(one: &mut Prepared, launch: Launch) {
    one.recipe.prompt = launch.prompt;
    one.recipe.negative = launch.negative;
    one.recipe.template = launch.template;
    one.recipe.negative_template = launch.negative_template;
}
