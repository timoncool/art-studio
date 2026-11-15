import { create } from "zustand";
import { art, ArtError, followJob, sizeFor, type Aspect, type ArtJobEvent, type ModelCard, type Recipe, type Refusal, type Task, type WorkSummary } from "../../lib/art";

export type UnitView = {
  jobId: string | null;
  index: number;
  seed: number;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  position: number | null;
  stage: string | null;
  step: number;
  steps: number;
  pct: number;
  /** The number of the latest preview frame; 0 before the first one. */
  frame: number;
  work: string | null;
  size: { width: number; height: number };
  error: string | null;
  refusal: Refusal;
};
export type TaskView = { id: string; prompt: string; model: string; operation: string; units: UnitView[] };
export type PlanLine =
  | { state: "idle" }
  | { state: "asking" }
  | { state: "ok"; fit: "fits" | "with_offload" | "does_not_fit"; seconds: number | null; width: number; height: number }
  | { state: "refused"; text: string; refusal: Refusal };

type State = {
  models: ModelCard[];
  loaded: boolean;
  loadError: string | null;
  modelId: string | null;
  prompt: string;
  aspect: Aspect;
  count: number;
  /** Empty asks for the model's own number of steps. */
  steps: string;
  /** Empty asks for a new seed for every task. */
  seed: string;
  tasks: TaskView[];
  activeTask: string | null;
  activeUnit: number;
  plan: PlanLine;
  submitting: boolean;
  submitError: string | null;
  panelOpen: boolean;
  load: () => Promise<void>;
  set: (patch: Partial<Pick<State, "modelId" | "prompt" | "aspect" | "count" | "steps" | "seed" | "panelOpen">>) => void;
  askPlan: () => Promise<void>;
  submit: (size?: { width: number; height: number }) => Promise<void>;
  upscale: (work: string) => Promise<void>;
  select: (task: string, unit?: number) => void;
  stop: (task: string, unit: number) => Promise<void>;
  remove: (task: string, unit: number) => Promise<void>;
};

const whole = (text: string): number | undefined => {
  const value = Number(text.trim());
  return text.trim() !== "" && Number.isInteger(value) && value >= 0 ? value : undefined;
};

function recipeOf(state: State, size?: { width: number; height: number }): Recipe | null {
  const model = state.models.find((card) => card.id === state.modelId);
  if (!model || !state.prompt.trim()) return null;
  const { width, height } = size ?? sizeFor(model, state.aspect);
  return { model: model.id, prompt: state.prompt.trim(), width, height, count: state.count, steps: whole(state.steps) || undefined, seed: whole(state.seed) };
}

function fromWorks(works: WorkSummary[]): TaskView[] {
  const tasks = new Map<string, TaskView>();
  for (const work of works) {
    const id = work.task ?? work.id;
    const task = tasks.get(id) ?? { id, prompt: work.prompt, model: work.model, operation: work.operation, units: [] };
    task.units.unshift({
      jobId: null, index: 0, seed: work.seed, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0,
      work: work.id, size: { width: work.width, height: work.height }, error: null, refusal: {},
    });
    tasks.set(id, task);
  }
  return [...tasks.values()].map((task) => ({ ...task, units: task.units.map((unit, index) => ({ ...unit, index })) }));
}

function fromTask(task: Task): TaskView {
  const size = { width: task.recipe.width ?? 0, height: task.recipe.height ?? 0 };
  return {
    id: task.id, prompt: task.recipe.prompt ?? "", model: task.recipe.model, operation: task.recipe.operation ?? "create",
    units: task.units.map((unit) => ({
      jobId: unit.job_id, index: unit.index, seed: unit.seed, status: "queued", position: null, stage: null, step: 0, steps: 0, pct: 0, frame: 0,
      work: null, size, error: null, refusal: {},
    })),
  };
}

function applied(unit: UnitView, event: ArtJobEvent): UnitView {
  switch (event.type) {
    case "queued": return { ...unit, status: "queued", position: event.position };
    case "running": return { ...unit, status: "running", position: null };
    case "progress":
      return {
        ...unit, status: "running", position: null, stage: event.stage ?? unit.stage, step: event.step ?? unit.step,
        steps: event.steps ?? unit.steps, pct: Math.max(unit.pct, event.pct ?? 0), frame: Math.max(unit.frame, event.preview ?? 0),
      };
    case "done": return { ...unit, status: "done", pct: 100, work: event.result.work, seed: event.result.seed, size: { width: event.result.width, height: event.result.height } };
    case "error": return { ...unit, status: "error", error: event.error, refusal: event.details ?? {} };
    case "cancelled": return { ...unit, status: "cancelled" };
  }
}

