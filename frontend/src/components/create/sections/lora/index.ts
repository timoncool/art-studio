import type { ModelCard, Recipe } from "../../../../lib/art";
import type { Problem, Section } from "../../sections";
import Body from "./Body";
import { enabledOf, fitOf, lorasOf, summaryOf, triggersOf, withTriggers } from "./logic";
import { useLora } from "./store";

let started = false;

/** Brings up what must live while the row is closed (the picker, the notice, the keys, the commands); asked only when the form draws the row, never by the pure calls that build a recipe. */
function ensure(): void {
  if (started || typeof window === "undefined" || typeof document === "undefined") return;
  started = true;
  // the form calls a section while it draws: the first state change waits until it has finished
  queueMicrotask(() => {
    import("./watch").then((watch) => watch.start()).catch((problem: unknown) => console.error("[lora] the LoRA host did not start:", problem));
  });
}

function problems(model: ModelCard | undefined): Problem[] {
  if (!model) return [];
  const { entries, assets, phase } = useLora.getState();
  const found: Problem[] = [];
  const on = enabledOf(entries);
  if (!model.caps.lora && on.length > 0) {
    found.push({
      id: "lora.unsupported", blocks: true, words: { key: "lora.problem.unsupported", values: { model: model.name } },
      fix: { words: { key: "lora.fix.switchOffAll" }, run: () => useLora.getState().switchOff(on.map((entry) => entry.asset)) },
    });
    return found;
  }
  for (const entry of on) {
    const asset = entry.asset;
    if (phase === "ready" && !assets.some((one) => one.id === asset)) {
      found.push({
        id: `lora.${asset}.missing`, blocks: true, words: { key: "lora.problem.missing", values: { name: entry.name } },
        fix: { words: { key: "lora.fix.remove" }, run: () => useLora.getState().remove(asset) },
      });
      continue;
    }
    const fit = fitOf(model, entry.family);
    if (fit === "wrong_family") {
      found.push({
        id: `lora.${asset}.family`, blocks: true, words: { key: "lora.problem.wrongFamily", values: { name: entry.name, base: entry.base ? entry.base : entry.family ? entry.family : "", model: model.name } },
        fix: { words: { key: "lora.fix.switchOff" }, run: () => useLora.getState().switchOff([asset]) },
      });
    } else if (fit === "unknown") {
      found.push({ id: `lora.${asset}.unknown`, blocks: false, words: { key: "lora.problem.unknownBase", values: { name: entry.name } } });
    }
  }
  return found;
}

export const section: Section = {
  id: "lora",
  order: 30,
  contribute: (recipe: Recipe) => {
    const { entries } = useLora.getState();
    const loras = lorasOf(entries);
    if (loras.length === 0) return recipe;
    const prompt = recipe.prompt === undefined ? undefined : withTriggers(recipe.prompt, triggersOf(entries)).prompt;
    return { ...recipe, prompt, loras };
  },
  summary: () => {
    ensure();
    const line = summaryOf(useLora.getState().entries);
    return line ? { key: "lora.summary", values: line } : null;
  },
  changed: () => useLora.getState().entries.length > 0,
  problems,
  recall: (recipe) => useLora.getState().recall(recipe),
  Body,
};
