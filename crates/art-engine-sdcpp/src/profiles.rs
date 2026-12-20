//! Checkpoint-specific corrections to legacy SDCPP example recipes.
//! Keep the signed catalog intact. Explicit requests still win over defaults.
use crate::recipes::Recipe;
use std::borrow::Cow;

pub(crate) fn apply(recipe: &mut Recipe) {
    let d = &mut recipe.defaults;
    if d.sampling_method.as_deref() != Some("euler")
        || d.scheduler.is_some()
        || !d.custom_sigmas.is_empty()
    {
        return;
    }
    // Match only the shipped tuples; do not reinterpret future catalog revisions.
    let (steps, cfg, sampler, schedule) = match (recipe.id.as_str(), d.steps, d.cfg_scale) {
        // chatrlabs/Omni: non-distilled, no Turbo LoRA. SDCPP supports ER SDE for flow.
        ("qwen-image-21-uncensored", Some(20), Some(1.0)) => (35, 5.0, "er_sde", Some("simple")),
        // Qwen's 40-step example, SDCPP's 2.1 CFG and schedule (not Turbo).
        ("qwen-image-21", Some(20), Some(1.0)) => (40, 6.0, "euler", Some("flux")),
        ("flux3-klein-base", Some(20), Some(4.0)) => (50, 3.5, "euler", None),
        ("krea2-raw", Some(20), Some(3.5)) => (52, 3.5, "euler", None),
        ("fibo2-dev", Some(20), Some(5.0)) => (50, 5.0, "euler", None),
        ("moss-image-sft", Some(20), Some(3.0)) => (50, 3.0, "euler", None),
        ("iris-3b", Some(20), Some(3.0)) => (100, 3.0, "dpm++2m", None),
        ("sakura-iris-3b-uncensored", Some(20), Some(3.0)) => (30, 3.0, "dpm++2m", None),
        // Nucleus quick start, not the paper's benchmark CFG.
        ("nucleus-image", Some(24), Some(4.5)) => (50, 4.0, "euler", None),
        _ => return,
    };
    if recipe.id == "nucleus-image" && (d.width, d.height) == (Some(768), Some(768)) {
        d.width = Some(1024);
        d.height = Some(1024);
    }
    d.steps = Some(steps);
    d.cfg_scale = Some(cfg);
    d.sampling_method = Some(sampler.into());
    d.scheduler = schedule.map(str::to_owned);
}

// ideogram-oss/ideogram4 sampler_configs.py stores polish steps first;
// SDCPP's GuidanceBranches::scale_at indexes in *execution* order.
pub(crate) fn guidance_args(
    family: &str,
    steps: u32,
    cfg: f32,
    scheduler: Option<&str>,
    sampler: Option<&str>,
) -> Option<&'static str> {
    if family != "ideogram4"
        || cfg != 7.
        || !matches!(scheduler, None | Some("logit_normal"))
        || sampler != Some("euler")
    {
        return None;
    }
    match steps {
        12 => Some("guidance_schedule=7x11+3x1,mu=0.5,std=1.75"),
        20 => Some("guidance_schedule=7x18+3x2,mu=0,std=1.75"),
        48 => Some("guidance_schedule=7x45+3x3,mu=0,std=1.5"),
        _ => None,
    }
}

// Ideogram 4 was trained on JSON. Preserve authored captions byte-for-byte.
// Serialize the user text as a string, never as object keys. Field order matters.
pub(crate) fn caption<'a>(family: &str, text: &'a str) -> Cow<'a, str> {
    if family != "ideogram4"
        || text.trim().is_empty()
        || matches!(
            serde_json::from_str::<serde_json::Value>(text),
            Ok(serde_json::Value::Object(_))
        )
    {
        return Cow::Borrowed(text);
    }
    let quoted = serde_json::to_string(text).expect("JSON string");
    Cow::Owned(format!(
        r#"{{"high_level_description":{quoted},"compositional_deconstruction":{{"background":"","elements":[{{"type":"obj","desc":{quoted}}}]}}}}"#
    ))
}

// The pDMD weights use the MiniMaxH3Scheduler grid, not P-H3's distilled
// eight-step table. Two evaluations: shift=12 on linspace(1, 0, 3).
const PDMD_FUSED: &str = "5feaeef13df31f98f36364a95e7ce9e8";

