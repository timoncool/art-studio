import type { ModelCard } from "../../../../lib/art";
import { useCreate } from "../../createStore";
import { fitting, SAMPLERS, SCHEDULERS } from "../../form/sampling";
import { stripComments } from "../../prompt/syntax";
import { cellCount } from "../../../../lib/grids";
import { axesOf, fieldsFor, type Field } from "./logic";
import { useGrid } from "./store";

/** The fields of the model the grid offers now, with the sampler and schedule names that suit it. */
export function fieldsNow(model: ModelCard | undefined): Field[] {
  return fieldsFor(model, {
    samplers: model ? fitting(SAMPLERS, model.prediction, [model.defaults.sampler]) : [],
    schedulers: model ? fitting(SCHEDULERS, model.prediction, [model.defaults.scheduler]) : [],
  });
}

/** The prompt the cells start from, as the main button sends it. */
export const promptNow = (): string => stripComments(useCreate.getState().prompt).trim();

/** The pictures the grid makes now; null while the grid is off or an axis is not right yet. */
export function gridCellsNow(model: ModelCard | undefined): number | null {
  const { on, drafts } = useGrid.getState();
  if (!on) return null;
  const made = axesOf(drafts, fieldsNow(model), promptNow());
  return "wrong" in made ? null : cellCount(made.axes);
}
