import type { ParseKeys } from "i18next";
import { ArtError, ASPECTS, type Aspect, type ModelCard, type PictureRef, type Size } from "../../../../lib/art";
import { ratioOf, reduced } from "../../form/size";
import type { Words } from "../../sections";

/** A failure of the window's own picture work, with a stable code the person is told in words. */
export class PictureError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.name = "PictureError";
    this.code = code;
  }
}

/** The stable code of a failure: the service's own, the window's own, or the given one for anything else. */
export function codeOf(problem: unknown, other: string): string {
  return problem instanceof ArtError || problem instanceof PictureError ? problem.code : other;
}

export type Meaning = "none" | "composition" | "object";
export type Detail = "normal" | "full";
export type Layout = { kind: "fit" | "extend"; target: Size };
/** A part of a picture in fractions of its sides. */
export type Rect = { x: number; y: number; w: number; h: number };

export type Sent =
  | { state: "pending" }
  | { state: "ready"; ref: PictureRef }
  | { state: "failed"; code: string };

export type Slot = {
  id: string;
  /** The picture the slot was made from: a work or an input of the library. */
  source: PictureRef;
  width: number;
  height: number;
  enabled: boolean;
  /** Switched off by a model that takes fewer references; it comes back by itself with a model that takes it. */
  autoOff?: boolean;
  meaning: Meaning;
  crop: Rect | null;
  /** Width over height of the canvas the picture is set on with margins; null leaves the picture as it is. */
  pad: number | null;
  layout?: Layout;
  /** The shape of the picture differs from the form's size and the person has not chosen yet. */
  offer: boolean;
  sent: Sent;
};

/** About one megapixel: the size the references are handed to the model in. */
export const REDUCE_PIXELS = 1_048_576;
export const MIN_CROP = 0.04;
const SAME_SHAPE = 0.01;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function whole(): Rect {
  return { x: 0, y: 0, w: 1, h: 1 };
}

/** A rectangle dragged between two points of a picture, kept inside it and no smaller than the least crop. */
export function dragged(from: { x: number; y: number }, to: { x: number; y: number }): Rect {
  const x0 = clamp(Math.min(from.x, to.x), 0, 1);
  const y0 = clamp(Math.min(from.y, to.y), 0, 1);
  const x1 = clamp(Math.max(from.x, to.x), 0, 1);
  const y1 = clamp(Math.max(from.y, to.y), 0, 1);
  const w = Math.max(MIN_CROP, x1 - x0);
  const h = Math.max(MIN_CROP, y1 - y0);
  return { x: Math.min(x0, 1 - w), y: Math.min(y0, 1 - h), w, h };
}

/** The picture's own size after the crop, in whole pixels. */
export function croppedSize(slot: Pick<Slot, "width" | "height" | "crop">): Size {
  const crop = slot.crop ?? whole();
  return { width: Math.max(1, Math.round(slot.width * crop.w)), height: Math.max(1, Math.round(slot.height * crop.h)) };
}

/** The shape the model will see: the cropped picture, or the canvas with margins when there is one. */
export function shapeOf(slot: PictureGeometry): number {
  if (slot.layout) return slot.layout.target.width / slot.layout.target.height;
  if (slot.pad) return slot.pad;
  const size = croppedSize(slot);
  return size.width / size.height;
}

/** The centred part of a picture that has the given shape. */
export function cropToShape(width: number, height: number, shape: number): Rect {
  const own = width / height;
  if (Math.abs(own - shape) / shape < SAME_SHAPE) return whole();
  if (own > shape) {
    const w = (height * shape) / width;
    return { x: (1 - w) / 2, y: 0, w, h: 1 };
  }
  const h = width / shape / height;
  return { x: 0, y: (1 - h) / 2, w: 1, h };
}

export function sameShape(left: number, right: number): boolean {
  return Math.abs(left - right) / right < SAME_SHAPE;
}

