import { create } from "zustand";
import type { ModelCard, Recipe, Size } from "../../../lib/art";
import { useCreate } from "../createStore";
import { touchSections, type Words } from "../sections";
import { useStyle } from "../sections/style/store";
import type { SeedMode } from "./seed";
import { changedFields, dropDefault, isTuned, keepDefault, PENDING_STYLE_GUIDANCE, settingsFrom, valueOf, type FieldId, type Kept, type Settings } from "./settings";
import { choiceOf, reduced, withOwnAspect, type Budget, type OwnAspect, type OwnAspectProblem } from "./size";

/** A named state of the form: its recipe, with the prompt only when the person asked to keep it. */
export type Preset = { id: string; name: string; recipe: Recipe; withPrompt: boolean; seedMode: SeedMode };

/** What was just done and can be taken back, shown in the panel for a few seconds. */
export type Undo = { words: Words; run: () => void };

export const UNDO_MS = 8000;

const DEFAULTS_KEY = "art-studio:model-defaults";
const DEFAULTS_VERSION = 1;
export const DEFAULTS_READ_FAILED = "secrets.loadFailed";
type Defaults = Record<string, Kept>;

const defaultsReadNotice: Words = { key: DEFAULTS_READ_FAILED, values: { detail: "[model_defaults_unreadable]" } };
const defaultsWriteNotice: Words = { key: "library.savedViews.writeFailed" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;

function isJsonValue(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isRecord(value) && Object.values(value).every(isJsonValue);
}

function isStoredField([field, value]: [string, unknown]): boolean {
  if (field === "steps" || field === "guidance") return typeof value === "number" && Number.isFinite(value);
  if (field === "sampler" || field === "scheduler") return typeof value === "string" && value.length > 0;
  return field.startsWith("raw.") && field.length > 4 && value !== null && isJsonValue(value);
}

function readDefaults(): Defaults {
  const defaults: Defaults = Object.create(null);
  const raw = localStorage.getItem(DEFAULTS_KEY);
  if (raw === null) return defaults;
  const record: unknown = JSON.parse(raw);
  if (!isRecord(record) || record.version !== DEFAULTS_VERSION || !isRecord(record.defaults) || Object.keys(record).length !== 2) {
    throw new Error("invalid_model_defaults_record");
  }
  for (const [id, kept] of Object.entries(record.defaults)) {
    if (!id || !isRecord(kept) || !isTuned(kept) || !Object.entries(kept).every(isStoredField)) {
      throw new Error("invalid_saved_model_defaults");
    }
    defaults[id] = kept;
  }
  return defaults;
}

/** A preset of the form's recipe; without the prompt it keeps the settings alone. */
export function presetOf(id: string, name: string, recipe: Recipe, withPrompt: boolean, seedMode: SeedMode): Preset {
  const kept: Recipe = { ...recipe };
  if (!withPrompt) {
    delete kept.prompt;
    delete kept.negative;
  }
  if (seedMode === "random") delete kept.seed;
  return { id, name: name.trim(), recipe: kept, withPrompt, seedMode };
}

/** The list with a preset added; one of the same name is replaced. */
export const withPreset = (list: Preset[], preset: Preset): Preset[] => [...list.filter((one) => one.name !== preset.name), preset];

/** The list with a deleted item back where it stood. */
const putBack = <T>(list: T[], item: T, at: number): T[] => [...list.slice(0, at), item, ...list.slice(at)];

type KeptState = {
  /** The person's defaults by model id; a model with nothing kept has no entry. */
  defaults: Defaults;
  /** What was typed for a model the form has moved away from, by model id: it returns when the model is chosen again. */
  typed: Record<string, Settings>;
  /** Keeps what was typed for a model; nothing typed leaves no entry. */
  keepTyped: (modelId: string, typed: Settings) => void;
  presets: Preset[];
  aspects: OwnAspect[];
  undo: Undo | null;
  /** Why something the person asked for was not done and what to do; stays until dismissed or the next try. */
  notice: Words | null;
  say: (notice: Words | null) => void;
  keepDefault: (model: ModelCard, field: FieldId, value: unknown) => boolean;
  followDefault: (model: ModelCard, field: FieldId) => boolean;
  keepAllDefaults: (model: ModelCard, settings: Settings) => boolean;
  followAllDefaults: (model: ModelCard) => boolean;
  savePreset: (preset: Preset) => void;
  deletePreset: (id: string) => void;
  addAspect: (name: string, ratio: string) => OwnAspectProblem | null;
  removeAspect: (ratio: string) => void;
  offerUndo: (undo: Undo) => void;
  takeBack: () => void;
};

/** Whether anything is typed in the settings: a step count, a number, a name or an engine setting. */
export const isTyped = (typed: Settings): boolean =>
  typed.steps !== "" || typed.guidance !== "" || typed.sampler !== "" || typed.scheduler !== "" || Object.keys(typed.raw).length > 0;

let undoTimer: ReturnType<typeof setTimeout> | undefined;

export const useKept = create<KeptState>((set, get) => {
  const putDefaults = (model: ModelCard, update: (kept: Kept | undefined) => Kept): boolean => {
    let defaults: Defaults;
    try {
      defaults = readDefaults();
    } catch (error) {
      console.error("[ERROR] the model defaults could not be read:", error);
      set({ notice: defaultsReadNotice });
      useCreate.setState({ panelOpen: true });
      return false;
    }
    try {
      const kept = update(defaults[model.id]);
      if (!model.id || !Object.entries(kept).every(isStoredField)) throw new Error("invalid_model_default_value");
      if (isTuned(kept)) defaults[model.id] = kept;
      else delete defaults[model.id];
      if (Object.keys(defaults).length === 0) localStorage.removeItem(DEFAULTS_KEY);
      else localStorage.setItem(DEFAULTS_KEY, JSON.stringify({ version: DEFAULTS_VERSION, defaults }));
    } catch (error) {
      console.error("[ERROR] the model defaults could not be saved:", error);
      set({ notice: defaultsWriteNotice });
      useCreate.setState({ panelOpen: true });
      return false;
    }
    const { notice } = get();
    set({ defaults, notice: notice === defaultsReadNotice || notice === defaultsWriteNotice ? null : notice });
    touchSections();
    return true;
  };
  let initial: Pick<KeptState, "defaults" | "notice">;
  try {
    initial = { defaults: readDefaults(), notice: null };
  } catch (error) {
    console.error("[ERROR] the model defaults could not be read:", error);
    initial = { defaults: Object.create(null), notice: defaultsReadNotice };
  }
  return {
    ...initial, typed: {}, presets: [], aspects: [], undo: null,
    say: (notice) => set({ notice }),
    keepTyped: (modelId, typed) => {
      const all = { ...get().typed };
      const settings = typed.guidance === PENDING_STYLE_GUIDANCE ? { ...typed, guidance: "" } : typed;
      if (isTyped(settings)) all[modelId] = settings;
      else delete all[modelId];
      set({ typed: all });
    },
    keepDefault: (model, field, value) => putDefaults(model, (kept) => keepDefault(kept, model, field, value)),
    followDefault: (model, field) => putDefaults(model, (kept) => dropDefault(kept, field)),
    keepAllDefaults: (model, settings) => putDefaults(model, (kept) => {
      let next = { ...kept };
      for (const field of changedFields(settings, model, kept)) {
        next = keepDefault(next, model, field, valueOf(settings, model, kept, field));
      }
      return next;
    }),
    followAllDefaults: (model) => putDefaults(model, () => ({})),
    savePreset: (preset) => set({ presets: withPreset(get().presets, preset) }),
    deletePreset: (id) => {
      const before = get().presets;
      const gone = before.find((one) => one.id === id);
      if (!gone) return;
      set({ presets: before.filter((one) => one.id !== id) });
      get().offerUndo({ words: { key: "create.form.presetDeleted", values: { name: gone.name } }, run: () => set({ presets: putBack(get().presets.filter((one) => one.name !== gone.name), gone, before.indexOf(gone)) }) });
    },
    addAspect: (name, ratio) => {
      const made = withOwnAspect(get().aspects, name, ratio);
      if ("problem" in made) return made.problem;
      set({ aspects: made.list });
      return null;
    },
    removeAspect: (ratio) => {
      const before = get().aspects;
      const gone = before.find((one) => one.ratio === ratio);
      if (!gone) return;
      set({ aspects: before.filter((one) => one.ratio !== ratio) });
      get().offerUndo({ words: { key: "create.form.aspectDeleted", values: { name: gone.name } }, run: () => set({ aspects: putBack(get().aspects.filter((one) => one.ratio !== gone.ratio), gone, before.indexOf(gone)) }) });
    },
    offerUndo: (undo) => {
      clearTimeout(undoTimer);
      set({ undo });
      undoTimer = setTimeout(() => set({ undo: null }), UNDO_MS);
    },
    takeBack: () => {
      const undo = get().undo;
      clearTimeout(undoTimer);
      set({ undo: null });
      if (!undo) return;
      undo.run();
      const form = useCreate.getState();
      if (form.guidance === PENDING_STYLE_GUIDANCE && !cancelStyleRecall) form.setForm({ guidance: "" });
    },
  };
});

export type FormOfRecipe = Settings & { aspect?: string; budget: Budget; exactSize: Size | null };

let cancelStyleRecall: (() => void) | undefined;

export function restoreStyleGuidanceWhenReady(recipe: Recipe, model: ModelCard, guidance: string | undefined): void {
  const chosen = recipe.styles;
  if (guidance !== PENDING_STYLE_GUIDANCE || !chosen?.length) return;
  cancelStyleRecall?.();

  let stopForm: (() => void) | undefined;
  const resolve = () => {
    const catalogue = useStyle.getState();
    const form = useCreate.getState();
    if (catalogue.chosen !== chosen || catalogue.phase !== "ready" || form.guidance !== PENDING_STYLE_GUIDANCE) return;
    const { guidance } = settingsFrom(recipe, model, useKept.getState().defaults[model.id], catalogue.list);
    form.setForm({ guidance });
  };
  const stop = () => {
    stopForm?.();
    stopStyles();
    cancelStyleRecall = undefined;
  };
  const clear = () => {
    stop();
    const form = useCreate.getState();
    if (form.guidance === PENDING_STYLE_GUIDANCE) form.setForm({ guidance: "" });
  };
  const stopStyles = useStyle.subscribe((state) => {
    if (state.chosen !== chosen) {
      if (stopForm) clear();
      return;
    }
    if (!stopForm) {
      // Section recall installs the recipe's array after the form has been written.
      const { modelId, guidance } = useCreate.getState();
      if (modelId !== model.id || guidance !== PENDING_STYLE_GUIDANCE) {
        stop();
        return;
      }
      // A reset leaves the recall dormant so Undo can restore guidance against the same style selection.
      stopForm = useCreate.subscribe((form) => {
        if (form.modelId !== model.id) clear();
        else resolve();
      });
      if (state.phase === "idle") void state.load();
    }
    resolve();
  });
  cancelStyleRecall = stop;
}

/** The form's own settings a past recipe was made with: its size as a proportion with a budget where one gives it, else exact. */
export function formFrom(recipe: Recipe, model: ModelCard, kept: Pick<KeptState, "defaults" | "aspects">, pinPicture = false): FormOfRecipe {
  const { phase, list } = useStyle.getState();
  const defaults = kept.defaults[model.id];
  const settings = settingsFrom(recipe, model, defaults, phase === "ready" ? list : undefined, pinPicture);
  restoreStyleGuidanceWhenReady(recipe, model, settings.guidance);
  if (recipe.width == null || recipe.height == null) return { ...settings, budget: null, exactSize: null };
  const size = { width: recipe.width, height: recipe.height };
  const choice = choiceOf(model, size, kept.aspects);
  return choice ? { ...settings, ...choice, exactSize: null } : { ...settings, aspect: reduced(size), budget: null, exactSize: size };
}
