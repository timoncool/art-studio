import type { ModelCard, Work } from "../../lib/art";

export const COMPARE_MODES = ["curtain", "flicker", "difference"] as const;
export type CompareMode = (typeof COMPARE_MODES)[number];
export const FLICKER_MS = 700;
export const DIFFERENCE_GAIN = 4;
const STEP = 5;
const BIG_STEP = 20;

/** The divider position, in percent, after a key; null when the key does not move it. */
export function moveDivider(position: number, key: string): number | null {
  const clamp = (value: number) => Math.min(100, Math.max(0, value));
  if (key === "ArrowLeft" || key === "ArrowDown") return clamp(position - STEP);
  if (key === "ArrowRight" || key === "ArrowUp") return clamp(position + STEP);
  if (key === "PageDown") return clamp(position - BIG_STEP);
  if (key === "PageUp") return clamp(position + BIG_STEP);
  if (key === "Home") return 0;
  if (key === "End") return 100;
  return null;
}

/** The divider position, in percent, of a pointer at `x` over a box; an empty box puts it in the middle. */
export function dividerAt(x: number, left: number, width: number): number {
  if (!(width > 0)) return 50;
  return Math.min(100, Math.max(0, ((x - left) / width) * 100));
}

/** The next mode when the compare key is pressed again: the modes go round. */
/** The picture of the pixel difference of two equally sized RGBA buffers, and how many pixels differ at all. */
export function differenceOf(a: Uint8ClampedArray, b: Uint8ClampedArray, gain = 1): { data: Uint8ClampedArray<ArrayBuffer>; changed: number } {
  if (a.length !== b.length || a.length % 4 !== 0) throw new Error(`pictures of different size: ${a.length} and ${b.length} bytes`);
  const data = new Uint8ClampedArray(a.length);
  let changed = 0;
  for (let at = 0; at < a.length; at += 4) {
    const r = Math.abs(a[at] - b[at]);
    const g = Math.abs(a[at + 1] - b[at + 1]);
    const bl = Math.abs(a[at + 2] - b[at + 2]);
    data[at] = r * gain;
    data[at + 1] = g * gain;
    data[at + 2] = bl * gain;
    data[at + 3] = 255;
    if (r + g + bl > 0) changed += 1;
  }
  return { data, changed };
}

/** The text chunks of a PNG by keyword. */
export function pngText(bytes: Uint8Array): Record<string, string> {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 8 || signature.some((value, at) => bytes[at] !== value)) throw new Error("not a PNG file");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const latin = new TextDecoder("latin1");
  const utf8 = new TextDecoder("utf-8");
  const found: Record<string, string> = {};
  let at = 8;
  while (at + 8 <= bytes.length) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const start = at + 8;
    if (start + size > bytes.length) throw new Error(`the ${type} chunk is cut off`);
    const body = bytes.subarray(start, start + size);
    if (type === "tEXt") {
      const zero = body.indexOf(0);
      if (zero > 0) found[latin.decode(body.subarray(0, zero))] = latin.decode(body.subarray(zero + 1));
    } else if (type === "iTXt") {
      const zero = body.indexOf(0);
      if (zero > 0) {
        if (body[zero + 1] !== 0) throw new Error(`the text "${latin.decode(body.subarray(0, zero))}" is compressed`);
        const tagEnd = body.indexOf(0, zero + 3);
        const translatedEnd = tagEnd < 0 ? -1 : body.indexOf(0, tagEnd + 1);
        if (translatedEnd >= 0) found[latin.decode(body.subarray(0, zero))] = utf8.decode(body.subarray(translatedEnd + 1));
      }
    } else if (type === "IDAT") {
      break;
    }
    at = start + size + 4;
  }
  return found;
}

export type AppliedKey = "model" | "family" | "engine" | "place" | "hash" | "size" | "seed" | "steps" | "guidance" | "sampler" | "scheduler" | "loras" | "time";
export type AppliedRow = { key: AppliedKey; value: string };

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const finite = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : null);
const word = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** The values the engine says it really worked with, from the work's record; a value it did not report has no row. */
export function appliedRows(work: Work): AppliedRow[] {
  const rows: AppliedRow[] = [];
  const add = (key: AppliedKey, value: string | null) => { if (value !== null) rows.push({ key, value }); };
  const settings = record(work.origin.settings) ?? {};
  const sample = record(settings.sample_params) ?? {};
  const guidance = record(sample.guidance);
  add("model", word(work.origin.model));
  add("family", word(work.origin.family));
  add("engine", word(work.origin.engine) ? `${work.origin.engine} ${work.origin.engine_version}`.trim() : null);
  add("place", word(work.origin.place));
  add("hash", word(settings.model_hash) ?? word(record(settings.models)?.model_hash));
  if (work.width > 0 && work.height > 0) add("size", `${work.width} × ${work.height}`);
  add("seed", finite(work.origin.seed) !== null ? String(finite(work.origin.seed)) : null);
  const steps = finite(sample.sample_steps);
  add("steps", steps !== null && steps > 0 ? String(steps) : null);
  const scale = finite(guidance?.txt_cfg) ?? finite(sample.cfg_scale);
  add("guidance", scale !== null ? String(scale) : null);
  add("sampler", word(sample.sample_method));
  add("scheduler", word(sample.scheduler));
  const loras = Array.isArray(settings.loras)
    ? settings.loras.flatMap((one) => {
      const lora = record(one);
      const path = word(lora?.path);
      if (!path) return [];
      const multiplier = finite(lora?.multiplier);
      return [multiplier === null ? path : `${path} × ${multiplier}`];
    })
    : [];
  add("loras", loras.length ? loras.join(", ") : null);
  const total = work.timings.load_ms + work.timings.steps_ms + work.timings.decode_ms;
  add("time", total > 0 ? `${(total / 1000).toFixed(1)} s` : null);
  return rows;
}

export type RecallPart = "all" | "noSeed" | "prompt" | "seed" | "size";
export type Recall = { modelId: string | null; prompt: string; negative: string; size: { width: number; height: number } | null; steps: number | null; seed: number | null };

/** What the form takes from a work for one of the repeat commands; null when the work cannot be repeated that way. */
export function recallOfWork(work: Work, part: RecallPart, models: ModelCard[]): Partial<Recall> | null {
  const card = models.find((one) => one.id === work.recipe.model);
  const full: Recall = {
    modelId: card ? card.id : null,
    prompt: work.recipe.prompt ?? work.prompt,
    negative: work.recipe.negative ?? "",
    size: work.width > 0 && work.height > 0 ? { width: work.width, height: work.height } : null,
    steps: work.recipe.steps ?? null,
    seed: finite(work.origin.seed),
  };
  switch (part) {
    case "all": return full;
    case "noSeed": return { ...full, seed: null };
    case "prompt": return { prompt: full.prompt, negative: full.negative };
    case "seed": return full.seed === null ? null : { seed: full.seed };
    case "size": return full.size ? { size: full.size } : null;
  }
}
