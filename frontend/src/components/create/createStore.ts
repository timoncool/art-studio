import { readGenerationModels, type Editor } from "./generationModels";
import { acceptsSeed, preferredCloudChoice, rememberCloudChoice } from "./cloudChoices";
import { CloudCancelled } from "../../lib/cloudTask";
import { modelLabelById } from "./modelLabel";
import { create } from "zustand";
import { art, ArtError, followJob, nextWorkMarkGeneration, type AutoBatch, type MemoryProblem, type ModelCard, type Recipe, type Refusal, type Sides, type Size, type Work, type WorkSummary } from "../../lib/art";
import i18n from "../../lib/i18n";
import { useStore } from "../../store";
import { contributed, recallSections, switchSections, touchSections, useSections, type Words } from "./sections";
import { budgetFor, settingsLines, settingsOf, useSwitchNotice } from "./modelSwitch";
import { heldStrength, ownsRecipe, REFINE, refineMax, refineRecipe, VARIATION_STRENGTH, withNewSeeds, type Variation } from "./launch";
import { formFrom, useKept } from "./form/kept";
import type { SeedMode } from "./form/seed";
import { NO_SETTINGS, recordedRecipe, settingsPart, type Settings } from "./form/settings";
import { accepts, sizeNow, type Budget } from "./form/size";
import { guidanceOverride } from "./prompt/avoid";
import { usesSyntax } from "./prompt/faults";
import { stripComments } from "./prompt/syntax";
import { countingFor, useVariants } from "./prompt/variantsStore";
import { batchChoice, batchLimit, batchRecipe, fitsBatch, singlePicture, type BatchChoice } from "./batch";
import { NO_MARKS, capableModelsFor, modelCan, recalled, recalledOfRecipe, recalledOfWork, sidesFor, extended, type ExtendAspect, type Lineage, type Marks, type Mode, type Recalled, type RecallFailure, type RecallPart } from "./createLogic";
import { applied, fromTask, fromWorks, lineageOf, queuedUnit, runningView, shownOf } from "./taskViews";
import type { QueueTask } from "../../lib/art";
import { mergedTasks, summaryOf } from "./feedLogic";
import { currentProjectId, currentProjectVersion } from "../projects/current";
import { storedGalleryPreferences } from "../library/galleryPreferences";
import { rememberWork, rememberedWork, restoreWork } from "./workspaceSelection";
import { formChanged } from "./form/localDraft";
import { usePromptHistory } from "../projects/historyStore";
import { gridPlanKey, useGrid, type GridPlanLine } from "./sections/grid/store";
import { fieldsNow, promptNow } from "./sections/grid/fields";
import { axesOf, baseOf } from "./sections/grid/logic";
import { useGrids } from "./grid/gridsStore";
import type { UpscaleRequest, UpscaleRestore } from "../upscale/upscaleState";

export type UnitView = {
  jobId: string | null;
  stopRequest?: { job: string; level: number; error?: string };
  index: number;
  batchIndex?: number;
  batchSize?: number;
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
  /** Seconds per step measured in this window, and when the step last moved. */
  pace?: number | null;
  stepAt?: number;
  /** When the unit began to run and when its stage last changed. */
  startedAt?: number;
  stageAt?: number;
  /** Seconds left as the service counts them, and when it said so. */
  eta?: number | null;
  etaAt?: number;
};
/** `source` is the work the task's pictures were made from, null for a picture made from words; `planned` is the plan's seconds for one picture. */
export type TaskView = {
  id: string; prompt: string; model: string; operation: string; source?: string | null; units: UnitView[]; recipe?: Recipe; planned?: number | null;
  /** The project the task's pictures belong to; absent for work made outside one. */
  project?: string | null;
};
export type QueueOptions = { ahead?: boolean; planned?: number | null };
type SavedUpscaleReplay = { replayUpscaleWork: string };
export type PlanLine =
  | { state: "idle" }
  | { state: "asking" }
  /** `otherStart`: the seconds were measured on pictures that started otherwise (loading the model or not) than this one will. */
  | { state: "ok"; autoBatch?: AutoBatch; nativePlacement?: boolean; modelId?: string; forecast?: { required: number; budget: number; peak?: number }; fit: "fits" | "with_offload" | "does_not_fit"; seconds: number | null; otherStart: boolean; width: number; height: number; problems: MemoryProblem[] }
  | { state: "refused"; text: string; refusal: Refusal };

type FormField = "batchSize" | "aspect" | "exactSize" | "budget" | "sizeLock" | "steps" | "guidance" | "sampler" | "scheduler" | "raw" | "seed" | "seedMode" | "loop" | "loopbackCount";
export const MAX_LOOPBACK_COUNT = 64;
type WorkMarks = Pick<WorkSummary, "id" | "favorite" | "disliked" | "kept">;
type MarkWrite = { pending: number; settled: number; overlap: boolean; reconciling: number | null };

