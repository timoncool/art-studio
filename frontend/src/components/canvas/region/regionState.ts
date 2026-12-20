import { create } from "zustand";
import { ApiError, JobCancelledError } from "../../../lib/api";
import { art, type ModelCard, type Sides, type Size, type SizeRule } from "../../../lib/art";
import { acceptsSeed } from "../../create/cloudChoices";
import { ratioOf } from "../../create/form/size";
import { useCanvas } from "../canvasStore";
import type { CanvasHost } from "../canvasTypes";
import type { GeneratedSource } from "../generatedLayer";
import { layerCoverage } from "./layerCoverage";
import {
  coverage, maskPng, outcome, pixels, regionApi, requireSize, surface,
  type Area, type Bounds, type CompositeStamp, type ExtendRun, type Host, type LaunchReceipt, type Operation, type Point, type Progress,
  type RegionRun, type Review, type Run, type Ticket, type VisionAsk, type VisionPoint,
  type VisionPort, type VisionResult,
} from "./regionApi";

export const DEFAULT_AREA: Readonly<Area> = { expansion: 4, blend: 25, softness: 0, context: "auto", each_area: false };
export const MAX_BAND = 256;
export const MAX_FRAME_SIDE = 8192;
export const MAX_FRAME_PIXELS = 16 * 1024 * 1024;

// Keep this grid aligned with plan_areas in region/pipeline.rs. The patch
// aspect is only known on the server, which can reduce oversized requests.
function patchGrid(size: SizeRule) {
  const step = Math.max(1, size.multiple);
  const min = Math.ceil(Math.max(1, size.min_side) / step) * step;
  const pixels = Math.min(MAX_FRAME_PIXELS, size.max_pixels || MAX_FRAME_PIXELS);
  const max = Math.floor(Math.min(size.max_side, MAX_FRAME_SIDE, pixels / min) / step) * step;
  return { step, min, max };
}

export function areaForModel(area: Area, model: ModelCard): Area {
  const side = area.target_long_side;
  if (side === undefined) return area;
  const { step, min, max } = patchGrid(model.size);
  if (Number.isInteger(side) && side >= min && side <= max && side % step === 0 &&
      (model.place !== "cloud" || patchSizes(model).sides.includes(side))) return area;
  const next = { ...area };
  delete next.target_long_side;
  return next;
}

export function patchSizes(model: ModelCard, current?: number) {
  const { step, min, max } = patchGrid(model.size);
  const native = Math.max(model.defaults.width, model.defaults.height, step);
  if (model.place === "cloud") {
    const sizes = model.params?.find(p => p.key === "resolution")?.choices ?? [];
    const sides = sizes.map(s => s.endsWith("K") ? Number(s.slice(0, -1)) * 1024 : Number(s))
      .filter(n => Number.isInteger(n) && n >= min && n <= max && n % step === 0);
    return { native, sides };
  }
  const common = [min, 512, 768, 1024, 1280, 1536, 2048, 3072, 4096, max, native];
  if (current !== undefined) common.push(current);
  const sides = common.map(n => Math.round(n / step) * step).filter(n => n >= min && n <= max);
  return { native, sides: [...new Set(sides)].sort((a, b) => a - b) };
}

export const band = (area: Area) => area.expansion + Math.max(area.blend, 3 * area.softness + 8);
export const fullBounds = (size: Size): Bounds => ({ x: 0, y: 0, width: size.width, height: size.height });
const sameSize = (a: Size, b: Size) => a.width === b.width && a.height === b.height;
export type RegionHost = Host & Partial<Pick<CanvasHost, "readCompositeStamp">>;

export function requireSourceStamp(expected: CompositeStamp, live: CompositeStamp | null | undefined) {
  if (!live || live.incarnation !== expected.incarnation || live.generation !== expected.generation || !sameSize(expected, live)) {
    throw new ApiError("source_changed", "");
  }
}

export function defaultOperation(kind: "whole" | "object" | "area" | "empty", words: string, outside: boolean): Operation {
  if (outside) return "extend";
  if (kind === "empty") return "fill";
  if (kind === "whole" || words.trim()) return "edit";
  return kind === "object" ? "remove" : "fill";
}

export const sides = ["left", "right", "top", "bottom"] as const;
export function frameSides(size: Size, frame: Bounds): Sides {
  return { left: 0 - frame.x, top: 0 - frame.y, right: frame.x + frame.width - size.width, bottom: frame.y + frame.height - size.height };
}

export function frameBounds(size: Size, extend: Sides): Bounds {
  return {
    x: 0 - extend.left, y: 0 - extend.top,
    width: size.width + extend.left + extend.right, height: size.height + extend.top + extend.bottom,
  };
}

export function moveFrameEdge(
  size: Size, margins: Sides, side: keyof Sides, grid: SizeRule | undefined,
  motion: { drag: number } | { nudge: 1 | -1 },
): Sides {
  const horizontal = side === "left" || side === "right";
  const frame = frameBounds(size, margins);
  const total = horizontal ? frame.width : frame.height;
  const fixed = total - margins[side];
  const cross = horizontal ? frame.height : frame.width;
  const step = Math.max(1, grid?.multiple ?? 1);
  // A margin of zero is always reachable, including on an off-grid source.
  // Model alignment is a submission constraint, never a reason to crop the original.
  if ("drag" in motion && motion.drag === 0) return margins;
  if ("drag" in motion && motion.drag <= -margins[side]) {
    return { ...margins, [side]: 0 };
  }
  const min = Math.ceil(Math.max(fixed, grid?.min_side ?? 1) / step);
  const max = Math.floor(Math.min(MAX_FRAME_SIDE, grid?.max_side ?? MAX_FRAME_SIDE,
    Math.min(MAX_FRAME_PIXELS, grid?.max_pixels ?? MAX_FRAME_PIXELS) / cross) / step);
  const position = total / step;
  if ("nudge" in motion && motion.nudge < 0 && (min > max || Math.ceil(position) <= min)) {
    return { ...margins, [side]: 0 };
  }
  if (min > max) return margins;
  const next = "drag" in motion ? Math.round((total + motion.drag) / step) :
    motion.nudge > 0 ? Math.floor(position) + 1 : Math.ceil(position) - 1;
  return { ...margins, [side]: Math.min(max, Math.max(min, next)) * step - fixed };
}

