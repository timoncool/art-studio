import type { Problem, Section } from "../../sections";
import { useVariants } from "../../prompt/variantsStore";
import Body from "./Body";
import { missingOf, namesOf } from "./logic";
import { useStyle } from "./store";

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
  const { fault } = useVariants.getState();
  if (fault) found.push({ id: "prompt.syntax", blocks: true, words: { key: "prompts.problem.syntax", values: { detail: fault.detail } } });
  return found;
}

export const section: Section = {
  id: "style",
  order: 20,
  contribute: (recipe) => {
    const { chosen } = useStyle.getState();
    return chosen.length === 0 ? recipe : { ...recipe, styles: chosen };
  },
  summary: () => {
    const { chosen, list } = useStyle.getState();
    return chosen.length === 0 ? null : { key: "prompts.style.summary", values: { names: namesOf(chosen, list).join(", ") } };
  },
  changed: () => useStyle.getState().chosen.length > 0,
  problems,
  recall: (recipe) => useStyle.getState().recall(recipe),
  Body,
};
