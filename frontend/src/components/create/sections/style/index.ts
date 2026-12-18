import type { Problem, Section } from "../../sections";
import type { Fault } from "../../prompt/faults";
import { usePromptUi } from "../../prompt/promptUi";
import { avoidState } from "../../prompt/avoid";
import { MOST_PICTURES, countingFor, launchPlanOf, useVariants } from "../../prompt/variantsStore";
import Body from "./Body";
import { missingOf, namesOf } from "./logic";
import { useStyle } from "./store";

/** The one click that takes the person to the refused text: the marked place in the prompt, the Avoid text, or the styles. */
export function syntaxFix(field: Fault["field"]): NonNullable<Problem["fix"]> {
  if (field === "negative") return { words: { key: "prompts.fix.openAvoid" }, run: () => usePromptUi.getState().openAvoid() };
  if (field === "style") return { words: { key: "prompts.fix.openStyles" }, run: () => useStyle.getState().open() };
  return { words: { key: "prompts.fix.showPlace" }, run: () => usePromptUi.getState().askFault() };
}

function problems(): Problem[] {
  const { chosen, list, phase } = useStyle.getState();
  const found: Problem[] = [];
  if (phase === "ready") {
    for (const id of missingOf(chosen, list)) {
      found.push({
        id: `style.${id}.missing`, blocks: true, words: { key: "prompts.problem.styleMissing", values: { name: id } },
        fix: { words: { key: "prompts.fix.styleRemove" }, run: () => useStyle.getState().remove(id) },
      });
    }
  }
  const variants = useVariants.getState();
  const { fault, failure } = variants;
  if (fault) {
    const key = fault.field === "negative" ? "prompts.problem.syntaxNegative" : fault.field === "style" ? "prompts.problem.syntaxStyle" : "prompts.problem.syntax";
    found.push({ id: "prompt.syntax", blocks: true, words: { key, values: { detail: fault.detail } }, fix: syntaxFix(fault.field) });
  }
  if (failure) {
    found.push({
      id: "prompt.unchecked", blocks: variants.launch === "all", words: { key: "prompts.problem.unchecked", values: { detail: failure.detail } },
      fix: { words: { key: "prompts.fix.recheck" }, run: () => useVariants.getState().retry() },
    });
  }
  if (countingFor(variants)) found.push({ id: "prompt.counting", blocks: true, words: { key: "prompts.variants.loading" } });
  const plan = launchPlanOf(variants);
  if (plan && (variants.capped || plan.pictures > MOST_PICTURES)) {
    found.push({
      id: "prompt.tooMany", blocks: true, words: { key: "prompts.problem.tooMany", values: { total: variants.capped ? `${variants.total}+` : variants.total, max: MOST_PICTURES } },
      fix: { words: { key: "prompts.fix.useRandom" }, run: () => useVariants.getState().setLaunch("random") },
    });
  }
  return found;
}

export const section: Section = {
  id: "style",
  order: 20,
  contribute: (recipe, model, typed) => {
    const { chosen, list } = useStyle.getState();
    const plan = launchPlanOf(useVariants.getState(), typed ?? recipe.prompt ?? "");
    let styled = chosen.length === 0 ? recipe : { ...recipe, styles: chosen };
    if (recipe.negative && !avoidState(model, recipe.guidance, chosen, list).usable) {
      styled = { ...styled, negative: undefined };
    }
    return plan ? { ...styled, variants: plan.ways, count: plan.pictures } : styled;
  },
  summary: () => {
    const { chosen, list } = useStyle.getState();
    return chosen.length === 0 ? null : { key: "prompts.style.summary", values: { names: namesOf(chosen, list).join(", ") } };
  },
  changed: () => (useStyle.getState().paused ?? useStyle.getState().chosen).length > 0,
  problems,
  recall: (recipe) => {
    useStyle.getState().recall(recipe);
    useVariants.getState().setLaunch(recipe.variants ?? "random");
  },
  Body,
};