type State = {
  models: ModelCard[];
  cloudCreate: boolean;
  cloudEdit: boolean;
  cloudEditors: Editor[];
  loaded: boolean;
  loadError: string | null;
  modelId: string | null;
  prompt: string;
  /** The proportion as "across:down": one of the usual ones or the person's own. */
  aspect: string;
  count: number;
  batchSize: BatchChoice;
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
  loopbackCount: number;
  setForm: (patch: Partial<Pick<State, FormField>>) => void;
  tasks: TaskView[];
  activeTask: string | null;
  activeUnit: number;
  followBatch: string | null;
  canvasPinned: boolean;
  /** Only an automatically reopened, unedited result may yield to a late initial queue snapshot. */
  restoredWork: string | null;
  watchRunning: (task: QueueTask) => boolean;
  plan: PlanLine;
  comparisonBasePlan: { key: string; line: PlanLine } | null;
  submitting: boolean;
  preparingCanvas: boolean;
  launchReceipt: { task: string | null } | null;
  acknowledgeLaunch: (task: string | null) => void;
  submitError: string | null;
  /** What the refused press carried beside its words (the code and the LoRA it names); empty when nothing was refused. */
  submitRefusal: Refusal;
  /** The model the refused press was for: its refusal is said only while that model is chosen. */
  submitRefusalModel: string | null;
  panelOpen: boolean;
  /** The task strip shows each task's prompt beside its tile; kept between sessions. */
  tasksOpen: boolean;
  desktopSidebars: { panelOpen: boolean; tasksOpen: boolean } | null;
  groupByTask: boolean;
  /** A mode works on the picture on screen; its own prompt stands in for the screen's prompt while it is on. */
  mode: Mode;
  /** One pending dialog handoff from a saved advanced task. */
  upscaleRestore: UpscaleRestore | null;
  modePrompt: string;
  factor: 2 | 4;
  extendAspect: ExtendAspect;
  extendContext: number;
  sides: Sides;
  marks: Record<string, Marks>;
  lineage: Record<string, Lineage>;
  /** The work open in the viewer. */
  viewing: string | null;
  /** The viewer opens with the comparison on. */
  viewingCompare: boolean;
  /** The kind of variation the "vary" mode makes. */
  variation: Variation;
  /** The strength of a refinement in percent, below 100. */
  strength: number;
  /** A picture file handed in as the start of a refinement; null starts from the picture on screen. */
  start: { input: string; size: Size } | null;
  // Keep the inspected result on stage. A repeat reads the original source, never the result.
  gallerySource: { result: string; source: NonNullable<Recipe["source"]>; size: Size; sides?: Sides } | null;
  /** The work that stays on screen until the named task saves a result. */
  held: { task: string; work: string; size: Size } | null;
  /** What an action left as it was, in the window's words. */
  notice: Words | null;
  load: () => Promise<void>;
  set: (patch: Partial<Pick<State, "modelId" | "prompt" | "aspect" | "count" | "steps" | "seed" | "negative" | "panelOpen" | "modePrompt" | "factor" | "sides" | "extendContext" | "viewing" | "viewingCompare" | "variation" | "strength" | "notice">>) => void;
  /**
   * Sets a patch that may name another model. Moving to another model keeps the person's intent, gives the new model its own
   * numbers (what was typed for it earlier comes back) and shows one notice with one Undo. `quiet` is for a caller whose recipe
   * sets the settings and sections right after: it shows nothing and clears the notice of an earlier switch.
   */
  moveTo: (patch: Partial<State>, quiet?: boolean) => void;
  /**
   * Sends a recipe or saved Upscale replay as a new task and follows it; a refusal lands in `submitError` and the answer is false.
   * Work lookup runs inside the submit guard when given as a function.
   */
  queue: (recipe: Recipe | (() => Promise<Recipe | SavedUpscaleReplay>), expected?: Size, options?: QueueOptions) => Promise<boolean>;
  queueUpscale: (request: UpscaleRequest, expected: Size, project: string | null, ahead: boolean) => Promise<boolean>;
  /** Takes a picture file as the start of a refinement and opens that mode. */
  startFrom: (file: Blob, validate?: () => void) => Promise<void>;
  /** Takes an example's recipe from the Models screen: the prompt and the settings it carries replace the screen's. */
  fill: (example: { modelId: string | null; prompt: string; negative: string; size: Size | null; steps: number | null; seed: number | null }) => void;
  askPlan: (options?: { keepRefusal?: boolean; selection?: boolean }) => Promise<void>;
  submit: (size?: { width: number; height: number }) => Promise<void>;
  /** The main button: the mode's action, else a task from the prompt; false when there was nothing to start. */
  press: (options?: { ahead?: boolean; loopIteration?: { refuse: (reason: string) => void } }) => Promise<boolean>;
  /** One picture per prompt, all on the person's seed (one is drawn when the field is empty); false when a task could not be started. */
  queueSameSeed: (prompts: string[]) => Promise<boolean>;
  setMode: (mode: Mode) => void;
  setExtendAspect: (aspect: ExtendAspect) => void;
  toggleTasks: () => void;
  knowMarks: (works: WorkMarks[], readGeneration?: number) => void;
  mark: (work: string, kind: keyof Marks) => Promise<void>;
  select: (task: string, unit?: number, remember?: boolean) => void;
  /** Gives the form the prompt and the settings a past task was made with; the seed stays the person's. */
  recall: (task: string) => Promise<void>;
  /**
   * Gives the form a task's recipe, LoRAs and references included; a refinement, an enlargement or an extension also opens its mode on
   * the source picture. Null when it was done, else why not. A missing model, operation or source changes nothing; a mode
   * the form refuses to open is found only after the model and the source picture were chosen.
   */
  recallGallery: (recipe: Recipe) => void;
  recallRecipe: (recipe: Recipe) => RecallFailure | null;
  recallUpscale: (restore: UpscaleRestore, read?: Work) => boolean;
  /** Gives the form one part of the settings a picture was made with; false when the picture has no such part. */
  recallWork: (work: Work, part: RecallPart) => boolean;
  stop: (task: string, job: string) => Promise<void>;
  /** Queues a recipe as a task of its own; `expected` is the size of its pictures when the recipe does not name one. */
  enqueue: (recipe: Recipe, expected?: Size) => Promise<boolean>;
};

export function replacementOf(state: Pick<State, "tasks" | "held" | "mode">, unit: UnitView | null): TaskView | null {
  const { held, mode } = state;
  if (!held || mode || unit?.status !== "done" || unit.work !== held.work) return null;
  return state.tasks.find((task) => task.id === held.task) ?? null;
}

export const stopLimit = (unit: UnitView, local: boolean) => unit.status === "queued" ? 1 : local ? 3 : 2;
const stopping = new Set<string>();

const TASKS_OPEN_KEY = "art-studio:create-gallery-open";
const savedTasksOpen = (): boolean => {
  try { return (localStorage.getItem(TASKS_OPEN_KEY) ?? (window.innerWidth >= 1000 ? "1" : "0")) === "1"; } catch { return false; }
};
const message = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));

const whole = (text: string): number | undefined => {
  const value = Number(text.trim());
  return text.trim() !== "" && Number.isInteger(value) && value >= 0 ? value : undefined;
};

/** The exact size of an example stays while the model the form moves to accepts it and no proportion was asked for. */
function keptSize(state: State, patch: Partial<State>): Size | null {
  const next = state.models.find((card) => card.id === patch.modelId);
  return !("aspect" in patch) && state.exactSize !== null && next !== undefined && accepts(next.size, state.exactSize) ? state.exactSize : null;
}

const modelOf = (state: State) => state.models.find((card) => card.id === state.modelId);

function recipeOf(state: State, size?: { width: number; height: number }): Recipe | null {
  const model = modelOf(state);
  if (!model || !stripComments(state.prompt).trim()) return null;
  return formRecipe(state, model, size);
}

export function basePlanForLaunch(state: State): PlanLine {
  const { comparisonBasePlan } = state;
  if (comparisonBasePlan && (state.plan.state === "idle" || state.plan.state === "asking") &&
      comparisonBasePlan.key === JSON.stringify(recipeOf(state))) return comparisonBasePlan.line;
  return state.plan;
}

function gridOrderOf(state: State, recipe = recipeOf(state)) {
  const { on, drafts } = useGrid.getState();
  if (!on || state.mode || !recipe) return null;
  const made = axesOf(drafts, fieldsNow(modelOf(state)), stripComments(state.prompt).trim());
  if (!("axes" in made)) return null;
  const base = baseOf(recipe);
  return { base, axes: made.axes, key: gridPlanKey(base, made.axes) };
}

export function currentGridPlan(state: State = useCreate.getState()): Exclude<GridPlanLine, { state: "idle" }> | null {
  const { plan, planKey } = useGrid.getState();
  return plan.state !== "idle" && gridOrderOf(state)?.key === planKey ? plan : null;
}

// A frame uses the visible model controls, not a new prompt's size, batch, or references.
// A canvas tool may independently select another model: never copy model-specific values across.
export function extendControls(state: State, model: ModelCard) {
  if (state.modelId !== model.id) return {};
  return { ...settingsPart(state, model, useKept.getState().defaults[model.id]), seed: whole(state.seed) };
}

