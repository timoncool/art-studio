import { modelLabel } from "./modelLabel";
import { singlePicture } from "./batch";
import type { ParseKeys } from "i18next";
import type { MemoryExit, ModelCard, Operation, PromptStyle, Recipe, Sides, Size, Work } from "../../lib/art";
import { typedOf, type Mode } from "./createLogic";
import type { PlanLine, TaskView, UnitView } from "./createStore";
import { recordedRecipe, settingsFrom, type Kept, type Settings } from "./form/settings";
import { memoryProblem } from "./memoryExits";
import { isNotInstalled, unavailableKey } from "./modelDownload";
import type { Problem, Words } from "./sections";
import { isAdvancedUpscaleRecipe } from "../upscale/upscaleState";

type LaunchInputs = Pick<Recipe, "references">;

let formInputs: { read: (model: ModelCard) => LaunchInputs; openReferences: () => void } | undefined;

// The Create window supplies section state without the launch rules importing the eager section registry.
export function connectLaunchInputs(source: NonNullable<typeof formInputs>): void {
  formInputs = source;
}

export const VARIATIONS = ["slight", "strong", "alike"] as const;
export type Variation = (typeof VARIATIONS)[number];
/** How far a variation moves from the picture: the share of the picture a refinement redraws. */
export const VARIATION_STRENGTH = { slight: 0.3, strong: 0.6 } as const;
/** The strength of a refinement in percent; 100 would ignore the start picture, so the control stops below it. */
export const REFINE = { min: 5, max: 95, initial: 60 } as const;

/** What a problem's fix button may do; the form hands these in, the rules stay free of the window. */
export type Fixes = {
  openPanel: () => void;
  openModels: () => void;
  focusPrompt: () => void;
  useSize: (size: Size) => void;
  pickStart: () => void;
  retryPlan?: () => void;
  /** Applies a way out of a memory problem; with `word` (words into text) the plan's memory problems are listed with their exits. */
  exit?: (exit: MemoryExit) => void;
  word?: (words: Words) => string;
};

/** The strongest refinement of a model in percent: the limit the model publishes (the service refuses above it), never above the window's own. */
export function refineMax(model: ModelCard | undefined): number {
  const published = model?.caps.max_refine_strength;
  return published == null ? REFINE.max : Math.min(REFINE.max, Math.floor(published * 100 + 1e-6));
}

/** The strength a refinement of `model` runs at, in percent: what the person set, stopped at the model's strongest (the control shows the same). */
export const heldStrength = (strength: number, model: ModelCard | undefined): number => Math.min(strength, refineMax(model));

export function refineStrengthPositions(steps: number, max: number): number[] {
  const longest = Math.max(steps, 1000);
  const positions: number[] = [];
  for (let scheduled = longest; scheduled > steps; scheduled--) {
    const percent = (steps * 100) / scheduled;
    if (percent < REFINE.min) continue;
    if (percent > max) break;
    // Schedule::from_source divides in f32 before taking ceil.
    const ratio = Math.fround(Math.fround(steps) / Math.fround(percent / 100));
    if (Math.min(longest, Math.ceil(ratio)) === scheduled) positions.push(percent);
  }
  return positions;
}

export function nearestRefineStrength(positions: number[], percent: number): number | undefined {
  return positions.reduce<number | undefined>((nearest, position) =>
    nearest === undefined || Math.abs(position - percent) < Math.abs(nearest - percent) ? position : nearest, undefined);
}

/** The strength a control may hold: whole percents from the least to `max`. */
export const keptStrength = (value: number, max: number = REFINE.max): number => Math.min(max, Math.max(REFINE.min, Math.round(value)));

/** The strength a text being typed already names: a whole number from the least to `max`, else null ("4" on the way to "40" is not one). */
export function typedStrength(text: string, max: number = REFINE.max): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const value = Number(text.trim());
  return value >= REFINE.min && value <= max ? value : null;
}

export type LaunchState = {
  mode: Mode;
  variation: Variation;
  model: ModelCard | undefined;
  prompt: string;
  plan: PlanLine | null;
  sides: Sides;
  /** A refinement has the picture it starts from. */
  hasStart: boolean;
  /** The reference inputs of a recipe when these are already available to the caller. */
  inputs?: LaunchInputs;
  /** A refinement of a picture file has no words: nothing typed and no prompt in the form. */
  noWords?: boolean;
  /** The model the picture on screen was made by: "more like this" runs on it, not on the form's. */
  picture?: { id: string; card: ModelCard | undefined } | null;
  /** The problems of the form's sections, as `problemsOf` gives them. */
  sections: Problem[];
};

