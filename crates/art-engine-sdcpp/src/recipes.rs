//! The model families the engine runs, as its own recipes describe them.
//!
//! A recipe is a JSON file of stable-diffusion.cpp (`examples/server/recipes`, MIT), with optional adapter slots:
//! which files a family needs, its defaults and what it can do. A family is offered only after it was run
//! through this adapter on a real card: [`CHECKED`] names those and what was seen working.

use art_engine_api::{Capabilities, Defaults, Family, MaskSupport, Role, SizeRule};
use serde::Deserialize;

use crate::extras;

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct Recipe {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub size_multiple: Option<u32>,
    pub slots: Vec<Slot>,
    #[serde(default)]
    pub required_any: Vec<Vec<String>>,
    #[serde(default)]
    pub defaults: RecipeDefaults,
    #[serde(default)]
    pub context: Context,
    #[serde(default)]
    pub disabled_features: Vec<String>,
    #[serde(default)]
    pub features: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct Slot {
    pub id: String,
    pub required: bool,
    /// The option of the context the slot's file goes under, for a slot [`Recipe::key_of`] does not know.
    #[serde(default)]
    pub option: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub(crate) struct RecipeDefaults {
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub steps: Option<u32>,
    pub cfg_scale: Option<f32>,
    pub distilled_guidance: Option<f32>,
    pub flow_shift: Option<f32>,
    pub sampling_method: Option<String>,
    pub scheduler: Option<String>,
    #[serde(default)]
    pub custom_sigmas: Vec<f32>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub(crate) struct Context {
    pub vae_format: Option<String>,
    pub model_args: Option<String>,
}

/// What was seen working for a family through this adapter, on top of making a picture from words.
pub(crate) struct Checked {
    recipe: &'static str,
    pub refine: bool,
    pub mask: bool,
    pub lora: bool,
    /// The size step the model's authors require, where it is coarser than the engine's own alignment: the
    /// engine pads a size the model was not made for and crops the result back.
    pub size_multiple: Option<u32>,
    /// How many reference pictures a request may carry (the family changes a picture by words with them), and
    /// the engine's preset for reading them, where the family needs one.
    pub references: u8,
    /// A request may change a picture by words alone, the picture being the engine's one reference. Offered only
    /// after a picture on the card showed the change asked for.
    pub edit_by_words: bool,
    pub reference_args: Option<&'static str>,
    /// The second pass at a larger size, and the step cache.
    pub hires: bool,
    pub cache: bool,
}

pub(crate) const CHECKED: &[Checked] = &[
    Checked {
        recipe: include_str!("../recipes/krea2-turbo.json"),
        refine: true,
        mask: true,
        lora: true,
        size_multiple: Some(16),
        references: 2,
        edit_by_words: false,
        reference_args: None,
        hires: true,
        cache: true,
    },
    Checked {
        recipe: include_str!("../recipes/flux3-klein.json"),
        refine: true,
        mask: true,
        lora: true,
        size_multiple: None,
        references: 4,
        edit_by_words: true,
        reference_args: None,
        hires: true,
        cache: true,
    },
];

/// Recipes run through the real library by the contract test before they are added to [`CHECKED`].
#[cfg(test)]
pub(crate) const CANDIDATES: &[Checked] = &[];

/// The sides a picture may have. The engine's own floor and ceiling are wider; these are the sizes the
/// families of the program are made for.
const MIN_SIDE: u32 = 256;
const MAX_SIDE: u32 = 4096;
const MAX_PIXELS: u64 = 4096 * 4096;

impl Recipe {
    pub(crate) fn disabled(&self, feature: &str) -> bool {
        self.disabled_features.iter().any(|disabled| disabled == feature)
    }

    /// The option key of the context a slot's file goes under.
    pub(crate) fn key_of(slot: &str) -> Option<&'static str> {
        Some(match slot {
            "model" => "model_path",
            "diffusion_model" => "diffusion_model_path",
            "high_noise_diffusion_model" => "high_noise_diffusion_model_path",
            "uncond_diffusion_model" => "uncond_diffusion_model_path",
            "clip_l" => "clip_l_path",
            "clip_g" => "clip_g_path",
            "clip_vision" => "clip_vision_path",
            "t5xxl" => "t5xxl_path",
            "llm" => "llm_path",
            "llm_vision" => "llm_vision_path",
            // A per-image option, never a context path (see krea::effective_loras).
            crate::krea::STYLE => "loras",
            "embeddings_connectors" => "embeddings_connectors_path",
            "vae" => "vae_path",
            "tae" | "taesd" => "taesd_path",
            "tokenizer" => "tokenizer",
            _ => return None,
        })
    }

    /// The slot a part goes to when it names none: the one slot of its role.
    pub(crate) fn slot_of(role: Role) -> Option<&'static str> {
        Some(match role {
            Role::Diffusion => "diffusion_model",
            Role::TextEncoder => "llm",
            Role::Vae => "vae",
            Role::PreviewDecoder => "tae",
            _ => return None,
        })
    }
}


impl Recipe {
    /// The option key a slot's file goes under: the recipe's own, else the engine's name for the slot.
    pub(crate) fn option_of<'a>(&'a self, slot: &str) -> Option<&'a str> {
        self.slots.iter().find(|declared| declared.id == slot).and_then(|declared| declared.option.as_deref()).or_else(|| Recipe::key_of(slot))
    }
}