/** The recipe of the form as it stands, with whatever prompt it has: what a launch sends and what a preset keeps. */
export function formRecipe(state: Pick<State, "prompt" | "negative" | "count" | "seed" | "seedMode" | "batchSize" | "mode" | "aspect" | "budget" | "exactSize" | "steps" | "guidance" | "sampler" | "scheduler" | "raw">, model: ModelCard, size?: { width: number; height: number }): Recipe {
  const { width, height } = size ?? sizeNow(model, state);
  const kept = useKept.getState().defaults[model.id];
  const settings = settingsPart(state, model, kept);
  const guidance = model.place === "cloud" ? undefined : guidanceOverride(model, state.guidance, kept);
  if (guidance !== undefined) settings.guidance = guidance;
  const negative = model.caps.negative_prompt ? state.negative.trim() || undefined : undefined;
  const seed = acceptsSeed(model) ? state.seed : "";
  const base: Recipe = {
    model: model.id, prompt: stripComments(state.prompt).trim(), negative, width, height, count: state.count, seed: whole(seed),
    ...settings,
  };
  const recipe = contributed(base, model);
  const sizeLimit = state.mode || useGrid.getState().on ? 1 : batchLimit(model, recipe);
  const batch = state.batchSize === "auto" ? (sizeLimit > 1 ? "auto" : 1)
    : fitsBatch(state.batchSize, state.count, sizeLimit) ? state.batchSize : 1;
  return batchRecipe(sizeLimit > 1 ? { ...recipe, auto_batch: false } : recipe, batch, seed ? state.seedMode : "random", seed);
}

let selectionRevision = 0;
let draftRevision = 0;
const subscriptions = new Map<string, { task: string; stop: () => void }>();

