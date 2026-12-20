import type { ModelCard, Recipe } from "../../../../lib/art";
import type { Problem, Section } from "../../sections";
import { useCreate } from "../../createStore";
import Body from "./Body";
import { enabledOf, fitOf, lorasOf, summaryOf, triggersOf, withTriggers } from "./logic";
import { useLora } from "./store";
import { installed, matchesProfile, restriction, speedOf, withSpeed } from "./speed";
import { sizeNow } from "../../form/size";
import { useGrid } from "../grid/store";

function problems(model: ModelCard | undefined): Problem[] {
  const { entries, assets, phase, bootError } = useLora.getState();
  const found: Problem[] = [];
  if (bootError !== null) {
    found.push({
      id: "lora.host", blocks: false, words: { key: "lora.problem.host", values: { detail: bootError } },
      fix: { words: { key: "lora.fix.retry" }, run: () => useLora.getState().boot() },
    });
  }
  if (!model) return found;
  const on = enabledOf(entries);
  const { speed } = useLora.getState();
  if (speed) {
    const state = useCreate.getState();
    const issue = !matchesProfile(model, speed) || phase !== "ready" || !installed(speed.profile, assets)
      ? "lora.speed.unavailable" : restriction(model.family, sizeNow(model, state), state.mode, useGrid.getState().on);
    if (issue) found.push({
      id: "lora.speed", blocks: true, words: { key: issue },
      fix: { words: { key: "lora.speed.normal" }, run: () => useLora.setState({ speed: null }) },
    });
  }
  if (!model.caps.lora && on.length > 0) {
    found.push({
      id: "lora.unsupported", blocks: true, words: { key: "lora.problem.unsupported", values: { model: model.name } },
      fix: { words: { key: "lora.fix.switchOffAll" }, run: () => useLora.getState().switchOff(on.map((entry) => entry.asset)) },
    });
    return found;
  }
  for (const entry of on) {
    const asset = entry.asset;
    // Keep imported custom weights and samplers. Only a second accelerator conflicts.
    if (speed && speedOf(asset)) {
      found.push({
        id: `lora.${asset}.managed`, blocks: true, words: { key: "lora.speed.managed" },
        fix: { words: { key: "lora.fix.remove" }, run: () => useLora.getState().remove(asset) },
      });
      continue;
    }
    if (phase === "ready" && !assets.some((one) => one.id === asset)) {
      found.push({
        id: `lora.${asset}.missing`, blocks: true, words: { key: "lora.problem.missing", values: { name: entry.name } },
        fix: { words: { key: "lora.fix.remove" }, run: () => useLora.getState().remove(asset) },
      });
      continue;
    }
    const fit = fitOf(model, entry.family, entry.alsoFits);
    if (fit === "wrong_family") {
      found.push({
        id: `lora.${asset}.family`, blocks: true, words: { key: "lora.problem.wrongFamily", values: { name: entry.name, base: entry.base ? entry.base : entry.family ? entry.family : "", model: model.name } },
        fix: { words: { key: "lora.fix.switchOff" }, run: () => useLora.getState().switchOff([asset]) },
      });
    } else if (fit === "unknown") {
      found.push({ id: `lora.${asset}.unknown`, blocks: false, words: { key: "lora.problem.unknownBase", values: { name: entry.name } } });
    }
  }
  // the plan refused one LoRA of the stack that the window did not already hold against: said here, with its fix
  const plan = useCreate.getState().plan;
  const named = plan.state === "refused" ? plan.refusal.asset : undefined;
  const held = (asset: string) => found.some((problem) => problem.blocks && problem.id.startsWith(`lora.${asset}.`));
  if (plan.state === "refused" && named && on.some((entry) => entry.asset === named) && !held(named)) {
    found.push({
      id: `lora.${named}.refused`, blocks: true, words: { key: "create.launch.problem.refused", values: { text: plan.text } },
      fix: { words: { key: "lora.fix.switchOff" }, run: () => useLora.getState().switchOff([named]) },
    });
  }
  return found;
}

export const section: Section = {
  id: "lora",
  order: 30,
  contribute: (recipe: Recipe, model) => {
    const { entries, speed, assets } = useLora.getState();
    const loras = lorasOf(entries);
    const prompt = recipe.prompt === undefined ? undefined : withTriggers(recipe.prompt, triggersOf(entries)).prompt;
    const base = loras.length ? { ...recipe, prompt, loras } : recipe;
    if (!speed || useGrid.getState().on || useLora.getState().phase !== "ready") return base;
    const state = useCreate.getState();
    if (restriction(model.family, sizeNow(model, state), state.mode, false)) return base;
    return withSpeed(base, model, speed, assets);
  },
  summary: () => {
    if (useLora.getState().bootError === null) useLora.getState().boot();
    const { entries, speed } = useLora.getState();
    if (speed) return { key: "create.stepsN", values: { count: speed.profile.steps } };
    const line = summaryOf(entries);
    return line ? { key: "lora.summary", values: line } : null;
  },
  changed: () => !!useLora.getState().speed || useLora.getState().entries.length > 0,
  problems,
  recall: (recipe) => useLora.getState().recall(recipe),
  onModelSwitch: (model) => useLora.getState().applyModel(model, true),
  Body,
};
