import { singlePicture } from "../../batch";
import type { ParseKeys } from "i18next";
import type { ModelCard, ParamSpec, Recipe } from "../../../../lib/art";
import { MOST_AXES, MOST_CELLS, MOST_VALUES, parseLines, parseNumbers, rangeValues, type GridAxis } from "../../../../lib/grids";
import { fieldsOf } from "../../form/settings";
import type { Words } from "../../sections";
import type { Rect } from "../references/logic";

/** What an axis compares: a field of the recipe, the models, the weight of a LoRA, or the words of the prompt. */
export type What = "value" | "model" | "lora_weight" | "replace" | "matrix" | "drop";

/** An axis as the person edits it: everything is text until the grid is asked for. */
export type Draft = {
  id: number;
  what: What;
  /** value: `steps`, `guidance`, `seed`, `sampler`, `scheduler`, `size` or `raw.<key>`. */
  field: string;
  /** lora_weight: the asset id of a LoRA of the stack. */
  asset: string;
  how: "list" | "range";
  /** The values as chips: numbers, names, model ids, words, sizes `1024x768`. */
  values: string[];
  range: { from: string; to: string; step: string };
  /** replace: the words as they are in the prompt. */
  find: string;
  /** matrix and drop: the fragments of the prompt that are switched. */
  fragments: string[];
};

export const blank = (id: number, what: What, field = ""): Draft => ({
  id, what, field, asset: "", how: "list", values: [], range: { from: "", to: "", step: "" }, find: "", fragments: [],
});

/** A field of the recipe a grid can compare, with how its values are typed. */
export type Field = { id: string; label: { key: ParseKeys } | { text: string } } & (
  | { kind: "number" | "size" }
  | { kind: "name"; names: string[] }
  | { kind: ParamSpec["kind"]; param: ParamSpec }
);

/** The fields of the model a grid compares: the settings the form shows, the seed and the size. */
export function fieldsFor(model: ModelCard | undefined, names: { samplers: string[]; schedulers: string[] }): Field[] {
  if (!model) return [];
  const fields: Field[] = [];
  for (const id of fieldsOf(model)) {
    if (id === "steps") fields.push({ id, kind: "number", label: { key: "create.steps" } });
    else if (id === "guidance") fields.push({ id, kind: "number", label: { key: "create.form.guidance" } });
    else if (id === "sampler") fields.push({ id, kind: "name", label: { key: "create.form.sampler" }, names: names.samplers });
    else if (id === "scheduler") fields.push({ id, kind: "name", label: { key: "create.form.scheduler" }, names: names.schedulers });
    else {
      const param = model.params.find((one) => `raw.${one.key}` === id);
      if (param) fields.push({ id, kind: param.kind, label: { text: param.key }, param });
    }
  }
  fields.push({ id: "seed", kind: "number", label: { key: "create.seed" } }, { id: "size", kind: "size", label: { key: "create.size" } });
  return fields;
}

const SIZE = /^(\d+)\s*[x×]\s*(\d+)$/i;

export const RECT_KEYS = ["x", "y", "w", "h"] as const;
export type Swatch = { color: string; weight: number };

export const isColor = (value: unknown): value is string => typeof value === "string" && /^#[\da-f]{6}$/i.test(value);
const isUnit = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= 1;
const isRecord = (value: unknown): value is Record<string, unknown> => value != null && typeof value === "object" && !Array.isArray(value);
export const isRect = (value: unknown): value is Rect =>
  isRecord(value) && Object.keys(value).length === RECT_KEYS.length && RECT_KEYS.every((key) => isUnit(value[key]));
export const rectFits = ({ x, y, w, h }: Rect) => w > 0 && h > 0 && x + w <= 1 && y + h <= 1;
export const isSwatch = (value: unknown): value is Swatch =>
  isRecord(value) && Object.keys(value).length === 2 && isColor(value.color) && isUnit(value.weight);
export const isMultiSelect = (value: unknown, choices: string[]): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string" && choices.includes(item)) && new Set(value).size === value.length;

export const isNumeric = (field: Field) => field.kind === "number" || field.kind === "int" || field.kind === "float";
export const isStructured = (kind: Field["kind"]) => kind === "multi_select" || kind === "palette" || kind === "rectangle" || kind === "area";
const isRawNumber = (value: number, param: ParamSpec) =>
  (param.kind !== "int" || Number.isInteger(value)) && (param.min == null || value >= param.min) && (param.max == null || value <= param.max);