/** The aspect of the form closest to a shape. */
export function nearestAspect(shape: number): Aspect {
  let best: Aspect = ASPECTS[0];
  let gap = Infinity;
  for (const aspect of ASPECTS) {
    const [across, down] = aspect.split(":").map(Number);
    const off = Math.abs(Math.log(shape / (across / down)));
    if (off < gap) {
      gap = off;
      best = aspect;
    }
  }
  return best;
}

export type Render =
  | { kind: "asis" }
  | { kind: "render"; from: { x: number; y: number; width: number; height: number }; canvas: Size; out: Size };

type PictureGeometry = Pick<Slot, "width" | "height" | "crop" | "pad" | "layout">;

export function formatReferenceSize({ width, height }: Size, language: string): string {
  const format = new Intl.NumberFormat(language);
  return format.format(width) + " × " + format.format(height);
}

function layoutPlan(from: Extract<Render, { kind: "render" }>["from"], layout: Layout, detail: Detail): Render {
  const { kind, target } = layout;
  const [w, h] = ratioOf(reduced(target))!;
  const units = Math.ceil(Math.max(from.width / w, from.height / h));
  const native = kind === "fit" ? target : { width: units * w, height: units * h };
  let out = native;
  if (detail === "normal" && native.width * native.height > REDUCE_PIXELS) {
    const limit = Math.floor(Math.sqrt(REDUCE_PIXELS / (w * h)));
    if (limit > 0) {
      out = { width: limit * w, height: limit * h };
    } else {
      const scale = Math.sqrt(REDUCE_PIXELS / (native.width * native.height));
      out = { width: Math.max(1, Math.floor(native.width * scale)), height: Math.max(1, Math.floor(native.height * scale)) };
    }
  }
  const fit = Math.min(out.width / from.width, out.height / from.height);
  const scale = kind === "fit" ? fit : Math.min(fit, out.width / native.width, out.height / native.height);
  // The renderer uses source-pixel units for its canvas before scaling it to the integer output.
  const canvas = { width: Math.max(from.width, out.width / scale), height: Math.max(from.height, out.height / scale) };
  return { kind: "render", from, canvas, out };
}

export function layoutSize(slot: PictureGeometry, layout: Layout, detail: Detail): Size {
  const plan = renderPlan({ ...slot, layout }, detail);
  return plan.kind === "render" ? plan.out : { width: slot.width, height: slot.height };
}

/**
 * What has to be done to a picture before the model gets it. A work that is not cropped, not set on a canvas
 * and not above the size limit goes as it is; anything else is drawn again and handed over as an input.
 */
export function renderPlan(slot: PictureGeometry, detail: Detail): Render {
  const crop = slot.crop ?? whole();
  const from = {
    x: Math.round(slot.width * crop.x),
    y: Math.round(slot.height * crop.y),
    width: Math.max(1, Math.min(slot.width, Math.round(slot.width * crop.w))),
    height: Math.max(1, Math.min(slot.height, Math.round(slot.height * crop.h))),
  };
  if (slot.layout) return layoutPlan(from, slot.layout, detail);
  let canvas: Size = { width: from.width, height: from.height };
  if (slot.pad) {
    canvas = from.width / from.height < slot.pad
      ? { width: Math.max(from.width, Math.round(from.height * slot.pad)), height: from.height }
      : { width: from.width, height: Math.max(from.height, Math.round(from.width / slot.pad)) };
  }
  const pixels = canvas.width * canvas.height;
  const scale = detail === "full" || pixels <= REDUCE_PIXELS ? 1 : Math.sqrt(REDUCE_PIXELS / pixels);
  const out = scale === 1 ? canvas : { width: Math.max(1, Math.round(canvas.width * scale)), height: Math.max(1, Math.round(canvas.height * scale)) };
  const untouched = slot.crop === null && slot.pad === null && scale === 1;
  return untouched ? { kind: "asis" } : { kind: "render", from, canvas, out };
}

/**
 * How a family of edit models names the picture number `k` (from 1) in the prompt, as its authors and the engine's
 * documents give it. A family absent here has no syntax of its own and gets plain words.
 */