/** "More like this" sends the picture's own recipe: the form's model and sections have no say in it. */
export const ownsRecipe = (mode: Mode, variation: Variation): boolean => mode === "vary" && variation === "alike";

const reworks = (state: LaunchState) => state.mode === "refine" || (state.mode === "vary" && state.variation !== "alike");

export const isModelInput = (problem: Problem): boolean =>
  problem.id === "needs-mask" || problem.id === "needs-reference" || problem.id === "needs-picture";

export function fillMaskRequirement(model: ModelCard | undefined): Words | undefined {
  if (!model || model.unavailable || model.caps.mask !== "native") return;
  if (model.caps.required_mask) return { key: "models.needs", values: { list: model.caps.required_mask } };
}

export function requiredAction(stops: Problem[]): Problem | undefined {
  return stops.find((problem) => problem.id === "needs-mask" || problem.id === "needs-reference" || problem.id.startsWith("parts."))
    ?? stops.find(isModelInput);
}

/** Everything that stops or spoils the launch as the form stands: the form's own problems first, then its sections'. */
export function launchProblems(state: LaunchState, fixes: Fixes): Problem[] {
  const { mode, model, plan } = state;
  const found: Problem[] = [];
  const add = (id: string, words: Words, fix?: Problem["fix"]) => found.push({ id, words, blocks: true, fix });
  const anotherModel = { words: { key: "create.launch.fix.anotherModel" } satisfies Words, run: fixes.openPanel };
  if (ownsRecipe(mode, state.variation)) {
    const picture = state.picture;
    if (picture && (!picture.card || isNotInstalled(picture.card))) {
      add("model-unavailable", { key: "create.launch.problem.notInstalled", values: { name: picture.card?.name ?? picture.id } }, { words: { key: "create.launch.fix.openModels" }, run: fixes.openModels });
    } else if (picture?.card?.unavailable) {
      add("model-unavailable", { key: unavailableKey(picture.card.unavailable.code) });
    }
    return found;
  }
  if (!model) {
    add("no-model", { key: "create.launch.problem.noModel" }, { words: { key: "create.launch.fix.chooseModel" }, run: fixes.openPanel });
  } else if (isNotInstalled(model)) {
    const named = mode !== "upscale" && mode !== "extend" && state.sections.some((problem) => problem.id.startsWith("parts."));
    if (!named) add("model-unavailable", { key: "create.launch.problem.notInstalled", values: { name: model.name } }, { words: { key: "create.launch.fix.openModels" }, run: fixes.openModels });
  } else if (model.unavailable) {
    add("model-unavailable", { key: unavailableKey(model.unavailable.code) }, anotherModel);
  } else {
    const { caps } = model;
    const name = model.name;
    if (reworks(state) && !caps.refine) add("cannot-refine", { key: "create.launch.problem.cantRefine", values: { name } }, anotherModel);
    if (mode === "upscale" && !caps.upscale) add("cannot-upscale", { key: "create.launch.problem.cantUpscale", values: { name } }, anotherModel);
    if (mode === "extend") {
      if (caps.mask === "none") add("cannot-extend", { key: "create.launch.problem.cantExtend", values: { name } }, anotherModel);
      else if (caps.required_reference) add("needs-reference", { key: "models.needs", values: { list: caps.required_reference } }, anotherModel);
    }
    if (!mode && !caps.create) {
      const mask = caps.refine ? undefined : fillMaskRequirement(model);
      if (mask) add("needs-mask", mask);
      else add("needs-picture", { key: "create.launch.problem.needsPicture", values: { name } }, { words: { key: "create.launch.fix.pickStart" }, run: fixes.pickStart });
    }
    if (mode !== "upscale" && mode !== "extend" && caps.required_reference) {
      const inputSource = formInputs;
      const inputs = state.inputs ?? inputSource?.read(model);
      if (!inputs?.references?.length) {
        add("needs-reference", { key: "models.needs", values: { list: caps.required_reference } }, {
          words: { key: "create.layer.references" },
          run: () => { fixes.openPanel(); inputSource?.openReferences(); },
        });
      }
    }
  }
  if (mode === "refine" && !state.hasStart) add("no-start", { key: "create.launch.problem.noStart" }, { words: { key: "create.launch.fix.pickStart" }, run: fixes.pickStart });
  if (mode === "refine" && state.noWords) add("empty-prompt", { key: "create.launch.problem.emptyPrompt" }, { words: { key: "create.launch.fix.writePrompt" }, run: fixes.focusPrompt });
  if (mode === "extend" && state.sides.left + state.sides.right + state.sides.top + state.sides.bottom === 0) add("no-sides", { key: "create.launch.problem.noSides" });
  if (!mode) {
    if (state.prompt.trim() === "") add("empty-prompt", { key: "create.launch.problem.emptyPrompt" }, { words: { key: "create.launch.fix.writePrompt" }, run: fixes.focusPrompt });
    // a model that cannot run is refused by the plan too: that is one reason, not two
    if (!model || model.unavailable) return [...found, ...state.sections];
    // a refusal that names an asset is left to the section that said it, with its own fix; one no section said stays here
    const said = plan?.state === "refused" && !!plan.refusal.asset && state.sections.some((problem) => problem.blocks && problem.id.includes(`.${plan.refusal.asset}.`));
    if (plan?.state === "refused" && !said) {
      const size = plan.refusal.alternative;
      const retry = plan.refusal.code === "missing_file" ? fixes.retryPlan : undefined;
      const fix = size
        ? { words: { key: "create.launch.fix.useSize", values: { width: size.width, height: size.height } } satisfies Words, run: () => fixes.useSize(size) }
        : retry ? { words: { key: "create.prompt.retry" } satisfies Words, run: retry } : undefined;
      add("refused", { key: "create.launch.problem.refused", values: { text: plan.text } }, fix);
    }
    const memory = plan?.state === "ok" ? plan.problems : [];
    const { exit, word } = fixes;
    // the service names the memory that is short and the ways out; without them the refusal stays a plain one
    if (memory.length > 0 && exit && word) memory.forEach((problem, at) => found.push(memoryProblem(problem, at, word, exit)));
    else if (plan?.state === "ok" && !plan.nativePlacement && plan.fit === "does_not_fit") add("does-not-fit", { key: "create.launch.problem.doesNotFit" }, anotherModel);
  }
  return mode === "upscale" || mode === "extend" ? found : [...found, ...state.sections];
}


