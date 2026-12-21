import type { ParseKeys } from "i18next";
import type { Work } from "../../lib/art";
import type { RecallPart } from "../create/createLogic";
import { useCreate } from "../create/createStore";
import { useFeed } from "../create/feedStore";
import { recordedRecipe } from "../create/form/settings";
import { useGrid } from "../create/sections/grid/store";
import { loadRuns } from "../../lib/runJournal";
import { repeatExactly } from "../create/launchActions";
import type { ViewerSteps } from "./Lightbox";

export function repeatSavedUpscale(id: string, work: Work): Promise<boolean> {
  return repeatExactly(id, { upscale: work });
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

const normalizeName = (name: string): string => name.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");

/** Puts the settings of a work, or one part of them, into the Create form; the key of the reason when it cannot. Reads the model list first when Create has not loaded it, because the model is part of the settings. */
export async function repeatSettings(work: Work, part: RecallPart, restoreIfCurrent?: () => boolean): Promise<ParseKeys | null> {
  let recalled = work;
  if (part === "all" || part === "noSeed") {
    const form = useCreate.getState();
    if (!form.loaded || form.loadError !== null) await form.load();
    const now = useCreate.getState();
    if (now.loadError !== null) return "viewer.steps.modelsFailed";
    if (!now.models.some((card) => card.id === work.recipe.model)) {
      // The creation form only lists models for the active route.
      if (now.cloudCreate && work.origin.place === "local") return "viewer.steps.useLocal";
      if (!now.cloudCreate && work.origin.place === "cloud") return "viewer.steps.useCloud";
      const settings = record(work.origin.settings);
      const savedModels = record(settings?.models);
      if ((settings && Object.hasOwn(settings, "model_hash")) || (savedModels && Object.hasOwn(savedModels, "model_hash"))) {
        return "viewer.steps.modelIdentityUnverified" as ParseKeys;
      }

      // The native writer stores the recipe ID in origin.model, not the display name.
      const resolved = record(settings?.resolved);
      const savedName = record(resolved?.models)?.diffusion;
      const name = typeof savedName === "string" ? normalizeName(savedName) : "";
      if (!name) return "viewer.steps.modelMissing";

      const matches = now.models.filter((card) => card.place === "local" && !card.unavailable && normalizeName(card.name) === name);
      if (matches.length === 0) return "viewer.steps.modelMissing";
      if (matches.length > 1) return "viewer.steps.modelAmbiguous" as ParseKeys;
      recalled = { ...work, recipe: { ...work.recipe, model: matches[0].id } };
    }
  }
  if (restoreIfCurrent && part === "all") {
    const saved = recordedRecipe(recalled);
    const card = useCreate.getState().models.find(item => item.id === saved.model);
    if (!card || card.unavailable) return "viewer.steps.modelMissing";
    const seed = recalled.origin.seed;
    if (!Number.isSafeInteger(seed) || seed < 0 || saved.operation === "upscale" || "kind" in saved) {
      return "viewer.steps.cannotRepeat";
    }
    // The local catalogue resolves one quant per model. Never change global
    // memory policy or silently pick a sibling checkpoint by family alone.
    const current = card.place === "local" ? card.model_parts?.quant.trim() : undefined;
    const reported = recalled.origin.settings?.quant;
    let prior = typeof reported === "string" ? reported.trim() : "";
    if (current && !prior) {
      try {
        const journal = await loadRuns(100, recalled.origin.model, true);
        prior = journal.runs.find(run => run.work === recalled.id)?.quant?.trim() ?? "";
      } catch { /* Older works need not have a run journal. */ }
    }
    if (!restoreIfCurrent()) return "viewer.steps.cannotRepeat";
    const form = useCreate.getState();
    if (form.models.find(model => model.id === saved.model) !== card) return "viewer.steps.modelsFailed";
    useGrid.getState().setOn(false);
    form.recallGallery({
      ...saved, operation: "create", prompt: saved.prompt ?? recalled.prompt,
      negative: saved.negative_template ?? saved.negative ?? "", seed,
      seed_mode: saved.seed_mode === "up" ? "up" : "locked",
      width: saved.width ?? recalled.width, height: saved.height ?? recalled.height,
    });
    useCreate.setState({ loop: false, loopbackCount: 1, submitError: null, submitRefusal: {}, submitRefusalModel: null });
    useFeed.setState({ notice: current && prior && current.toLowerCase() !== prior.toLowerCase()
      ? { words: { key: "viewer.steps.quantChanged", values: { prior, current } }, detail: null } : null });
    return null;
  }
  return useCreate.getState().recallWork(recalled, part) ? null : "viewer.steps.cannotRepeat";
}

/** The next steps the Create screen offers in the viewer. */
export const CREATE_STEPS: ViewerSteps = {
  upscale: (item) => upscaleInCreate(item.id),
  upscaleWhy: (item) => upscaleRefusal(item.id),
  repeat: repeatSettings,
};

const unitOf = (workId: string) => {
  const task = useCreate.getState().tasks.find((one) => one.units.some((unit) => unit.work === workId));
  return { task, unit: task?.units.find((one) => one.work === workId) };
};

/** The key of the reason the upscale step cannot run on a picture now, or null when it can. */
export function upscaleRefusal(workId: string): ParseKeys | null {
  const { unit } = unitOf(workId);
  return unit?.status === "done" ? null : "viewer.steps.cannotUpscale";
}

/** Opens the upscale step of the Create screen on a finished picture; the key of the reason when it cannot, with the viewer left open. */
export function upscaleInCreate(workId: string): ParseKeys | null {
  const state = useCreate.getState();
  const { task, unit } = unitOf(workId);
  const refusal = upscaleRefusal(workId);
  if (refusal || !task || !unit) return refusal ?? "viewer.steps.cannotUpscale";
  state.select(task.id, unit.index);
  state.setMode("upscale");
  if (useCreate.getState().mode !== "upscale") return "viewer.steps.cannotUpscale";
  state.set({ viewing: null, viewingCompare: false });
  return null;
}
