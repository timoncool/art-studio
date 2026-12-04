//! The words of a prompt: a syntax that makes many texts of one (`{a|b}`, `__wildcard__`, `${variable}`), the
//! wildcards a person keeps, the styles that wrap a prompt, and the ready prompts to start from. Nothing here
//! makes a picture: a task asks for the final text of each of its pictures before anything is queued.

mod compose;
mod error;
mod examples;
mod expand;
mod import;
mod styles;
mod syntax;
mod wildcards;

use std::path::PathBuf;
#[cfg(test)]
use std::sync::Arc;

use serde::Serialize;

use compose::compose;
use expand::{check, enumerate, random, random_with_origins, tidy_lines, Env};
use syntax::{parse, Template};

pub(crate) use error::PromptError;
pub(crate) use examples::subject as preview_subject;
pub(crate) use styles::{CoverNote, ExportFormat, NewStyle, PreviewFailure, StylePatch, Styles};
pub(crate) use syntax::strip_comments;
pub(crate) use wildcards::{Conflict, Wildcards};

#[cfg(test)]
use crate::assets::Bin;

/// How many ways a prompt is counted to, at most.
pub(crate) const VARIANT_LIMIT: u64 = 10_000;

/// What a person asked to be written: the prompt, the negative part and the styles to put around them.
pub(crate) struct Ask<'a> {
    pub(crate) prompt: &'a str,
    pub(crate) negative: Option<&'a str>,
    pub(crate) styles: &'a [String],
    /// With no model, a standalone prompt keeps the full text of its styles.
    pub(crate) family: Option<&'a art_engine_api::Family>,
    pub(crate) guidance: Option<f32>,
}

/// At CFG 1, supported negative prompts are ignored. Unsupported ones still reach validation.
pub(crate) fn cfg_ignores_negative(family: &art_engine_api::Family, guidance: Option<f32>) -> bool {
    family.caps.negative_prompt && guidance.or(family.defaults.guidance) == Some(1.0)
}

/// The text one picture is made from.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Launch {
    pub(crate) prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) negative: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) template: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) negative_template: Option<String>,
    /// Ids of the styles whose negative part the model cannot use.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) negative_dropped: Vec<String>,
}

#[derive(Serialize)]
pub(crate) struct StyleRanges {
    prompt: Vec<[usize; 2]>,
    negative: Vec<[usize; 2]>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Variant {
    pub(crate) n: u32,
    pub(crate) prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) negative: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Variants {
    /// How many different texts the prompt makes, counted up to `VARIANT_LIMIT`.
    pub(crate) total: u64,
    /// There are more than `total` says.
    pub(crate) capped: bool,
    pub(crate) variants: Vec<Variant>,
    /// Ids of the styles whose negative part was left out because the model takes no negative prompt.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) negative_dropped: Vec<String>,
}

pub(crate) struct Prompts {
    pub(crate) wildcards: Wildcards,
    pub(crate) styles: Styles,
}

struct Plan {
    prompt: Template,
    negative: Option<Template>,
    typed_groups: [Option<usize>; 2],
    clean: String,
    clean_negative: String,
    styled: bool,
    dropped: Vec<String>,
}

impl Plan {
    fn templates(&self) -> Vec<&Template> {
        std::iter::once(&self.prompt).chain(self.negative.as_ref()).collect()
    }

    fn launch(&self, mut texts: Vec<String>) -> Launch {
        let negative = texts.get(1).filter(|text| !text.is_empty()).cloned();
        let negative_template = (negative.as_deref().unwrap_or("") != self.clean_negative.as_str())
            .then(|| self.clean_negative.clone());
        let prompt = texts.remove(0);
        let template = (self.styled || prompt != self.clean).then(|| self.clean.clone());
        Launch { prompt, negative, template, negative_template, negative_dropped: self.dropped.clone() }
    }
}

impl Prompts {
    /// The prompts of a data folder: `<data>/prompts`.
    pub(crate) fn new(data: PathBuf) -> Self {
        let dir = data.join("prompts");
        Prompts { wildcards: Wildcards::new(dir.join("wildcards")), styles: Styles::new(dir) }
    }

    #[cfg(test)]
    pub(crate) fn with_bin(data: PathBuf, bin: Arc<dyn Bin>) -> Self {
        let dir = data.join("prompts");
        Prompts { wildcards: Wildcards::with_bin(dir.join("wildcards"), bin.clone()), styles: Styles::with_bin(dir, bin) }
    }

