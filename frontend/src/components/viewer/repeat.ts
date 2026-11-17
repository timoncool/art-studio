import type { Work } from "../../lib/art";
import { useCreate } from "../create/createStore";
import { recallSections } from "../create/sections";
import type { ViewerSteps } from "./Lightbox";
import { recallOfWork, type RecallPart } from "./viewerLogic";

/** Puts the settings of a work, or one part of them, into the Create form; false when the work has no such part. */
export function repeatSettings(work: Work, part: RecallPart): boolean {
  const patch = recallOfWork(work, part, useCreate.getState().models);
  if (!patch) return false;
  useCreate.setState({
    ...(patch.modelId ? { modelId: patch.modelId } : {}),
    ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
    ...(patch.negative !== undefined ? { negative: patch.negative } : {}),
    ...(patch.size ? { exactSize: patch.size } : {}),
    ...(patch.steps !== undefined ? { steps: patch.steps === null ? "" : String(patch.steps) } : {}),
    ...(patch.seed !== undefined ? { seed: patch.seed === null ? "" : String(patch.seed) } : {}),
    mode: null,
    modePrompt: "",
  });
  if (part === "all" || part === "noSeed") recallSections(work.recipe);
  return true;
}

/** The next steps the Create screen offers in the viewer. */
export const CREATE_STEPS: ViewerSteps = {
  upscale: (item) => upscaleInCreate(item.id),
  repeat: repeatSettings,
};

/** Makes the work of a finished unit the one the Create screen shows and opens the upscale step on it. */
export function upscaleInCreate(workId: string): boolean {
  const state = useCreate.getState();
  const task = state.tasks.find((one) => one.units.some((unit) => unit.work === workId));
  const unit = task?.units.find((one) => one.work === workId);
  if (!task || !unit) return false;
  state.select(task.id, unit.index);
  state.set({ viewing: null, viewingCompare: false });
  state.setMode("upscale");
  return useCreate.getState().mode === "upscale";
}
