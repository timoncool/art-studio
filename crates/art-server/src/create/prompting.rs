use super::recipe::{recheck, Prepared, Recipe, Ways};
use super::CreateError;
use crate::prompts::{Ask, Launch, PromptError, Prompts};

/// The settings of a recipe's styles fill what the recipe leaves out; what the recipe says is never changed.
pub(super) fn with_style_params(mut asked: Recipe, prompts: &Prompts) -> Result<Recipe, CreateError> {
    if asked.template.is_some() || asked.styles.is_empty() {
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

/// A prepared recipe per seed, each with the text its picture is made from. Every text is written, and every
/// refusal is raised, before the first picture is queued. A recipe that carries its `template` is a kept one: its
/// text is final and stays as it is.
pub(super) fn units(prepared: &Prepared, prompts: &Prompts, seeds: &[u64]) -> Result<Vec<Prepared>, CreateError> {
    let recipe = &prepared.recipe;
    let texts: Vec<Launch> = if recipe.template.is_some() {
        vec![Launch { prompt: recipe.prompt.clone(), negative: recipe.negative.clone(), template: recipe.template.clone() }; seeds.len()]
    } else {
        let ask = Ask { prompt: &recipe.prompt, negative: recipe.negative.as_deref(), styles: &recipe.styles };
        match recipe.variants {
            Ways::Random => prompts.launches(&ask, seeds)?,
            Ways::All => prompts.launches_all(&ask, seeds.len() as u32)?,
        }
    };
    seeds
        .iter()
        .zip(texts)
        .map(|(seed, launch)| {
            let mut one = prepared.clone();
            one.recipe.seed = Some(*seed);
            one.recipe.count = 1;
            one.recipe.prompt = launch.prompt;
            one.recipe.negative = launch.negative;
            one.recipe.template = launch.template;
            recheck(&one)?;
            Ok(one)
        })
        .collect()
}
