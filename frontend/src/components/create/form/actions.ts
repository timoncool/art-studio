import type { ModelCard, Recipe, Size } from "../../../lib/art";
import { currentProjectVersion } from "../../projects/current";
import { batchChoice } from "../batch";
import { MAX_COUNT } from "../createLogic";
import { formRecipe, useCreate } from "../createStore";
import { stripComments } from "../prompt/syntax";
import { recallSections, type Words } from "../sections";
import { shownOf } from "../taskViews";
import { formFrom, presetOf, useKept, type Preset } from "./kept";
import { modeOf, randomSeed, seedAfter, seedNumber, type SeedMode } from "./seed";
import { NO_SETTINGS, qualityOf, valueOf, withField, type FieldId, type Quality, type Settings } from "./settings";
import { accepts, nearest, reduced, reproportioned, swapped, swappedSize, type Budget } from "./size";

const modelNow = (): ModelCard | undefined => {
  const state = useCreate.getState();
  return state.models.find((card) => card.id === state.modelId);
};

const settingsNow = (): Settings => {
  const { steps, guidance, sampler, scheduler, raw } = useCreate.getState();
  return { steps, guidance, sampler, scheduler, raw };
};

/** Says in the panel why something was not done and what to do; the panel is inert while closed, so it opens. */
function tell(key: Words["key"], values?: Words["values"]): void {
  useKept.getState().say({ key, values });
  useCreate.setState({ panelOpen: true });
}

/** Types a value into a field; undefined puts it back on its default. */
export function setField(field: FieldId, value: unknown): void {
  useCreate.getState().setForm(withField(settingsNow(), field, value));
}

const keptNow = (model: ModelCard) => useKept.getState().defaults[model.id];

/** Makes the value a field has now the person's default for the model; the field then follows it. */
export function makeDefault(field: FieldId): void {
  const model = modelNow();
  if (!model) return;
  if (useKept.getState().keepDefault(model, field, valueOf(settingsNow(), model, keptNow(model), field))) {
    setField(field, undefined);
  }
}

/** Drops the person's default of a field: it follows the model's own value again. */
export function followDefault(field: FieldId): void {
  const model = modelNow();
  if (model) useKept.getState().followDefault(model, field);
}

/** Makes every changed setting the person's default for the model. */
export function makeAllDefault(): void {
  const model = modelNow();
  if (!model) return;
  if (useKept.getState().keepAllDefaults(model, settingsNow())) {
    useCreate.getState().setForm(NO_SETTINGS);
  }
}

/** Drops every default the person keeps for the model. */
export function followAllDefault(): void {
  const model = modelNow();
  if (model) useKept.getState().followAllDefaults(model);
}

export function toggleSizeLock(): void {
  const state = useCreate.getState();
  state.setForm({ sizeLock: !state.sizeLock });
}

/** Puts an exact size the model does not take on the nearest one it does. */
export function fixSize(): void {
  const state = useCreate.getState();
  const model = modelNow();
  if (model && state.exactSize && !accepts(model.size, state.exactSize)) state.setForm({ exactSize: nearest(model.size, state.exactSize) });
}

/** A new proportion with the same number of pixels. */
export function chooseAspect(aspect: string): void {
  const state = useCreate.getState();
  const model = modelNow();
  if (!model) return state.setForm({ aspect, exactSize: null });
  const choice = reproportioned(model, state, aspect);
  state.setForm(choice);
  if (state.budget === "2k" && choice.budget === null && !choice.exactSize) tell("create.form.no2kAt", { name: aspect });
}

export function chooseBudget(budget: Budget): void {
  useCreate.getState().setForm({ budget, exactSize: null });
}

/** Picks a published preset at its exact dimensions. */
export function chooseFamilySize(aspect: string, size: Size): void {
  const model = modelNow();
  if (model && accepts(model.size, size)) useCreate.getState().setForm({ aspect, budget: null, exactSize: size });
}

export function swapSides(): void {
  const state = useCreate.getState();
  state.setForm({ aspect: swapped(state.aspect), exactSize: state.exactSize ? swappedSize(state.exactSize) : null });
}

export type SizeReset = "optimal" | "model" | "square";

/** The three ways back: the best size for the proportion, the model's own size, the square in its native number of pixels. */
export function resetSize(to: SizeReset): void {
  const state = useCreate.getState();
  const model = modelNow();
  if (to === "optimal") return state.setForm({ budget: null, exactSize: null });
  if (to === "square" || !model) return state.setForm({ aspect: "1:1", budget: null, exactSize: null });
  state.setForm({ aspect: reduced({ width: model.defaults.width, height: model.defaults.height }), budget: null, exactSize: null });
}