export const useCreate = create<State>((set, get) => {
  const patchUnit = (taskId: string, jobId: string, change: (unit: UnitView) => UnitView) =>
    set((state) => ({
      tasks: state.tasks.map((task) => (task.id === taskId ? { ...task, units: task.units.map((unit) => (unit.jobId === jobId ? change(unit) : unit)) } : task)),
    }));
  const follow = (task: TaskView) => {
    for (const unit of task.units) {
      const jobId = unit.jobId;
      if (jobId) followJob(jobId, (event) => patchUnit(task.id, jobId, (before) => applied(before, event)));
    }
  };
  const queue = async (recipe: Recipe) => {
    set({ submitting: true, submitError: null });
    try {
      const view = fromTask(await art.create(recipe));
      set((state) => ({ tasks: [view, ...state.tasks], activeTask: view.id, activeUnit: 0, submitting: false }));
      follow(view);
    } catch (problem) {
      set({ submitting: false, submitError: problem instanceof Error ? problem.message : String(problem) });
    }
  };
  let planAsk = 0;
  return {
    models: [], loaded: false, loadError: null, modelId: null, prompt: "", aspect: "1:1", count: 1, steps: "", seed: "",
    tasks: [], activeTask: null, activeUnit: 0, plan: { state: "idle" }, submitting: false, submitError: null, panelOpen: false,
    load: async () => {
      try {
        const [models, page] = await Promise.all([art.models(), art.works({ limit: 120 })]);
        const usable = models.find((card) => !card.unavailable) ?? models[0];
        const kept = fromWorks(page.works);
        set((state) => {
          // what this window follows stays as it is; what was made elsewhere meanwhile joins in front
          const mine = new Set(state.tasks.map((task) => task.id));
          const tasks = [...kept.filter((task) => !mine.has(task.id)), ...state.tasks];
          return { models, loaded: true, loadError: null, modelId: state.modelId ?? usable?.id ?? null, tasks: state.tasks.length ? tasks : kept, activeTask: state.activeTask ?? kept[0]?.id ?? null };
        });
      } catch (problem) {
        set({ loaded: true, loadError: problem instanceof Error ? problem.message : String(problem) });
      }
    },
    set: (patch) => set(patch),
    askPlan: async () => {
      const recipe = recipeOf(get());
      const mine = ++planAsk;
      if (!recipe) return set({ plan: { state: "idle" } });
      set({ plan: { state: "asking" } });
      try {
        const { plan, recipe: filled } = await art.plan(recipe);
        if (mine !== planAsk) return;
        const seconds = plan.seconds == null ? null : plan.seconds * (recipe.count ?? 1);
        set({ plan: { state: "ok", fit: plan.fit, seconds, width: filled.width ?? 0, height: filled.height ?? 0 } });
      } catch (problem) {
        if (mine !== planAsk) return;
        const refusal = problem instanceof ArtError ? problem.refusal : {};
        set({ plan: { state: "refused", text: problem instanceof Error ? problem.message : String(problem), refusal } });
      }
    },
    submit: async (size) => {
      const recipe = recipeOf(get(), size);
      if (recipe) await queue(recipe);
    },
    upscale: async (work) => {
      const model = get().modelId;
      if (model) await queue({ model, operation: "upscale", source: { work }, upscale: { factor: 2 } });
    },
    select: (task, unit = 0) => set({ activeTask: task, activeUnit: unit }),
    stop: async (taskId, index) => {
      const unit = get().tasks.find((task) => task.id === taskId)?.units.find((one) => one.index === index);
      if (unit?.jobId) await art.cancelJob(unit.jobId);
    },
    remove: async (taskId, index) => {
      const unit = get().tasks.find((task) => task.id === taskId)?.units.find((one) => one.index === index);
      if (!unit?.work) return;
      await art.deleteWork(unit.work);
      set((state) => {
        const tasks = state.tasks
          .map((task) => (task.id === taskId ? { ...task, units: task.units.filter((one) => one.index !== index).map((one, at) => ({ ...one, index: at })) } : task))
          .filter((task) => task.units.length > 0);
        const still = tasks.find((task) => task.id === taskId);
        return { tasks, activeTask: still ? taskId : tasks[0]?.id ?? null, activeUnit: still ? Math.min(state.activeUnit, still.units.length - 1) : 0 };
      });
    },
  };
});