/** The start picture of a refinement takes the stage only while no task is on it: a picture being made or a result is never swapped out for it. */
export const startOnStage = <Start,>(start: Start | null, unit: object | null): Start | null => (unit ? null : start);

export const blocking = (problems: Problem[]): Problem[] => problems.filter((problem) => problem.blocks);

const NO_FIXES: Fixes = { openPanel: () => {}, openModels: () => {}, focusPrompt: () => {}, useSize: () => {}, pickStart: () => {} };

/** What stops a launch from words, as the main button reads it; the camera card's "four lights" is stopped by exactly these. */
export const wordsStops = (form: { model: ModelCard | undefined; prompt: string; plan: PlanLine; sections: Problem[] }): Problem[] =>
  blocking(launchProblems({ ...form, mode: null, variation: "slight", sides: { left: 0, right: 0, top: 0, bottom: 0 }, hasStart: false }, NO_FIXES));

export type Route = {
  model: string | null;
  size: Size | null;
  /** How many pictures one press makes. */
  pictures: number;
  /** The plan's time for all of them; null when the plan has no measure or the press is not a plain creation. */
  seconds: number | null;
  /** The seconds were measured on pictures that started otherwise: shown with that said. */
  otherStart: boolean;
  slower: boolean;
};

/** Where the press takes its settings from and what it makes: the visible line under the main button. */
export function routeOf(state: {
  models?: ModelCard[];
  mode: Mode; model: ModelCard | undefined; size: Size | null; count: number; plan: PlanLine;
  /** The picture a mode works on. */
  shown: Size | null; factor: number; sides: Sides;
}): Route {
  const { mode, shown } = state;
  const planned = !mode && state.plan.state === "ok" ? state.plan : null;
  const size = mode === "upscale" ? shown && { width: shown.width * state.factor, height: shown.height * state.factor }
    : mode === "extend" ? shown && { width: shown.width + state.sides.left + state.sides.right, height: shown.height + state.sides.top + state.sides.bottom }
    : mode ? shown : state.size;
  return {
    model: state.model ? modelLabel(state.model, state.models ?? []) : null, size,
    pictures: mode === "upscale" || mode === "extend" ? 1 : state.count,
    seconds: planned?.seconds ?? null, otherStart: planned?.otherStart === true, slower: !planned?.nativePlacement && planned?.fit === "with_offload",
  };
}