export const useCreate = create<State>((set, get) => {
  const markWrites = new Map<string, MarkWrite>();
  const latestMarkReads = new Map<string, number>();

  const reconcileMarks = async (id: string, write: MarkWrite) => {
    if (write.pending || !write.overlap) return;
    write.overlap = false;
    const settled = write.settled;
    if (write.reconciling === settled || (latestMarkReads.get(id) ?? 0) > settled) return;
    write.reconciling = settled;
    const reading = nextWorkMarkGeneration();
    const isCurrent = () => !write.pending && write.settled === settled && (latestMarkReads.get(id) ?? 0) < reading;
    try {
      const { favorite, disliked, kept } = await art.work(id, true);
      if (!isCurrent()) return;
      latestMarkReads.set(id, reading);
      set((state) => ({ marks: { ...state.marks, [id]: { favorite, disliked, kept } } }));
    } catch (problem) {
      if (isCurrent()) {
        const like = i18n.t("create.feed.batchAction.like");
        const dislike = i18n.t("create.feed.batchAction.dislike");
        const detail = i18n.t("create.feed.readFailed");
        useStore.getState().pushActivity(`${like} / ${dislike}: ${detail} (${message(problem)})`, "error");
      }
    } finally {
      if (write.reconciling === settled) write.reconciling = null;
    }
  };

  const marksFrom = (current: State["marks"], works: WorkMarks[], readGeneration?: number) => {
    const changed: [string, Marks][] = [];
    for (const { id, favorite, disliked, kept } of works) {
      const before = current[id];
      if (readGeneration === undefined) {
        if (before) continue;
      } else {
        if (readGeneration <= (latestMarkReads.get(id) ?? 0)) continue;
        const write = markWrites.get(id);
        if (write && (write.pending > 0 || readGeneration <= write.settled)) {
          write.overlap = true;
          void reconcileMarks(id, write);
          continue;
        }
        latestMarkReads.set(id, readGeneration);
      }
      if (before?.favorite === favorite && before?.disliked === disliked && before?.kept === kept) continue;
      changed.push([id, { favorite, disliked, kept }]);
    }
    return changed.length ? { ...current, ...Object.fromEntries(changed) } : current;
  };
  const patchUnit = (taskId: string, jobId: string, index: number, event: Parameters<typeof applied>[1]) =>
    set((state) => {
      // A pooled listener can replay a queue position older than the running task snapshot.
      if (event.type === "queued" && state.tasks.find(t => t.id === taskId)?.units.some(u => u.jobId === jobId && u.status === "running")) return state;
      const tasks = state.tasks.map((task) => (task.id === taskId ? { ...task, units: task.units.map((unit) => (unit.jobId === jobId ? applied(unit, event) : unit)) } : task));
      if ((event.type === "progress" || event.type === "running") && state.followBatch === taskId && state.activeTask === taskId &&
          state.activeUnit !== index && !state.held && !state.mode && !state.viewing && !useGrids.getState().shown &&
          tasks.find((task) => task.id === taskId)?.units[index]?.status === "running") {
        return { tasks, activeUnit: index };
      }
      // Keep the last good picture and the replacement's per-cell errors
      // until a success, another selection or a new live attempt takes over.
      if (event.type !== "done" || state.held?.task !== taskId) return { tasks };
      const replacement = replacementOf(state, shownOf(state).unit);
      if (!replacement || state.viewing || useGrids.getState().shown || (replacement.project ?? null) !== currentProjectId()) {
        return { tasks, held: null };
      }
      return { tasks, activeTask: taskId, activeUnit: index, held: null };
    });
  const follow = (task: TaskView) => {
    for (const unit of task.units) {
      const jobId = unit.jobId;
      if (!jobId || unit.batchIndex || subscriptions.has(jobId) || (unit.status !== "queued" && unit.status !== "running")) continue;
      const stop = followJob(jobId, (event) => {
        if (event.type === "done" || event.type === "cancelled" || event.type === "error") subscriptions.delete(jobId);
        patchUnit(task.id, jobId, unit.index, event);
        if (event.type === "done") {
          const shown = shownOf(get());
          const project = currentProjectId();
          if (shown.task?.id === task.id && shown.unit?.jobId === jobId && shown.unit.work &&
              (!project || shown.task.project === project)) rememberWork(project, shown.unit.work);
          const works = event.result.works?.length ? event.result.works : [event.result.work];
          set((state) => ({
            lineage: { ...state.lineage, ...Object.fromEntries(works.map(id => [id, { parent: task.source ?? null, operation: task.operation }])) },
            marks: { ...state.marks, ...Object.fromEntries(works.map(id => [id, NO_MARKS])) },
          }));
        }
      }, { task: task.id, size: unit.size });
      subscriptions.set(jobId, { task: task.id, stop });
    }
  };
  const submitTask = async (project: string | null, make: () => Promise<TaskView>, source?: string) => {
    if (get().submitting || get().preparingCanvas) return false;
    const { unit: shown } = shownOf(get());
    const revision = selectionRevision;
    const showingGrid = useGrids.getState().shown !== null;
    set({ submitting: true, restoredWork: null, launchReceipt: null, submitError: null, submitRefusal: {}, notice: null });
    try {
      const view = await make();
      const followOnStage = revision === selectionRevision && project === currentProjectId() && (source === undefined || shown?.work === source);
      const held = !showingGrid && shown?.status === "done" && shown.work ? { task: view.id, work: shown.work, size: shown.size } : null;
      set((state) => {
        const queued = { tasks: [view, ...state.tasks.filter(t => t.id !== view.id)], submitting: false };
        if (!followOnStage) return queued;
        // A new receipt is not a new live frame. Keep the running series on
        // stage until the queue actually starts the next one.
        const current = shownOf(state).unit;
        const replacing = replacementOf(state, current);
        if (current?.status === "running" || replacing?.units.some(u => u.status === "running")) return queued;
        const followBatch = view.operation === "create" && view.units.length > 1 ? view.id : null;
        return held ? { ...queued, held, followBatch, canvasPinned: false } : { ...queued, followBatch, activeTask: view.id, activeUnit: 0, held: null, canvasPinned: false };
      });
      if (followOnStage) useGrids.getState().close();
      follow(view);
      get().acknowledgeLaunch(view.id);
      return true;
    } catch (problem) {
      if (problem instanceof CloudCancelled) {
        set({ submitting: false, submitError: null, submitRefusal: {}, submitRefusalModel: null });
        return false;
      }
      set({ submitting: false, submitError: message(problem), submitRefusal: problem instanceof ArtError ? problem.refusal : {}, submitRefusalModel: get().modelId });
      return false;
    }
  };
  const queue: State["queue"] = (recipe, expected, options = {}) => {
    const project = currentProjectId();
    return submitTask(project, async () => {
      const made = typeof recipe === "function" ? await recipe() : recipe;
      if ("replayUpscaleWork" in made) {
        try {
          const answer = await art.replayUpscale(made.replayUpscaleWork, { ahead: options.ahead, project });
          return { ...fromTask(answer, expected), model: answer.recipe.options?.model ?? "", project };
        } catch (problem) {
          // Older servers try to decode the replay request as a Create recipe.
          if (problem instanceof ArtError && problem.code === "bad_recipe") throw new Error(i18n.t("viewer.steps.cannotRepeat"), { cause: problem });
          throw problem;
        }
      }
      const answer = await art.create(made, { ahead: options.ahead, project });
      usePromptHistory.getState().recorded(answer.history_error);
      return { ...fromTask(answer, expected), planned: options.planned ?? null, project };
    });
  };
  const queueUpscale: State["queueUpscale"] = (request, expected, project, ahead) =>
    submitTask(project, async () => {
      const answer = await art.createUpscale(request, { ahead, project });
      const unit = answer?.units?.[0];
      if (typeof answer?.id !== "string" || !answer.id || answer.units?.length !== 1 ||
        unit?.index !== 0 || typeof unit.job_id !== "string" || !unit.job_id || !Number.isFinite(unit.seed)) {
        throw new Error(i18n.t("upscale.refused"));
      }
      return {
        id: answer.id, prompt: "", model: request.options?.model ?? "", operation: "upscale",
        source: request.source_work, units: [queuedUnit(unit, expected)], project,
      };
    }, request.source_work);
  let recallAsk = 0;
  const finishedSource = (work: string | undefined, tasks = get().tasks) => {
    if (!work) return null;
    for (const task of tasks) {
      const unit = task.units.find((one) => one.work === work && one.status === "done");
      if (unit) return { task: task.id, unit: unit.index };
    }
    return null;
  };
  // Inspecting a gallery recipe must not replace the model's session defaults.
  let inspected: string | null = null;
  let catalogueRead = 0;
  let sizeProject = currentProjectVersion();
  const sizes = new Map<string, Pick<State, "aspect" | "budget" | "exactSize">>();
  const lastByPlace = new Map<string, string>();
  const switchModel = (before: State, patch: Partial<State>, quiet: boolean) => {
    const kept = useKept.getState();
    const typedBefore = kept.typed;
    if (before.modelId !== null && inspected !== before.modelId) kept.keepTyped(before.modelId, settingsOf(before));
    inspected = null;
    const next = (patch.models ?? before.models).find((card) => card.id === patch.modelId);
    const given = patch.modelId != null ? useKept.getState().typed[patch.modelId] : undefined;
    const budget = budgetFor(next, before.budget);
    // Pixel presets are not interchangeable with local geometry. Keep each
    // route's size while switching, but never override an explicit recall.
    if (sizeProject !== currentProjectVersion()) {
      sizeProject = currentProjectVersion();
      sizes.clear();
      lastByPlace.clear();
    }
    const previous = modelOf(before);
    if (previous) {
      sizes.set(previous.id, { aspect: before.aspect, budget: before.budget, exactSize: before.exactSize });
      lastByPlace.set(previous.place, previous.id);
    }
    const crossing = next?.place === "cloud" || previous?.place === "cloud" || before.cloudCreate;
    const remembered = crossing && next ? sizes.get(next.id) : null;
    const area = remembered && next && (!remembered.exactSize || accepts(next.size, remembered.exactSize))
      ? remembered : next?.place === "cloud" ? { aspect: "1:1", budget: null,
        exactSize: { width: next.defaults.width, height: next.defaults.height } }
      : { budget, exactSize: crossing ? null : keptSize(before, patch) };
    set({ ...(given ?? NO_SETTINGS), ...area, ...patch,
      exactSize: "exactSize" in patch ? (patch.exactSize ?? null) : "aspect" in patch ? null : area.exactSize });
    if (next?.place === "cloud" && useGrid.getState().on) useGrid.getState().setOn(false);
    const sections = switchSections(next);
    if (quiet) return useSwitchNotice.getState().show([], []);
    const now = get();
    const named = (id: string | null) => id ? modelLabelById(before.models, id) : "";
    // a value the patch itself wrote (an example's steps) is not one the switch changed
    const written: Settings = { ...settingsOf(now) };
    for (const field of ["steps", "guidance", "sampler", "scheduler", "raw"] as const) if (field in patch) Object.assign(written, { [field]: before[field] });
    const lost = !("exactSize" in patch) && !("aspect" in patch) && now.exactSize === null ? before.exactSize : null;
    const own = settingsLines(settingsOf(before), written, { before: before.budget, after: "budget" in patch ? before.budget : now.budget, lost }, { from: named(before.modelId), to: named(now.modelId) });
    const wrote = Object.fromEntries(Object.keys(patch).map((key) => [key, before[key as keyof State]]));
    const back = () => {
      recallAsk += 1;
      const edited = get();
      useKept.setState({ typed: typedBefore });
      set({
        ...wrote, ...settingsOf(before), aspect: before.aspect, budget: before.budget, exactSize: before.exactSize, modelId: before.modelId,
        prompt: edited.prompt === now.prompt ? before.prompt : edited.prompt,
        negative: edited.negative === now.negative ? before.negative : edited.negative,
      });
      touchSections();
    };
    useSwitchNotice.getState().show([...own, ...sections.flatMap((change) => change.lines)], [...sections.map((change) => change.undo), back]);
  };
  let planAsk = 0;
  const take = (given: Recalled, recipe: Recipe | null, pinPicture = false) => {
    get().moveTo({ ...given, ...(given.aspect ? { exactSize: null } : {}), mode: null, modePrompt: "", gallerySource: null }, recipe !== null);
    const card = get().models.find((one) => one.id === given.modelId);
    if (recipe && card) get().setForm({
      ...formFrom(recipe, card, useKept.getState(), pinPicture), batchSize: batchChoice(recipe),
      ...(recipe.seed_mode && given.seed === undefined ? {
        seedMode: recipe.seed_mode, seed: recipe.seed_mode === "random" || recipe.seed == null ? "" : String(recipe.seed),
      } : {}),
    });
    if (recipe) recallSections(recipe);
    inspected = pinPicture && card ? card.id : null;
  };
  const recallFrom = (task: TaskView, recipe: Recipe | null) => {
    const given = recalled(task, recipe, get().models);
    if (given) take(given, recipe);
    return given !== null;
  };
  return {
    models: [], cloudCreate: false, cloudEdit: false, cloudEditors: [], loaded: false, loadError: null, modelId: null, prompt: "", aspect: "1:1", count: 1, batchSize: 1, steps: "", seed: "", negative: "", exactSize: null,
    budget: null, sizeLock: true, guidance: "", sampler: "", scheduler: "", raw: {}, seedMode: "random", loop: false, loopbackCount: 1,
    setForm: (patch) => { set(patch); touchSections(); },
    tasks: [], activeTask: null, activeUnit: 0, followBatch: null, canvasPinned: false, restoredWork: null, plan: { state: "idle" }, comparisonBasePlan: null,
    preparingCanvas: false, launchReceipt: null,
    acknowledgeLaunch: (task) => {
      const receipt = { task };
      set({ launchReceipt: receipt });
      setTimeout(() => {
        if (get().launchReceipt === receipt) set({ launchReceipt: null });
      }, 1800);
    },
    submitting: false, submitError: null, submitRefusal: {}, submitRefusalModel: null, panelOpen: typeof window !== "undefined" && window.innerWidth >= 1000,
    desktopSidebars: null, tasksOpen: savedTasksOpen(), groupByTask: false, mode: null, upscaleRestore: null, modePrompt: "", factor: 2, extendAspect: "16:9", extendContext: 384, sides: { left: 0, right: 0, top: 0, bottom: 0 },
    marks: {}, lineage: {}, viewing: null, viewingCompare: false,
    variation: "slight", strength: REFINE.initial, start: null, gallerySource: null, held: null, notice: null,
    queue,
    queueUpscale,
    startFrom: async (file, validate) => {
      set({ submitError: null });
      try {
        const kept = await art.addInput(file);
        validate?.();
        set({ gallerySource: null, start: { input: kept.id, size: { width: kept.width, height: kept.height } }, mode: "refine", modePrompt: validate ? shownOf(get()).task?.prompt ?? "" : "" });
      } catch (problem) {
        set({ submitError: message(problem) });
      }
    },
    load: async () => {
      const request = ++catalogueRead;
      const project = currentProjectVersion();
      const scope = currentProjectId();
      const selection = selectionRevision;
      const saved = !get().activeTask && !get().viewing ? rememberedWork(scope) : null;
      const current = () => project === currentProjectVersion() && selection === selectionRevision && !get().activeTask && !get().viewing;
      const readGeneration = nextWorkMarkGeneration();
      try {
        const [catalogue, page] = await Promise.all([readGenerationModels(), art.works({ limit: 120, project: currentProjectId() ?? undefined })]);
        if (request !== catalogueRead) return;
        const { models } = catalogue;
        if (project !== currentProjectVersion()) return;
        const preferred = sizeProject === project ? lastByPlace.get(catalogue.cloudCreate ? "cloud" : "local") : undefined;
        const usable = catalogue.cloudCreate ? preferredCloudChoice("create", models, preferred)
          : models.find(card => card.id === preferred && !card.unavailable) ?? models.find(card => !card.unavailable) ?? models[0];
        const restored = saved && current()
          ? await restoreWork(saved, scope, page.works, current).catch(() => [])
          : [];
        if (project !== currentProjectVersion()) return;
        if (request !== catalogueRead) return;
        const was = get();
        if ((was.modelId && !models.some(c => c.id === was.modelId)
          && (was.models.some(c => c.id === was.modelId) || catalogue.cloudCreate || was.modelId.startsWith("cloud:")))
          || (!was.modelId && was.loaded && usable)) {
          switchModel(was, { ...catalogue, modelId: usable?.id ?? null }, true);
        }
        const selected = restored.length && current() ? fromWorks(restored)[0] : null;
        const works = selected ? [...page.works, ...restored] : page.works;
        const kept = fromWorks(page.works);
        // A fresh window has no session pin. Show the most recent visible
        // result without replaying its settings or changing a typed draft.
        const blur = storedGalleryPreferences().blurMature;
        const latest = !saved && !was.loaded && current() && !was.mode && !was.start && !was.submitting
          ? page.works.find(w => !w.disliked && (!blur || (w.detector_level ?? 0) < 2) && (!scope || w.project === scope))
          : undefined;
        set((state) => {
          // what this window follows stays as it is; what was made elsewhere meanwhile joins in front
          const mine = new Set(state.tasks.map((task) => task.id));
          const tasks = [...kept.filter((task) => !mine.has(task.id)), ...state.tasks];
          let target: UnitView | undefined;
          const initial = selected ?? (latest ? tasks.find(t => t.id === (latest.task ?? latest.id)) : undefined);
          if (selected) {
            const index = tasks.findIndex(t => t.id === selected.id);
            if (index < 0) tasks.push(selected);
            else if (tasks[index].units.every(u => !u.jobId && u.status === "done")) tasks[index] = selected;
            else if (tasks[index].units.every(u => u.status !== "running" && u.status !== "queued")) {
              tasks[index] = mergedTasks([tasks[index]], [selected])[0];
            }
            target = tasks.find(t => t.id === selected.id)?.units.find(u => u.work === saved);
          } else if (latest) {
            target = initial?.units.find(u => u.work === latest.id);
          }
          return {
            ...catalogue, loaded: true, loadError: null, modelId: state.modelId ?? usable?.id ?? null, tasks,
            ...(state.modelId == null && usable?.family?.startsWith("cloud:openrouter:") && !state.exactSize
              ? { exactSize: { width: usable.defaults.width, height: usable.defaults.height } } : {}),
            ...(target && initial ? { activeTask: initial.id, activeUnit: target.index, restoredWork: target.work } : {}),
            marks: marksFrom(state.marks, works, readGeneration), lineage: { ...state.lineage, ...lineageOf(works) },
          };
        });
      } catch (problem) {
        if (request === catalogueRead && project === currentProjectVersion()) set({ loaded: true, loadError: message(problem) });
      }
    },
    set: (patch) => {
      if (patch.modelId && Object.keys(patch).length === 1 &&
          get().models.some(card => card.id === patch.modelId && card.place === "cloud" && !card.unavailable)) {
        rememberCloudChoice("create", patch.modelId);
      }
      return get().moveTo(patch);
    },
    moveTo: (patch, quiet = false) => {
      const before = get();
      if (quiet) useSwitchNotice.getState().dismiss();
      if ("modelId" in patch && patch.modelId !== before.modelId) return switchModel(before, patch, quiet);
      if ("exactSize" in patch || !("aspect" in patch || "modelId" in patch)) return set(patch);
      set({ ...patch, exactSize: "modelId" in patch ? keptSize(before, patch) : null });
    },
    fill: (example) => {
      const state = get();
      state.moveTo({
        modelId: example.modelId ?? state.modelId, prompt: example.prompt, negative: example.negative, exactSize: example.size,
        steps: example.steps === null ? "" : String(example.steps), seed: example.seed === null ? "" : String(example.seed),
        mode: null, modePrompt: "",
      });
    },
    askPlan: async (options = {}) => {
      const revision = useSections.getState().revision;
      const recipe = recipeOf(get());
      const mine = ++planAsk;
      const isCurrent = () => mine === planAsk && revision === useSections.getState().revision;
      if (!recipe) return set({ plan: { state: "idle" } });
      const grid = useGrid.getState();
      if (grid.on) {
        const made = axesOf(grid.drafts, fieldsNow(modelOf(get())), promptNow());
        void grid.askPlan(baseOf(recipe), "axes" in made ? made.axes : null);
      }
      if (!options.keepRefusal || get().plan.state !== "refused") set({ plan: { state: "asking" } });
      try {
        const { plan, memory, weights_layout: placement, peak_estimate_bytes: peak, recipe: filled, problems, time_source: source, auto_batch: autoBatch } = await (options.selection && !grid.on ? art.plan(recipe, true) : art.plan(recipe));
        if (!isCurrent()) return;
        const seconds = plan.seconds == null ? null : plan.seconds * (autoBatch?.batch_count ?? recipe.batch_count ?? recipe.count ?? 1);
        // The SDCPP plan reports the full footprint in ram_bytes; vram_bytes
        // can be capped at the budget when offload is proposed.
        const budget = memory?.card_budget_bytes;
        const sdcpp = modelOf(get())?.engine === "sdcpp";
        // Older servers marked a calibrated peak above budget as offload,
        // even when the placement plan puts every byte on the GPU.
        const peakOnly = sdcpp && plan.fit === "with_offload" && !problems.some((problem) => problem.blocks)
          && budget != null && plan.ram_bytes > 0 && plan.ram_bytes <= budget
          && placement?.ram_bytes === 0 && placement.disk_bytes === 0 && placement.card_bytes >= plan.ram_bytes;
        const forecast = budget != null && sdcpp
          ? { required: plan.ram_bytes, budget, ...(peak != null ? { peak } : {}) }
          : undefined;
        const line: PlanLine = { state: "ok", modelId: recipe.model, ...(forecast ? { forecast } : {}), ...(autoBatch ? { autoBatch } : {}), ...(memory?.native_placement ? { nativePlacement: true } : {}), fit: peakOnly ? "fits" : plan.fit, seconds, otherStart: source === "measured_other_start", width: filled.width ?? 0, height: filled.height ?? 0, problems };
        set({ plan: line, comparisonBasePlan: { key: JSON.stringify(recipe), line } });
      } catch (problem) {
        if (!isCurrent()) return;
        const refusal = problem instanceof ArtError ? { code: problem.code, ...problem.refusal } : {};
        const line: PlanLine = { state: "refused", text: message(problem), refusal };
        set({ plan: line, comparisonBasePlan: { key: JSON.stringify(recipe), line } });
      }
    },
    submit: async (size) => {
      const recipe = recipeOf(get(), size);
      if (recipe) await queue(recipe);
    },
    press: async (options = {}) => {
      const state = get();
      if (state.preparingCanvas) return false;
      const { task, unit } = shownOf(state);
      const model = modelOf(state);
      const { loopIteration } = options;
      const ahead = !loopIteration && options.ahead;
      if (state.mode) {
        const work = unit?.status === "done" ? unit.work : null;
        const start = state.mode === "refine" ? state.start : null;
        const typed = stripComments(state.modePrompt).trim();
        const context = Object.values(state.sides).filter(n => n > 0).length === 1
          ? { extend_context: state.extendContext } : {};
        const sent = (queued: boolean) => {
          if (queued && get().mode === state.mode && get().gallerySource === state.gallerySource) set({ mode: null, modePrompt: "", start: null, gallerySource: null });
          return true;
        };
        if (ownsRecipe(state.mode, state.variation)) {
          if (!work || !unit) return false;
          const count = state.count;
          return sent(await queue(async () => withNewSeeds(await art.work(work), count, typed), unit.size, { ahead }));
        }
        if (!model || (!work && !start)) return false;
        const original = state.gallerySource;
        if (original) {
          if (original.result !== work) return false;
          const { source, size } = original;
          if (state.mode === "upscale") {
            return sent(await queue({ model: model.id, operation: "upscale", source, upscale: { factor: state.factor } },
              { width: size.width * state.factor, height: size.height * state.factor }, { ahead }));
          }
          const base = formRecipe({ ...state, prompt: typed }, model);
          if (state.mode === "extend") {
            const target = extended(size, state.sides);
            return sent(await queue({ ...base, operation: "extend", source, extend: state.sides, ...context, ...target }, target, { ahead }));
          }
          if (state.mode === "refine") {
            const repeat = { ...base, operation: "refine" as const, source: { ...source, strength: heldStrength(state.strength, model) / 100 } };
            const request = state.loopbackCount > 1 ? { ...repeat, count: 1, loopback_count: state.loopbackCount } : repeat;
            return sent(await queue(request, { width: base.width ?? size.width, height: base.height ?? size.height }, { ahead }));
          }
        }
        const refine = (source: { work: string } | { input: string }, strength: number, words: string) => {
          const base = refineRecipe(formRecipe({ ...state, prompt: words }, model), source, strength, words);
          if (state.mode !== "refine" || state.loopbackCount === 1) return base;
          return { ...base, count: 1, loopback_count: state.loopbackCount };
        };
        if (start) {
          const words = typed || stripComments(state.prompt).trim();
          return sent(await queue(refine({ input: start.input }, heldStrength(state.strength, model) / 100, words), start.size, { ahead }));
        }
        if (!work || !unit) return false;
        const source = { work };
        const words = typed || task?.prompt || "";
        if (state.mode === "upscale") {
          return sent(await queue({ model: model.id, operation: "upscale", source, upscale: { factor: state.factor } }, { width: unit.size.width * state.factor, height: unit.size.height * state.factor }, { ahead }));
        }
        if (state.mode === "extend") {
          const target = extended(unit.size, state.sides);
          return sent(await queue({ model: model.id, operation: "extend", prompt: words, source, extend: state.sides,
            ...context, ...target, ...extendControls(state, model) }, target, { ahead }));
        }
        const strength = state.mode === "vary"
          ? Math.min(VARIATION_STRENGTH[state.variation === "strong" ? "strong" : "slight"], refineMax(model) / 100)
          : heldStrength(state.strength, model) / 100;
        return sent(await queue(refine(source, strength, words), unit.size, { ahead }));
      }
      const recipe = recipeOf(state);
      if (!recipe) return false;
      const grid = useGrid.getState();
      if (grid.on) {
        if (loopIteration) {
          loopIteration.refuse(i18n.t("grid.on"));
          return false;
        }
        if (state.submitting) return false;
        const order = gridOrderOf(state, recipe);
        if (!order) return false;
        const { plan, planKey } = grid;
        // The UI requires preflight; a direct press without a plan is still validated by POST /grids.
        if (planKey === order.key && (plan.state !== "ok" || plan.plan.blocked.some(({ problems }) => problems.some((problem) => problem.blocks)))) return false;
        set({ submitting: true, launchReceipt: null, submitError: null, submitRefusal: {}, submitRefusalModel: null });
        try {
          const view = await grid.launch(order.base, order.axes, () => gridOrderOf(get())?.key === order.key, currentProjectId() ?? undefined);
          if (!view) return false;
          useGrids.getState().made(view);
          get().acknowledgeLaunch(null);
          return true;
        } catch (problem) {
          const refusal = i18n.t("grid.problem.refused", { detail: message(problem) });
          set(({ submitError }) => ({ submitError: submitError ? `${submitError} · ${refusal}` : refusal }));
          return false;
        } finally {
          set({ submitting: false });
        }
      }
      if (loopIteration) {
        const variants = useVariants.getState();
        const styles = recipe.styles;
        const typed = stripComments(state.prompt).trim();
        const needsCount = styles?.length || usesSyntax(typed, []) || usesSyntax(recipe.negative ?? "", []);
        if (variants.launch === "all" && (needsCount || countingFor(variants))) {
          const { asked } = variants;
          const current = asked && stripComments(asked.prompt).trim() === typed &&
            asked.model === recipe.model && asked.negative === recipe.negative && asked.guidance === recipe.guidance &&
            JSON.stringify(asked.styles?.length ? asked.styles : undefined) === JSON.stringify(styles);
          if (!current || variants.phase !== "ready") {
            const fault = current ? variants.fault ?? variants.failure : null;
            loopIteration.refuse(fault ? fault.detail : i18n.t("prompts.variants.loading"));
            return false;
          }
        }
        if (recipe.variants === "all") {
          // Each all-combinations request starts enumeration at the first variant.
          loopIteration.refuse(`${i18n.t("prompts.variants.launchAll")}: ${i18n.t("models.compatShort.notSupported")}`);
          return false;
        }
      }
      // a time measured on pictures that started otherwise does not set how long the queue waits
      const planned = state.plan.state === "ok" && state.plan.seconds != null && !state.plan.otherStart ? state.plan.seconds / Math.max(1, state.plan.autoBatch?.batch_count ?? recipe.batch_count ?? recipe.count ?? 1) : null;
      await queue(loopIteration ? singlePicture(recipe) : recipe, undefined, { ahead, planned });
      return true;
    },
    queueSameSeed: async (prompts) => {
      const state = get();
      const seed = String(whole(state.seed) ?? Math.floor(Math.random() * 2 ** 31));
      const recipes = prompts.map((prompt) => recipeOf({ ...state, prompt, count: 1, batchSize: 1, seed }));
      if (recipes.length === 0 || recipes.some((recipe) => recipe === null)) return false;
      for (const recipe of recipes) {
        await queue(recipe as Recipe);
        if (get().submitError) return false;
      }
      return true;
    },
    setMode: (mode) => {
      const state = get();
      const { unit } = shownOf(state);
      let model = modelOf(state);
      const picture = unit?.status === "done" && !!unit.work;
      // a refinement may open with no picture yet: the main button then asks for one
      if (mode && mode !== "refine" && !picture) return;
      if (mode === "extend" && !modelCan(model, mode)) {
        const choice = capableModelsFor(state.models, "extend")[0];
        if (!choice) {
          set({ notice: model ? { key: "create.launch.problem.cantExtend", values: { name: model.name } } : { key: "create.launch.problem.noModel" } });
          return;
        }
        get().moveTo({ modelId: choice.id });
        model = choice;
      }
      const sides = mode === "extend" && unit && model ? sidesFor(unit.size, get().extendAspect, model.size) : state.sides;
      set({ mode, gallerySource: null, upscaleRestore: null, modePrompt: mode === "extend"
        ? (state.prompt.trim() ? state.prompt : shownOf(state).task?.prompt ?? "")
        : mode === "refine" && picture && !state.start ? shownOf(state).task?.prompt ?? "" : "", sides, start: mode === "refine" ? state.start : null });
    },
    setExtendAspect: (extendAspect) => {
      const state = get();
      const { unit } = shownOf(state);
      const model = modelOf(state);
      set({ extendAspect, sides: unit && model ? sidesFor(state.gallerySource?.size ?? unit.size, extendAspect, model.size) : state.sides });
    },
    toggleTasks: () => {
      const tasksOpen = !get().tasksOpen;
      if (get().desktopSidebars) return set({ tasksOpen, panelOpen: false });
      set({ tasksOpen });
      try { localStorage.setItem(TASKS_OPEN_KEY, tasksOpen ? "1" : "0"); } catch (problem) { console.warn("[create] the task strip state was not kept:", problem); }
    },
    knowMarks: (works, readGeneration) => set((state) => {
      const marks = marksFrom(state.marks, works, readGeneration);
      return marks === state.marks ? state : { marks };
    }),
    mark: async (work, kind) => {
      const before = get().marks[work] ?? NO_MARKS;
      const on = !before[kind];
      const guess: Marks = { ...(on ? NO_MARKS : before), [kind]: on };
      const write = markWrites.get(work) ?? { pending: 0, settled: 0, overlap: false, reconciling: null };
      markWrites.set(work, write);
      write.pending += 1;
      write.overlap ||= write.reconciling === write.settled;
      set((state) => ({ marks: { ...state.marks, [work]: guess } }));
      try {
        const shown = await art.markWork(work, { [kind]: on });
        set((state) => ({ marks: { ...state.marks, [work]: { favorite: shown.favorite, disliked: shown.disliked, kept: shown.kept } } }));
      } catch (problem) {
        set((state) => ({ marks: { ...state.marks, [work]: before }, submitError: message(problem) }));
      } finally {
        write.settled = nextWorkMarkGeneration();
        write.pending -= 1;
        void reconcileMarks(work, write);
      }
    },
    watchRunning: (task) => {
      const old = get().tasks.find(t => t.id === task.id);
      const view = runningView(task, old);
      const job = task.units.find(u => u.status === "running" && u.job_id)?.job_id;
      const current = view?.units.find(u => u.jobId === job && u.status === "running");
      if (!view || !job || !current) return false;
      // Retry replaces individual jobs in place. Do not keep listeners to retired attempts.
      const jobs = new Set(view.units.map(u => u.jobId));
      for (const [id, sub] of subscriptions) if (sub.task === view.id && !jobs.has(id)) {
        subscriptions.delete(id);
        sub.stop();
      }
      selectionRevision++;
      set(state => ({
        tasks: old ? state.tasks.map(t => t === old ? view : t) : [view, ...state.tasks],
        activeTask: view.id, activeUnit: current.index, followBatch: view.id, canvasPinned: false, restoredWork: null,
        held: null, viewing: null, viewingCompare: false,
      }));
      follow(view);
      // An SSE replay may contain only the most recent stage (no preview number).
      if (!get().tasks.find(t => t.id === view.id)?.units.find(u => u.jobId === job)?.frame) {
        const controller = new AbortController();
        void art.previewFrames(job, controller.signal).then(({ frames }) => {
          const frame = frames.reduce((max, f) => Math.max(max, f.number), 0);
          if (!frame) return;
          set(state => {
            const live = state.tasks.find(t => t.id === view.id);
            if (!live?.units.some(u => u.jobId === job && u.status === "running" && u.frame < frame)) return state;
            return { tasks: state.tasks.map(t => t !== live ? t : { ...t,
              units: t.units.map(u => u.jobId === job && u.status === "running" ? { ...u, frame: Math.max(frame, u.frame) } : u) }) };
          });
        }).catch((error: unknown) => {
          if (!(error instanceof ArtError && error.code === "no_preview")) console.warn("[create] preview snapshot:", error);
        });
      }
      return true;
    },
    select: (task, unit = 0, remember = true) => {
      const selected = get().tasks.find(t => t.id === task);
      const work = selected?.units.find(u => u.index === unit)?.work;
      const project = currentProjectId();
      if (remember && work && (!project || selected?.project === project)) rememberWork(project, work);
      selectionRevision++;
      useGrids.getState().close();
      set({ activeTask: task, activeUnit: unit, followBatch: null, canvasPinned: true, restoredWork: null, mode: null, gallerySource: null, upscaleRestore: null, modePrompt: "", start: null, held: null });
    },
    recall: async (id) => {
      const task = get().tasks.find((one) => one.id === id);
      if (!task) return;
      const mine = ++recallAsk;
      if (!recallFrom(task, task.recipe ?? null) || task.recipe) return;
      const project = currentProjectVersion();
      const selection = selectionRevision;
      const draft = draftRevision;
      const sections = useSections.getState().revision;
      const current = () => mine === recallAsk && selection === selectionRevision && draft === draftRevision &&
        sections === useSections.getState().revision && project === currentProjectVersion() && get().activeTask === id;
      const work = task.units.find((unit) => unit.work)?.work;
      if (!work) return;
      try {
        const { recipe } = await art.work(work);
        if (project !== currentProjectVersion()) return;
        set((state) => ({ tasks: state.tasks.map((one) => (one.id === id && !one.recipe ? { ...one, recipe } : one)) }));
        const now = get().tasks.find((one) => one.id === id);
        if (now && current()) recallFrom(now, now.recipe ?? recipe);
      } catch (problem) {
        if (current()) set({ submitError: message(problem) });
      }
    },
    recallGallery: (recipe) => {
      recallAsk++;
      take(recalledOfRecipe(recipe, get().models), recipe, true);
    },
    recallRecipe: (recipe) => {
      const operation = recipe.operation ?? "create";
      if (operation === "upscale") {
        const source = finishedSource(recipe.source?.work);
        if (!source) return { why: "source" };
        get().select(source.task, source.unit);
        set({ factor: recipe.upscale?.factor === 4 ? 4 : 2 });
        get().setMode("upscale");
        return null;
      }
      const card = get().models.find((one) => one.id === recipe.model);
      if (!card) return { why: "model", model: recipe.model };
      if (operation === "create") {
        take(recalledOfRecipe(recipe, get().models), recipe);
        return null;
      }
      if (operation !== "refine" && operation !== "extend") return { why: "operation", operation };
      const input = operation === "refine" ? recipe.source?.input : undefined;
      const work = recipe.source?.work;
      const owner = work ? get().tasks.find((task) => task.units.some((unit) => unit.work === work)) : undefined;
      const picture = owner?.units.find((unit) => unit.work === work);
      const start = input && recipe.width != null && recipe.height != null ? { input, size: { width: recipe.width, height: recipe.height } } : null;
      if (!start && (!owner || !picture)) return { why: "source" };
      if (operation === "extend" && !modelCan(card, operation)) return { why: "mode", model: card.name };
      if (owner && picture && !start) get().select(owner.id, picture.index);
      take(recalledOfRecipe(recipe, get().models), recipe);
      if (start) set({ start, mode: "refine", modePrompt: "" });
      else get().setMode(operation);
      if (get().mode !== operation) return { why: "mode", model: card.name };
      if (operation === "refine") {
        const percent = (recipe.source?.strength ?? REFINE.initial / 100) * 100;
        set({ strength: Math.min(REFINE.max, Math.max(REFINE.min, percent)) });
      } else if (recipe.extend) set({ sides: recipe.extend, modePrompt: recipe.prompt ?? get().modePrompt, extendContext: recipe.extend_context ?? 384 });
      return null;
    },
    recallUpscale: (restore, read) => {
      let source = finishedSource(restore.workId);
      if (!source && read?.id === restore.workId) {
        const work = { ...summaryOf(read), project: read.project ?? null };
        const tasks = mergedTasks(get().tasks, fromWorks([work]));
        source = finishedSource(restore.workId, tasks);
        if (source) set((state) => ({
          tasks, lineage: { ...state.lineage, [read.id]: { parent: work.parent, operation: work.operation } },
        }));
      }
      if (!source) return false;
      get().select(source.task, source.unit);
      set({ mode: "upscale", upscaleRestore: restore });
      return true;
    },
    recallWork: (work, part) => {
      const given = recalledOfWork(work, part, get().models);
      if (!given) return false;
      recallAsk += 1;
      take(given, part === "all" || part === "noSeed" ? recordedRecipe(work) : null);
      return true;
    },
    stop: async (taskId, job) => {
      const target = () => {
        const state = get();
        const shown = shownOf(state);
        const held = replacementOf(state, shown.unit);
        const task = held ?? shown.task;
        const unit = held ? held.units.find((one) => one.status === "running") ?? held.units[0] : shown.unit;
        if (task?.id !== taskId || unit?.jobId !== job || (unit.status !== "running" && unit.status !== "queued")) return null;
        const local = state.models.some((model) => model.id === task.model && model.place === "local");
        return { level: unit.stopRequest?.job === job ? unit.stopRequest.level : 0, limit: stopLimit(unit, local) };
      };
      const mark = (level: number, error?: string) => set(({ tasks }) => ({
        tasks: tasks.map((task) => task.id !== taskId ? task : {
          ...task, units: task.units.map((unit) => unit.jobId === job ? { ...unit, stopRequest: { job, level, error } } : unit),
        }),
      }));
      const current = target();
      if (!current || current.level >= current.limit) return;
      if (get().loop) get().setForm({ loop: false });
      mark(current.level + 1);
      // One drain per job: clicks can advance the label before the previous HTTP reply.
      if (stopping.has(job)) return;
      stopping.add(job);
      let sent = current.level;
      try {
        for (;;) {
          const next = target();
          if (!next || sent >= next.limit) return mark(sent);
          if (sent >= next.level) return;
          if (sent === 2) {
            const reply = await art.restartTaskRuntime(taskId, job);
            if (!reply.reset) throw new Error(i18n.t("create.interrupt.resetFailed"));
          } else {
            await art.taskStop(taskId, sent === 0 ? "after_current" : "now");
          }
          sent++;
        }
      } catch (problem) {
        mark(sent, message(problem));
      } finally {
        stopping.delete(job);
      }
    },
    enqueue: queue,
  };
});