/// What was seen working for a family through this adapter, on top of making a picture from words. A catalogue's
/// recipe carries it, and the program's publishing script runs the family through the adapter before it signs.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Verified {
    #[serde(default)]
    pub refine: bool,
    #[serde(default)]
    pub mask: bool,
    #[serde(default)]
    pub lora: bool,
    /// The size step the model's authors require, where it is coarser than the engine's own alignment.
    #[serde(default)]
    pub size_multiple: Option<u32>,
    /// How many reference pictures a request may carry.
    #[serde(default)]
    pub references: u8,
    #[serde(default)]
    pub edit_by_words: bool,
    /// The engine's preset for reading the reference pictures, where the family needs one.
    #[serde(default)]
    pub reference_args: Option<String>,
    #[serde(default)]
    pub hires: bool,
    #[serde(default)]
    pub cache: bool,
}

/// A family's recipe that comes with the program's catalogue: the engine's recipe JSON as `recipes/*.json` holds
/// it, and what was verified through this adapter. A family of the catalogue replaces a built-in one of its id.
#[derive(Clone, Debug)]
pub struct CatalogueRecipe {
    pub spec: serde_json::Value,
    pub verified: Verified,
}

/// The family a catalogue's recipe describes, or why it cannot be used by this adapter.
pub(crate) fn known_of(catalogue: &CatalogueRecipe) -> Result<Known, String> {
    let mut recipe: Recipe = serde_json::from_value(catalogue.spec.clone()).map_err(|error| format!("the recipe is not read: {error}"))?;
    if let Some(slot) = recipe.slots.iter().find(|slot| recipe.option_of(&slot.id).is_none()) {
        return Err(format!("{}: the slot {} has no option of the engine", recipe.id, slot.id));
    }
    crate::profiles::apply(&mut recipe);
    let family = family_of(&recipe, &catalogue.verified);
    Ok(Known { recipe, family, reference_args: catalogue.verified.reference_args.clone() })
}

#[derive(Clone, Debug)]
pub(crate) struct Known {
    pub recipe: Recipe,
    pub family: Family,
    pub reference_args: Option<String>,
}

fn family_of(recipe: &Recipe, checked: &Verified) -> Family {
    let multiple = checked.size_multiple.or(recipe.size_multiple).unwrap_or(8);
    let steps = recipe.defaults.steps.unwrap_or(20);
    // Catalogue 6 predates validation of 4.6 with SDCPP's native init_image
    // pipeline. Its FLUX.2 VAE can encode as well as decode. Do not equate
    // this with the instruction-only ref_images path or enable masks.
    let ideogram46 = recipe.id == "ideogram4-6"
        && recipe.slots.iter().any(|slot| slot.id == "vae" && slot.required)
        && recipe.features.iter().any(|feature| feature == "ref_images");
    let mut caps = Capabilities {
        create: true,
        refine: (checked.refine || ideogram46) && !recipe.disabled("img2img"),
        max_refine_strength: Some(crate::MAX_REFINE_STRENGTH),
        mask: if checked.mask && !recipe.disabled("mask_image") { MaskSupport::Native } else { MaskSupport::None },
        // sdcpp-c-1 maps only one prompt and one inpaint mask.
        max_region_conditions: 0,
        lora: checked.lora,
        // 4.6 explicitly declares ref_images in its signed recipe. The adapter
        // supplies one image through that option, not through an inpaint mask.
        references: if recipe.disabled("ref_images") {
            0
        } else if recipe.id == "ideogram4-6" && recipe.features.iter().any(|f| f == "ref_images") {
            checked.references.max(1)
        } else {
            checked.references
        },
        edit_by_words: checked.edit_by_words,
        // sdcpp-c-1 has no verified exact RGB edit input; reference images do not provide it.
        exact_colour: false,
        preview: !recipe.disabled("preview"),
        cancel: true,
        upscale: true,
        step_cache: checked.cache,
        ..Default::default()
    };
    if caps.refine && checked.hires {
        caps = caps.with_hires_profile(1.5, extras::DEFAULT_HIRES_DENOISE, steps.clamp(1, extras::MAX_HIRES_STEPS));
    }
    Family {
        id: recipe.id.clone(),
        name: recipe.name.clone(),
        caps,
        defaults: Defaults {
            width: recipe.defaults.width.unwrap_or(1024),
            height: recipe.defaults.height.unwrap_or(1024),
            steps,
            guidance: recipe.defaults.cfg_scale,
            sampler: recipe.defaults.sampling_method.clone(),
            scheduler: recipe.defaults.scheduler.clone(),
        },
        size: SizeRule { min_side: MIN_SIDE, max_side: MAX_SIDE, multiple, max_pixels: MAX_PIXELS },
        params: extras::params(checked.hires, checked.cache),
    }
}