    /// Everything the text names exists and reads: the whole prompt, every branch of it, every style.
    fn plan(&self, ask: &Ask, env: &Env) -> Result<Plan, PromptError> {
        let typed = parse(ask.prompt, false)?;
        let mut chosen = self.styles.resolve(ask.styles)?;
        let mut dropped = Vec::new();
        // A recipe override wins, then the last style that sets CFG, then the model default.
        let cfg_ignores = ask.family.is_some_and(|family| {
            let guidance = ask.guidance.or_else(|| {
                chosen.iter().rev().find_map(|style| style.params.get("guidance")?.as_f64().map(|value| value as f32))
            });
            cfg_ignores_negative(family, guidance)
        });
        let typed_negative = ask.negative.filter(|negative| !cfg_ignores && !negative.trim().is_empty());
        let negative = typed_negative.map(|negative| parse(negative, false)).transpose()?;
        if cfg_ignores || ask.family.is_some_and(|family| !family.caps.negative_prompt) {
            for style in &mut chosen {
                if style.negative.take().is_some_and(|text| !text.trim().is_empty()) {
                    dropped.push(style.id.clone());
                }
            }
        }
        let composed = compose(typed, negative, &chosen, env)?;
        check(&composed.prompt, env)?;
        if let Some(negative) = &composed.negative {
            check(negative, env)?;
        }
        Ok(Plan {
            prompt: composed.prompt,
            negative: composed.negative,
            typed_groups: composed.typed_groups,
            clean: tidy_lines(&strip_comments(ask.prompt)),
            clean_negative: tidy_lines(&strip_comments(typed_negative.unwrap_or(""))),
            styled: !chosen.is_empty(),
            dropped,
        })
    }

    pub(crate) fn compose_preview(&self, ask: &Ask, seed: u64) -> Result<(Launch, StyleRanges), PromptError> {
        let env = Env::new(&self.wildcards);
        let plan = self.plan(ask, &env)?;
        let parts = random_with_origins(&plan.templates(), &env, seed, plan.typed_groups)?;
        let ranges = StyleRanges {
            prompt: parts[0].style_ranges(),
            negative: parts.get(1).map_or_else(Vec::new, |part| part.style_ranges()),
        };
        let launch = plan.launch(parts.into_iter().map(|part| part.text).collect());
        Ok((launch, ranges))
    }

    /// The text of the picture of each seed. A seed always makes the same text.
    pub(crate) fn launches(&self, ask: &Ask, seeds: &[u64]) -> Result<Vec<Launch>, PromptError> {
        let env = Env::new(&self.wildcards);
        let plan = self.plan(ask, &env)?;
        seeds.iter().map(|seed| Ok(plan.launch(random(&plan.templates(), &env, *seed)?))).collect()
    }

    /// The first `count` ways the prompt can be written, one text each; refused when there are fewer.
    pub(crate) fn launches_all(&self, ask: &Ask, count: u32) -> Result<Vec<Launch>, PromptError> {
        let env = Env::new(&self.wildcards);
        let plan = self.plan(ask, &env)?;
        let found = enumerate(&plan.templates(), &env, count as usize, count as u64)?;
        if found.items.len() < count as usize {
            return Err(PromptError::VariantsFewer { total: found.total, asked: count });
        }
        Ok(found.items.into_iter().map(|texts| plan.launch(texts)).collect())
    }

    /// How many texts the prompt makes and the first `first` of them, in a fixed order.
    pub(crate) fn variants_all(&self, ask: &Ask, first: u32) -> Result<Variants, PromptError> {
        let env = Env::new(&self.wildcards);
        let plan = self.plan(ask, &env)?;
        let found = enumerate(&plan.templates(), &env, first as usize, VARIANT_LIMIT)?;
        let variants = found.items.into_iter().enumerate().map(|(at, texts)| numbered(at, plan.launch(texts))).collect();
        Ok(Variants { total: found.total, capped: found.capped, variants, negative_dropped: plan.dropped.clone() })
    }

    /// How many texts the prompt makes and `count` drawn at random, the seeds following `seed`.
    pub(crate) fn variants_random(&self, ask: &Ask, count: u32, seed: u64) -> Result<Variants, PromptError> {
        let env = Env::new(&self.wildcards);
        let plan = self.plan(ask, &env)?;
        let counted = enumerate(&plan.templates(), &env, 0, VARIANT_LIMIT)?;
        let mut variants = Vec::with_capacity(count as usize);
        for at in 0..count {
            variants.push(numbered(at as usize, plan.launch(random(&plan.templates(), &env, seed.wrapping_add(at as u64))?)));
        }
        Ok(Variants { total: counted.total, capped: counted.capped, variants, negative_dropped: plan.dropped.clone() })
    }

    /// The settings the styles carry, a later style over an earlier one.
    pub(crate) fn style_params(&self, ids: &[String]) -> Result<serde_json::Map<String, serde_json::Value>, PromptError> {
        self.styles.params_of(ids)
    }

