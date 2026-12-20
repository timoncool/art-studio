import { api, ApiError, BASE, coded, WINDOW_ID } from "../../../lib/api";
import { art, type Size } from "../../../lib/art";
import { drawing, encodePng } from "../canvasPixels";
import type { Point } from "../canvasTypes";
import type { StoredText, TextDraft, TextRecipe, TextSession } from "./adjustState";

export type TextMaskSpec = Size & Point & {
  text: string; box_width: number; font: { family: string }; size: number; weight: number;
  italic: boolean; align: "left" | "center" | "right"; letter_spacing: number; line_spacing: number;
  outline_px: number; opacity: number; wider_px: number;
};
type TextSnapshot = Point & { png: Blob; meta: { text: StoredText } };
type Placement = { insert: "above"; layer_id: string; hide_on_accept: true };
type Derivative = Size & { work: string };
export type RefineOptions = { model: string; prompt: string; strength: number };
export type StagedTextResult = { session: TextSession; placement: Placement; derivative: Derivative; png: Blob };

const error = (code: string) => new ApiError(code, "");
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const isJobId = (value: unknown): value is string => isId(value) && /^[a-zA-Z0-9_-]+$/.test(value);
const matchesSize = (actual: Record<string, unknown> | Size, expected: Size) =>
  actual.width === expected.width && actual.height === expected.height;
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];

export function maskSpec(doc: Size, draft: TextDraft): TextMaskSpec {
  const { style } = draft;
  return {
    width: doc.width, height: doc.height, text: draft.text, x: Math.round(draft.anchor.x), y: Math.round(draft.anchor.y),
    box_width: draft.boxWidth, font: { family: style.family }, size: style.size, weight: style.weight,
    italic: style.italic, align: style.align, letter_spacing: style.tracking, line_spacing: style.lineSpacing,
    outline_px: style.outline, opacity: style.opacity, wider_px: 0,
  };
}

async function post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(BASE + path, {
    method: "POST", headers: { "Content-Type": "application/json", "x-art-window": WINDOW_ID },
    body: JSON.stringify(body), signal,
  });
  const value = await coded<unknown>(response);
  signal?.throwIfAborted();
  return value;
}

export async function fontFamilies(signal: AbortSignal): Promise<string[]> {
  const response = await fetch(BASE + "/text/fonts", {
    method: "GET", headers: { Accept: "application/json", "x-art-window": WINDOW_ID }, signal,
  });
  const catalog = await coded<unknown>(response);
  signal.throwIfAborted();
  if (!record(catalog) || !Array.isArray(catalog.families) || !catalog.families.every(isId)) {
    throw error("adjust_bad_reply");
  }
  return [...new Set(catalog.families)];
}

async function readPng(url: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(url, { signal, headers: { "x-art-window": WINDOW_ID } });
  if (!response.ok) return coded<never>(response);
  const png = await response.blob();
  const signature = new Uint8Array(await png.slice(0, pngSignature.length).arrayBuffer());
  signal.throwIfAborted();
  if (png.type !== "image/png" || png.size <= pngSignature.length
    || !pngSignature.every((byte, i) => signature[i] === byte)) throw error("adjust_bad_reply");
  return png;
}

export async function textMask(spec: TextMaskSpec, signal: AbortSignal): Promise<Blob> {
  const result = await post("/text/mask", spec, signal);
  if (!record(result) || !isId(result.input_id) || !matchesSize(result, spec)) throw error("adjust_bad_reply");
  return readPng(art.inputUrl(result.input_id), signal);
}