export function frameFits(frame: Bounds, model: ModelCard): boolean {
  const { width, height } = frame;
  const { min_side, max_side, max_pixels, multiple } = model.size;
  return width >= min_side && height >= min_side && width <= Math.min(max_side, MAX_FRAME_SIDE) &&
    height <= Math.min(max_side, MAX_FRAME_SIDE) && width * height <= Math.min(max_pixels, MAX_FRAME_PIXELS) &&
    width % multiple === 0 && height % multiple === 0;
}

export function frameForAspect(size: Size, ratio: string, model: ModelCard): Bounds {
  const pair = ratioOf(ratio);
  if (!pair) throw new ApiError("frame_invalid", "");
  const [across, down] = pair;
  const aspect = across / down;
  const { multiple: step, min_side, max_side } = model.size;
  if (!Number.isInteger(step) || step <= 0) throw new ApiError("frame_invalid", "");
  const minWidth = Math.max(size.width, min_side);
  const minHeight = Math.max(size.height, min_side);
  const maxSide = Math.min(MAX_FRAME_SIDE, max_side);
  for (let height = Math.ceil(minHeight / step) * step; height <= maxSide; height += step) {
    const widthOnGrid = (height / step) * aspect;
    const rounded = Math.round(widthOnGrid);
    const width = rounded * step;
    if (width > maxSide) break;
    // Allow floating-point noise, not a different proportion caused by grid rounding.
    if (width < minWidth || Math.abs(widthOnGrid - rounded) > 2 * Number.EPSILON * widthOnGrid) continue;
    const extraWidth = width - size.width;
    const extraHeight = height - size.height;
    if (extraWidth === 0 && extraHeight === 0) continue;
    const left = Math.floor(extraWidth / 2), top = Math.floor(extraHeight / 2);
    const frame = frameBounds(size, { left, top, right: extraWidth - left, bottom: extraHeight - top });
    if (frameFits(frame, model)) return frame;
    break;
  }
  throw new ApiError("frame_invalid", "");
}

export function resizeFor(size: Size, frame: Bounds): ExtendRun["resize"] {
  const extend = frameSides(size, frame);
  const values = Object.values(extend);
  if (!values.every((value) => Number.isInteger(value) && value >= 0) || !values.some((value) => value > 0) ||
      frame.width > MAX_FRAME_SIDE || frame.height > MAX_FRAME_SIDE || frame.width * frame.height > MAX_FRAME_PIXELS) {
    throw new ApiError("frame_invalid", "");
  }
  return { width: frame.width, height: frame.height, offsetX: extend.left, offsetY: extend.top };
}

export type Reason = "chooseModel" | "modelUnavailable" | "unsupported" | "frameInvalid" | "needPrompt" | "sourceMissing" | "areaLimit" | "needSelection";
export function regionMethod(caps: ModelCard["caps"]) {
  if (caps.mask === "native") return "native_mask";
  if (caps.refine) return "img2img";
  if (caps.edit_by_words && caps.references >= 1) return "marked_reference";
  if (caps.create && caps.references >= 1) return "reference_only";
  return null;
}

export function inpaintReady(card: ModelCard) {
  if (card.place === "cloud") return card.id.startsWith("cloud:openrouter:") && card.caps.edit_by_words
    && card.caps.references > 0 && !card.unavailable;
  if (card.place !== "local" || card.unavailable ||
    card.model_parts?.missing.some(part => part.requirement !== "optional" || part.reason === "saved_choice_unavailable")) return false;
  const method = regionMethod(card.caps);
  return !!method && !(method === "img2img" && (card.caps.max_refine_strength ?? 1) <= 0)
    && !(card.caps.required_reference && method === "native_mask")
    && !(card.caps.required_mask && method !== "native_mask");
}

/** Resolve once before submission. Never try another model in response to a failed job. */
export function inpaintChoice(cards: ModelCard[], selected: string | null, manual = "") {
  if (manual) return cards.find(card => card.id === manual && (card.place === "local" || inpaintReady(card)));
  const ready = cards.filter(inpaintReady);
  const current = ready.find(card => card.id === selected);
  if (current?.inpaint === "dedicated") return current;
  const dedicated = ready.filter(card => card.inpaint === "dedicated");
  return dedicated.find(card => card.family === "fibo2-edit-turbo")
    ?? dedicated.find(card => card.family === "fibo2-dev")
    ?? dedicated[0] ?? current ?? ready.find(card => card.inpaint === "latent") ?? ready[0];
}

// Only the reference routes use a verb-specific instruction. Native masks
// and img2img pass the same local prompt, except for background removal.
export function usesLocalPrompt(model?: ModelCard) {
  const method = model && regionMethod(model.caps);
  return method === "native_mask" || method === "img2img";
}

