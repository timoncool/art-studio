import type { ModelCard, ParamSpec, PromptStyle, Recipe, Work } from "../../../lib/art";
import { SAMPLERS, SCHEDULERS } from "./sampling";
import { styleGuidance } from "../sections/style/logic";
import { MEGAPIXEL, ownPixels, type Budget } from "./size";

/** A recalled recipe leaves guidance to the chosen styles or model, not the personal default. */
export const PENDING_STYLE_GUIDANCE = "style-pending";
// Empty text means "follow the personal default". A saved engine-selected
// schedule must remain distinguishable from it and never go out on the wire.
const ENGINE_SCHEDULE = "@engine";

export function recordedRecipe({ recipe, origin }: Pick<Work, "recipe" | "origin">): Recipe {
  if (!recipe || "kind" in recipe || recipe.operation === "upscale") return recipe;
  const applied = origin.settings ?? {};
  const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
  const sample = record(record(applied.resolved).sample_params);
  const saved = { ...recipe };
  // Prefer the recipe's requested step count: refine may report a longer internal schedule.
  const steps = applied.steps ?? sample.sample_steps;
  const cfg = record(sample.guidance).txt_cfg ?? applied.cfg_scale;
  if (saved.steps == null && typeof steps === "number" && Number.isSafeInteger(steps) && steps > 0) saved.steps = steps;
  if (saved.guidance == null && typeof cfg === "number" && Number.isFinite(cfg)) saved.guidance = cfg;
  const named = (choices: { name: string }[], ...values: unknown[]) =>
    values.find((value): value is string => choices.some(choice => choice.name === value));
  const sampler = named(SAMPLERS, sample.sample_method, applied.sampler);
  const scheduler = named(SCHEDULERS, sample.scheduler, applied.scheduler);
  if (!saved.sampler && sampler) saved.sampler = sampler;
  if (!saved.scheduler && scheduler) saved.scheduler = scheduler;
  // Earlier Omni jobs used SDCPP's implicit flow schedule. The new family
  // default ("simple") is not the schedule those Euler pictures used.
  if (!saved.scheduler && saved.sampler === "euler" &&
      (origin.family === "qwen-image-21-uncensored" || recipe.model === "qwen-image-21-uncensored")) saved.scheduler = "flux";
  if (saved.raw?.attn_type == null && typeof applied.attn_type === "string" &&
      ["auto", "flash", "sage", "int8", "disabled"].includes(applied.attn_type)) {
    saved.raw = { ...saved.raw, attn_type: applied.attn_type };
  }
  return saved;
}

/** The settings of the form as typed: an empty text and an absent `raw` key follow the default. */
export type Settings = { steps: string; guidance: string; sampler: string; scheduler: string; raw: Record<string, unknown> };
export const NO_SETTINGS: Settings = { steps: "", guidance: "", sampler: "", scheduler: "", raw: {} };

/** A field of the settings: a normalised one or a setting of the family by its key. */
export type FieldId = "steps" | "guidance" | "sampler" | "scheduler" | `raw.${string}`;
/** The person's own defaults for one model: only what differs from the model's. */
export type Kept = Partial<Record<FieldId, unknown>>;

const rawKey = (field: FieldId): string | null => (field.startsWith("raw.") ? field.slice(4) : null);
const paramOf = (model: ModelCard, field: FieldId): ParamSpec | undefined => model.params.find((param) => param.key === rawKey(field));
const same = (a: unknown, b: unknown) => a === b || (typeof a === "number" && typeof b === "number" && Math.abs(a - b) < 1e-9);

/** The fields the model has: a model with no guidance or no sampler of its own has no such field. */
export function fieldsOf(model: ModelCard): FieldId[] {
  if (model.place === "cloud") return model.params.map(param => `raw.${param.key}` as FieldId);
  const fields: FieldId[] = ["steps"];
  if (model.defaults.guidance != null) fields.push("guidance");
  if (model.defaults.sampler != null) fields.push("sampler", "scheduler");
  return [...fields, ...model.params.map((param) => `raw.${param.key}` as FieldId)];
}

/** The model's own value of a field; null where the engine decides (a schedule the family does not name). */
export function modelDefault(model: ModelCard, field: FieldId): unknown {
  if (field === "steps") return model.defaults.steps;
  if (field === "guidance") return model.defaults.guidance;
  if (field === "sampler") return model.defaults.sampler;
  if (field === "scheduler") return model.defaults.scheduler;
  const param = paramOf(model, field);
  return param ? param.default : null;
}

/** The value a field takes while nothing is typed: the person's default for the model, else the model's. */
export function defaultOf(model: ModelCard, kept: Kept | undefined, field: FieldId): unknown {
  return kept && field in kept ? kept[field] : modelDefault(model, field);
}

