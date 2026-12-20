//! How the sites name a base model, and which family of the program each name is. The names come from the
//! catalogue of families (`crate::families`); the family ids are the engine's recipes
//! (`art-engine-sdcpp/recipes/*.json`). A base the program has no family for maps to none and the card says so;
//! nothing is hidden for it.

/// A family of the program and its names on the sites.
pub(crate) struct Family {
    pub(crate) id: &'static str,
    pub(crate) name: &'static str,
    /// Values of Civitai's `baseModel` (its `/api/v1/enums` `BaseModel`).
    pub(crate) civitai: Vec<&'static str>,
    /// The original repository on Hugging Face, the target of `base_model:` tags.
    pub(crate) hf: &'static str,
}

fn all() -> impl Iterator<Item = Family> {
    crate::families::doc().families.iter().map(|family| Family { id: &family.id, name: &family.name, civitai: family.base.civitai.iter().map(String::as_str).collect(), hf: &family.base.hf })
}

pub(crate) fn name_only_families() -> Vec<&'static str> {
    all().filter(|family| family.civitai.is_empty()).map(|family| family.id).collect()
}

pub(crate) fn is_family(id: &str) -> bool {
    all().any(|family| family.id == id)
}

pub(crate) fn family(id: &str) -> Option<Family> {
    all().find(|family| family.id == id)
}

/// The family of a Civitai `baseModel`.
pub(crate) fn of_civitai(base: &str) -> Option<&'static str> {
    all().find(|family| family.civitai.contains(&base)).map(|family| family.id)
}

// HF redirects the old repository URL, but its filter matches the new tag only.
// Keep both forms readable without rewriting an already signed family document.
pub(crate) const PRUNA_REPO: &str = "PrunaAI/P-Image-OSS";

/// The family of a Hugging Face repository named as a base.
pub(crate) fn of_hf(repo: &str) -> Option<&'static str> {
    if repo.eq_ignore_ascii_case(PRUNA_REPO) {
        return family("p-h3-image").map(|item| item.id);
    }
    all().find(|family| family.hf.eq_ignore_ascii_case(repo)).map(|family| family.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_family_is_a_recipe_of_the_engine() {
        let recipes = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../art-engine-sdcpp/recipes");
        for family in all() {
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
        for family in all() {
            for name in family.civitai {
                assert!(known.contains(&name), "{name} is not a baseModel of Civitai");
                assert!(seen.insert(name), "{name} is named by two families");
            }
        }
        assert_eq!(of_civitai("Krea 2 Turbo"), Some("krea2-turbo"));
        assert_eq!(of_civitai("Krea 2"), Some("krea2-raw"));
        // a name of the site read from a sidecar or a header is the same family as on the site
        for family in all() {
            for name in &family.civitai {
                assert_eq!(crate::families::doc().family_of_base(name).map(|found| found.id.as_str()), Some(family.id), "{name}");
            }
            assert_eq!(crate::families::doc().family_of_base(family.hf).map(|found| found.id.as_str()), Some(family.id), "{}", family.hf);
        }
        assert_eq!(of_civitai("SDXL 1.0"), None);
        assert_eq!(of_hf("qwen/qwen-image-2.1"), Some("qwen-image-21"));
        assert!(family("fibo2-dev").is_some() && !is_family("sdxl"));
    }
}
