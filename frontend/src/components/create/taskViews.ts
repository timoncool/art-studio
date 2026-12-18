import type { ArtJobEvent, QueueTask, Size, Task, Unit, WorkSummary } from "../../lib/art";
import type { Lineage, Marks } from "./createLogic";
import type { TaskView, UnitView } from "./createStore";
import { paceAfter } from "./launch";

export function fromWorks(works: WorkSummary[]): TaskView[] {
  const tasks = new Map<string, TaskView>();
  for (const work of works) {
    const id = work.task ?? work.id;
    const task = tasks.get(id) ?? { id, prompt: work.prompt, model: work.model, operation: work.operation, source: work.parent, units: [], project: work.project ?? null };
    task.units.unshift({
      jobId: null, index: 0, seed: work.seed, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0,
      work: work.id, size: { width: work.width, height: work.height }, error: null, refusal: {},
    });
    tasks.set(id, task);
  }
  return [...tasks.values()].map((task) => ({ ...task, units: task.units.map((unit, index) => ({ ...unit, index })) }));
}

/** A task just queued; `expected` is the size of its pictures when the recipe does not name one (an upscale, an extension). */
export function fromTask(task: Task, expected?: Size): TaskView {
  const size = { width: task.recipe.width ?? expected?.width ?? 0, height: task.recipe.height ?? expected?.height ?? 0 };
  const batchSize = task.batch_size ?? task.recipe.batch_size ?? 1;
  return {
    id: task.id, prompt: task.recipe.prompt ?? "", model: task.recipe.model, operation: task.recipe.operation ?? "create",
    source: task.recipe.source?.work ?? task.recipe.source?.of ?? null, recipe: task.recipe,
    units: task.units.flatMap((unit) => {
      const base = queuedUnit(unit, size);
      if (batchSize <= 1) return [base];
      // The UI selects pictures, but one backend job owns the entire group.
      return Array.from({ length: batchSize }, (_, batchIndex) => ({
        ...base, index: unit.index * batchSize + batchIndex, batchIndex, batchSize,
        seed: unit.seeds?.[batchIndex] ?? unit.seed,
      }));
    }),
  };
}

/** A retry retains the task id, not the job id. Restore the real group slots,
 * including completed siblings, without borrowing progress from an old attempt. */
export function runningView(task: QueueTask, previous?: TaskView): TaskView | null {
  const { recipe } = task;
  if (!recipe || task.status !== "running" || !task.units.some(u => u.status === "running" && u.job_id)) return null;
  const view = fromTask({ ...task, recipe }, previous?.units[0]?.size);
  const units = new Map(task.units.map(u => [u.index, u]));
  const prior = new Map(previous?.units.map(u => [u.index, u]));
  view.project = previous?.project;
  view.planned = previous?.planned;
  view.units = view.units.map((unit): UnitView => {
    const source = units.get(Math.floor(unit.index / (unit.batchSize ?? 1)))!;
    const old = prior.get(unit.index);
    const same = old?.jobId === unit.jobId ? old : undefined;
    const member = unit.batchIndex ?? 0;
    const work = source.works?.[member] ?? (member === 0 ? source.work : null);
    if (work) return { ...unit, work, status: "done", pct: 100, size: old?.work === work ? old.size : unit.size };
    if (source.status === "running" || source.status === "queued") {
      if (same?.status === "done") return same;
      if (same?.status === "running") return { ...same, frame: Math.max(same.frame, source.preview ?? 0),
        step: Math.max(same.step, source.step ?? 0), pct: Math.max(same.pct, source.pct ?? 0) };
      return { ...unit, status: source.status, position: source.position ?? null, stage: source.stage ?? null,
        pct: source.pct ?? 0, step: source.step ?? 0, steps: source.steps ?? recipe.steps ?? 0, frame: source.preview ?? 0,
        eta: source.eta_s, stopRequest: same?.stopRequest };
    }
    return { ...unit, status: source.status === "error" ? "error" : "cancelled", error: source.error_text ?? source.error };
  });
  return view;
}

export function queuedUnit(unit: Unit, size: Size): UnitView {
  return {
    jobId: unit.job_id, index: unit.index, seed: unit.seed, status: "queued", position: null, stage: null, step: 0, steps: 0, pct: 0, frame: 0,
    work: null, size, error: null, refusal: {},
  };
}

export function applied(unit: UnitView, event: ArtJobEvent, now: number = Date.now()): UnitView {
  switch (event.type) {
    case "queued": return { ...unit, status: "queued", position: event.position };
    case "running": return { ...unit, status: "running", position: null, startedAt: unit.startedAt ?? now, stageAt: unit.stageAt ?? now };
    case "progress": {
      const stage = event.stage ?? unit.stage;
      return {
        ...unit, status: "running", position: null, stage, step: event.step ?? unit.step,
        steps: event.steps ?? unit.steps, pct: Math.max(unit.pct, event.pct ?? 0), frame: Math.max(unit.frame, event.preview ?? 0),
        ...paceAfter(unit, event.step ?? unit.step, now),
        startedAt: unit.startedAt ?? now, stageAt: stage === unit.stage && unit.stageAt != null ? unit.stageAt : now,
        // Preview-only updates don't invalidate the previous reading or reset its clock.
        ...(event.eta_s === undefined && stage === unit.stage ? {} : { eta: event.eta_s ?? null, etaAt: now }),
      };
    }
    case "done": {
      const { works, seeds, width, height } = event.result;
      const at = unit.batchIndex ?? 0;
      const work = works?.[at] ?? (at === 0 ? event.result.work : null);
      if (!work) return { ...unit, status: "cancelled", work: null };
      const seed = seeds?.[at] ?? (at === 0 ? event.result.seed : unit.seed);
      return { ...unit, status: "done", pct: 100, work, seed, size: { width, height } };
    }
    case "error": return { ...unit, status: "error", error: event.error, refusal: event.details ?? {} };
    case "cancelled": return { ...unit, status: "cancelled" };
  }
}

export const marksOf = (works: WorkSummary[]): Record<string, Marks> =>
  Object.fromEntries(works.map((work) => [work.id, { favorite: work.favorite, disliked: !!work.disliked, kept: work.kept }]));

export const lineageOf = (works: WorkSummary[]): Record<string, Lineage> =>
  Object.fromEntries(works.map((work) => [work.id, { parent: work.parent, operation: work.operation }]));

/** The task and the picture on screen. */
export function shownOf(state: { tasks: TaskView[]; activeTask: string | null; activeUnit: number }): { task: TaskView | null; unit: UnitView | null } {
  const task = state.tasks.find((one) => one.id === state.activeTask) ?? null;
  return { task, unit: task?.units.find((one) => one.index === state.activeUnit) ?? task?.units[0] ?? null };
}