export function effectiveOperation(requested: Operation, model: ModelCard | undefined, words: string): Operation {
  if (requested === "remove" || requested === "refine" || requested === "replace" ||
    requested === "extend" || !usesLocalPrompt(model)) return requested;
  return words.trim() ? "edit" : "fill";
}

export const MAX_CONTEXT_PADDING = 2048;

// A preset only sets the editing intent, denoise and mask neighbourhood.
// Keep the chosen model, prompt, render size, seed, sampling and area split.
export function regionPreset(operation: Operation, area: Area): Partial<Draft> {
  const base = { ...area, ...DEFAULT_AREA, each_area: area.each_area };
  delete base.context_padding;
  switch (operation) {
    case "refine":
      return { operation, strength: 0.5, area: { ...base, expansion: 0, blend: 8, context: "selection_bounds", context_padding: 64 } };
    case "replace":
    case "add":
      return { operation, strength: 0.95, area: { ...base, expansion: 6, blend: 16, context: "selection_bounds", context_padding: 128 } };
    case "remove":
      return { operation, strength: 1, area: { ...base, expansion: 8, blend: 24 } };
    default:
      return { operation, strength: initialState.draft.strength, area: base };
  }
}

export function operationReason(operation: Operation, model: ModelCard | undefined, prompt: string, outside: boolean, frame: Bounds | null): Reason | null {
  if (!model) return "chooseModel";
  if (model.unavailable) return "modelUnavailable";
  const native = model.caps.mask === "native";
  if (outside) {
    if (!native || operation !== "extend") return "unsupported";
    return frame && frameFits(frame, model) ? null : "frameInvalid";
  }
  if (operation === "extend" || !inpaintReady(model)) return "unsupported";
  if (["add", "replace", "edit"].includes(operation) && !prompt.trim()) return "needPrompt";
  return null;
}

export function summarizeMask(mask: Uint8Array, size: Size): { bounds: Bounds; areas: number } | null {
  const { width, height } = size;
  // Four-connected labelling with only the current frontier retained. A full-image
  // flood queue alone used 64 MiB at 4096², even for an almost empty selection.
  const row = new Uint32Array(width);
  const parent = new Uint32Array(width + 2);
  const dense = new Uint32Array(width + 2);
  const root = (label: number) => {
    while (parent[label] !== label) {
      parent[label] = parent[parent[label]];
      label = parent[label];
    }
    return label;
  };
  let left = width, top = height, right = -1, bottom = -1, areas = 0, next = 0;
  for (let y = 0; y < height; y++) {
    let previous = 0;
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) {
        row[x] = previous = 0;
        continue;
      }
      const above = root(row[x]);
      if (!previous && !above) {
        previous = ++next;
        parent[previous] = previous;
        areas++;
      } else if (!previous) previous = above;
      else if (above && previous !== above) {
        parent[above] = previous;
        areas--;
      }
      row[x] = previous;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = y;
    }
    dense.fill(0, 0, next + 1);
    next = 0;
    for (let x = 0; x < width; x++) {
      if (!row[x]) continue;
      const label = root(row[x]);
      if (!dense[label]) dense[label] = ++next;
      row[x] = dense[label];
    }
    for (let id = 1; id <= next; id++) parent[id] = id;
  }
  return areas ? { bounds: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }, areas } : null;
}

export function regionBarPosition(view: Size, bar: Size, offset: Point, anchor?: Bounds) {
  const maxX = Math.max(0, view.width - bar.width);
  const maxY = Math.max(0, view.height - bar.height);
  // The canvas is the starting position only. Dragging is limited by the window.
  const originX = anchor ? Math.max(0, Math.min(maxX, anchor.x + (anchor.width - bar.width) / 2)) : maxX / 2;
  const originY = Math.max(0, Math.min(maxY, (anchor ? anchor.y + anchor.height - bar.height : maxY) - 12));
  const left = Math.max(0, Math.min(originX + offset.x, maxX));
  const top = Math.max(0, Math.min(originY + offset.y, maxY));
  return { left, top, offset: { x: left - originX, y: top - originY } };
}

export function boxBetween(a: Point, b: Point): Bounds {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.abs(a.x - b.x) + 1, height: Math.abs(a.y - b.y) + 1 };
}

export function smartPrompt(source_work: string, previous: VisionAsk | null, point: Point, shift: boolean, alt: boolean, box?: Bounds): VisionAsk {
  if (box) return { source_work, box };
  const label: VisionPoint["label"] = alt ? "negative" : "positive";
  const next = { ...point, label };
  if ((shift || alt) && previous?.source_work === source_work) {
    const points = previous.points ? previous.points.filter((p) => p.x !== point.x || p.y !== point.y).concat(next) : [next];
    if (!previous.box && !points.some((item) => item.label === "positive")) throw new ApiError("need_positive", "");
    return { source_work, box: previous.box, points };
  }
  if (alt) throw new ApiError("need_positive", "");
  return { source_work, points: [next] };
}

export function visionRequests() {
  let active: AbortController | null = null;
  return {
    cancel() { active?.abort(); active = null; },
    async run<T>(ask: (signal: AbortSignal) => Promise<T>, show: (result: T) => void, fail: (error: unknown) => void) {
      active?.abort();
      const controller = new AbortController();
      const { signal } = controller;
      active = controller;
      try {
        const answer = await ask(signal);
        if (!signal.aborted) show(answer);
      } catch (error) {
        if (!signal.aborted) fail(error);
      } finally {
        if (active === controller) active = null;
      }
    },
  };
}