export function chooseQuality(quality: Quality): void {
  const model = modelNow();
  if (!model) return;
  const preset = qualityOf(model, keptNow(model), quality);
  useCreate.getState().setForm({ steps: preset.steps, budget: preset.budget, exactSize: null });
}

/** The seed mode; leaving random needs a seed, so the one given, the typed one or a new one is taken. */
export function chooseSeedMode(mode: SeedMode, from?: number): void {
  const state = useCreate.getState();
  if (mode === "random") return state.setForm({ seedMode: "random", seed: "" });
  const seed = from ?? seedNumber(state.seed) ?? shownOf(state).unit?.seed ?? randomSeed();
  state.setForm({ seedMode: mode, seed: String(seed) });
}

/** Takes the seed of a picture: the form repeats it until the mode changes. */
export function takeSeed(seed: number): void {
  const state = useCreate.getState();
  const mode = modeOf(state.seedMode, state.seed);
  state.setForm({ seed: String(seed), seedMode: mode === "random" ? "locked" : mode });
}

/** Locks the seed of the picture on screen, to make it again in another size; false when no picture is shown. */
export function lockShownSeed(): boolean {
  const unit = shownOf(useCreate.getState()).unit;
  if (!unit?.work) return false;
  chooseSeedMode("locked", unit.seed);
  return true;
}

/** One picture more or fewer per task, within the limits. */
export function stepCount(by: 1 | -1, maxCount = MAX_COUNT): void {
  const state = useCreate.getState();
  state.set({ count: Math.min(maxCount, Math.max(1, state.count + by)) });
}

/** Every setting and the size back on the defaults, with a way back. */
export function resetSettings(): void {
  const state = useCreate.getState();
  const model = modelNow();
  const before = { ...settingsNow(), aspect: state.aspect, budget: state.budget, exactSize: state.exactSize };
  const aspect = model ? reduced({ width: model.defaults.width, height: model.defaults.height }) : state.aspect;
  state.setForm({ ...NO_SETTINGS, aspect, budget: null, exactSize: null });
  useKept.getState().offerUndo({ words: { key: "create.form.wasReset" }, run: () => useCreate.getState().setForm(before) });
}

/** The form as it stands: what a preset keeps and what a project saves. */
export type Snapshot = { recipe: Recipe; seedMode: SeedMode; prompt: string; negative: string };

export function snapshot(): Snapshot | null {
  const state = useCreate.getState();
  const model = modelNow();
  return model ? { recipe: formRecipe(state, model), seedMode: modeOf(state.seedMode, state.seed), prompt: state.prompt, negative: state.negative } : null;
}

/** Gives the form a kept recipe: the model, the size, the settings, the sections; the prompt only when asked. */
export function applyRecipe(recipe: Recipe, seedMode: SeedMode, words: { prompt: string; negative: string } | null): boolean {
  const state = useCreate.getState();
  const model = state.models.find((card) => card.id === recipe.model);
  if (!model) return false;
  // choosing a model clears the negative prompt; a preset without words leaves the person's own
  const negative = words ? words.negative : state.negative;
  state.moveTo({ modelId: model.id, count: recipe.batch_count ?? recipe.count ?? 1 }, true);
  if (words) state.set({ prompt: words.prompt });
  useCreate.setState({ negative });
  state.setForm({ ...formFrom(recipe, model, useKept.getState()), batchSize: batchChoice(recipe), seed: recipe.seed == null ? "" : String(recipe.seed), seedMode });
  recallSections(recipe);
  return true;
}

export type PresetProblem = "name" | "model";

/** Keeps the form under a name; a refusal is said in the panel and returned. */
export function savePreset(name: string, withPrompt: boolean): PresetProblem | null {
  useKept.getState().say(null);
  if (!name.trim()) {
    tell("create.form.presetNeedsName");
    return "name";
  }
  const now = snapshot();
  if (!now) {
    tell("create.form.presetNeedsModel");
    return "model";
  }
  useKept.getState().savePreset(presetOf(crypto.randomUUID(), name, { ...now.recipe, prompt: now.prompt, negative: now.negative || undefined }, withPrompt, now.seedMode));
  return null;
}

