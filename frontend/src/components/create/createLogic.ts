import { ASPECTS, sizeFor, type Aspect, type ModelCard, type Recipe, type Sides, type Size, type Work } from "../../lib/art";
import type { TaskView } from "./createStore";

import { MAX_PICTURES } from "./batch";
export const MAX_COUNT = MAX_PICTURES;
export type Mode = "upscale" | "extend" | "vary" | "refine" | null;
export const EXTEND_ASPECTS = ["16:9", "3:2", "all", "9:16"] as const;
export type ExtendAspect = (typeof EXTEND_ASPECTS)[number];
export type Side = keyof Sides;
export const SIDES: Side[] = ["left", "right", "top", "bottom"];
export type Lineage = { parent: string | null; operation: string };
export type Marks = { favorite: boolean; disliked: boolean; kept?: boolean };
export const NO_MARKS: Marks = { favorite: false, disliked: false };

export type MainLabel = "go" | "again" | "enqueue" | "upscale" | "extend" | "vary" | "refine";

/** The words of the main button: something being made queues the press, then a mode names its own action. */
export function mainLabel(state: { mode: Mode; busy: boolean; again: boolean }): MainLabel {
  if (state.busy) return "enqueue";
  if (state.mode) return state.mode;
  return state.again ? "again" : "go";
}

/** Whether the prompt and the settings are those of the task on screen, so a press makes another batch of it. */
export function sameAsTask(
  task: { prompt: string; model: string; operation: string; units: { size: Size }[] } | null,
  wanted: { prompt: string; model: string | null; count: number; size: Size | null },
): boolean {
  if (!task || task.operation !== "create" || !wanted.size) return false;
  const first = task.units[0]?.size;
  return task.prompt === wanted.prompt.trim() && task.model === wanted.model && task.units.length === wanted.count
    && !!first && first.width === wanted.size.width && first.height === wanted.size.height;
}


/** The aspect whose size for the model is exactly this size. */
export function aspectFor(model: ModelCard, size: Size): Aspect | null {
  for (const aspect of ASPECTS) {
    const own = sizeFor(model, aspect);
    if (own.width === size.width && own.height === size.height) return aspect;
  }
  return null;
}

/** What was typed for a picture: its template when it keeps one (the text that ran is only what one draw of it gave), else the text that ran. */
export const typedOf = (recipe: Pick<Recipe, "prompt" | "template">, ran: string): string => recipe.template ?? recipe.prompt ?? ran;

/** What a past generation gives back to the form; an absent field leaves the form's own value. */
export type Recalled = { prompt?: string; modelId?: string; aspect?: Aspect; count?: number; steps?: string; negative?: string; seed?: string; exactSize?: Size };

type Own = { prompt: string; model: string; size: Size | undefined; units: number };

function formOf(recipe: Recipe | null, own: Own, models: ModelCard[]): Recalled {
  const given: Recalled = { prompt: recipe?.template ?? own.prompt };
  const card = models.find((one) => one.id === own.model);
  if (card) {
    given.modelId = card.id;
    const size = recipe?.width != null && recipe.height != null ? { width: recipe.width, height: recipe.height } : own.size;
    const aspect = size ? aspectFor(card, size) : null;
    if (aspect) given.aspect = aspect;
  }
  if (recipe) {
    given.negative = recipe.negative ?? "";
    given.count = Math.min(MAX_COUNT, Math.max(1, recipe.batch_count ?? recipe.count ?? 1, Math.ceil(own.units / (recipe.batch_size ?? 1))));
    given.steps = recipe.steps == null || recipe.steps === card?.defaults.steps ? "" : String(recipe.steps);
  }
  return given;
}

/** The form of a past generation made from words; the count and the steps are known only with its recipe. */
export function recalled(task: TaskView, recipe: Recipe | null, models: ModelCard[]): Recalled | null {
  if (task.operation !== "create") return null;
  return formOf(recipe, { prompt: task.prompt, model: task.model, size: task.units[0]?.size, units: task.units.length }, models);
}

/** Why a task's recipe could not be given back to the form: its model is not in the list, its source picture is not among the pictures of the screen, the model cannot do the operation, or the form has no mode for it. */
export type RecallFailure =
  | { why: "model"; model: string }
  | { why: "source" }
  | { why: "mode"; model: string }
  | { why: "operation"; operation: string };

/** What a task's recipe gives back to the form when the task is not on this screen (made by an agent, or before a restart). The seed stays the person's. */
export function recalledOfRecipe(recipe: Recipe, models: ModelCard[]): Recalled {
  const size = recipe.width != null && recipe.height != null ? { width: recipe.width, height: recipe.height } : undefined;
  const given = formOf(recipe, { prompt: recipe.prompt ?? "", model: recipe.model, size, units: recipe.count ?? 1 }, models);
  if (!given.aspect && size) given.exactSize = size;
  return given;
}

export type RecallPart = "all" | "noSeed" | "prompt" | "seed" | "size";

/** What one picture gives back to the form for a repeat command; null when it has no such part to give. */
export function recalledOfWork(work: Work, part: RecallPart, models: ModelCard[]): Recalled | null {
  const recipe = work.recipe;
  const size = work.width > 0 && work.height > 0 ? { width: work.width, height: work.height } : undefined;
  const seed = Number.isFinite(work.origin.seed) ? String(work.origin.seed) : null;
  const prompt = typedOf(recipe, work.prompt);
  switch (part) {
    case "all":
    case "noSeed": {
      if (work.operation !== "create") return null;
      const given = formOf(recipe, { prompt, model: recipe.model, size, units: 1 }, models);
      if (!given.aspect && size) given.exactSize = size;
      return { ...given, negative: recipe.negative ?? "", seed: part === "all" ? (seed ?? "") : "" };
    }
    case "prompt": return prompt ? { prompt, negative: recipe.negative ?? "" } : null;
    case "seed": return seed === null ? null : { seed };
    case "size": return size ? { exactSize: size } : null;
  }
}

