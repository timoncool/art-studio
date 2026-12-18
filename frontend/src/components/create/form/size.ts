import { ASPECTS, type ModelCard, type Size, type SizeRule } from "../../../lib/art";

/** One megapixel of the size menu is 1024 x 1024, the square most models are made for. */
export const MEGAPIXEL = 1024 * 1024;
export const BUDGETS = [0.5, 1, 1.5, 2, 4] as const;
export const LONG_2K = 2048;
export const MAX_OWN_ASPECTS = 50;

/** A number of megapixels, the 2K long side, or null for the model's own number of pixels. */
export type Budget = number | "2k" | null;
/** A proportion the person named; `ratio` is "across:down". */
export type OwnAspect = { name: string; ratio: string };
export type SizeChoice = { aspect: string; budget: Budget; exactSize: Size | null };

/** The two numbers of "across:down"; null for a text that is not a proportion. */
export function ratioOf(text: string): [number, number] | null {
  const parts = text.trim().split(":");
  if (parts.length !== 2) return null;
  const [across, down] = parts.map((part) => Number(part.trim()));
  return Number.isFinite(across) && Number.isFinite(down) && across > 0 && down > 0 ? [across, down] : null;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** The proportion of a size in its smallest whole numbers. */
export function reduced(size: Size): string {
  const by = gcd(size.width, size.height) || 1;
  return `${size.width / by}:${size.height / by}`;
}

export function swapped(ratio: string): string {
  const pair = ratioOf(ratio);
  return pair ? `${pair[1]}:${pair[0]}` : ratio;
}

export const swappedSize = (size: Size): Size => ({ width: size.height, height: size.width });

export function accepts(rule: SizeRule, size: Size): boolean {
  const multiple = Math.max(1, rule.multiple);
  return size.width >= rule.min_side && size.height >= rule.min_side && size.width <= rule.max_side && size.height <= rule.max_side
    && size.width % multiple === 0 && size.height % multiple === 0
    && (rule.max_pixels === 0 || size.width * size.height <= rule.max_pixels);
}

export function sideRange(rule: SizeRule) {
  const step = Math.max(1, rule.multiple);
  const min = Math.max(1, Math.ceil(rule.min_side / step)) * step;
  return { step, min, max: Math.floor(rule.max_side / step) * step };
}

/** Small-side shortcuts retain the current orientation, including non-square canvases. */
export function smallSizes(rule: SizeRule, aspect: string): Size[] {
  const pair = ratioOf(aspect);
  if (!pair) return [];
  const { min, step } = sideRange(rule);
  const [width, height] = pair;
  const shortest = Math.min(width, height);
  return [...new Set([min, 256, 384, 512])].map(side => ({
    width: Math.round(width / shortest * side / step) * step,
    height: Math.round(height / shortest * side / step) * step,
  })).filter(size => accepts(rule, size));
}

/** The nearest size the rule accepts, as the service corrects it (`SizeRule::nearest`). */
export function nearest(rule: SizeRule, size: Size): Size {
  const { step: multiple, min: low, max: high } = sideRange(rule);
  const snap = (side: number) => Math.min(high, Math.max(low, Math.max(1, Math.round(side / multiple)) * multiple));
  let width = Math.max(1, size.width);
  let height = Math.max(1, size.height);
  if (rule.max_pixels > 0 && width * height > rule.max_pixels) {
    const scale = Math.sqrt(rule.max_pixels / (width * height));
    width *= scale;
    height *= scale;
  }
  width = snap(width);
  height = snap(height);
  while (rule.max_pixels > 0 && width * height > rule.max_pixels && (width > low || height > low)) {
    if (width >= height) width -= multiple;
    else height -= multiple;
  }
  return { width, height };
}

/** The number of pixels the model is made for, within its own limit. */
export function ownPixels(model: ModelCard): number {
  const made = model.defaults.width * model.defaults.height;
  return model.size.max_pixels > 0 ? Math.min(made, model.size.max_pixels) : made;
}

/** Megapixels of a size to two decimals. */
export const megapixels = (size: Size): number => Math.round((size.width * size.height * 100) / MEGAPIXEL) / 100;

/** The size of a proportion with a number of pixels, on the grid and within the limits of the rule. */
export function sizeOfPixels(rule: SizeRule, pixels: number, ratio: string): Size {
  const pair = ratioOf(ratio);
  if (!pair) throw new Error(`not a proportion: ${ratio}`);
  const [across, down] = pair;
  const height = Math.sqrt((pixels * down) / across);
  return nearest(rule, { width: Math.round((height * across) / down), height: Math.round(height) });
}

/** The size with a long side of 2048 the model draws in one pass; null when its rule does not hold it. */
export function size2k(rule: SizeRule, ratio: string): Size | null {
  const pair = ratioOf(ratio);
  if (!pair) return null;
  const [across, down] = pair;
  const multiple = Math.max(1, rule.multiple);
  const short = Math.max(multiple, Math.round((LONG_2K * Math.min(across, down)) / Math.max(across, down) / multiple) * multiple);
  const size = across >= down ? { width: LONG_2K, height: short } : { width: short, height: LONG_2K };
  return accepts(rule, size) ? size : null;
}

/** The megapixel presets the model's rule can hold. */
export function budgetsFor(model: ModelCard): number[] {
  const rule = model.size;
  return BUDGETS.filter((budget) => (rule.max_pixels === 0 || budget * MEGAPIXEL <= rule.max_pixels) && Math.sqrt(budget * MEGAPIXEL) >= rule.min_side);
}

/** The size a proportion takes with a budget; a 2K the model cannot hold becomes the nearest size it accepts. */
export function sizeAt(model: ModelCard, aspect: string, budget: Budget): Size {
  if (budget === "2k") {
    const native = size2k(model.size, aspect);
    if (native) return native;
    const pair = ratioOf(aspect);
    if (!pair) throw new Error(`not a proportion: ${aspect}`);
    return sizeOfPixels(model.size, (LONG_2K * LONG_2K * Math.min(...pair)) / Math.max(...pair), aspect);
  }
  return sizeOfPixels(model.size, budget === null ? ownPixels(model) : budget * MEGAPIXEL, aspect);
}

/** The size the form asks for now: the exact one while it is set, else the proportion's with the budget. */
export function sizeNow(model: ModelCard, choice: SizeChoice): Size {
  return choice.exactSize ?? sizeAt(model, choice.aspect, choice.budget);
}

/** Keeps the exact area or budget, except when the model cannot draw the new proportion at 2K. */
export function reproportioned(model: ModelCard, choice: SizeChoice, aspect: string): SizeChoice {
  const budget = choice.budget === "2k" && !size2k(model.size, aspect) ? null : choice.budget;
  if (!choice.exactSize) return { aspect, budget, exactSize: null };
  return { aspect, budget, exactSize: sizeOfPixels(model.size, choice.exactSize.width * choice.exactSize.height, aspect) };
}

/** A typed side: with the proportion locked the other side follows it on the model's grid. */
export function typedSide(rule: SizeRule, before: Size, side: keyof Size, value: number, locked: boolean): Size {
  if (!locked) return { ...before, [side]: value };
  const multiple = Math.max(1, rule.multiple);
  const other = side === "width" ? "height" : "width";
  const follow = Math.max(multiple, Math.round((value * before[other]) / before[side] / multiple) * multiple);
  return side === "width" ? { width: value, height: follow } : { width: follow, height: value };
}

type SizePreset = { aspect: string; size: Size };

const FAMILY_PRESETS = new Map<string, ReadonlyArray<readonly [string, number, number]>>([
  // The resolution presets in https://huggingface.co/spaces/krea/Krea-2/blob/main/app.py
  ["krea2-turbo", [
    ["1:1", 1024, 1024],
    ["2:3", 832, 1216],
    ["3:2", 1216, 832],
    ["1:1", 2048, 2048],
  ]],
  // The default 1K presets on the published 16px grid in
  // https://huggingface.co/spaces/black-forest-labs/flux-3-image-klein/blob/6a57b461ceb48c3ca94f66526bc9cac364793024/app.py
  ["flux3-klein", [
    ["1:1", 1024, 1024],
    ["4:3", 1184, 880],
    ["3:4", 880, 1184],
    ["3:2", 1248, 832],
    ["2:3", 832, 1248],
    ["16:9", 1360, 768],
    ["9:16", 768, 1360],
  ]],
]);

/** Published presets of the shipped families, in source order. Skip sizes a model's current rule refuses. */
export function familySizePresets(model: ModelCard): SizePreset[] {
  const declared = FAMILY_PRESETS.get(model.family) ?? [];
  return declared.map(([aspect, width, height]) => ({ aspect, size: { width, height } }))
    .filter(({ size }) => accepts(model.size, size));
}

/** The model's default size followed by computed suggestions at its default pixel budget. */
export function canonicalSizes(model: ModelCard): { aspect: string; size: Size }[] {
  const own = { width: model.defaults.width, height: model.defaults.height };
  const first = reduced(own);
  const rest = ASPECTS.filter((aspect) => aspect !== first).map((aspect) => ({ aspect: aspect as string, size: sizeAt(model, aspect, null) }));
  return [{ aspect: first, size: accepts(model.size, own) ? own : nearest(model.size, own) }, ...rest];
}

/** The proportion and the budget that give exactly this size; null when only the exact pixels describe it. */
export function choiceOf(model: ModelCard, size: Size, own: OwnAspect[] = []): { aspect: string; budget: Budget } | null {
  const aspects = [...ASPECTS, ...own.map((one) => one.ratio)];
  const budgets: Budget[] = [null, ...budgetsFor(model), "2k"];
  for (const budget of budgets) {
    for (const aspect of aspects) {
      const made = budget === "2k" ? size2k(model.size, aspect) : sizeAt(model, aspect, budget);
      if (made && made.width === size.width && made.height === size.height) return { aspect, budget };
    }
  }
  return null;
}

export type OwnAspectProblem = "name" | "ratio" | "limit" | "taken";

/** Adds a named proportion; says why it cannot be added instead of dropping it. */
export function withOwnAspect(list: OwnAspect[], name: string, ratio: string): { list: OwnAspect[] } | { problem: OwnAspectProblem } {
  const pair = ratioOf(ratio);
  const clean = name.trim();
  if (!clean) return { problem: "name" };
  if (!pair) return { problem: "ratio" };
  if (list.length >= MAX_OWN_ASPECTS) return { problem: "limit" };
  const text = `${pair[0]}:${pair[1]}`;
  if (list.some((one) => one.name === clean || one.ratio === text) || (ASPECTS as readonly string[]).includes(text)) return { problem: "taken" };
  return { list: [...list, { name: clean, ratio: text }] };
}
