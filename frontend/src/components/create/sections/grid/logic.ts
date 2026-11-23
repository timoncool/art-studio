import type { ParseKeys } from "i18next";
import type { ModelCard, Recipe } from "../../../../lib/art";
import { MOST_AXES, MOST_CELLS, MOST_VALUES, parseNumbers, rangeValues, type GridAxis } from "../../../../lib/grids";
import { fieldsOf } from "../../form/settings";
import type { Words } from "../../sections";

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
export type Field = { id: string; kind: "number" | "name" | "size"; label: { key: ParseKeys } | { text: string }; names?: string[] };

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
      if (!param || param.kind === "text" || param.kind === "bool") continue;
      fields.push(param.kind === "choice" ? { id, kind: "name", label: { text: param.key }, names: param.choices } : { id, kind: "number", label: { text: param.key } });
    }
  }
  fields.push({ id: "seed", kind: "number", label: { key: "create.seed" } }, { id: "size", kind: "size", label: { key: "create.size" } });
  return fields;
}

const SIZE = /^(\d+)\s*[x×]\s*(\d+)$/i;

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
      if (field.kind === "number" && draft.how === "range") {
        const range = { from: Number(draft.range.from), to: Number(draft.range.to), step: Number(draft.range.step) };
        const values = [draft.range.from, draft.range.to, draft.range.step].some((text) => text.trim() === "") ? [] : rangeValues(range);
        if (values.length === 0) return { wrong: { key: "grid.wrong.badRange" } };
        const over = tooMany(Math.floor((range.to - range.from) / range.step + 1e-9) + 1);
        return over ? { wrong: over } : { axis: { kind: "value", field: field.id, range } };
      }
      if (draft.values.length === 0) return { wrong: { key: "grid.wrong.noValues" } };
      const over = tooMany(draft.values.length);
      if (over) return { wrong: over };
      if (field.kind === "number") {
        const { values, wrong } = parseNumbers(draft.values.join(","));
        if (wrong.length) return { wrong: { key: "grid.wrong.notNumbers", values: { words: wrong.join(", ") } } };
        return { axis: { kind: "value", field: field.id, values } };
      }
      if (field.kind === "size") {
        const bad = draft.values.filter((value) => !SIZE.test(value.trim()));
        if (bad.length) return { wrong: { key: "grid.wrong.notSizes", values: { words: bad.join(", ") } } };
        return { axis: { kind: "value", field: "size", values: draft.values.map((value) => value.trim().replace(/\s*[x×]\s*/i, "x")) } };
      }
      return { axis: { kind: "value", field: field.id, values: draft.values } };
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
  const base: Recipe = { ...recipe, count: 1 };
  delete base.variants;
  return base;
}

export const canAddAxis = (drafts: Draft[]) => drafts.length < MOST_AXES;

/** The values of an axis as the window can name them before the service does. */
function valuesOf(axis: GridAxis): string[] {
  switch (axis.kind) {
    case "value":
    case "lora_weight":
      return (axis.range ? rangeValues(axis.range) : axis.values ?? []).map(String);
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

/** Where cell `cell` (counted from 1, the first axis changing fastest, as the service counts) stands on the axes. */
export function labelsOf(drafts: Draft[], fields: Field[], prompt: string, cell: number, modelName: (id: string) => string = (id) => id): string {
  const made = axesOf(drafts, fields, prompt);
  if ("wrong" in made) return "";
  let rest = cell - 1;
  return made.axes.map((axis) => {
    const values = axis.kind === "model" ? axis.values.map(modelName) : valuesOf(axis);
    const here = values[rest % values.length] ?? "";
    rest = Math.floor(rest / values.length);
    return here;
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