/** Whether the model can run the mode on a finished picture. */
export const modelCan = (model: ModelCard | undefined, mode: "upscale" | "extend"): boolean =>
  !!model && (mode === "upscale" ? model.caps.upscale : model.caps.mask !== "none");

export type CapableStep = "refine" | "extend";

/** Installed local models that can run the step on a finished picture when the chosen model cannot. */
export function capableModelsFor(models: ModelCard[], step: CapableStep): ModelCard[] {
  return models.filter((card) => {
    if (card.place !== "local" || card.unavailable || card.caps.required_reference) return false;
    if (step === "refine") return card.caps.refine && !card.caps.required_mask && (card.caps.max_refine_strength ?? 1) > 0;
    return modelCan(card, "extend");
  });
}

type Grid = Pick<ModelCard["size"], "multiple" | "max_side"> & { max_pixels?: number };
function available(base: number, cross: number, grid: Grid) {
  const limit = Math.min(grid.max_side, (grid.max_pixels ?? Infinity) / cross);
  return Math.max(0, Math.floor((limit - base) / stepOf(grid)) * stepOf(grid));
}
const stepOf = (grid: Grid) => Math.max(1, grid.multiple);
const snap = (value: number, step: number) => Math.max(0, Math.round(value / step) * step);

/** Splits what is added along one axis between its two sides, each side on the model's grid. */
function split(extra: number, step: number): [number, number] {
  const first = Math.floor(extra / step / 2) * step;
  return [first, extra - first];
}

/** The pixels an extension adds on each side so the picture takes the chosen proportion, on the model's grid. */
export function sidesFor(source: Size, aspect: ExtendAspect, grid: Grid): Sides {
  const step = stepOf(grid);
  const added = (want: number, base: number, cross: number) => Math.min(snap(want - base, step), available(base, cross, grid));
  if (aspect === "all") {
    const { width, height } = source;
    const factor = Math.min(1.5, grid.max_side / Math.max(width, height), Math.sqrt((grid.max_pixels ?? Infinity) / (width * height)));
    const [left, right] = split(added(width * factor, width, height), step);
    const [top, bottom] = split(added(height * factor, height, width + left + right), step);
    return { left, right, top, bottom };
  }
  const [across, down] = aspect.split(":").map(Number);
  const ratio = across / down;
  if (source.width / source.height < ratio) {
    const [left, right] = split(added(source.height * ratio, source.width, source.height), step);
    return { left, right, top: 0, bottom: 0 };
  }
  const [top, bottom] = split(added(source.width / ratio, source.height, source.width), step);
  return { left: 0, right: 0, top, bottom };
}

/** The sides after one edge is dragged by `delta` pixels of the picture outward; never below 0 nor past the model's longest side. */
export function dragSide(sides: Sides, side: Side, delta: number, source: Size, grid: Grid): Sides {
  const step = stepOf(grid);
  const across = side === "left" || side === "right";
  const other = across ? (side === "left" ? sides.right : sides.left) : (side === "top" ? sides.bottom : sides.top);
  const base = across ? source.width : source.height;
  const cross = across ? source.height + sides.top + sides.bottom : source.width + sides.left + sides.right;
  const most = available(base + other, cross, grid);
  return { ...sides, [side]: Math.min(most, snap(sides[side] + delta, step)) };
}

// Freeze the opposite edge in client coordinates. Zoom out only after the dragged edge
// reaches the gutter; do not recalculate the pointer-to-pixel ratio until release.
export function anchoredFrame({ box, area, side, scale }: { box: DOMRect; area: DOMRect; side: Side; scale: number }, size: Size) {
  const room = side === "right" ? area.right - box.left : side === "left" ? box.right - area.left
    : side === "top" ? box.bottom - area.top : area.bottom - box.top;
  const horizontal = side === "left" || side === "right";
  const limit = Math.max(room - 20, horizontal ? box.width : box.height);
  const divisor = Math.max(scale, (horizontal ? size.width : size.height) / limit);
  const w = size.width / divisor, h = size.height / divisor;
  const x = side === "right" ? box.left + w / 2 : side === "left" ? box.right - w / 2 : box.left + box.width / 2;
  const y = side === "bottom" ? box.top + h / 2 : side === "top" ? box.bottom - h / 2 : box.top + box.height / 2;
  return { width: (100 * w / area.width) + "%", left: (100 * (x - area.left) / area.width) + "%", top: (100 * (y - area.top) / area.height) + "%" };
}

export function matchesPreset(source: Size, sides: Sides, aspect: ExtendAspect, grid: Grid) {
  const preset = sidesFor(source, aspect, grid);
  return SIDES.some((side) => sides[side] > 0) && SIDES.every((side) => sides[side] === preset[side]);
}

export const extended = (source: Size, sides: Sides): Size => ({ width: source.width + sides.left + sides.right, height: source.height + sides.top + sides.bottom });

export type ActionId = "like" | "dislike" | "upscale" | "extend" | "scenario" | "compare" | "more" | "stop";

/** The actions under the picture: Stop while it is being made, the full row for a finished one, none in a mode or after a failure. */
export function actionsFor(status: string, hasWork: boolean, mode: Mode): ActionId[] {
  if (status === "queued" || status === "running") return ["stop"];
  if (mode || status !== "done" || !hasWork) return [];
  return ["like", "dislike", "upscale", "extend", "scenario", "compare", "more"];
}