export function recolourCoverage(rgba: Uint8ClampedArray, width: number, colour: string) {
  if (!/^#[\da-f]{6}$/i.test(colour)) throw error("text_mask_invalid");
  const red = parseInt(colour.slice(1, 3), 16);
  const green = parseInt(colour.slice(3, 5), 16);
  const blue = parseInt(colour.slice(5, 7), 16);
  let left = width, top = rgba.length / (width * 4), right = -1, bottom = -1;
  for (let index = 0; index < rgba.length; index += 4) {
    const alpha = rgba[index];
    if (alpha !== 0) {
      const pixel = index / 4;
      const x = pixel % width, y = Math.floor(pixel / width);
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
    rgba[index] = alpha === 0 ? 0 : red;
    rgba[index + 1] = alpha === 0 ? 0 : green;
    rgba[index + 2] = alpha === 0 ? 0 : blue;
    rgba[index + 3] = alpha;
  }
  if (right < left) throw error("text_mask_empty");
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

async function bitmap(png: Blob, signal: AbortSignal): Promise<ImageBitmap> {
  signal.throwIfAborted();
  const image = await createImageBitmap(png, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  if (signal.aborted) {
    image.close();
    signal.throwIfAborted();
  }
  return image;
}

export async function textSnapshot(mask: Blob, recipe: TextRecipe, spec: TextMaskSpec, signal: AbortSignal): Promise<TextSnapshot> {
  const image = await bitmap(mask, signal);
  try {
    if (!matchesSize(image, spec)) throw error("adjust_bad_reply");
    const context = drawing(image.width, image.height);
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, image.width, image.height);
    const ink = recolourCoverage(data.data, image.width, recipe.style.colour);
    const cropped = drawing(ink.width, ink.height);
    cropped.putImageData(data, -ink.x, -ink.y);
    const png = await encodePng(cropped.canvas);
    signal.throwIfAborted();
    const stored: StoredText = {
      text: recipe.text, boxWidth: recipe.boxWidth, style: { ...recipe.style },
      ...(recipe.boxHeight ? { boxHeight: recipe.boxHeight } : {}),
      anchorOffset: { x: spec.x - ink.x, y: spec.y - ink.y },
    };
    return { png, x: ink.x, y: ink.y, meta: { text: stored } };
  } finally {
    image.close();
  }
}

export async function stageText(session: TextSession, draft: TextDraft): Promise<TextSnapshot> {
  await session.ready();
  const spec = maskSpec(session.tab.doc, draft);
  const coverage = await textMask(spec, session.signal);
  session.check();
  const snapshot = await textSnapshot(coverage, draft, spec, session.signal);
  session.check();
  return snapshot;
}

export function applyText(session: TextSession, snapshot: TextSnapshot): Promise<number> {
  const name = snapshot.meta.text.text.trim().replace(/\s+/g, " ").slice(0, 64);
  return session.commit((state, tab) => {
    if (session.layerId === null) return state.addLayer(tab.key, { ...snapshot, name, kind: "text" }).generation;
    const original = tab.layers.find(layer => layer.id === session.layerId)?.meta.text as StoredText | undefined;
    const text = { ...original, ...snapshot.meta.text };
    return state.patchLayer(tab.key, session.layerId, { ...snapshot, name, meta: { text } });
  });
}

export async function verifyTextSource(doc: TextSession["tab"]["doc"], signal: AbortSignal): Promise<string> {
  const source = doc.sourceWork;
  if (!source) throw error("text_source_incompatible");
  const work = await art.work(source);
  signal.throwIfAborted();
  if (work.id !== source || work.project && work.project !== doc.pid || !matchesSize(work, doc)) {
    throw error("text_source_incompatible");
  }
  return source;
}

export async function stageTextRefinement(session: TextSession, draft: TextDraft, options: RefineOptions): Promise<StagedTextResult[]> {
  const { layerId, signal, tab: { doc } } = session;
  if (!layerId) throw error("text_source_incompatible");
  await session.ready();
  const source = await verifyTextSource(doc, signal);
  session.check();
  const pending = new Set<string>();
  const watcher = new AbortController();
  const watchSignal = AbortSignal.any([signal, watcher.signal]);
  try {
    // The POST may have enqueued work before the client cancels. Read its receipt to cancel known units.
    const reply = await post("/text/refine", {
      source_work: source, pid: doc.pid, text_layer_id: layerId, text: maskSpec(doc, draft), options,
    });
    if (!record(reply) || !Array.isArray(reply.units)) throw error("adjust_bad_reply");
    for (const unit of reply.units) if (record(unit) && isJobId(unit.job_id)) pending.add(unit.job_id);
    session.check();
    if (!isId(reply.task) || !pending.size || pending.size !== reply.units.length || !record(reply.placement)
      || reply.placement.insert !== "above" || reply.placement.layer_id !== layerId || reply.placement.hide_on_accept !== true) {
      throw error("adjust_bad_reply");
    }
    const placement: Placement = { insert: "above", layer_id: layerId, hide_on_accept: true };
    return await Promise.all([...pending].map(async id => {
      const result = await api.watchJob(id, () => {}, watchSignal);
      pending.delete(id);
      watchSignal.throwIfAborted();
      session.check();
      if (!record(result) || !isId(result.work) || !matchesSize(result, doc)) throw error("text_source_incompatible");
      const derivative = { work: result.work, width: doc.width, height: doc.height };
      const png = await readPng(art.fileUrl(derivative.work), watchSignal);
      const image = await bitmap(png, watchSignal);
      const sameSize = matchesSize(image, doc);
      image.close();
      if (!sameSize) throw error("text_source_incompatible");
      session.check();
      return { session, placement, derivative, png };
    }));
  } catch (cause) {
    watcher.abort();
    const cancellations = await Promise.allSettled([...pending].map(id => api.cancelJob(id)));
    const failed = cancellations.find(outcome => outcome.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    throw cause;
  }
}

export function acceptTextResult(session: TextSession, result: StagedTextResult, name: string): Promise<number> {
  if (result.session !== session || result.placement.layer_id !== session.layerId || !matchesSize(result.derivative, session.tab.doc)) {
    return Promise.reject(error("text_source_incompatible"));
  }
  return session.commit((state, tab) => state.addLayer(tab.key, {
    name, kind: "edit", png: result.png, workId: result.derivative.work,
  }, { above: result.placement.layer_id, hideOnAccept: true }).generation);
}
