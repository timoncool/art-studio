import type { ParseKeys, TFunction } from "i18next";
import { ArtError, type Asset, type Work } from "../../lib/art";

/** Pair identifiers shared by the thumbnail badges, strip controls and picker. */
export const COMPARE_SIDES = { primary: "A", secondary: "B" } as const;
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

/** A problem the person is told about in words of the window: the key of its text and what the text names. */
export class ViewerError extends Error {
  key: ParseKeys;
  values: Record<string, string | number>;
  constructor(key: ParseKeys, values: Record<string, string | number> = {}) {
    super(key);
    this.name = "ViewerError";
    this.key = key;
    this.values = values;
  }
}

/** The words for a failure: a known problem by its own text, anything else as an unexpected one, the cause kept in the console. */
export function reasonOf(error: unknown, t: TFunction): string {
  if (error instanceof ViewerError) return t(error.key, error.values);
  if (error instanceof ArtError) return error.message;
  if (error instanceof TypeError) return t("viewer.error.network");
  console.warn("[viewer] unexpected failure:", error);
  return t("viewer.error.unexpected");
}

/** Whether two pictures have the same shape, so one can stand for the other pixel by pixel. */
export function sameShape(aw: number, ah: number, bw: number, bh: number, tolerance = 0.01): boolean {
  if (!(aw > 0 && ah > 0 && bw > 0 && bh > 0)) return false;
  return Math.abs(aw / ah - bw / bh) <= (aw / ah) * tolerance;
}

export type PngTexts = { text: Record<string, string>; compressed: string[] };

/** The text chunks of a PNG by keyword, and the keywords of the chunks that are compressed and so not read. */
export function pngText(bytes: Uint8Array): PngTexts {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 8 || signature.some((value, at) => bytes[at] !== value)) throw new ViewerError("viewer.error.notPng");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const latin = new TextDecoder("latin1");
  const utf8 = new TextDecoder("utf-8");
  const found: Record<string, string> = {};
  const compressed: string[] = [];
  let at = 8;
  while (at + 8 <= bytes.length) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const start = at + 8;
    if (start + size > bytes.length) throw new ViewerError("viewer.error.cutOff", { chunk: type });
    const body = bytes.subarray(start, start + size);
    if (type === "tEXt") {
      const zero = body.indexOf(0);
      if (zero > 0) found[latin.decode(body.subarray(0, zero))] = latin.decode(body.subarray(zero + 1));
    } else if (type === "iTXt") {
      const zero = body.indexOf(0);
      if (zero > 0) {
        const keyword = latin.decode(body.subarray(0, zero));
        if (body[zero + 1] !== 0) {
          compressed.push(keyword);
        } else {
          const tagEnd = body.indexOf(0, zero + 3);
          const translatedEnd = tagEnd < 0 ? -1 : body.indexOf(0, tagEnd + 1);
          if (translatedEnd >= 0) found[keyword] = utf8.decode(body.subarray(translatedEnd + 1));
        }
      }
    } else if (type === "IDAT") {
      break;
    }
    at = start + size + 4;
  }
  return { text: found, compressed };
}

export type AppliedRow =
  | { key: "model" | "family" | "engine" | "place" | "hash" | "size" | "seed" | "steps" | "guidance" | "sampler" | "scheduler" | "loras" | "time" | "cost"; value: string }
  | { key: "peak"; value: number; source: "engine" | "process" | "card" };
export type AppliedKey = AppliedRow["key"];

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const finite = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : null);
const word = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** The values the engine says it really worked with, from the work's record; a value it did not report has no row. */
export function appliedRows(work: Work, assets: readonly Pick<Asset, "id" | "name" | "file">[] = []): AppliedRow[] {
  const rows: AppliedRow[] = [];
  const add = (key: Exclude<AppliedKey, "peak">, value: string | null) => { if (value !== null) rows.push({ key, value }); };
  const settings = record(work.origin.settings) ?? {};
  const resolved = record(settings.resolved) ?? {};
  const sample = record(resolved.sample_params) ?? {};
  const guidance = record(sample.guidance);
  add("model", word(work.origin.model));
  add("family", word(work.origin.family));
  add("engine", word(work.origin.engine) ? `${work.origin.engine} ${work.origin.engine_version}`.trim() : null);
  add("place", word(work.origin.place));
  add("hash", word(settings.model_hash) ?? word(record(settings.models)?.model_hash));
  if (work.width > 0 && work.height > 0) add("size", `${work.width} × ${work.height}`);
  add("seed", finite(work.origin.seed) !== null ? String(finite(work.origin.seed)) : null);
  const steps = finite(sample.sample_steps) ?? finite(settings.steps);
  add("steps", steps !== null && steps > 0 ? String(steps) : null);
  const scale = finite(guidance?.txt_cfg) ?? finite(settings.cfg_scale);
  add("guidance", scale !== null ? String(scale) : null);
  add("sampler", word(sample.sample_method) ?? word(settings.sampler));
  add("scheduler", word(sample.scheduler) ?? word(settings.scheduler));
  const fromResolved = Array.isArray(resolved.loras)
    ? resolved.loras.flatMap((one) => {
      const lora = record(one);
      const path = word(lora?.path);
      return path ? [{ name: path, weight: finite(lora?.multiplier) }] : [];
    })
    : [];
  const fromAdapter = Array.isArray(settings.loras)
    ? settings.loras.flatMap((one) => {
      const lora = record(one);
      const file = word(lora?.file);
      return file ? [{ name: file, weight: finite(lora?.weight) }] : [];
    })
    : [];
  const used = fromResolved.length ? fromResolved : fromAdapter;
  const loras = used.map(({ name, weight }, index) => {
    // Different adapters ship as pytorch_lora_weights.safetensors. Require both
    // the recipe asset id and the reported file before displaying a title.
    const ref = work.recipe?.loras?.length === used.length ? work.recipe.loras[index] : undefined;
    const file = name.split(/[\\/]/).pop() || name;
    const asset = ref && assets.find(a => a.id === ref.asset && a.file.split("/").pop() === file);
    const label = asset?.name || file;
    return weight === null ? label : label + " × " + Number(weight.toFixed(4));
  });
  add("loras", loras.length ? loras.join(", ") : null);
  const total = work.timings.load_ms + work.timings.steps_ms + work.timings.decode_ms;
  const paid = finite(settings.actual_microusd);
  if (paid !== null && Number.isSafeInteger(paid) && paid >= 0) add("cost", String(paid));
  add("time", total > 0 ? `${(total / 1000).toFixed(1)} s` : null);
  const { peak_vram_bytes: bytes, peak_source: source } = settings;
  if (work.origin.place === "local" && typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0
    && (source === "engine" || source === "process" || source === "card")) {
    rows.push({ key: "peak", value: bytes, source });
  }
  return rows;
}