/** What is typed in a field; undefined while it follows the default. */
export function typedOf(settings: Settings, field: FieldId): unknown {
  const key = rawKey(field);
  if (key !== null) return key in settings.raw ? settings.raw[key] : undefined;
  if (field === "guidance" && settings.guidance === PENDING_STYLE_GUIDANCE) return PENDING_STYLE_GUIDANCE;
  const text = settings[field as "steps" | "guidance" | "sampler" | "scheduler"].trim();
  if (text === "") return undefined;
  if (field === "scheduler" && text === ENGINE_SCHEDULE) return null;
  if (field === "sampler" || field === "scheduler") return text;
  const value = Number(text.replace(",", "."));
  return Number.isFinite(value) ? value : undefined;
}

/** The value a field has now. */
export function valueOf(settings: Settings, model: ModelCard, kept: Kept | undefined, field: FieldId): unknown {
  const typed = typedOf(settings, field);
  if (field === "guidance" && typed === PENDING_STYLE_GUIDANCE) return undefined;
  if (rawKey(field) !== null) {
    const value = (typed === undefined ? defaultOf(model, kept, field) : typed) ?? modelDefault(model, field);
    // A saved choice may have disappeared in the next provider schema.
    const param = model.place === "cloud" ? paramOf(model, field) : undefined;
    if (param?.kind === "choice" && !param.choices.includes(String(value))) return param.default;
    return value;
  }
  return typed === undefined ? defaultOf(model, kept, field) : typed;
}

export function paramAvailability(param: ParamSpec, model: ModelCard, settings: Settings, kept: Kept | undefined, path: string[] = []): "hidden" | "disabled" | "active" | "invalid" {
  if (path.includes(param.key)) return "invalid";
  const conditions = [param.visible_if, param.enabled_if];
  const matches = conditions.map((condition) => {
    if (!condition) return true;
    const controller = model.params.find((other) => other.key === condition.key);
    if (!controller) return null;
    const state = paramAvailability(controller, model, settings, kept, [...path, param.key]);
    if (state === "invalid") return null;
    const value = valueOf(settings, model, kept, `raw.${controller.key}`) ?? null;
    return state === "active" && value === condition.equals;
  });
  if (matches.includes(null)) return "invalid";
  if (!matches[0]) return "hidden";
  return matches[1] ? "active" : "disabled";
}

/**
 * What the text of a number box means: the number to take, "empty" while nothing is typed, "outside" for what is not
 * a number of the range. A whole step makes the number whole.
 */
export function typedNumber(text: string, min: number | null, max: number | null, step: number | null): number | "empty" | "outside" {
  if (text.trim() === "") return "empty";
  const number = Number(text);
  if (!Number.isFinite(number)) return "outside";
  const taken = step != null && Number.isInteger(step) ? Math.round(number) : number;
  return (min != null && taken < min) || (max != null && taken > max) ? "outside" : taken;
}

/** True while a field is typed and differs from what it would follow. */
export function isChanged(settings: Settings, model: ModelCard, kept: Kept | undefined, field: FieldId): boolean {
  const typed = typedOf(settings, field);
  if (field === "guidance" && typed === PENDING_STYLE_GUIDANCE) return false;
  return typed !== undefined && !same(typed, defaultOf(model, kept, field));
}

export function changedFields(settings: Settings, model: ModelCard, kept: Kept | undefined): FieldId[] {
  return fieldsOf(model).filter((field) => isChanged(settings, model, kept, field));
}

/** The settings with one field typed; undefined puts the field back on its default. */
export function withField(settings: Settings, field: FieldId, value: unknown): Settings {
  const key = rawKey(field);
  if (key !== null) {
    const raw = { ...settings.raw };
    if (value === undefined) delete raw[key];
    else raw[key] = value;
    return { ...settings, raw };
  }
  return { ...settings, [field]: value === undefined ? "" : String(value) };
}

/** The part of the recipe the settings give: only the fields the model has, explicit cloud choices and local overrides. */
export function settingsPart(settings: Settings, model: ModelCard, kept: Kept | undefined): Pick<Recipe, "steps" | "guidance" | "sampler" | "scheduler" | "raw"> {
  const part: Pick<Recipe, "steps" | "guidance" | "sampler" | "scheduler" | "raw"> = {};
  const raw: Record<string, unknown> = {};
  for (const field of fieldsOf(model)) {
    const param = paramOf(model, field);
    if (param && paramAvailability(param, model, settings, kept) !== "active") continue;
    const value = valueOf(settings, model, kept, field);
    const defaultValue = modelDefault(model, field);
    // Unknown provider defaults stay unset; send only explicit or declared options.
    if (value == null || (model.place !== "cloud" && (param ? value === defaultValue : same(value, defaultValue)))) continue;
    const key = rawKey(field);
    if (key !== null) raw[key] = value;
    else if (field === "steps") part.steps = Math.max(1, Math.round(value as number));
    else if (field === "guidance") part.guidance = value as number;
    else if (field === "sampler") part.sampler = value as string;
    else part.scheduler = value as string;
  }
  if (Object.keys(raw).length > 0) part.raw = raw;
  return part;
}