fn of(list: &[Checked]) -> Vec<Known> {
    list.iter()
        .map(|checked| {
            let mut recipe: Recipe = serde_json::from_str(checked.recipe).expect("a recipe of the engine is valid JSON of its schema");
            crate::profiles::apply(&mut recipe);
            let verified = Verified {
                refine: checked.refine,
                mask: checked.mask,
                lora: checked.lora,
                size_multiple: checked.size_multiple,
                references: checked.references,
                edit_by_words: checked.edit_by_words,
                reference_args: checked.reference_args.map(str::to_string),
                hires: checked.hires,
                cache: checked.cache,
            };
            let family = family_of(&recipe, &verified);
            Known { recipe, family, reference_args: verified.reference_args }
        })
        .collect()
}

pub(crate) fn known() -> Vec<Known> {
    of(CHECKED)
}

/// The checked families and the candidates: what the contract test runs on the real library.
#[cfg(test)]
pub(crate) fn with_candidates() -> Vec<Known> {
    of(CHECKED).into_iter().chain(of(CANDIDATES)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use art_engine_api::{Operation, Pixels, Request, Source};
    use serde_json::json;

    #[test]
    fn ideogram_46_recipe_is_distilled_and_does_not_require_the_40_unconditional_model() {
        let recipe: Recipe = serde_json::from_str(include_str!("../recipes/ideogram4-6.json")).unwrap();
        assert_eq!(recipe.id, "ideogram4-6");
        let mut spec = recipe.clone();
        assert_eq!(family_of(&spec, &Verified::default()).caps.references, 1);
        assert!(family_of(&spec, &Verified::default()).caps.refine);
        spec.disabled_features.push("img2img".into());
        assert!(!family_of(&spec, &Verified::default()).caps.refine);
        spec.disabled_features.clear();
        spec.disabled_features.push("ref_images".into());
        assert_eq!(family_of(&spec, &Verified::default()).caps.references, 0);
        spec.disabled_features.clear();
        spec.id = "ideogram4".into();
        assert!(!family_of(&spec, &Verified::default()).caps.refine);
        assert_eq!(family_of(&spec, &Verified::default()).caps.references, 0);
        spec.id = recipe.id.clone();
        spec.features.clear();
        assert_eq!(family_of(&spec, &Verified::default()).caps.references, 0);
        assert_eq!(recipe.defaults.steps, Some(12));
        assert_eq!(recipe.defaults.cfg_scale, Some(1.0));
        assert_eq!(recipe.defaults.scheduler.as_deref(), Some("logit_normal"));
        assert_eq!(recipe.slots.iter().filter(|slot|slot.required).map(|slot| slot.id.as_str()).collect::<Vec<_>>(), ["diffusion_model", "llm", "vae"]);
        assert_eq!(recipe.slots.iter().filter(|slot|!slot.required).map(|slot|slot.id.as_str()).collect::<Vec<_>>(), ["tae"]);
        assert!(recipe.slots.iter().all(|slot| Recipe::key_of(&slot.id).is_some()));
    }

    #[test]
    fn every_checked_recipe_reads_and_every_slot_has_its_option_key() {
        let all = known();
        assert!(!all.is_empty());
        for Known { recipe, family, .. } in &all {
            assert!(family.size.accepts(family.defaults.width, family.defaults.height), "{}", recipe.id);
            assert!(family.caps.create);
            for slot in &recipe.slots {
                assert!(Recipe::key_of(&slot.id).is_some(), "{}: the slot {} has no option key", recipe.id, slot.id);
            }
            for group in &recipe.required_any {
                for slot in group {
                    assert!(recipe.slots.iter().any(|declared| &declared.id == slot), "{}: {slot} is not a declared slot", recipe.id);
                }
            }
        }
    }

    #[test]
    fn a_family_offers_what_was_seen_working_on_the_card_and_nothing_else() {
        let all = known();
        let family = |id: &str| &all.iter().find(|known| known.family.id == id).unwrap().family;
        let keys = |id: &str| family(id).params.iter().map(|param| param.key.as_str()).collect::<Vec<_>>();
        for id in ["krea2-turbo", "flux3-klein"] {
            let caps = &family(id).caps;
            assert!(caps.create && caps.refine && caps.step_cache && caps.cancel);
            assert_eq!(caps.mask, MaskSupport::Native);
            assert!(caps.lora, "{id}: a LoRA of the family's tree was run on the card (Krea 2 Turbo: the spec's edit LoRA; Klein: a style LoRA of Klein Base)");
            assert!(caps.upscale, "{id}: the engine upscales with ESRGAN/MoSR files without a diffusion pass");
            assert!(!caps.exact_colour, "{id}");
            assert_eq!(keys(id), ["hires_scale", "hires_denoise", "hires_steps", "cache_mode", "cache_threshold"]);
        }
        assert_eq!((family("krea2-turbo").caps.references, family("krea2-turbo").caps.edit_by_words), (2, false));
        assert_eq!((family("flux3-klein").caps.references, family("flux3-klein").caps.edit_by_words), (4, true));
    }

    #[test]
    fn hires_profile_is_opt_in_for_checked_refine_families() {
        let all = known();
        for (id, steps) in [("krea2-turbo", 8), ("flux3-klein", 16)] {
            let family = &all.iter().find(|known| known.family.id == id).unwrap().family;
            let profile = family.caps.hires_profile.expect("checked Refine and Hi-res");
            assert_eq!((profile.scale, profile.denoise, profile.steps), (1.5, 0.5, steps));

            let mut request = Request::new(id, Operation::Refine, "a cabin", 768, 768, steps, 1);
            request.source = Some(Source {
                image: Pixels::new(768, 768, 3, vec![0; 768 * 768 * 3]).unwrap(),
                strength: 0.5,
            });
            art_engine_api::validate(family, &request).unwrap();
            assert_eq!(crate::second_pass(family, &request).unwrap(), None);

            for (key, neutral) in [
                (extras::HIRES_SCALE, json!(1.0)),
                (extras::HIRES_DENOISE, json!(0.5)),
                (extras::HIRES_STEPS, json!(0)),
            ] {
                let param = family.params.iter().find(|param| param.key == key).unwrap();
                assert_eq!(param.default, neutral);
                request.raw.insert(key.into(), param.default.clone());
            }
            assert_eq!(crate::second_pass(family, &request).unwrap(), None);

            request.raw.insert(extras::HIRES_SCALE.into(), json!(profile.scale));
            request.raw.insert(extras::HIRES_DENOISE.into(), json!(profile.denoise));
            request.raw.insert(extras::HIRES_STEPS.into(), json!(profile.steps));
            art_engine_api::validate(family, &request).unwrap();
            let pass = crate::second_pass(family, &request).unwrap().expect("explicit Hi-res");
            assert_eq!((pass.width, pass.height, pass.denoise, pass.steps), (1152, 1152, 0.5, steps));
        }
    }

    #[test]
    fn hires_profile_is_omitted_without_both_effective_capabilities() {
        let spec = serde_json::from_str(CHECKED[0].recipe).unwrap();
        let mut catalogue = CatalogueRecipe { spec, verified: Verified::default() };
        for (refine, hires) in [(false, false), (true, false), (false, true)] {
            catalogue.verified.refine = refine;
            catalogue.verified.hires = hires;
            let caps = known_of(&catalogue).unwrap().family.caps;
            assert!(serde_json::to_value(caps).unwrap().get("hires_profile").is_none());
        }

        catalogue.verified.refine = true;
        catalogue.spec["disabled_features"] = json!(["img2img"]);
        let caps = known_of(&catalogue).unwrap().family.caps;
        assert!(serde_json::to_value(caps).unwrap().get("hires_profile").is_none());
    }

    #[test]
    fn every_recipe_file_of_the_folder_reads_by_the_same_schema() {
        let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("recipes");
        let mut seen = 0;
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            let recipe: Recipe = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
            assert_eq!(path.file_stem().unwrap().to_string_lossy(), recipe.id);
            seen += 1;
        }
        assert!(seen >= CHECKED.len());
    }
}
