import type { Example } from "../../lib/catalog";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { askPromptFocus } from "../create/promptFocus";
import { exampleRecipe, setFor, withTriggers } from "./modelsLogic";

/** Fills the Create form from an example (a set of `family`, the prompt, the negative, the size, the steps, the seed) and shows it; false when the example has no prompt. */
export function sendToCreate(example: Pick<Example, "prompt" | "negative" | "params">, family: string | null): boolean {
  const create = useCreate.getState();
  const set = setFor(family, create.models, create.modelId);
  const recipe = exampleRecipe(example, set);
  if (!recipe) return false;
  create.fill({ modelId: set ? set.id : null, prompt: recipe.prompt, negative: recipe.negative, size: recipe.size, steps: recipe.steps, seed: recipe.seed });
  askPromptFocus();
  useStore.getState().setSection("create");
  return true;
}

export function addToPrompt(words: string[]): void {
  const create = useCreate.getState();
  create.set({ prompt: withTriggers(create.prompt, words) });
}