/** The settings a past recipe was made with, as the form types them: what equals the default is left to follow it. */
export function settingsFrom(recipe: Recipe, model: ModelCard, kept: Kept | undefined, styles?: PromptStyle[], pinPicture = false): Settings {
  let settings = NO_SETTINGS;
  const given: Partial<Record<FieldId, unknown>> = { steps: recipe.steps, guidance: recipe.guidance, sampler: recipe.sampler, scheduler: recipe.scheduler };
  for (const [key, value] of Object.entries(recipe.raw ?? {})) given[`raw.${key}`] = value;
  for (const field of fieldsOf(model)) {
    if (field === "guidance" && recipe.styles?.length) {
      // An explicit value wins over a style, even when it equals the model default.
      if (recipe.guidance != null) settings = withField(settings, field, recipe.guidance);
      else if (kept?.guidance != null) {
        const value = styles === undefined ? PENDING_STYLE_GUIDANCE : styleGuidance(recipe.styles, styles) ?? model.defaults.guidance;
        settings = withField(settings, field, value);
      }
      continue;
    }
    // a recipe that does not name a field was made with the model's own value, whatever the person's default is now
    const value = given[field] ?? modelDefault(model, field);
    const pin = pinPicture && (given[field] != null || !field.startsWith("raw.") || field === "raw.attn_type");
    if (field === "scheduler" && value == null && (pin || kept?.scheduler != null)) {
      settings = withField(settings, field, ENGINE_SCHEDULE);
    } else if (value != null && (pin || !same(value, defaultOf(model, kept, field)))) {
      settings = withField(settings, field, value);
    }
  }
  return settings;
}

/** The person's defaults with a field's value kept; a value equal to the model's own is not kept. */
export function keepDefault(kept: Kept | undefined, model: ModelCard, field: FieldId, value: unknown): Kept {
  const next = { ...kept };
  if (value == null || same(value, modelDefault(model, field))) delete next[field];
  else next[field] = value;
  return next;
}

/** The person's defaults with a field back on the model's own value. */
export function dropDefault(kept: Kept | undefined, field: FieldId): Kept {
  const next = { ...kept };
  delete next[field];
  return next;
}

export const isTuned = (kept: Kept | undefined): boolean => !!kept && Object.keys(kept).length > 0;

/** The named points of the "prompt adherence" scale. */
export const GUIDANCE_MARKS = [
  { value: 3, word: "low" },
  { value: 7, word: "normal" },
  { value: 10, word: "strict" },
  { value: 14, word: "veryStrict" },
  { value: 20, word: "hard" },
] as const;
export type GuidanceWord = (typeof GUIDANCE_MARKS)[number]["word"];

/** The word of the scale nearest to a value. */
export function guidanceWord(value: number): GuidanceWord {
  return GUIDANCE_MARKS.reduce((best, mark) => (Math.abs(mark.value - value) < Math.abs(best.value - value) ? mark : best)).word;
}

export const QUALITIES = ["fast", "balanced", "quality"] as const;
export type Quality = (typeof QUALITIES)[number];

/** The steps the presets are counted from: the person's default for the model when there is one, else the model's. */
export const qualityBase = (model: ModelCard, kept: Kept | undefined): number => {
  const steps = defaultOf(model, kept, "steps");
  return typeof steps === "number" ? steps : model.defaults.steps;
};

/**
 * What a quality preset sets: the steps as typed and the budget of pixels. Balanced follows the default; fast and
 * quality are counted from the same default, so that fast never takes more steps than balanced.
 */
export function qualityOf(model: ModelCard, kept: Kept | undefined, quality: Quality): { steps: string; budget: Budget } {
  const steps = qualityBase(model, kept);
  const own = ownPixels(model) / MEGAPIXEL;
  const round = (value: number) => Math.round(value * 100) / 100;
  if (quality === "fast") return { steps: String(Math.max(1, Math.round(steps * 0.5))), budget: round(own * 0.5) };
  if (quality === "quality") {
    const most = model.size.max_pixels > 0 ? model.size.max_pixels / MEGAPIXEL : own * 1.5;
    return { steps: String(Math.round(steps * 1.5)), budget: round(Math.min(own * 1.5, most)) };
  }
  return { steps: "", budget: null };
}

/** The steps a preset runs with: what the launch sends when the preset is chosen. */
export function qualitySteps(model: ModelCard, kept: Kept | undefined, quality: Quality): number {
  const preset = qualityOf(model, kept, quality);
  return preset.steps === "" ? qualityBase(model, kept) : Number(preset.steps);
}

/** The preset the form stands on; null when the steps or the size are the person's own. */
export function qualityNow(model: ModelCard, kept: Kept | undefined, steps: string, budget: Budget, exact: boolean): Quality | null {
  if (exact) return null;
  const typed = steps.trim() === String(qualityBase(model, kept)) ? "" : steps.trim();
  return QUALITIES.find((quality) => {
    const preset = qualityOf(model, kept, quality);
    return preset.steps === typed && preset.budget === budget;
  }) ?? null;
}