useCreate.subscribe((state, before) => {
  if (formChanged(state, before) || state.mode !== before.mode) draftRevision++;
  // Navigation does not drop queued work. Only retire listeners when the store drops their task.
  if (subscriptions.size && state.tasks !== before.tasks && state.tasks.length <= before.tasks.length &&
      (state.tasks.length < before.tasks.length || state.tasks[0]?.id !== before.tasks[0]?.id)) {
    const kept = new Set(state.tasks.map(t => t.id));
    for (const [job, sub] of subscriptions) if (!kept.has(sub.task)) {
      subscriptions.delete(job);
      sub.stop();
    }
  }
  if (state.activeTask !== before.activeTask || state.activeUnit !== before.activeUnit || state.viewing !== before.viewing) selectionRevision++;
  // The debounced plan watches the section revision, including grid inputs not in the ordinary plan's dependencies.
  if (useGrid.getState().on && (
    state.budget !== before.budget || state.seed !== before.seed || state.raw !== before.raw ||
    state.guidance !== before.guidance || state.sampler !== before.sampler || state.scheduler !== before.scheduler ||
    (state.models !== before.models && modelOf(state) !== modelOf(before))
  )) touchSections();
});
useGrids.subscribe((state, before) => {
  if (state.shown !== before.shown) selectionRevision++;
});
