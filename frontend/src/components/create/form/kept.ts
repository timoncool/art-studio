import { create } from "zustand";
import type { ModelCard, Recipe, Size } from "../../../lib/art";
import { useCreate } from "../createStore";
import { touchSections, type Words } from "../sections";
import { useStyle } from "../sections/style/store";
import type { SeedMode } from "./seed";
import { dropDefault, isTuned, keepDefault, PENDING_STYLE_GUIDANCE, settingsFrom, type FieldId, type Kept, type Settings } from "./settings";
import { choiceOf, reduced, withOwnAspect, type Budget, type OwnAspect, type OwnAspectProblem } from "./size";

/** A named state of the form: its recipe, with the prompt only when the person asked to keep it. */
export type Preset = { id: string; name: string; recipe: Recipe; withPrompt: boolean; seedMode: SeedMode };

/** What was just done and can be taken back, shown in the panel for a few seconds. */
export type Undo = { words: Words; run: () => void };

export const UNDO_MS = 8000;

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
  defaults: Record<string, Kept>;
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
  keepDefault: (model: ModelCard, field: FieldId, value: unknown) => void;
  followDefault: (model: ModelCard, field: FieldId) => void;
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

/**
 * What the form keeps beside its fields: the person's defaults per model, the named presets and proportions.
 * It lives for the session: the service has no place for it yet.
 */
export const useKept = create<KeptState>((set, get) => {
  const putDefaults = (model: ModelCard, kept: Kept) => {
    const defaults = { ...get().defaults };
    if (isTuned(kept)) defaults[model.id] = kept;
    else delete defaults[model.id];
    set({ defaults });
    touchSections();
  };
  return {
    defaults: {}, typed: {}, presets: [], aspects: [], undo: null, notice: null,
    say: (notice) => set({ notice }),
    keepTyped: (modelId, typed) => {
      const all = { ...get().typed };
      const settings = typed.guidance === PENDING_STYLE_GUIDANCE ? { ...typed, guidance: "" } : typed;
      if (isTyped(settings)) all[modelId] = settings;
      else delete all[modelId];
      set({ typed: all });
    },
    keepDefault: (model, field, value) => putDefaults(model, keepDefault(get().defaults[model.id], model, field, value)),
    followDefault: (model, field) => putDefaults(model, dropDefault(get().defaults[model.id], field)),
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
export function formFrom(recipe: Recipe, model: ModelCard, kept: Pick<KeptState, "defaults" | "aspects">): FormOfRecipe {
  const { phase, list } = useStyle.getState();
  const defaults = kept.defaults[model.id];
  const settings = settingsFrom(recipe, model, defaults, phase === "ready" ? list : undefined);
  restoreStyleGuidanceWhenReady(recipe, model, settings.guidance);
  if (recipe.width == null || recipe.height == null) return { ...settings, budget: null, exactSize: null };
  const size = { width: recipe.width, height: recipe.height };
  const choice = choiceOf(model, size, kept.aspects);
  return choice ? { ...settings, ...choice, exactSize: null } : { ...settings, aspect: reduced(size), budget: null, exactSize: size };
}
