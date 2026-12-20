import { openSection, touchSections, type Problem, type Section } from "../../sections";
import { useCreate } from "../../createStore";
import Body from "./Body";
import { problemList, referencesOf, worded } from "./logic";
import { applyFix, followModel, recallRefs, useReferences } from "./store";

useReferences.subscribe(() => touchSections());

const enabledCount = () => useReferences.getState().slots.filter((slot) => slot.enabled).length;

export const section: Section = {
  id: "references",
  order: 10,
  contribute: (recipe, model) => {
    const { slots } = useReferences.getState();
    const references = referencesOf(slots);
    if (references.length === 0) return recipe;
    return { ...recipe, prompt: recipe.prompt ? worded(recipe.prompt, slots, model.family) : recipe.prompt, references };
  },
  summary: () => {
    const count = enabledCount();
    return count > 0 ? { key: "create.refs.summary", values: { count } } : null;
  },
  changed: () => useReferences.getState().slots.length > 0,
  problems: (model): Problem[] => {
    const problems: Problem[] = problemList(useReferences.getState().slots, model?.caps.references, useCreate.getState().prompt).map((note) => ({
      id: note.id,
      words: { key: note.key, values: note.values },
      blocks: true,
      fix: note.fix && {
        words: { key: note.fix.key, values: note.fix.values },
        run: () => note.fix && applyFix(note.fix),
      },
    }));
    if (enabledCount() && model?.place === "local" && model.caps.references > 0 && model.model_parts?.reference_downloads?.length) {
      problems.push({
        id: "references.components", words: { key: "create.parts.forReferences" }, blocks: true,
        fix: { words: { key: "create.layer.references" }, run: () => openSection("references") },
      });
    }
    return problems;
  },
  recall: (recipe) => recallRefs(recipe.references, useCreate.getState().models.find((card) => card.id === recipe.model)?.family),
  onModelSwitch: (model) => followModel(model),
  Body,
};