export type MenuEntry = {
  id: "create" | NonNullable<Mode> | "four";
  /** The mode the button is in now. */
  on: boolean;
  /** False for an entry that works on a finished picture while none is on screen. */
  ready: boolean;
};

/** The menu beside the main button: the modes to choose by hand, then the quick launches of the picture on screen. */
export function buttonMenu(mode: Mode, hasPicture: boolean): { modes: MenuEntry[]; quick: MenuEntry[] } {
  const entry = (id: MenuEntry["id"], ready: boolean): MenuEntry => ({ id, on: id === (mode ?? "create"), ready });
  return {
    modes: [entry("create", true), entry("vary", hasPicture), entry("refine", true), entry("upscale", hasPicture), entry("extend", hasPicture)],
    quick: [{ id: "four", on: false, ready: hasPicture }],
  };
}

/** A measured time as a clock: 0:40, 1:05, 1:02:03. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const pad = (value: number) => String(value).padStart(2, "0");
  const [hours, minutes, rest] = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60];
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`;
}

/** A planned time in a person's units: seconds below a minute and a half, whole minutes above. */
export function span(seconds: number): Words {
  const whole = Math.max(1, Math.round(seconds));
  return whole < 90 ? { key: "create.launch.seconds", values: { value: whole } } : { key: "create.launch.minutes", values: { value: Math.round(whole / 60) } };
}


/** What is left as a rounded estimate in a person's units: up to the next 5 s below a minute, whole minutes below an hour, hours with minutes above. */
export function remaining(seconds: number, exactSeconds = false): Words {
  const whole = Math.max(0, seconds);
  if (whole <= 55) {
    const value = exactSeconds ? Math.max(1, Math.ceil(whole)) : Math.max(5, Math.ceil(whole / 5) * 5);
    return { key: "create.launch.leftSeconds", values: { value } };
  }
  const minutes = Math.max(1, Math.round(whole / 60));
  if (minutes < 60) return { key: "create.launch.leftMinutes", values: { value: minutes } };
  return { key: "create.launch.leftHours", values: { hours: Math.floor(minutes / 60), minutes: minutes % 60 } };
}

export function countdown(eta: number | null | undefined, at: number | undefined, now: number): number | null {
  if (eta == null || at == null || !Number.isFinite(eta)) return null;
  const left = Math.ceil(eta - Math.max(0, now - at) / 1000);
  return left > 0 ? left : null;
}

export function loadingSpeed(rate: number | null | undefined, language: string): string | null {
  if (rate == null || !Number.isFinite(rate) || rate < 0) return null;
  const megabytes = rate >= 1_000_000;
  return new Intl.NumberFormat(language, {
    style: "unit", unit: megabytes ? "megabyte-per-second" : "byte-per-second", maximumFractionDigits: 2,
  }).format(megabytes ? rate / 1_000_000 : rate);
}

type Paced = Pick<UnitView, "step" | "pace" | "stepAt">;

/** The measured seconds per step after a progress event; the way to the first step holds the model's loading and is not a sample. */
export function paceAfter(before: Paced, step: number, now: number): { pace: number | null; stepAt: number | undefined } {
  const moved = step - before.step;
  if (moved <= 0) return { pace: before.pace ?? null, stepAt: before.stepAt };
  if (before.step === 0 || before.stepAt == null) return { pace: before.pace ?? null, stepAt: now };
  const sample = (now - before.stepAt) / 1000 / moved;
  return { pace: before.pace == null ? sample : before.pace * 0.7 + sample * 0.3, stepAt: now };
}

const working = (unit: UnitView) => unit.status === "queued" || unit.status === "running";

/** Seconds one picture of the task takes: by the measured pace of this run, else by the plan it was queued with. */
function perPicture(task: TaskView, unit: UnitView | undefined): number | null {
  if (unit?.pace != null && unit.steps > 0) return unit.pace * unit.steps;
  return task.planned ?? null;
}

