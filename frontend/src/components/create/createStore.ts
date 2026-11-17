import { create } from "zustand";
import { art, ArtError, followJob, type ModelCard, type Recipe, type Refusal, type Sides, type Size } from "../../lib/art";
import { contributed, recallSections, touchSections } from "./sections";
import { formFrom, useKept } from "./form/kept";
import type { SeedMode } from "./form/seed";
import { NO_SETTINGS, settingsPart } from "./form/settings";
import { sizeNow, type Budget } from "./form/size";
import { NO_MARKS, recalled, sidesFor, extended, type ExtendAspect, type Lineage, type Marks, type Mode } from "./createLogic";
import { applied, fromTask, fromWorks, lineageOf, marksOf, shownOf } from "./taskViews";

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
/** `source` is the work the task's pictures were made from, null for a picture made from words. */
export type TaskView = { id: string; prompt: string; model: string; operation: string; source?: string | null; units: UnitView[]; recipe?: Recipe };
export type PlanLine =
  | { state: "idle" }
  | { state: "asking" }
  | { state: "ok"; fit: "fits" | "with_offload" | "does_not_fit"; seconds: number | null; width: number; height: number }
  | { state: "refused"; text: string; refusal: Refusal };

type FormField = "aspect" | "exactSize" | "budget" | "sizeLock" | "steps" | "guidance" | "sampler" | "scheduler" | "raw" | "seed" | "seedMode" | "loop";

type State = {
  models: ModelCard[];
  loaded: boolean;
  loadError: string | null;
  modelId: string | null;
  prompt: string;
  /** The proportion as "across:down": one of the usual ones or the person's own. */
  aspect: string;
  count: number;
  /** Empty asks for the model's own number of steps. */
  steps: string;
  /** Empty asks for a new seed for every task. */
  seed: string;
  /** Carried from an example of the Models screen; sent only while the chosen model takes a negative prompt. */
  negative: string;
  /** The exact size of an example, used instead of the aspect's until an aspect or a model is picked. */
  exactSize: Size | null;
  /** The form's own settings (size, quality, seed walk, the loop); `setForm` changes them. */
  budget: Budget;
  sizeLock: boolean;
  guidance: string;
  sampler: string;
  scheduler: string;
  raw: Record<string, unknown>;
  seedMode: SeedMode;
  /** "Until I stop": a new task starts from the form as it is each time the last one ends. */
  loop: boolean;
  setForm: (patch: Partial<Pick<State, FormField>>) => void;
  tasks: TaskView[];
  activeTask: string | null;
  activeUnit: number;
  plan: PlanLine;
  submitting: boolean;
  submitError: string | null;
  panelOpen: boolean;
  /** The task strip shows each task's prompt beside its tile; kept between sessions. */
  tasksOpen: boolean;
  /** A mode works on the picture on screen; its own prompt stands in for the screen's prompt while it is on. */
  mode: Mode;
  modePrompt: string;
  factor: 2 | 4;
  extendAspect: ExtendAspect;
  sides: Sides;
  marks: Record<string, Marks>;
  lineage: Record<string, Lineage>;
  /** The work open in the viewer. */
  viewing: string | null;
  load: () => Promise<void>;
  set: (patch: Partial<Pick<State, "modelId" | "prompt" | "aspect" | "count" | "steps" | "seed" | "panelOpen" | "modePrompt" | "factor" | "sides" | "viewing">>) => void;
  /** Takes an example's recipe from the Models screen: the prompt and the settings it carries replace the screen's. */
  fill: (example: { modelId: string | null; prompt: string; negative: string; size: Size | null; steps: number | null; seed: number | null }) => void;
  askPlan: () => Promise<void>;
  submit: (size?: { width: number; height: number }) => Promise<void>;
  /** The main button: the mode's action, else a task from the prompt; false when there was nothing to start. */
  press: () => Promise<boolean>;
  setMode: (mode: Mode) => void;
  setExtendAspect: (aspect: ExtendAspect) => void;
  toggleTasks: () => void;
  mark: (work: string, kind: keyof Marks) => Promise<void>;
  select: (task: string, unit?: number) => void;
  /** Gives the form the prompt and the settings a past task was made with; the seed stays the person's. */
  recall: (task: string) => Promise<void>;
  stop: (task: string, unit: number) => Promise<void>;
  remove: (task: string, unit: number) => Promise<void>;
};

const TASKS_OPEN_KEY = "art-studio:create-tasks-open";
const savedTasksOpen = (): boolean => {
  try { return localStorage.getItem(TASKS_OPEN_KEY) === "1"; } catch { return false; }
};
const message = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));