const FAMILY_TAGS: Record<string, (k: number) => string> = {
  "qwen-image-21": (k) => `<image${k}>`,
  "qwen-image-21-turbo": (k) => `<image${k}>`,
  "qwen-image-21-uncensored": (k) => `<image${k}>`,
  "fibo2-dev": (k) => `<image_${k}>`,
  "minimax-h3-image": (k) => `<Picture ${k}>`,
};

/** The name of picture `k` among those sent, in the way the family reads it. */
export function tagOf(k: number, family?: string): string {
  const own = family ? FAMILY_TAGS[family] : undefined;
  return own ? own(k) : `image ${k}`;
}

/** The words that name picture number `k` (from 1) among those sent. */
export function reading(k: number, meaning: Meaning, family?: string): string {
  const name = tagOf(k, family);
  if (meaning === "composition") return `the composition of ${name}`;
  if (meaning === "object") return `the object from ${name}`;
  return name;
}

/** The slots that go to the model, in order. */
export function sendable(slots: Slot[]): Slot[] {
  return slots.filter((slot) => slot.enabled && slot.sent.state === "ready");
}

export function referencesOf(slots: Slot[]): PictureRef[] {
  return sendable(slots).flatMap((slot) => (slot.sent.state === "ready" ? [slot.sent.ref] : []));
}

const TOKEN = /@(\d+)(?![\w])/g;

/** The numbers of the slots the prompt names with `@`. */
export function named(prompt: string): number[] {
  return [...prompt.matchAll(TOKEN)].map((match) => Number(match[1]));
}

/** The prompt with each `@N` turned into the words for the picture's place among those sent. A token that points at nothing sent stays. */
export function worded(prompt: string, slots: Slot[], family?: string): string {
  const order = sendable(slots);
  return prompt.replace(TOKEN, (token, digits: string) => {
    const slot = slots[Number(digits) - 1];
    const at = slot ? order.indexOf(slot) : -1;
    return at < 0 ? token : reading(at + 1, slot.meaning, family);
  });
}

/** The prompt with every `@N` renamed by `map`; a number the map leaves alone stays. */
export function renumbered(prompt: string, map: (number: number) => number): string {
  return prompt.replace(TOKEN, (_token, digits: string) => `@${map(Number(digits))}`);
}

/**
 * Where the pictures of `before` stand in `after`, as a map of the old number to the new one. A picture that
 * is no longer there becomes 0, which names nothing; a number that never named a slot is left alone.
 */
export function orderMap(before: Slot[], after: Slot[]): (number: number) => number {
  return (number) => {
    const slot = before[number - 1];
    if (!slot) return number;
    return after.findIndex((one) => one.id === slot.id) + 1;
  };
}

const ESCAPED = /[.*+?^${}()|[\]\\]/g;

/**
 * Turns the words a model family was given back into `@N`, the reverse of `worded` for the `count` pictures a
 * recipe sent; the meanings the words carried are returned by picture.
 */
export function unworded(prompt: string, count: number, family?: string): { prompt: string; meanings: Meaning[] } {
  const meanings: Meaning[] = Array.from({ length: count }, () => "none");
  if (count === 0) return { prompt, meanings };
  // Earlier Omni recipes used plain "image N". Only read those in the
  // absence of native tags, so prose next to <imageN> stays prose.
  const legacy = family === "qwen-image-21-uncensored" && !/<image[0-9]+>/.test(prompt);
  const names = Array.from({ length: count }, (_, at) => tagOf(at + 1, legacy ? undefined : family));
  const pattern = new RegExp(`(?<!\\w)(the composition of |the object from )?(${names.map((name) => name.replace(ESCAPED, "\\$&")).join("|")})(?!\\d)`, "g");
  const text = prompt.replace(pattern, (all, lead: string | undefined, name: string) => {
    const at = names.indexOf(name);
    if (at < 0) return all;
    if (lead) meanings[at] = lead.startsWith("the composition") ? "composition" : "object";
    return `@${at + 1}`;
  });
  return { prompt: text, meanings };
}