/** Seconds until the task's last picture: the service's own count when it sends one, else the pace measured here, else the plan. */
export function leftOf(task: TaskView, now: number): number | null {
  const running = task.units.find((unit) => unit.status === "running");
  const waiting = task.units.filter((unit) => unit.status === "queued" && !unit.batchIndex).length;
  const each = perPicture(task, running ?? task.units.find((unit) => unit.pace != null));
  let own = 0;
  // the caller's clock ticks once a second and may be behind the moment an event came
  const since = (at: number) => Math.max(0, now - at) / 1000;
  if (running) {
    if (running.eta != null && running.etaAt != null) own = running.eta - since(running.etaAt);
    else if (running.pace != null && running.steps > 0 && running.stepAt != null) own = (running.steps - running.step) * running.pace - since(running.stepAt);
    else if (task.planned != null && running.startedAt != null) own = task.planned - since(running.startedAt);
    else return null;
  } else if (waiting === 0) return null;
  if (waiting > 0 && each == null) return running ? Math.max(0, Math.round(own)) : null;
  return Math.max(0, Math.round(Math.max(0, own) + waiting * (each ?? 0)));
}


/** What is left of the task as words; nothing once the task outlives its estimate, so no "~5 s left" stands still. */
export function estimateOf(task: TaskView, now: number): Words | null {
  const left = leftOf(task, now);
  return left == null || left <= 0 ? null : remaining(left);
}

const STAGE_KEYS = {
  loading: "create.stage.loading", encoding: "create.stage.encoding", sampling: "create.stage.sampling",
  decoding: "create.stage.decoding", upscaling: "create.stage.upscaling", saving: "create.stage.saving",
} as const satisfies Record<string, ParseKeys>;

/** The words of a phase: a unit that runs and has named no stage yet is starting its engine. */
export function stageKey(stage: string | null): ParseKeys {
  if (stage === null) return "create.launch.starting";
  return stage in STAGE_KEYS ? STAGE_KEYS[stage as keyof typeof STAGE_KEYS] : "create.launch.working";
}

/** The progress of the picture on screen: "Picture 2/4 · Step 7/20 · 1.23 s/step · ~40 s left", or its phase and how long it lasts. */
export function progressLine(task: TaskView, unit: UnitView, now: number, decimal: (value: number) => string, includeEstimate = true): Words[] {
  if (unit.status === "queued") return [unit.position ? { key: "create.queued", values: { position: unit.position } } : { key: "create.waiting" }];
  const parts: Words[] = [];
  if (unit.batchSize) parts.push({ key: "batching.progress", values: {
    index: Math.floor(unit.index / unit.batchSize) + 1, count: Math.ceil(task.units.length / unit.batchSize), size: unit.batchSize,
  } });
  else if (task.units.length > 1) parts.push({ key: "create.launch.picture", values: { index: unit.index + 1, total: task.units.length } });
  if (unit.stage === "sampling" && unit.steps > 0) {
    parts.push({ key: "create.launch.stepOf", values: { step: unit.step, steps: unit.steps } });
    if (unit.pace != null) parts.push({ key: "create.launch.pace", values: { value: decimal(unit.pace) } });
  } else {
    parts.push({ key: stageKey(unit.stage) });
    const lasted = unit.stageAt == null ? 0 : (now - unit.stageAt) / 1000;
    if (lasted >= 3) parts.push({ key: "create.launch.elapsed", values: { time: clock(lasted) } });
  }
  const left = includeEstimate ? estimateOf(task, now) : null;
  if (left) parts.push(left);
  return parts;
}

const BUSY_KEYS = {
  create: "create.launch.busy.create", refine: "create.launch.busy.refine", fill: "create.launch.busy.fill",
  edit: "create.launch.busy.edit", upscale: "create.launch.busy.upscale", extend: "create.launch.busy.extend",
} as const satisfies Record<Operation, ParseKeys>;

export type HeaderStatus = {
  words: Words[];
  /** The rounded estimate of what is left; null while nothing measures it. */
  left: Words | null;
  pct: number;
};