export async function visionMask(port: VisionPort, answer: VisionResult, size: Size, signal: AbortSignal) {
  signal.throwIfAborted();
  requireSize(answer, size);
  if (answer.union_input_id === null) return null;
  if (!answer.masks.length || answer.masks.some(({ bounds: box }) =>
    !Object.values(box).every(Number.isInteger) || box.x < 0 || box.y < 0 ||
    box.width <= 0 || box.height <= 0 || box.x + box.width > size.width || box.y + box.height > size.height)) {
    throw new ApiError("result_invalid", "");
  }
  return port.input(answer.union_input_id, signal);
}

export async function registeredMask(port: VisionPort, answer: VisionResult, size: Size, signal: AbortSignal) {
  const mask = await visionMask(port, answer, size, signal);
  if (mask === null) return null;
  signal.throwIfAborted();
  const pixelsOfMask = await maskCoverage(mask, size);
  signal.throwIfAborted();
  const summary = summarizeMask(pixelsOfMask, size);
  if (!summary) throw new ApiError("region_empty_selection", "");
  const boxes = answer.masks.map((item) => item.bounds);
  const x = Math.min(...boxes.map((box) => box.x)), y = Math.min(...boxes.map((box) => box.y));
  const width = Math.max(...boxes.map((box) => box.x + box.width)) - x;
  const height = Math.max(...boxes.map((box) => box.y + box.height)) - y;
  return { selection: { mask, bounds: { x, y, width, height }, areas: summary.areas }, instances: boxes.length, boxes };
}

const decodedMasks = new WeakMap<Blob, Size & { data: Promise<Uint8Array> }>();

export function maskCoverage(mask: Blob, size: Size) {
  const cached = decodedMasks.get(mask);
  if (cached && cached.width === size.width && cached.height === size.height) return cached.data;
  const data = pixels(mask, size).then(coverage);
  decodedMasks.set(mask, { width: size.width, height: size.height, data });
  void data.catch(() => { if (decodedMasks.get(mask)?.data === data) decodedMasks.delete(mask); });
  return data;
}

/** One active decoder, one replaceable pending position. Invalidation does not free the server's inference slot. */
export function hoverRequests() {
  type Request = { ask: (signal: AbortSignal) => Promise<Blob | null>; show: (image: Blob | null) => void; fail: (error: unknown) => void };
  let current: Request | null = null;
  let active: AbortController | null = null;
  let target: Point | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  async function drain() {
    if (active) return;
    try {
      while (current) {
        const item: Request = current;
        try {
          active = new AbortController();
          const image = await item.ask(active.signal);
          if (current === item) item.show(image);
        } catch (error) {
          if (current === item) {
            target = null;
            item.fail(error);
          }
        } finally {
          if (current === item) current = null;
        }
      }
    } finally {
      active = null;
    }
  }
  function supersede() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    current = null;
    target = null;
  }
  function run(ask: Request["ask"], show: Request["show"], fail: Request["fail"]) {
    current = { ask, show, fail };
    return drain();
  }
  return {
    cancel() {
      supersede();
      active?.abort();
    },
    run,
    schedule(at: Point, ask: Request["ask"], show: Request["show"], fail: Request["fail"]) {
      if (target?.x === at.x && target.y === at.y) return;
      // Suppress stale paint immediately, but let one in-flight inference drain while moving.
      supersede();
      target = at;
      show(null);
      timer = setTimeout(() => {
        timer = null;
        void run(ask, show, fail);
      }, 100);
    },
  };
}

export function maskAlpha(cover: Uint8Array, width: number, data: Uint8ClampedArray) {
  const end = cover.length - width * 2;
  for (let i = 0; i < cover.length; i++) {
    if (!cover[i]) continue;
    const x = i % width;
    const edge = x < 2 || x >= width - 2 || i < width * 2 || i >= end ||
      !cover[i - 1] || !cover[i + 1] || !cover[i - width] || !cover[i + width] ||
      !cover[i - 2] || !cover[i + 2] || !cover[i - width * 2] || !cover[i + width * 2];
    data[4 * i + 3] = edge ? 255 : 100;
  }
}

const verifiedAlpha = new WeakMap<Host["doc"], Uint8Array | null>();

/** Canvas documents are immutable; an edit gets a new document identity. */
export async function hasVisiblePixels(host: Host, layerId: string, selection: Blob) {
  const { doc } = host;
  const alpha = verifiedAlpha.get(doc);
  const mask = await maskCoverage(selection, doc);
  if (alpha === null) return mask.some(Boolean);
  if (alpha) return mask.some((value, i) => !!value && !!alpha[i]);
  const layer = await pixels(await host.layerPixels(layerId), doc);
  return mask.some((value, i) => !!value && !!layer.data[4 * i + 3]);
}

export async function verifySource(host: Host, signal: AbortSignal): Promise<string> {
  const { doc } = host;
  if (!doc.sourceWork) throw new ApiError("source_missing", "");
  const visible = doc.layers.filter((layer) => layer.visible && layer.opacity > 0);
  const base = visible[0];
  if (visible.length !== 1 || base.kind !== "raster" || base.x !== 0 || base.y !== 0 || base.opacity !== 1 ||
      (base.meta.blend !== undefined && base.meta.blend !== "normal") || typeof base.meta.parentId === "string") {
    throw new ApiError("source_changed", "");
  }
  const [library, layer] = await Promise.all([
    regionApi.file(doc.sourceWork, signal), host.layerPixels(base.id),
  ]);
  const [source, local] = await Promise.all([pixels(library, doc), pixels(layer, doc)]);
  signal.throwIfAborted();
  let alpha: Uint8Array | null = null;
  for (let i = 0; i < source.data.length; i++) {
    if (source.data[i] !== local.data[i]) throw new ApiError("source_changed", "");
    if ((i & 3) === 3 && !source.data[i]) {
      alpha ??= new Uint8Array(doc.width * doc.height).fill(255);
      alpha[i >> 2] = 0;
    }
  }
  verifiedAlpha.set(doc, alpha);
  return doc.sourceWork;
}

