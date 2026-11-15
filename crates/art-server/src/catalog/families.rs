//! How the sites name a base model, and which family of the program each name is. The family ids are the
//! engine's recipes (`art-engine-sdcpp/recipes/*.json`). A base the program has no family for maps to none and
//! the card says so; nothing is hidden for it.

/// A family of the program and its names on the sites.
pub(crate) struct Family {
    pub(crate) id: &'static str,
    /// Values of Civitai's `baseModel` (its `/api/v1/enums` `BaseModel`).
    pub(crate) civitai: &'static [&'static str],
    /// The original repository on Hugging Face, the target of `base_model:` tags.
    pub(crate) hf: &'static str,
}

pub(crate) const FAMILIES: &[Family] = &[
    Family { id: "krea2-turbo", civitai: &["Krea 2 Turbo"], hf: "krea/Krea-2-Turbo" },
    Family { id: "krea2-raw", civitai: &["Krea 2"], hf: "krea/Krea-2-Raw" },
    Family { id: "qwen-image-21", civitai: &["Qwen 2.1"], hf: "Qwen/Qwen-Image-2.1" },
    Family { id: "qwen-image-21-turbo", civitai: &[], hf: "Qwen/Qwen-Image-2.1-Turbo" },
    Family { id: "flux3-klein", civitai: &["Flux.3 Klein"], hf: "black-forest-labs/flux-3-image-klein" },
    Family { id: "flux3-klein-base", civitai: &["Flux.3 Klein-base"], hf: "black-forest-labs/flux-3-image-klein-base" },
    Family { id: "ideogram4", civitai: &["Ideogram 4.0"], hf: "ideogram-ai/ideogram-4-fp8" },
    Family { id: "fibo2-dev", civitai: &["Fibo 2.0"], hf: "briaai/Fibo-2.0-dev" },
    Family { id: "minimax-h3-image", civitai: &["MiniMax H3 Image"], hf: "MiniMaxAI/MiniMax-H3-Image" },
];

pub(crate) fn is_family(id: &str) -> bool {
    FAMILIES.iter().any(|family| family.id == id)
}

pub(crate) fn family(id: &str) -> Option<&'static Family> {
    FAMILIES.iter().find(|family| family.id == id)
}

/// The family of a Civitai `baseModel`.
pub(crate) fn of_civitai(base: &str) -> Option<&'static str> {
    FAMILIES.iter().find(|family| family.civitai.contains(&base)).map(|family| family.id)
}

/// The family of a Hugging Face repository named as a base.
pub(crate) fn of_hf(repo: &str) -> Option<&'static str> {
    FAMILIES.iter().find(|family| family.hf.eq_ignore_ascii_case(repo)).map(|family| family.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_family_is_a_recipe_of_the_engine() {
        let recipes = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../art-engine-sdcpp/recipes");
        for family in FAMILIES {
            let file = recipes.join(format!("{}.json", family.id));
            let recipe: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap_or_else(|e| panic!("{}: {e}", file.display()))).unwrap();
            assert_eq!(recipe["id"], family.id);
            assert!(
                recipe["model_url"].as_str().is_some_and(|url| url.ends_with(&format!("huggingface.co/{}", family.hf))),
                "{}: the recipe's model_url is {}, the table names {}",
                family.id,
                recipe["model_url"],
                family.hf
            );
        }
    }

    #[test]
    fn every_civitai_name_is_one_the_site_uses() {
        let enums: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/catalog/civitai_enums.json")).unwrap();
        let known: Vec<&str> = enums["BaseModel"].as_array().unwrap().iter().filter_map(|value| value.as_str()).collect();
        let mut seen = std::collections::HashSet::new();
        for family in FAMILIES {
            for name in family.civitai {
                assert!(known.contains(name), "{name} is not a baseModel of Civitai");
                assert!(seen.insert(*name), "{name} is named by two families");
            }
        }
        assert_eq!(of_civitai("Krea 2 Turbo"), Some("krea2-turbo"));
        assert_eq!(of_civitai("SDXL 1.0"), None);
        assert_eq!(of_hf("qwen/qwen-image-2.1"), Some("qwen-image-21"));
        assert!(family("fibo2-dev").is_some() && !is_family("sdxl"));
    }
}
