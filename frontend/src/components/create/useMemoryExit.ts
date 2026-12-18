import { singlePicture } from "./batch";
import { api } from "../../lib/api";
import { art, type MemoryExit, type Recipe, type Size } from "../../lib/art";
import { useCreate, type TaskView, type UnitView } from "./createStore";
import { applyExit } from "./memoryExits";

const message = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));

/** A failed picture to send again: its task's own recipe for that one picture, and the size it was made at. */
export type Again = { recipe: Recipe; size: Size };

/** The failed picture of a task as a recipe of its own; null when the task carries no recipe to send. */
export function againOf(task: TaskView | null, unit: UnitView | null): Again | null {
  if (!task?.recipe || !unit) return null;
  return { recipe: { ...singlePicture(task.recipe), seed: unit.seed }, size: unit.size };
}

/**
 * Applies a way out of a memory problem and asks the plan again. With `again`, the way out of a picture that
 * already failed: a size or an engine value goes into that picture's own recipe (the form stays as it is),
 * and the picture is sent again once the exit is applied.
 */
export function runMemoryExit(exit: MemoryExit, again: Again | null = null, signal?: AbortSignal): Promise<void> {
  let resend = again;
  return applyExit(exit, {
    setSetting: (key, value) => api.setSelection(key, value),
    useSize: (size) => {
      if (resend) resend = { recipe: { ...resend.recipe, width: size.width, height: size.height }, size };
      else useCreate.setState({ exactSize: size });
    },
    setRaw: (key, value) => {
      if (resend) resend = { ...resend, recipe: { ...resend.recipe, raw: { ...resend.recipe.raw, [key]: value } } };
      else useCreate.setState((state) => ({ raw: { ...state.raw, [key]: value } }));
    },
    installQuant: async (family, quant) => {
      await art.installQuant(family, quant);
      useCreate.setState({ notice: { key: "create.memory.quantStarted", values: { quant } } });
    },
    replan: () => {
      if (signal?.aborted) return;
      const state = useCreate.getState();
      const downloading = exit.kind === "smaller_quant" && !exit.quant.installed;
      if (resend && !downloading) void state.enqueue(resend.recipe, resend.size);
      else void state.askPlan();
    },
    failed: (problem) => {
      if (!signal?.aborted) useCreate.setState({ submitError: message(problem) });
    },
  });
}