export type LayerMaskSource = { layerId: string; incarnation: string };
type RememberedRegionRun = Omit<RegionRun, "composite" | "checkComposite"> & { composite?: never };
type LayerMaskRun = Omit<RememberedRegionRun, "mask"> & { layerMask: LayerMaskSource };
type RememberedExtendRun = Omit<ExtendRun, "composite" | "checkComposite"> & { composite?: never };
export type RepeatableRun = RememberedExtendRun | RememberedRegionRun | LayerMaskRun;

function activeCanvasTab(host: Host) {
  const { active, tabs } = useCanvas.getState();
  const tab = active ? tabs[active] : undefined;
  return tab && tab.doc.id === host.doc.id && tab.doc.pid === host.doc.pid && tab.doc.sourceWork === host.doc.sourceWork
    && !tab.transitioning && !tab.painting && !tab.pendingStroke ? tab : undefined;
}

function eligibleLayer(tab: ReturnType<typeof activeCanvasTab>, id: string | null) {
  return tab?.layers.find(layer => layer.id === id && layer.editable && layer.node.kind === "layer"
    && (layer.kind === "raster" || layer.kind === "text" || layer.kind === "stroke"));
}

export function activeLayerMaskSource(host: Host): LayerMaskSource | null {
  const tab = activeCanvasTab(host);
  const layer = eligibleLayer(tab, host.activeLayerId);
  return tab && layer ? { layerId: layer.id, incarnation: tab.incarnation } : null;
}

export function layerMaskName(host: Host, source: LayerMaskSource): string | undefined {
  const tab = activeCanvasTab(host);
  return tab?.incarnation === source.incarnation ? eligibleLayer(tab, source.layerId)?.name : undefined;
}

export function watchLayerMask(host: Host, source: LayerMaskSource, controller: AbortController) {
  const tab = activeCanvasTab(host);
  const layer = eligibleLayer(tab, source.layerId);
  const changed = () => new ApiError("source_changed", "");
  if (!tab || !layer || tab.incarnation !== source.incarnation) throw changed();
  const { signal } = controller;
  const { doc } = tab;
  const { id, x, y } = layer;
  const current = () => {
    const live = activeCanvasTab(host);
    return live?.incarnation === tab.incarnation && live.generation === tab.generation
      && live.doc.frame === doc.frame && eligibleLayer(live, source.layerId) !== undefined;
  };
  const check = () => {
    signal.throwIfAborted();
    if (!current()) throw changed();
  };
  const dispose = useCanvas.subscribe(() => { if (!current()) controller.abort(changed()); });
  async function read(): Promise<Uint8Array> {
    check();
    const png = await host.layerPixels(id);
    check();
    const bitmap = await createImageBitmap(png);
    try {
      check();
      const { width, height } = bitmap;
      // Guard the decode-to-RGBA allocation before drawing an oversized layer.
      if (width < 1 || height < 1 || width > 32768 || height > 32768 || width * height > 32 * 1024 * 1024) {
        throw new ApiError("area_limits", "");
      }
      const canvas = surface(bitmap);
      canvas.drawImage(bitmap, 0, 0);
      const rgba = canvas.getImageData(0, 0, width, height).data;
      return layerCoverage({ x, y, width, height, rgba }, doc);
    } finally {
      bitmap.close();
    }
  }
  return { host: { ...host, doc, selection: null }, source, read, dispose };
}

export function rememberRun(run: Run, layerMask?: LayerMaskSource): RepeatableRun {
  if (run.kind === "extend") {
    const { kind, source_work, pid, recipe, size, bounds, resize, compositeStamp, sourceHead } = run;
    return { kind, source_work, pid, recipe, size, bounds, resize, compositeStamp, sourceHead };
  }
  const { kind, source_work, pid, operation, options, area, size, bounds, sourceHead } = run;
  const remembered = { kind, source_work, pid, operation, options, area, size, bounds,
    ...(run.compositeStamp ? { compositeStamp: run.compositeStamp } : {}), ...(sourceHead ? { sourceHead } : {}) };
  if (layerMask) return { ...remembered, layerMask };
  return { ...remembered, mask: run.mask, ...(run.point ? { point: run.point } : {}) };
}

function validStamp(stamp: CompositeStamp, size: Size): boolean {
  return sameSize(stamp, size) && typeof stamp.incarnation === "string" && stamp.incarnation.length > 0 &&
    Number.isSafeInteger(stamp.generation) && stamp.generation >= 0;
}

async function verifyImageSize(blob: Blob, size: Size, signal: AbortSignal) {
  const bitmap = await createImageBitmap(blob);
  try {
    signal.throwIfAborted();
    requireSize(bitmap, size);
  } finally {
    bitmap.close();
  }
}

