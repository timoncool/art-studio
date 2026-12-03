import type { ParseKeys } from "i18next";
import type { Work } from "../../lib/art";
import type { RecallPart } from "../create/createLogic";
import { useCreate } from "../create/createStore";
import { repeatExactly } from "../create/launchActions";
import type { ViewerSteps } from "./Lightbox";

export function repeatSavedUpscale(id: string, work: Work): Promise<boolean> {
  return repeatExactly(id, { upscale: work });
}

/** Puts the settings of a work, or one part of them, into the Create form; the key of the reason when it cannot. Reads the model list first when Create has not loaded it, because the model is part of the settings. */
export async function repeatSettings(work: Work, part: RecallPart): Promise<ParseKeys | null> {
  if (part === "all" || part === "noSeed") {
    const form = useCreate.getState();
    if (!form.loaded || form.loadError !== null) await form.load();
    const now = useCreate.getState();
    if (now.loadError !== null) return "viewer.steps.modelsFailed";
    if (!now.models.some((card) => card.id === work.recipe.model)) return "viewer.steps.modelMissing";
  }
  return useCreate.getState().recallWork(work, part) ? null : "viewer.steps.cannotRepeat";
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