pub(crate) fn pdmd_sigmas(request: &art_engine_api::Request) -> Option<[f32; 3]> {
    if request.family != "p-h3-image" || request.steps != 2
        || !matches!(request.operation, art_engine_api::Operation::Create | art_engine_api::Operation::Edit)
        || request.sampler.as_deref() != Some("euler") || request.scheduler.as_deref() != Some("simple")
        || request.lora_ids.len() != request.loras.len() {
        return None;
    }
    request.lora_ids.iter().zip(&request.loras)
        .any(|(id, lora)| id == PDMD_FUSED && lora.weight != 0.0)
        .then_some([1.0, 12.0 / 13.0, 0.0])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recipes::{known_of, CatalogueRecipe};
    #[test]
    fn pdmd_requires_exact_content_and_schedule() {
        use art_engine_api::{Request, Lora, Operation};
        let mut r = Request::new("p-h3-image", Operation::Create, "test", 1024, 1024, 2, 42);
        r.sampler = Some("euler".into());
        r.scheduler = Some("simple".into());
        r.loras.push(Lora { path: "renamed.safetensors".into(), weight: 1.0 });
        assert_eq!(pdmd_sigmas(&r), None);
        r.lora_ids.push(PDMD_FUSED.into());
        assert_eq!(pdmd_sigmas(&r), Some([1.0, 12.0 / 13.0, 0.0]));
        r.steps = 8;
        assert_eq!(pdmd_sigmas(&r), None);
        r.steps = 2;
        r.loras[0].weight = 0.0;
        assert_eq!(pdmd_sigmas(&r), None);
        r.loras[0].weight = 1.0;
        r.family = "minimax-h3-image".into();
        assert_eq!(pdmd_sigmas(&r), None);
    }
    #[test]
    fn polish_only_for_matching_presets() {
        let args = |family, n, cfg| guidance_args(family, n, cfg, None, Some("euler"));
        assert!(args("ideogram4", 20, 7.).unwrap().contains("7x18+3x2"));
        assert!(args("ideogram4", 12, 7.).unwrap().contains("7x11+3x1"));
        assert!(args("ideogram4", 48, 7.).unwrap().contains("7x45+3x3"));
        assert!(args("ideogram4-6", 12, 1.).is_none());
        assert!(args("ideogram4", 20, 5.).is_none());
        assert!(args("ideogram4", 21, 7.).is_none());
    }

    #[test]
    fn ideogram_keeps_spatial_captions_verbatim() {
        let zones = r#"{"high_level_description":"Две зоны","compositional_deconstruction":{"background":"paper","elements":[{"type":"obj","bbox":[100,50,900,450],"desc":"red lighthouse"},{"type":"obj","bbox":[320,550,900,950],"desc":"blue boat"}]}}"#;
        for family in ["ideogram4", "ideogram4-6"] {
            assert_eq!(caption(family, zones), zones);
        }
    }

    #[test]
    fn captions_are_scoped_and_preserve_text() {
        let text = "A lighthouse \"North\"\nВолны";
        let value = caption("ideogram4", text);
        let parsed: serde_json::Value = serde_json::from_str(&value).unwrap();
        assert_eq!(parsed["high_level_description"], text);
        assert_eq!(
            parsed["compositional_deconstruction"]["elements"][0]["desc"],
            text
        );
        assert_eq!(caption("ideogram4", &value), value);
        assert_eq!(caption("ideogram4-6", text), text);
        assert_eq!(caption("qwen-image-21", text), text);
    }

    #[test]
    fn catalog_and_execution_agree_on_profiles() {
        for (source, steps, cfg, sampler) in [
            (
                include_str!("../recipes/qwen-image-21-uncensored.json"),
                35,
                5.,
                "er_sde",
            ),
            (
                include_str!("../recipes/qwen-image-21.json"),
                40,
                6.,
                "euler",
            ),
            (
                include_str!("../recipes/qwen-image-21-turbo.json"),
                8,
                1.,
                "euler",
            ),
            (include_str!("../recipes/krea2-raw.json"), 52, 3.5, "euler"),
            (include_str!("../recipes/krea2-turbo.json"), 8, 1., "euler"),
            (
                include_str!("../recipes/flux3-klein-base.json"),
                50,
                3.5,
                "euler",
            ),
            (include_str!("../recipes/flux3-klein.json"), 16, 1., "euler"),
            (include_str!("../recipes/ideogram4.json"), 20, 7., "euler"),
            (include_str!("../recipes/ideogram4-6.json"), 12, 1., "euler"),
            (include_str!("../recipes/iris-3b.json"), 100, 3., "dpm++2m"),
            (
                include_str!("../recipes/sakura-iris-3b-uncensored.json"),
                30,
                3.,
                "dpm++2m",
            ),
            (
                include_str!("../recipes/nucleus-image.json"),
                50,
                4.,
                "euler",
            ),
            (include_str!("../recipes/fibo2-dev.json"), 50, 5., "euler"),
            (
                include_str!("../recipes/fibo2-edit-turbo.json"),
                4,
                1.,
                "euler",
            ),
            (
                include_str!("../recipes/moss-image-sft.json"),
                50,
                3.,
                "euler",
            ),
            (
                include_str!("../recipes/minimax-h3-image.json"),
                6,
                1.,
                "euler",
            ),
            (include_str!("../recipes/p-h3-image.json"), 8, 1., "euler"),
            (include_str!("../recipes/ming-image.json"), 12, 1., "euler"),
            (
                include_str!("../recipes/z-image-turbo.json"),
                9,
                1.,
                "euler",
            ),
            (
                include_str!("../recipes/z-image-turbo-nsfw.json"),
                9,
                1.,
                "euler",
            ),
        ] {
            let cat = CatalogueRecipe {
                spec: serde_json::from_str(source).unwrap(),
                verified: serde_json::from_str("{}").unwrap(),
            };
            let mut known = known_of(&cat).unwrap();
            let d = known.family.defaults;
            assert_eq!(
                (d.steps, d.guidance, d.sampler.as_deref()),
                (steps, Some(cfg), Some(sampler)),
                "{}",
                known.recipe.id
            );
            assert_eq!(known.recipe.defaults.scheduler, d.scheduler);
            if sampler == "er_sde" {
                assert_eq!(d.scheduler.as_deref(), Some("simple"));
            }
            known.recipe.defaults.steps = Some(17);
            apply(&mut known.recipe);
            assert_eq!(known.recipe.defaults.steps, Some(17));
        }
    }
}