export async function captureRegionSource(host: Host, signal: AbortSignal, allowResizedCanvas = false) {
  signal.throwIfAborted();
  const { doc } = host;
  if (!host.captureComposite) throw new ApiError("source_changed", "");
  if (!doc.sourceWork) throw new ApiError("source_missing", "");
  if (doc.width > MAX_FRAME_SIDE || doc.height > MAX_FRAME_SIDE || doc.width * doc.height > MAX_FRAME_PIXELS) {
    throw new ApiError("area_limits", "");
  }
  const source = await regionApi.work(doc.sourceWork);
  signal.throwIfAborted();
  if (source.id !== doc.sourceWork) throw new ApiError("source_changed", "");
  if (!allowResizedCanvas) requireSize(source, doc);
  const { png, stamp, sourceHead, checkCurrent } = await host.captureComposite();
  signal.throwIfAborted();
  if (!validStamp(stamp, doc)) throw new ApiError("source_changed", "");
  if (sourceHead && (sourceHead.pid !== doc.pid || sourceHead.docId !== doc.id || !sameSize(sourceHead, doc))) {
    throw new ApiError("source_changed", "");
  }
  const compositeStamp = Object.freeze({ ...stamp });
  if (!png.size || png.type !== "image/png") throw new ApiError("result_invalid", "");
  await verifyImageSize(png, doc, signal);
  signal.throwIfAborted();
  checkCurrent?.();
  return {
    source_work: doc.sourceWork, composite: png, compositeStamp,
    ...(sourceHead ? { sourceHead, checkComposite: checkCurrent } : {}),
  };
}

export async function prepareRun(
  host: Host, operation: Operation, options: RegionRun["options"] & { extendContext?: number }, area: Area,
  frame: Bounds | null, useWholeImage: boolean, signal: AbortSignal, readLayerMask?: () => Promise<Uint8Array>,
): Promise<Run> {
  signal.throwIfAborted();
  const { doc, selection } = host;
  if (!frame && !selection && !useWholeImage && !readLayerMask) throw new ApiError("region_empty_selection", "");
  const size = { width: doc.width, height: doc.height };
  if (frame) {
    const resize = resizeFor(size, frame);
    const source = host.captureComposite ? await captureRegionSource(host, signal, true)
      : { source_work: await verifySource(host, signal) };
    const extend = frameSides(size, frame);
    const context = options.extendContext !== undefined && Object.values(extend).filter(v => v > 0).length === 1
      ? { extend_context: options.extendContext } : {};
    const { model, prompt, steps, seed, guidance, sampler, scheduler, raw } = options;
    return {
      kind: "extend", ...source, pid: doc.pid, size, bounds: frame, resize,
      recipe: { model, operation: "extend", prompt, steps, seed, guidance, sampler, scheduler, raw,
        source: { work: source.source_work }, extend, ...context },
    };
  }
  if (band(area) > MAX_BAND || size.width > MAX_FRAME_SIDE || size.height > MAX_FRAME_SIDE || size.width * size.height > MAX_FRAME_PIXELS) {
    throw new ApiError("area_limits", "");
  }
  const source = host.captureComposite ? await captureRegionSource(host, signal) : { source_work: await verifySource(host, signal) };
  signal.throwIfAborted();
  const mask = readLayerMask ? await readLayerMask()
    : selection ? await maskCoverage(selection.mask, size) : new Uint8Array(size.width * size.height).fill(255);
  signal.throwIfAborted();
  const summary = summarizeMask(mask, size);
  if (!summary) throw new ApiError("region_empty_selection", "");
  const each_area = area.each_area && summary.areas >= 2;
  if (each_area && summary.areas > 8) throw new ApiError("area_limits", "");
  let point = -1;
  if (operation === "remove") {
    const { x, y, width, height } = summary.bounds;
    const cx = x + (width - 1) / 2;
    const cy = y + (height - 1) / 2;
    let best = Infinity;
    for (let row = y; row < y + height; row++) {
      for (let col = x; col < x + width; col++) {
        const index = row * size.width + col;
        if (!mask[index]) continue;
        const distance = (row - cy) ** 2 + (col - cx) ** 2;
        if (distance < best) {
          best = distance;
          point = index;
        }
      }
    }
  }
  const encoded = await maskPng(size, mask);
  signal.throwIfAborted();
  return {
    kind: "region", ...source, pid: doc.pid, operation, options, area: { ...area, each_area }, size,
    bounds: readLayerMask ? summary.bounds : selection?.bounds ?? fullBounds(size), mask: encoded,
    ...(point >= 0 ? { point: [point % size.width, Math.floor(point / size.width)] } : {}),
  };
}

type Sampling = { steps?: number; guidance?: number; seed?: number };

/** Use the same snapshot for the local and main launchers. Never pass a previous model's overrides. */
export function regionSampling(model: ModelCard, draft: Draft): Sampling {
  const overrides = draft.sampling;
  if (overrides?.model !== model.id) return {};
  const { steps, guidance, seed } = overrides;
  if (model.place === "cloud") return acceptsSeed(model) && seed !== undefined ? { seed } : {};
  return {
    ...(steps !== undefined && { steps }),
    ...(model.defaults.guidance != null && guidance !== undefined && { guidance }),
    ...(seed !== undefined && { seed }),
  };
}