    /// Ready prompts to start from, in the language asked for.
    pub(crate) fn random_prompts(&self, language: &str, count: usize) -> Vec<String> {
        examples::random(language, count, uuid::Uuid::new_v4().as_u128() as u64)
    }

    pub(crate) fn syntax_examples(&self, language: &str) -> Vec<String> {
        examples::syntax(language)
    }
}

fn numbered(at: usize, launch: Launch) -> Variant {
    Variant { n: at as u32 + 1, prompt: launch.prompt, negative: launch.negative }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use serde_json::json;

    use super::*;
    use crate::assets::tests::FakeBin;

    fn prompts(root: &std::path::Path) -> Prompts {
        Prompts::with_bin(root.to_path_buf(), Arc::new(FakeBin { dir: root.join("bin"), refuses: false, took: Mutex::new(Vec::new()) }))
    }

    fn ask<'a>(prompt: &'a str, styles: &'a [String]) -> Ask<'a> {
        Ask { prompt, negative: None, styles, family: None, guidance: None }
    }

    fn style(prompts: &Prompts, name: &str, prompt: &str, negative: Option<&str>) -> String {
        prompts.styles.create(NewStyle { name: name.into(), prompt: prompt.into(), negative: negative.map(str::to_string), params: Default::default(), loras: Vec::new() }).unwrap().style.id
    }

    #[test]
    fn a_seed_always_gets_the_same_text_and_a_batch_gets_its_own_texts() {
        let root = tempfile::tempdir().unwrap();
        let prompts = prompts(root.path());
        prompts.wildcards.put("animal", &["cat".into(), "dog".into(), "fox".into(), "owl".into()]).unwrap();
        let template = "a __animal__ in a {red|green|blue} hat # note";
        let first = prompts.launches(&ask(template, &[]), &[10, 11, 12, 13]).unwrap();
        assert_eq!(first, prompts.launches(&ask(template, &[]), &[10, 11, 12, 13]).unwrap());
        assert_eq!(first[1], prompts.launches(&ask(template, &[]), &[11]).unwrap()[0], "the seed alone decides, not its place in the batch");
        assert!(first.iter().map(|launch| launch.prompt.as_str()).collect::<std::collections::HashSet<_>>().len() > 1);
        for launch in &first {
            assert!(!launch.prompt.contains('#') && !launch.prompt.contains("__") && !launch.prompt.contains('{'), "{launch:?}");
            assert_eq!(launch.template.as_deref(), Some("a __animal__ in a {red|green|blue} hat"));
        }
    }

    #[test]
    fn a_plain_prompt_has_no_template_and_comments_alone_do_not_make_one() {
        let root = tempfile::tempdir().unwrap();
        let prompts = prompts(root.path());
        let launch = |text: &str| prompts.launches(&ask(text, &[]), &[1]).unwrap().remove(0);
        assert_eq!(launch("a red kite"), Launch { prompt: "a red kite".into(), negative: None, template: None, negative_template: None, negative_dropped: Vec::new() });
        assert_eq!(launch("a red kite # about the kite\n// and more").template, None);
        assert_eq!(launch("a red kite # about the kite").prompt, "a red kite");
        assert_eq!(launch(r"a \{literal\} brace").prompt, "a {literal} brace");
        assert_eq!(launch(r"a \{literal\} brace").template.as_deref(), Some(r"a \{literal\} brace"));
        assert_eq!(launch("").prompt, "");
    }

    #[test]
    fn every_failure_is_found_before_any_text_is_made_whatever_the_seed() {
        let root = tempfile::tempdir().unwrap();
        let prompts = prompts(root.path());
        for (text, code) in [("a {red|__missing__}", "wildcard_unknown"), ("a {red|blue", "prompt_unclosed"), ("a red}", "prompt_unmatched_brace"), ("${x}", "variable_unknown")] {
            for seeds in [&[1][..], &[1, 2, 3, 4, 5, 6][..]] {
                assert_eq!(prompts.launches(&ask(text, &[]), seeds).unwrap_err().code(), code, "{text}");
            }
        }
        assert_eq!(prompts.launches(&ask("x", &["nothing".into()]), &[1]).unwrap_err().code(), "style_not_found");
    }

    #[test]
    fn styles_wrap_the_typed_prompt_in_order_and_their_negative_parts_chain() {
        let _language = crate::i18n::test_language("en");
        let root = tempfile::tempdir().unwrap();
        let prompts = prompts(root.path());
        let ink = style(&prompts, "Ink", "ink drawing of {prompt}", Some("color"));
        let sharp = style(&prompts, "Sharp", "{prompt}, sharp focus", None);
        let tail = style(&prompts, "Tail", "masterpiece", Some("{prompt}, blur"));
        let both = [ink.clone(), sharp.clone()];
        let asked = Ask { prompt: "a {cat|cat} # c", negative: Some("bad hands"), styles: &both, family: None, guidance: None };
        let made = prompts.launches(&asked, &[3]).unwrap().remove(0);
        assert_eq!(made.prompt, "ink drawing of a cat, sharp focus");
        assert_eq!(made.negative.as_deref(), Some("bad hands, color"), "a style negative without a slot follows the typed one");
        assert_eq!(made.template.as_deref(), Some("a {cat|cat}"));

        let (preview, ranges) = prompts.compose_preview(&asked, 3).unwrap();
        assert_eq!(preview, made);
        assert_eq!(preview.negative_template.as_deref(), Some("bad hands"));
        assert_eq!(ranges.prompt, [[0, 14], [22, 33]]);
        assert_eq!(ranges.negative, [[11, 16]]);

        let all = [ink, sharp, tail];
        let asked = Ask { prompt: "a cat", negative: Some("bad hands"), styles: &all, family: None, guidance: None };
        let made = prompts.launches(&asked, &[3]).unwrap().remove(0);
        assert_eq!(made.prompt, "ink drawing of a cat, sharp focus, masterpiece");
        assert_eq!(made.negative.as_deref(), Some("bad hands, color, blur"));
    }

    #[test]
    fn a_style_without_a_slot_follows_the_prompt_and_an_empty_prompt_leaves_no_comma() {
        let _language = crate::i18n::test_language("en");
        let root = tempfile::tempdir().unwrap();
        let prompts = prompts(root.path());
        let id = style(&prompts, "Gold", "golden hour, warm", None);
        let styles = [id];
        assert_eq!(prompts.launches(&ask("a kite", &styles), &[1]).unwrap()[0].prompt, "a kite, golden hour, warm");
        let empty = prompts.launches(&ask("", &styles), &[1]).unwrap().remove(0);
        assert_eq!((empty.prompt.as_str(), empty.template.as_deref()), ("golden hour, warm", Some("")));
    }

    #[test]
    fn what_is_typed_is_not_read_again_as_part_of_a_style_and_is_written_once_per_slot() {
        let _language = crate::i18n::test_language("en");
        let root = tempfile::tempdir().unwrap();
        let prompts = prompts(root.path());
        let twice = style(&prompts, "Twice", "{prompt} and again {prompt} # tail", None);
        let styles = [twice];
        for seed in 0..12 {
            let made = prompts.launches(&ask("a {red|blue} kite {prompt}", &styles), &[seed]).unwrap().remove(0);
            let (first, second) = made.prompt.split_once(" and again ").unwrap();
            assert_eq!(first, second, "a slot written twice says the same thing twice: {}", made.prompt);
            assert!(first.ends_with("kite prompt"), "{{prompt}} typed by a person is a plain choice, not a slot: {}", made.prompt);
        }
    }

    #[test]
    fn a_kept_text_is_final_the_template_marks_it_and_ways_are_listed_in_order() {
        let _language = crate::i18n::test_language("en");
        let root = tempfile::tempdir().unwrap();
        let prompts = prompts(root.path());
        prompts.wildcards.put("color", &["red".into(), "blue".into()]).unwrap();
        let asked = ask("a __color__ {kite|ball}", &[]);
        let all = prompts.variants_all(&asked, 3).unwrap();
        assert_eq!((all.total, all.capped), (4, false));
        assert_eq!(all.variants.iter().map(|variant| (variant.n, variant.prompt.as_str())).collect::<Vec<_>>(), [(1, "a red kite"), (2, "a red ball"), (3, "a blue kite")]);
        let ways = prompts.launches_all(&asked, 4).unwrap();
        assert_eq!(ways.iter().map(|launch| launch.prompt.as_str()).collect::<Vec<_>>(), ["a red kite", "a red ball", "a blue kite", "a blue ball"]);
        let fewer = prompts.launches_all(&asked, 5).unwrap_err();
        assert_eq!((fewer.code(), fewer.details()["total"].as_u64()), ("variants_fewer", Some(4)));
        let random = prompts.variants_random(&asked, 6, 40).unwrap();
        assert_eq!((random.total, random.variants.len(), random.variants[5].n), (4, 6, 6));
        assert_eq!(random.variants[2].prompt, prompts.launches(&asked, &[42]).unwrap()[0].prompt);
        let huge = prompts.variants_all(&ask("{a|b|c|d|e|f|g|h|i|j} {a|b|c|d|e|f|g|h|i|j} {a|b|c|d|e|f|g|h|i|j} {a|b|c|d|e|f|g|h|i|j} {a|b|c|d|e|f|g|h|i|j}", &[]), 2).unwrap();
        assert_eq!((huge.total, huge.capped, huge.variants.len()), (VARIANT_LIMIT, true, 2));
        assert_eq!(json!(huge.variants[1])["prompt"], "a a a a b");
    }
}