/** The window header's line while something is made: "Creating · picture 1 of 4 · step 7 of 20" and the estimate of what is left; null when nothing is. */
export function headerStatus(tasks: TaskView[], now: number): HeaderStatus | null {
  const task = tasks.find((one) => one.units.some((unit) => unit.status === "running")) ?? tasks.find((one) => one.units.some(working));
  const unit = task?.units.find((one) => one.status === "running") ?? task?.units.find(working);
  if (!task || !unit) return null;
  const words: Words[] = [{ key: task.operation in BUSY_KEYS ? BUSY_KEYS[task.operation as Operation] : "create.launch.working" }];
  if (unit.batchSize) words.push({ key: "batching.progress", values: {
    index: Math.floor(unit.index / unit.batchSize) + 1, count: Math.ceil(task.units.length / unit.batchSize), size: unit.batchSize,
  } });
  else if (task.units.length > 1) words.push({ key: "create.launch.pictureOf", values: { index: unit.index + 1, total: task.units.length } });
  if (unit.status === "queued") words.push(unit.position ? { key: "create.queued", values: { position: unit.position } } : { key: "create.waiting" });
  else if (unit.stage === "sampling" && unit.steps > 0) words.push({ key: "create.launch.stepOfLong", values: { step: unit.step, steps: unit.steps } });
  else words.push({ key: stageKey(unit.stage) });
  const done = task.units.filter((one) => one.status === "done").length;
  return { words, left: estimateOf(task, now), pct: Math.round((done * 100 + (unit.status === "running" ? unit.pct * (unit.batchSize ?? 1) : 0)) / task.units.length) };
}

export type Outcome = "done" | "failed" | "stopped";

/** How a task ended: a picture made is a success, a stop by the person is neither a success nor a failure. */
export function outcomeOf(task: TaskView): Outcome | null {
  if (task.units.some(working)) return null;
  if (task.units.some((unit) => unit.status === "cancelled")) return "stopped";
  return task.units.some((unit) => unit.status === "done") ? "done" : "failed";
}

/** A past recipe ready for another launch: what the picture was made of, without its seed and its count. */
function reusable(recipe: Recipe): Recipe {
  const kept = singlePicture(recipe);
  delete kept.seed;
  delete kept.count;
  return kept;
}

/** "More like this" and "N variants with other seeds": the picture's own recipe with new seeds; typed words stand in for its prompt. */
export function withNewSeeds(work: Pick<Work, "recipe">, count: number, prompt = ""): Recipe {
  const made: Recipe = { ...reusable(work.recipe), count, ...(count > 1 ? { seed_mode: "random" } : {}) };
  delete made.variants;
  if (!prompt) return made;
  if (made.negative_template === "") delete made.negative;
  else if (made.negative_template !== undefined) made.negative = made.negative_template;
  delete made.template;
  delete made.negative_template;
  return { ...made, prompt };
}

/** "Repeat exactly": the picture's recipe with the picture's own seed, once. */
export function exactRecipe(work: Pick<Work, "recipe" | "origin">): Recipe | null {
  if (isAdvancedUpscaleRecipe(work.recipe)) {
    const { options } = work.recipe;
    const savedSeed = options && typeof options === "object" && "seed" in options ? options.seed : undefined;
    const seed = work.origin.seed;
    if (!Number.isSafeInteger(seed) || seed < 0 ||
      (typeof savedSeed === "number" && (!Number.isSafeInteger(savedSeed) || savedSeed < 0))) return null;
  }
  const recipe = reusable(recordedRecipe(work));
  if (!("kind" in recipe) || recipe.kind !== "region_edit") recipe.seed = work.origin.seed;
  return { ...recipe, count: 1 };
}

/** What "Repeat the settings" gives the form: never a size, never a model that cannot run. */
export type Repeated = {
  patch: Partial<Settings> & { prompt: string; negative: string; seed: string; modelId?: string };
  /** The name of the picture's model when it is not installed: the form keeps its own. */
  missingModel: string | null;
};

export function repeatedSettings(work: Pick<Work, "recipe" | "origin" | "prompt">, models: ModelCard[], form: { kept?: Record<string, Kept>; styles?: PromptStyle[] } = {}): Repeated {
  const card = models.find((one) => one.id === work.recipe.model);
  const usable = card && !card.unavailable ? card : null;
  // the numbers of a model that cannot run are not put on another model: the form keeps its own
  const settings = usable ? settingsFrom(recordedRecipe(work), usable, form.kept?.[usable.id], form.styles) : {};
  return {
    patch: {
      prompt: typedOf(work.recipe, work.prompt), negative: work.recipe.negative ?? "", ...settings, seed: String(work.origin.seed),
      ...(usable ? { modelId: usable.id } : {}),
    },
    missingModel: usable ? null : card?.name ?? work.origin.model ?? work.recipe.model,
  };
}

/** A refinement of a picture by the form's model: the form's settings, the picture as the start. */
export function refineRecipe(base: Recipe, source: { work: string } | { input: string }, strength: number, prompt: string): Recipe {
  const kept = { ...base };
  delete kept.width;
  delete kept.height;
  return { ...kept, operation: "refine", prompt, source: { ...source, strength } };
}