export type Draft = {
  sampling?: Sampling & { model: string };
  area: Area; words: string; operation: Operation | null; model: string; frameModel?: string; strength: number;
  collapsed: boolean; offset: Point;
};
export type Staged = {
  id: string; source: string; status: "accepted" | "to_check"; bounds: Bounds;
  size: Size; run: RepeatableRun | null; review: Review | null;
  sourceStamp?: CompositeStamp;
  receipt?: Readonly<{ workId: string; launch: LaunchReceipt }>;
};
type Pending = { run: RepeatableRun; ticket: Ticket; remaining: string[]; sourceStamp?: CompositeStamp };
type DocState = {
  cards?: ModelCard[];
  draft: Draft; staged: Staged[]; waiting: Pending | null; progress: Progress | null; preparing: boolean;
  error: unknown; last: RepeatableRun | null; cancelled: boolean; stopping: boolean;
  discarding: Record<string, () => boolean>; requireSelection: boolean;
};
export const initialState: DocState = {
  draft: { area: DEFAULT_AREA, words: "", operation: null, model: "", strength: 0.65, collapsed: false, offset: { x: 0, y: 0 } },
  staged: [], waiting: null, progress: null, preparing: false, error: null, last: null, cancelled: false,
  stopping: false, discarding: {}, requireSelection: false,
};
export const useRegion = create<{
  documents: Record<string, DocState>;
  patch: (key: string, patch: Partial<DocState>) => void;
  stage: (key: string, item: Staged) => void;
}>((set) => ({
  documents: {},
  patch: (key, patch) => set((state) => ({
    documents: { ...state.documents, [key]: { ...(state.documents[key] ?? initialState), ...patch } },
  })),
  stage: (key, item) => set((state) => {
    const doc = state.documents[key] ?? initialState;
    const existing = doc.staged.find(({ id }) => id === item.id);
    if (existing && (existing.run || !item.run)) return state;
    const staged = existing ? doc.staged.map((candidate) => candidate === existing ? item : candidate) : [...doc.staged, item];
    return { documents: { ...state.documents, [key]: { ...doc, staged } } };
  }),
}));

export async function stageJob(key: string, pending: Pending, signal: AbortSignal): Promise<void> {
  const { patch, stage } = useRegion.getState();
  let remaining = pending.remaining;
  let failureCode: string | undefined;
  try {
    const launch = pending.ticket.receipt;
    if (pending.run.sourceHead && !launch) throw new ApiError("result_invalid", "");
    if (launch && (launch.kind !== pending.run.kind || launch.head !== pending.run.sourceHead ||
        launch.stamp !== pending.run.compositeStamp ||
        (launch.kind === "extend" ? launch.task : null) !== pending.ticket.task ||
        new Set(remaining).size !== remaining.length || remaining.some((job) => !pending.ticket.jobs.includes(job)))) {
      throw new ApiError("result_invalid", "");
    }
    for (const job of pending.remaining) {
      const value = await regionApi.watch(job, (progress) => {
        if (progress.type === "error") failureCode = progress.details?.code;
        if (!signal.aborted) patch(key, { progress });
      }, signal);
      signal.throwIfAborted();
      const result = outcome(value, pending.run);
      const review = result.attempts.at(-1);
      const failed = review?.checks.find((check) => !check.passed);
      stage(key, {
        id: result.work, source: pending.run.source_work, status: result.status, size: pending.run.size,
        bounds: pending.run.bounds, run: pending.run,
        review: review && failed ? { step: review.step, check: failed.name, value: failed.value, limit: failed.limit } : null,
        ...(pending.sourceStamp ? { sourceStamp: pending.sourceStamp } : {}),
        ...(launch ? { receipt: { workId: result.work, launch } } : {}),
      });
      remaining = remaining.slice(1);
      patch(key, { waiting: remaining.length ? { ...pending, remaining } : null, progress: null, stopping: false });
    }
  } catch (error) {
    if (signal.aborted) return;
    const cancelled = error instanceof JobCancelledError;
    patch(key, {
      waiting: null, progress: null, stopping: false, cancelled,
      error: cancelled ? null : failureCode && error instanceof Error ? new ApiError(failureCode, error.message) : error,
    });
  }
}