/** The frame of a crop moved (arrow keys) or resized (arrow keys with Shift) by a small step; other keys give null. */
export function nudged(crop: Rect, key: string, resize: boolean): Rect | null {
  const step = 0.02;
  const dx = key === "ArrowRight" ? step : key === "ArrowLeft" ? -step : 0;
  const dy = key === "ArrowDown" ? step : key === "ArrowUp" ? -step : 0;
  if (dx === 0 && dy === 0) return null;
  const next = resize
    ? { ...crop, w: clamp(crop.w + dx, MIN_CROP, 1 - crop.x), h: clamp(crop.h + dy, MIN_CROP, 1 - crop.y) }
    : { ...crop, x: clamp(crop.x + dx, 0, 1 - crop.w), y: clamp(crop.y + dy, 0, 1 - crop.h) };
  return next.x === crop.x && next.y === crop.y && next.w === crop.w && next.h === crop.h ? null : next;
}

/** Where to put the whole picture inside a square frame so the cropped part fills it (cover); percents of the frame. */
export function cropFrame(crop: Rect, width: number, height: number): { width: string; height: string; left: string; top: string } | null {
  if (width <= 0 || height <= 0) return null;
  const part = { w: crop.w * width, h: crop.h * height };
  const scale = Math.max(1 / part.w, 1 / part.h);
  const pct = (value: number) => `${value * 100}%`;
  return {
    width: pct(width * scale),
    height: pct(height * scale),
    left: pct((1 - part.w * scale) / 2 - crop.x * width * scale),
    top: pct((1 - part.h * scale) / 2 - crop.y * height * scale),
  };
}

/** Why a picture cannot be added now (the words), or null when it can: the model must take references and have a place free. */
export function addVerdict(model: Pick<ModelCard, "caps"> | undefined, slots: Slot[]): Words | null {
  if (!model) return { key: "create.refs.limit.nomodel" };
  const limit = limitOf(model.caps);
  if (limit === 0) return { key: "create.refs.limit.none" };
  if (slots.filter((slot) => slot.enabled).length >= limit) return { key: "create.refs.limit.full", values: { limit } };
  return null;
}

const FAILURES: Record<string, ParseKeys> = {
  picture_gone: "create.refs.problem.gone",
  canvas_unavailable: "create.refs.problem.canvas",
  canvas_not_encoded: "create.refs.problem.encoded",
};

/** The text that says what happened to a reference that failed and what to do, for the code it failed with. */
export function failureKey(code: string): ParseKeys {
  return FAILURES[code] ?? "create.refs.problem.failed";
}

/** Numbers named in the prompt that point at no slot or at a slot that is off. */
export function dangling(prompt: string, slots: Slot[]): number[] {
  return [...new Set(named(prompt))].filter((number) => !slots[number - 1]?.enabled);
}

export type Mention = { from: number; to: number; query: string };

/** The `@` word under the caret, when the caret stands at its end. */
export function mentionAt(text: string, caret: number): Mention | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)@(\w*)$/.exec(before);
  if (!match) return null;
  return { from: caret - match[2].length - 1, to: caret, query: match[2] };
}

/** The slots a mention offers: those whose number starts with what was typed after `@`. */
export function offered(slots: Slot[], query: string): number[] {
  return slots.map((_, at) => at + 1).filter((number) => String(number).startsWith(query));
}

export function withMention(text: string, mention: Mention, number: number): { text: string; caret: number } {
  const tail = text.slice(mention.to);
  const inserted = `@${number}${tail.startsWith(" ") ? "" : " "}`;
  return { text: text.slice(0, mention.from) + inserted + tail, caret: mention.from + inserted.length };
}

/** The slot at `at` moved one place earlier (-1) or later (+1); out of range leaves the order. */
export function moved<T>(items: T[], at: number, step: -1 | 1): T[] {
  const to = at + step;
  if (at < 0 || at >= items.length || to < 0 || to >= items.length) return items;
  const next = items.slice();
  [next[at], next[to]] = [next[to], next[at]];
  return next;
}