const whole = (text: string): number | undefined => {
  const value = Number(text.trim());
  return text.trim() !== "" && Number.isInteger(value) && value >= 0 ? value : undefined;
};

function recipeOf(state: State, size?: { width: number; height: number }): Recipe | null {
  const model = state.models.find((card) => card.id === state.modelId);
  if (!model || !state.prompt.trim()) return null;
  return formRecipe(state, model, size);
}

/** The recipe of the form as it stands, with whatever prompt it has: what a launch sends and what a preset keeps. */
export function formRecipe(state: Pick<State, "prompt" | "negative" | "count" | "seed" | "aspect" | "budget" | "exactSize" | "steps" | "guidance" | "sampler" | "scheduler" | "raw">, model: ModelCard, size?: { width: number; height: number }): Recipe {
  const { width, height } = size ?? sizeNow(model, state);
  const negative = model.caps.negative_prompt && state.negative ? state.negative : undefined;
  const base: Recipe = {
    model: model.id, prompt: state.prompt.trim(), negative, width, height, count: state.count, seed: whole(state.seed),
    ...settingsPart(state, model, useKept.getState().defaults[model.id]),
  };
  return contributed(base, model);
}

export const useCreate = create<State>((set, get) => {
  const patchUnit = (taskId: string, jobId: string, change: (unit: UnitView) => UnitView) =>
    set((state) => ({
      tasks: state.tasks.map((task) => (task.id === taskId ? { ...task, units: task.units.map((unit) => (unit.jobId === jobId ? change(unit) : unit)) } : task)),
    }));
  const follow = (task: TaskView) => {
    for (const unit of task.units) {
      const jobId = unit.jobId;
      if (!jobId) continue;
      followJob(jobId, (event) => {
        patchUnit(task.id, jobId, (before) => applied(before, event));
        if (event.type === "done") {
          const work = event.result.work;
          set((state) => ({ lineage: { ...state.lineage, [work]: { parent: task.source ?? null, operation: task.operation } }, marks: { ...state.marks, [work]: NO_MARKS } }));
        }
      });
    }
  };
  const queue = async (recipe: Recipe, expected?: Size) => {
    set({ submitting: true, submitError: null });
    try {
      const view = fromTask(await art.create(recipe), expected);
      set((state) => ({ tasks: [view, ...state.tasks], activeTask: view.id, activeUnit: 0, submitting: false }));
      follow(view);
    } catch (problem) {
      set({ submitting: false, submitError: message(problem) });
    }
  };
  const modelOf = (state: State) => state.models.find((card) => card.id === state.modelId);
  let planAsk = 0;
  let recallAsk = 0;
  const recallFrom = (task: TaskView, recipe: Recipe | null) => {
    const given = recalled(task, recipe, get().models);
    if (given) set(given);
    const card = get().models.find((one) => one.id === task.model);
    if (given && recipe && card) get().setForm(formFrom(recipe, card, useKept.getState()));
    if (given && recipe) recallSections(recipe);
    return given !== null;
  };
  return {
    models: [], loaded: false, loadError: null, modelId: null, prompt: "", aspect: "1:1", count: 1, steps: "", seed: "", negative: "", exactSize: null,
    budget: null, sizeLock: true, guidance: "", sampler: "", scheduler: "", raw: {}, seedMode: "random", loop: false,
    setForm: (patch) => { set(patch); touchSections(); },
    tasks: [], activeTask: null, activeUnit: 0, plan: { state: "idle" }, submitting: false, submitError: null, panelOpen: false,
    tasksOpen: savedTasksOpen(), mode: null, modePrompt: "", factor: 2, extendAspect: "16:9", sides: { left: 0, right: 0, top: 0, bottom: 0 },
    marks: {}, lineage: {}, viewing: null,
    load: async () => {
      try {
        const [models, page] = await Promise.all([art.models(), art.works({ limit: 120 })]);
        const usable = models.find((card) => !card.unavailable) ?? models[0];
        const kept = fromWorks(page.works);
        set((state) => {
          // what this window follows stays as it is; what was made elsewhere meanwhile joins in front
          const mine = new Set(state.tasks.map((task) => task.id));
          const tasks = [...kept.filter((task) => !mine.has(task.id)), ...state.tasks];
          return {
            models, loaded: true, loadError: null, modelId: state.modelId ?? usable?.id ?? null, tasks: state.tasks.length ? tasks : kept,
            activeTask: state.activeTask ?? kept[0]?.id ?? null,
            marks: { ...state.marks, ...marksOf(page.works) }, lineage: { ...state.lineage, ...lineageOf(page.works) },
          };
        });
      } catch (problem) {
        set({ loaded: true, loadError: message(problem) });
      }
    },
    set: (patch) => set((state) => {
      if (!("aspect" in patch || "modelId" in patch)) return patch;
      if (!("modelId" in patch)) return { ...patch, exactSize: null };
      // another model starts from its own defaults: what was typed for the last one is not carried over
      const other = patch.modelId !== state.modelId ? { ...NO_SETTINGS, budget: null } : {};
      return { ...other, ...patch, exactSize: null, negative: "" };
    }),
    fill: (example) => set((state) => ({
      ...(example.modelId && example.modelId !== state.modelId ? { ...NO_SETTINGS, budget: null } : {}),
      modelId: example.modelId ?? state.modelId, prompt: example.prompt, negative: example.negative, exactSize: example.size,
      steps: example.steps === null ? "" : String(example.steps), seed: example.seed === null ? "" : String(example.seed),
      mode: null, modePrompt: "",
    })),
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
        set({ plan: { state: "refused", text: message(problem), refusal } });
      }
    },
    submit: async (size) => {
      const recipe = recipeOf(get(), size);
      if (recipe) await queue(recipe);
    },
    press: async () => {
      const state = get();
      const { task, unit } = shownOf(state);
      const model = modelOf(state);
      if (state.mode) {
        if (!model || !unit?.work) return false;
        const source = { work: unit.work };
        const typed = state.modePrompt.trim();
        set({ mode: null, modePrompt: "" });
        if (state.mode === "upscale") {
          await queue({ model: model.id, operation: "upscale", source, upscale: { factor: state.factor } }, { width: unit.size.width * state.factor, height: unit.size.height * state.factor });
        } else {
          await queue({ model: model.id, operation: "extend", prompt: typed || task?.prompt || "", source, extend: state.sides }, extended(unit.size, state.sides));
        }
        return true;
      }
      const recipe = recipeOf(state);
      if (!recipe) return false;
      await queue(recipe);
      return true;
    },
    setMode: (mode) => {
      const state = get();
      const { unit } = shownOf(state);
      const model = modelOf(state);
      if (mode && (unit?.status !== "done" || !unit.work || !model)) return;
      const sides = mode === "extend" && unit && model ? sidesFor(unit.size, state.extendAspect, model.size) : state.sides;
      set({ mode, modePrompt: "", sides });
    },
    setExtendAspect: (extendAspect) => {
      const state = get();
      const { unit } = shownOf(state);
      const model = modelOf(state);
      set({ extendAspect, sides: unit && model ? sidesFor(unit.size, extendAspect, model.size) : state.sides });
    },
    toggleTasks: () => {
      const tasksOpen = !get().tasksOpen;
      set({ tasksOpen });
      try { localStorage.setItem(TASKS_OPEN_KEY, tasksOpen ? "1" : "0"); } catch (problem) { console.warn("[create] the task strip state was not kept:", problem); }
    },
    mark: async (work, kind) => {
      const before = get().marks[work] ?? NO_MARKS;
      const on = !before[kind];
      const guess: Marks = kind === "favorite" ? { favorite: on, disliked: on ? false : before.disliked } : { favorite: on ? false : before.favorite, disliked: on };
      set((state) => ({ marks: { ...state.marks, [work]: guess } }));
      try {
        const shown = await art.markWork(work, { [kind]: on });
        set((state) => ({ marks: { ...state.marks, [work]: { favorite: shown.favorite, disliked: shown.disliked } } }));
      } catch (problem) {
        set((state) => ({ marks: { ...state.marks, [work]: before }, submitError: message(problem) }));
      }
    },
    select: (task, unit = 0) => set({ activeTask: task, activeUnit: unit, mode: null, modePrompt: "" }),
    recall: async (id) => {
      const task = get().tasks.find((one) => one.id === id);
      if (!task) return;
      const mine = ++recallAsk;
      if (!recallFrom(task, task.recipe ?? null) || task.recipe) return;
      const work = task.units.find((unit) => unit.work)?.work;
      if (!work) return;
      try {
        const { recipe } = await art.work(work);
        set((state) => ({ tasks: state.tasks.map((one) => (one.id === id ? { ...one, recipe } : one)) }));
        const now = get().tasks.find((one) => one.id === id);
        if (now && mine === recallAsk && get().activeTask === id) recallFrom(now, recipe);
      } catch (problem) {
        set({ submitError: message(problem) });
      }
    },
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
        return { tasks, mode: null, activeTask: still ? taskId : tasks[0]?.id ?? null, activeUnit: still ? Math.min(state.activeUnit, still.units.length - 1) : 0 };
      });
    },
  };
});