export async function insertResult(host: RegionHost, staged: Staged, name: string, hidden: boolean, signal: AbortSignal, current: () => RegionHost): Promise<string> {
  signal.throwIfAborted();
  if (staged.status !== "accepted") throw new ApiError("review_no_candidate", "");
  // A staged full-size image must never cover edits made after its immutable input was chosen.
  if (staged.source !== host.doc.sourceWork || !sameSize(host.doc, staged.size)) throw new ApiError("source_changed", "");
  const stamp = staged.run?.compositeStamp;
  if (stamp && (!host.acceptComposite || !validStamp(stamp, host.doc) || staged.run?.source_work !== staged.source)) {
    throw new ApiError("source_changed", "");
  }
  const launch = staged.receipt?.launch;
  if (staged.run?.sourceHead && !launch) throw new ApiError("result_invalid", "");
  if (launch && (!stamp || launch.stamp !== stamp || launch.kind !== staged.run?.kind ||
      launch.head !== staged.run.sourceHead || launch.head.pid !== host.doc.pid || launch.head.docId !== host.doc.id ||
      !sameSize(launch.head, host.doc))) throw new ApiError("source_changed", "");
  const checkCurrent = () => {
    const live = current();
    if (live.doc.layers.some((layer) => layer.meta.regionWork === staged.id)) throw new ApiError("result_invalid", "");
    if (live.doc !== host.doc) throw new ApiError("source_changed", "");
    if (staged.sourceStamp) requireSourceStamp(staged.sourceStamp, live.readCompositeStamp?.());
    else if (stamp && live.readCompositeStamp) requireSourceStamp(stamp, live.readCompositeStamp());
    if (staged.run && "layerMask" in staged.run && layerMaskName(live, staged.run.layerMask) === undefined) {
      throw new ApiError("source_changed", "");
    }
    return live;
  };
  checkCurrent();
  const source = staged.source;
  const work = await regionApi.work(staged.id);
  signal.throwIfAborted();
  checkCurrent();
  if (work.id !== staged.id || work.parent?.work !== source || work.id === source) throw new ApiError("result_invalid", "");
  const resize = staged.run?.kind === "extend" ? staged.run.resize : undefined;
  const recipeSource = work.recipe?.source;
  const recordedExtend = recipeSource?.input && "preserve_alpha" in recipeSource && recipeSource.preserve_alpha === true;
  if ((recordedExtend || work.recipe?.source_input) && !stamp) throw new ApiError("source_changed", "");
  if (stamp && (resize ? !recordedExtend || recipeSource.of !== source : !work.recipe?.source_input)) {
    throw new ApiError("result_invalid", "");
  }
  let generatedSource: GeneratedSource | undefined;
  if (launch) {
    const seed = work.origin?.seed;
    if (staged.receipt?.workId !== work.id || work.project !== launch.head.pid ||
        typeof seed !== "number" || !Number.isSafeInteger(seed) || seed < 0 ||
        launch.source.sha256 !== launch.head.compositeSha256) throw new ApiError("result_invalid", "");
    if (launch.kind === "extend") {
      if (work.task !== launch.task || work.operation !== "extend" || work.recipe.model !== launch.submitted.model ||
          recipeSource?.input !== launch.source.id || launch.submitted.source?.input !== launch.source.id ||
          launch.submitted.source.of !== source) throw new ApiError("result_invalid", "");
    } else if (work.operation !== launch.submitted.operation || work.recipe.model !== launch.submitted.options.model ||
        work.recipe.source_input !== launch.source.id || launch.submitted.source_input !== launch.source.id ||
        work.recipe.mask_input !== launch.mask.id || launch.submitted.mask_input !== launch.mask.id ||
        launch.submitted.source_work !== source) throw new ApiError("result_invalid", "");
    generatedSource = {
      version: 1, workId: work.id, recipe: { ...work.recipe, seed },
      sourceHeads: [launch.head], mediaIds: { source: launch.source, ...(launch.kind === "region" ? { mask: launch.mask } : {}) },
    };
  }
  if (!stamp) {
    await verifySource(host, signal);
    checkCurrent();
  }
  requireSize(work, resize ?? staged.size);
  const blob = await regionApi.file(staged.id, signal);
  signal.throwIfAborted();
  await verifyImageSize(blob, resize ?? staged.size, signal);
  signal.throwIfAborted();
  const live = checkCurrent();
  const draft = {
    name, png: blob.slice(0, blob.size, "image/png"), workId: staged.id, visible: !hidden,
    meta: {
      sourceWork: source, regionWork: staged.id, bounds: staged.bounds, status: staged.status,
      ...(generatedSource ? { generatedSource } : {}),
    },
  };
  if (stamp) {
    if (!live.acceptComposite) throw new ApiError("source_changed", "");
    return resize ? live.acceptComposite(stamp, draft, signal, { resize }) : live.acceptComposite(stamp, draft, signal);
  }
  const top = host.doc.layers.at(-1)?.id;
  return host.addLayer({ ...draft, kind: "region", x: 0, y: 0 }, { above: top, resize });
}

export const DISCARD_MS = 8000;
export function deferDiscard(id: string, source: string, done: () => void, failed: (error: unknown) => void) {
  if (id === source) throw new ApiError("result_invalid", "");
  let waiting = true;
  const timer = setTimeout(() => {
    waiting = false;
    void art.deleteWork(id).then(done, failed);
  }, DISCARD_MS);
  return () => {
    if (!waiting) return false;
    waiting = false;
    clearTimeout(timer);
    return true;
  };
}

export function exactInsertion(before: Host["doc"], after: Host["doc"], id: string, item: Staged): boolean {
  const resize = item.run?.kind === "extend" ? item.run.resize : undefined;
  const composite = Boolean(item.run?.compositeStamp);
  const layer = after.layers.find((layer) => layer.id === id);
  if (before.id !== after.id || before.pid !== after.pid || before.name !== after.name || before.sourceWork !== after.sourceWork ||
      !sameSize(after, resize ?? before) || (!resize && JSON.stringify(before.frame) !== JSON.stringify(after.frame)) ||
      after.layers.length !== before.layers.length + (composite ? 3 : 1) ||
      layer?.meta.regionWork !== item.id) return false;
  if (composite) {
    const [group, result, knockout] = after.layers;
    if (group.id !== id || group.kind !== "group" || group.meta.compositeResult !== true || group.meta.sourceWork !== item.source ||
        group.locked || result.kind !== "region" || result.locked || knockout.kind !== "mask" || !knockout.locked ||
        !result.visible || !knockout.visible || [group, result, knockout].some(({ x, y, opacity }) => x !== 0 || y !== 0 || opacity !== 1)) return false;
  }
  const unchanged = composite ? after.layers.slice(3) : after.layers.filter((layer) => layer.id !== id);
  if (unchanged.length !== before.layers.length) return false;
  return before.layers.every((layer, i) => unchanged[i].id === layer.id &&
    unchanged[i].x === layer.x + (resize?.offsetX ?? 0) && unchanged[i].y === layer.y + (resize?.offsetY ?? 0) &&
    unchanged[i].visible === layer.visible && unchanged[i].opacity === layer.opacity &&
    unchanged[i].locked === layer.locked && unchanged[i].name === layer.name && unchanged[i].kind === layer.kind &&
    JSON.stringify(unchanged[i].meta) === JSON.stringify(layer.meta));
}