function rawValue(text: string, param: ParamSpec): unknown {
  switch (param.kind) {
    case "bool": return text === "true" ? true : text === "false" ? false : undefined;
    case "text": return !param.required || text.trim() ? text : undefined;
    case "choice": return param.choices.includes(text) ? text : undefined;
    case "color": return isColor(text) ? text : undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (param.required && Array.isArray(value) && value.length === 0) return undefined;
  switch (param.kind) {
    case "multi_select": return isMultiSelect(value, param.choices) ? value : undefined;
    case "palette": return Array.isArray(value) && value.every(isSwatch) ? value : undefined;
    case "rectangle": return isRect(value) && rectFits(value) ? value : undefined;
    case "area": return Array.isArray(value) && value.every((rect) => isRect(rect) && rectFits(rect)) ? value : undefined;
  }
}

/** The words of the prompt split at its commas: the fragments the matrix and the word check offer. */
export function fragmentsOf(prompt: string): string[] {
  return prompt.split(",").map((part) => part.trim()).filter(Boolean);
}

/** An axis the service takes, or what is wrong with the draft in the window's words. */
export function axisOf(draft: Draft, fields: Field[], prompt: string): { axis: GridAxis } | { wrong: Words } {
  const tooMany = (count: number): Words | null => (count > MOST_VALUES ? { key: "grid.wrong.tooManyValues", values: { most: MOST_VALUES, over: count - MOST_VALUES } } : null);
  switch (draft.what) {
    case "value": {
      const field = fields.find((one) => one.id === draft.field);
      if (!field) return { wrong: { key: "grid.wrong.noField" } };
      const param = "param" in field ? field.param : undefined;
      const refused = (text: string) => ({ wrong: { key: "create.launch.problem.refused" as const, values: { text } } });
      if (isNumeric(field) && draft.how === "range") {
        const range = { from: Number(draft.range.from), to: Number(draft.range.to), step: Number(draft.range.step) };
        const values = [draft.range.from, draft.range.to, draft.range.step].some((text) => text.trim() === "") ? [] : rangeValues(range);
        if (values.length === 0) return { wrong: { key: "grid.wrong.badRange" } };
        const over = tooMany(Math.floor((range.to - range.from) / range.step + 1e-9) + 1);
        if (over) return { wrong: over };
        const bad = param && values.find((value) => !isRawNumber(value, param));
        if (bad !== undefined) return refused(String(bad));
        return { axis: { kind: "value", field: field.id, range } };
      }
      const entries = isStructured(field.kind) ? parseLines(draft.values.join("\n")) : draft.values;
      if (entries.length === 0) return { wrong: { key: "grid.wrong.noValues" } };
      const over = tooMany(entries.length);
      if (over) return { wrong: over };
      if (isNumeric(field)) {
        const { values, wrong } = parseNumbers(entries.join(","));
        if (wrong.length) return { wrong: { key: "grid.wrong.notNumbers", values: { words: wrong.join(", ") } } };
        if (values.length === 0) return { wrong: { key: "grid.wrong.noValues" } };
        const bad = param && values.find((value) => !isRawNumber(value, param));
        if (bad !== undefined) return refused(String(bad));
        return { axis: { kind: "value", field: field.id, values } };
      }
      if (field.kind === "size") {
        const bad = draft.values.filter((value) => !SIZE.test(value.trim()));
        if (bad.length) return { wrong: { key: "grid.wrong.notSizes", values: { words: bad.join(", ") } } };
        return { axis: { kind: "value", field: "size", values: draft.values.map((value) => value.trim().replace(/\s*[x×]\s*/i, "x")) } };
      }
      if (param) {
        const values = entries.map((text) => rawValue(text, param));
        const bad = values.indexOf(undefined);
        if (bad !== -1) return refused(entries[bad]);
        // The service accepts JSON for raw fields; GridAxis models only scalar values here.
        return { axis: { kind: "value", field: field.id, values } as GridAxis };
      }
      return { axis: { kind: "value", field: field.id, values: entries } };
    }
    case "model": {
      if (draft.values.length < 2) return { wrong: { key: "grid.wrong.twoModels" } };
      const over = tooMany(draft.values.length);
      return over ? { wrong: over } : { axis: { kind: "model", values: draft.values } };
    }
    case "lora_weight": {
      if (!draft.asset) return { wrong: { key: "grid.wrong.noLora" } };
      if (draft.how === "range") {
        const range = { from: Number(draft.range.from), to: Number(draft.range.to), step: Number(draft.range.step) };
        if (rangeValues(range).length === 0) return { wrong: { key: "grid.wrong.badRange" } };
        if ([range.from, range.to].some((value) => value < -4 || value > 4)) return { wrong: { key: "grid.wrong.loraWeight" } };
        return { axis: { kind: "lora_weight", asset: draft.asset, range } };
      }
      const { values, wrong } = parseNumbers(draft.values.join(","));
      if (wrong.length) return { wrong: { key: "grid.wrong.notNumbers", values: { words: wrong.join(", ") } } };
      if (values.length === 0) return { wrong: { key: "grid.wrong.noValues" } };
      if (values.some((value) => value < -4 || value > 4)) return { wrong: { key: "grid.wrong.loraWeight" } };
      const over = tooMany(values.length);
      return over ? { wrong: over } : { axis: { kind: "lora_weight", asset: draft.asset, values } };
    }
    case "replace": {
      const find = draft.find.trim();
      if (!find) return { wrong: { key: "grid.wrong.noFind" } };
      if (!prompt.includes(find)) return { wrong: { key: "grid.wrong.findMissing", values: { words: find } } };
      if (draft.values.length === 0) return { wrong: { key: "grid.wrong.noValues" } };
      const over = tooMany(draft.values.length + 1);
      return over ? { wrong: over } : { axis: { kind: "replace", find, values: draft.values } };
    }
    case "matrix":
    case "drop": {
      const most = draft.what === "matrix" ? 5 : MOST_VALUES - 1;
      if (draft.fragments.length === 0) return { wrong: { key: "grid.wrong.noFragments" } };
      if (draft.fragments.length > most) return { wrong: { key: "grid.wrong.tooManyFragments", values: { most } } };
      const missing = draft.what === "drop" ? draft.fragments.find((fragment) => !prompt.includes(fragment)) : undefined;
      if (missing) return { wrong: { key: "grid.wrong.findMissing", values: { words: missing } } };
      return { axis: { kind: draft.what, fragments: draft.fragments } };
    }
  }
}

/** The axes of the drafts, or the first thing wrong with one of them and its number from 1. */
export function axesOf(drafts: Draft[], fields: Field[], prompt: string): { axes: GridAxis[] } | { wrong: Words; at: number } {
  const axes: GridAxis[] = [];
  for (const [at, draft] of drafts.entries()) {
    const made = axisOf(draft, fields, prompt);
    if ("wrong" in made) return { wrong: made.wrong, at: at + 1 };
    axes.push(made.axis);
  }
  return { axes };
}

/** The base every cell starts from: the form's recipe, one picture, no prompt variants. */
export function baseOf(recipe: Recipe): Recipe {
  const base = singlePicture(recipe);
  delete base.variants;
  return base;
}

export const canAddAxis = (drafts: Draft[]) => drafts.length < MOST_AXES;

/** The values of an axis as the window can name them before the service does. */
function valuesOf(axis: GridAxis): string[] {
  switch (axis.kind) {
    case "value":
    case "lora_weight":
      return (axis.range ? rangeValues(axis.range) : axis.values ?? []).map((value) => typeof value === "string" ? value : JSON.stringify(value));
    case "model":
      return axis.values;
    case "replace":
      return [axis.find, ...axis.values];
    case "matrix":
      return Array.from({ length: 2 ** axis.fragments.length }, (_, mask) => axis.fragments.filter((_, bit) => mask & (1 << bit)).join(" + ") || "—");
    case "drop":
      return ["—", ...axis.fragments.map((fragment) => `− ${fragment}`)];
  }
}

export function rawTextLabel(text: string): string {
  const escaped = JSON.stringify(text).slice(1, -1).replaceAll("␠", "\\u2420");
  const shown = escaped.replace(/^ +| +$| {2,}|[^\S ]/g, (spaces) =>
    Array.from(spaces, (space) => space === " " ? "␠" : "\\u" + space.charCodeAt(0).toString(16).padStart(4, "0")).join(""));
  return text.trim() === "" ? '"' + shown + '"' : shown;
}

export function axisLabel(axis: GridAxis | undefined, label: string, index: number): string {
  if (!axis) return label;
  const shown = axis.kind === "value" && axis.field.startsWith("raw.") && typeof axis.values?.[index] === "string"
    ? rawTextLabel(label) : label;
  // Only unquoted × separates coordinates; doubled marks inside a quoted value are literal.
  return shown === "" || /[×‹›]/.test(shown) ? `‹${shown.replace(/[‹›]/g, "$&$&")}›` : shown;
}

/** Where cell `cell` (counted from 1, the first axis changing fastest, as the service counts) stands on the axes. */
export function labelsOf(drafts: Draft[], fields: Field[], prompt: string, cell: number, modelName: (id: string) => string = (id) => id): string {
  const made = axesOf(drafts, fields, prompt);
  if ("wrong" in made) return "";
  let rest = cell - 1;
  return made.axes.map((axis) => {
    const values = axis.kind === "model" ? axis.values.map(modelName) : valuesOf(axis);
    const index = rest % values.length;
    const here = values[index] ?? "";
    rest = Math.floor(rest / values.length);
    return axisLabel(axis, here, index);
  }).join(" × ");
}

/** Over the limit of cells, as the window words it; null within it. */
export function cellsOver(count: number): Words | null {
  return count > MOST_CELLS ? { key: "grid.wrong.tooManyCells", values: { most: MOST_CELLS, cells: count } } : null;
}

/** The names of the axes in order: what the summary of the section and the name of a grid say. */
export function axisNameKey(what: What): ParseKeys {
  return `grid.what.${what}` as ParseKeys;
}