/** How many enabled slots a model of `limit` pictures cannot take; a limit of 0 cuts none, the model takes none. */
export function cutCount(slots: Slot[], limit: number): number {
  if (limit <= 0) return 0;
  return Math.max(0, slots.filter((slot) => slot.enabled).length - limit);
}

/**
 * The slots in line with a model that takes `limit` references: the later enabled ones go off when there are too many,
 * and the ones a model switch turned off come back, in order, while there is room.
 */
export function followLimit(slots: Slot[], limit: number): { slots: Slot[]; off: Slot[]; back: Slot[] } {
  const off: Slot[] = [];
  const back: Slot[] = [];
  let on = slots.filter((slot) => slot.enabled).length;
  const next = slots.map((slot) => {
    if (slot.enabled) return slot;
    if (!slot.autoOff || on >= limit) return slot;
    on += 1;
    back.push(slot);
    const woken: Slot = { ...slot, enabled: true };
    delete woken.autoOff;
    return woken;
  });
  let seen = 0;
  const trimmed = next.map((slot) => {
    if (!slot.enabled || ++seen <= limit) return slot;
    off.push(slot);
    return { ...slot, enabled: false, autoOff: true };
  });
  return { slots: trimmed, off, back };
}

export function limitOf(caps: { references: number }): number {
  return caps.references;
}

/** The aspect whose size has the shape of a picture (within the tolerance of `sameShape`), the closest one when several do. */
export function aspectOfShape(shape: number, sizeOf: (aspect: Aspect) => Size): Aspect | null {
  let best: Aspect | null = null;
  let gap = Infinity;
  for (const aspect of ASPECTS) {
    const size = sizeOf(aspect);
    const own = size.width / size.height;
    if (!sameShape(shape, own)) continue;
    const off = Math.abs(Math.log(shape / own));
    if (off < gap) {
      gap = off;
      best = aspect;
    }
  }
  return best;
}

/** Whether a paste into the prompt field is taken as a picture: only when the clipboard carries no text to paste. */
export function pasteIsPicture(inField: boolean, hasText: boolean, pictures: number): boolean {
  return pictures > 0 && !(inField && hasText);
}

export type ProblemNote = {
  id: string;
  key: ParseKeys;
  values?: Record<string, string | number>;
  fix?: { key: ParseKeys; values?: Record<string, string | number>; kind: "off" | "first" | "retry"; slot?: string };
  /** Not a fault: the picture is on its way, so the line is drawn quietly. */
  quiet?: boolean;
};

/** What stops a launch with these references; every note is one a click can mend or the words say how. */
export function problemList(slots: Slot[], limit: number | undefined, prompt: string): ProblemNote[] {
  const notes: ProblemNote[] = [];
  const on = slots.filter((slot) => slot.enabled);
  if (limit !== undefined && on.length > 0) {
    if (limit === 0) {
      notes.push({ id: "references.none", key: "create.refs.problem.none", fix: { key: "create.refs.fix.off", kind: "off" } });
    } else if (on.length > limit) {
      notes.push({ id: "references.many", key: "create.refs.problem.many", values: { on: on.length, limit }, fix: { key: "create.refs.fix.first", values: { limit }, kind: "first" } });
    }
  }
  slots.forEach((slot, at) => {
    if (!slot.enabled) return;
    if (slot.sent.state === "failed") {
      notes.push({ id: `references.failed.${slot.id}`, key: failureKey(slot.sent.code), values: { n: at + 1, code: slot.sent.code }, fix: { key: "create.refs.fix.retry", kind: "retry", slot: slot.id } });
    } else if (slot.sent.state === "pending") {
      notes.push({ id: `references.pending.${slot.id}`, key: "create.refs.problem.pending", values: { n: at + 1 }, quiet: true });
    }
  });
  for (const number of dangling(prompt, slots)) {
    notes.push({ id: `references.token.${number}`, key: number === 0 ? "create.refs.problem.removedToken" : "create.refs.problem.token", values: { n: number } });
  }
  return notes;
}
