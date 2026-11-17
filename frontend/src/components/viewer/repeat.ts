import type { ParseKeys } from "i18next";
import type { Work } from "../../lib/art";
import { modelCan, type RecallPart } from "../create/createLogic";
import { useCreate } from "../create/createStore";
import type { ViewerSteps } from "./Lightbox";

/** Puts the settings of a work, or one part of them, into the Create form; false when the work has no such part. */
export const repeatSettings = (work: Work, part: RecallPart): boolean => useCreate.getState().recallWork(work, part);

/** The next steps the Create screen offers in the viewer. */
export const CREATE_STEPS: ViewerSteps = {
  upscale: (item) => upscaleInCreate(item.id),
  repeat: repeatSettings,
};

/** Opens the upscale step of the Create screen on a finished picture; the key of the reason when it cannot, with the viewer left open. */
export function upscaleInCreate(workId: string): ParseKeys | null {
  const state = useCreate.getState();
  const task = state.tasks.find((one) => one.units.some((unit) => unit.work === workId));
  const unit = task?.units.find((one) => one.work === workId);
  if (!task || !unit || unit.status !== "done") return "viewer.steps.cannotUpscale";
  if (!modelCan(state.models.find((card) => card.id === state.modelId), "upscale")) return "viewer.steps.modelCannotUpscale";
  state.select(task.id, unit.index);
  state.setMode("upscale");
  if (useCreate.getState().mode !== "upscale") return "viewer.steps.cannotUpscale";
  state.set({ viewing: null, viewingCompare: false });
  return null;
}