/** Applies a preset; false when its model is not among the models. The state before can be taken back. */
export function applyPreset(preset: Preset): boolean {
  const before = snapshot();
  const words = preset.withPrompt ? { prompt: preset.recipe.prompt ?? "", negative: preset.recipe.negative ?? "" } : null;
  useKept.getState().say(null);
  if (!applyRecipe(preset.recipe, preset.seedMode, words)) {
    tell("create.form.presetNoModel", { name: preset.name });
    return false;
  }
  if (before) {
    useKept.getState().offerUndo({
      words: { key: "create.form.presetApplied", values: { name: preset.name } },
      run: () => { applyRecipe(before.recipe, before.seedMode, { prompt: before.prompt, negative: before.negative }); },
    });
  }
  return true;
}

/** Starts or stops "until I stop"; starting makes the first picture at once when nothing is being made. */
export function setLoop(on: boolean): void {
  useKept.getState().say(null);
  const missing = on ? loopNeeds() : null;
  if (missing) return tell(missing);
  useCreate.getState().setForm({ loop: on });
}

/** What the loop lacks to start a picture from the form; null when a launch can be made. */
function loopNeeds(): "create.form.loopNeedsModel" | "create.form.loopNeedsPrompt" | null {
  if (!modelNow()) return "create.form.loopNeedsModel";
  return stripComments(useCreate.getState().prompt).trim() ? null : "create.form.loopNeedsPrompt";
}

/** Switches the loop off by itself and says why. */
function endLoop(key: Words["key"], values?: Words["values"]): void {
  useCreate.getState().setForm({ loop: false });
  tell(key, values);
}

type Watched = ReturnType<typeof useCreate.getState>;
const ended = (status: string) => status === "done" || status === "error" || status === "cancelled";

/**
 * Follows the store for the two things that happen after a launch: the seed walks on in the up and down modes, and
 * the loop starts the next task from the form as it stands. The loop ends itself on a refusal, an error or a stop.
 * Returns the function that stops following.
 */
export function followLaunches(): () => void {
  let loopTask: string | null = null;
  let walkProject: number | null = null;
  let pressing = false;
  const next = async () => {
    if (pressing) return;
    pressing = true;
    try {
      const before = useCreate.getState().tasks[0]?.id ?? null;
      const started = await useCreate.getState().press({
        loopIteration: { refuse: (reason) => endLoop("create.form.loopRefused", { reason }) },
      });
      const state = useCreate.getState();
      const head = state.tasks[0]?.id ?? null;
      if (!state.loop) return;
      if (!started) endLoop(loopNeeds() ?? "create.form.loopNotStarted");
      else if (state.submitError) endLoop("create.form.loopRefused", { reason: state.submitError });
      else if (head === before) endLoop("create.form.loopNotStarted");
      else loopTask = head;
    } finally {
      pressing = false;
    }
  };
  const turn = (state: Watched) => {
    if (!state.loop) return;
    if (modelNow()?.place === "cloud") return state.setForm({ loop: false });
    if (pressing || state.submitting || state.mode) return;
    const task = loopTask ? state.tasks.find((one) => one.id === loopTask) : undefined;
    if (!task) {
      const busy = state.tasks.some((one) => one.units.some((unit) => !ended(unit.status)));
      if (!busy) void next();
      return;
    }
    if (!task.units.every((unit) => ended(unit.status))) return;
    if (task.units.some((unit) => unit.status !== "done")) return endLoop("create.form.loopStopped");
    void next();
  };
  return useCreate.subscribe((state, before) => {
    const made = state.tasks[0];
    // Advance only the seed that started this request. A late receipt must
    // not advance a different draft, even if its model has been switched back.
    if (state.submitting && !before.submitting) walkProject = state.mode ? null : currentProjectVersion();
    if (before.submitting && (state.seed !== before.seed || state.seedMode !== before.seedMode ||
        state.modelId !== before.modelId || state.mode !== before.mode ||
        (state.submitting && (state.activeTask !== before.activeTask ||
          (state.canvasPinned && (!before.canvasPinned || state.activeUnit !== before.activeUnit)))))) walkProject = null;
    if (before.submitting && !state.submitting && walkProject === currentProjectVersion() &&
        made && made !== before.tasks[0] && made.operation === "create" && made.model === state.modelId) {
      const seed = seedAfter(state.seedMode, state.seed, made.units.length);
      if (seed !== state.seed) return state.setForm({ seed });
    }
    if (before.loop && !state.loop) loopTask = null;
    turn(state);
  });
}
