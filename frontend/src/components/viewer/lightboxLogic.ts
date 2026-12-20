import { art, type PreviewFrame, type WorkSummary } from "../../lib/art";
import { keysOf } from "../../lib/keyStore";
import { comboOf, type KeyLike } from "../../lib/shortcuts";
import type { TaskView, UnitView } from "../create/createStore";

export const MAX_ZOOM = 8;
export const NOTCH = 1.2;
const PINCH_RATE = 0.01;
const AT_FIT = 1.005;
const AT_ACTUAL = 0.005;

/** Free space kept around a fitted picture inside the area: the toolbar's row on top, a margin elsewhere. */
export type Room = { top: number; right: number; bottom: number; left: number };
const NO_ROOM: Room = { top: 0, right: 0, bottom: 0, left: 0 };
export const ROOM: Room = { top: 56, right: 24, bottom: 24, left: 24 };

export type KeyAction =
  | "prev" | "next" | "zoomIn" | "zoomOut" | "fit" | "actual" | "panel" | "compare" | "strip" | "upscale"
  | "repeatAll" | "repeatNoSeed" | "repeatPrompt" | "repeatSeed" | "repeatSize";

const VIEWER_KEYS: readonly (readonly [string, KeyAction])[] = [
  ["viewer-prev", "prev"], ["viewer-next", "next"], ["viewer-zoom-in", "zoomIn"], ["viewer-zoom-out", "zoomOut"], ["viewer-fit", "fit"],
  ["viewer-actual", "actual"], ["viewer-panel", "panel"], ["viewer-compare", "compare"], ["viewer-strip", "strip"], ["viewer-upscale", "upscale"],
  ["viewer-repeat-all", "repeatAll"], ["viewer-repeat-no-seed", "repeatNoSeed"], ["viewer-repeat-prompt", "repeatPrompt"],
  ["viewer-repeat-seed", "repeatSeed"], ["viewer-repeat-size", "repeatSize"],
];

// The keys that type "+" and "-" with Shift on a US layout also zoom.
const SAME_KEY: Record<string, string> = { "=": "+", _: "-" };

function viewerPressed(event: KeyLike, id: string): boolean {
  const combo = comboOf(event);
  if (combo === null) return false;
  const keys = keysOf(id);
  return keys.includes(combo) || keys.includes(SAME_KEY[combo] ?? "");
}

/** Whether the key is the one held to show the original. */
export const isOriginalKey = (event: KeyLike) => viewerPressed(event, "viewer-original");

/** The viewer's action for a key event by the keys of the viewer area now, or null. */
export function keyAction(event: KeyLike): KeyAction | null {
  return VIEWER_KEYS.find(([id]) => viewerPressed(event, id))?.[1] ?? null;
}

/** What the lightbox shows of a picture; every field but the file and its size may be absent. */
export type LightboxItem = {
  id: string;
  prompt: string;
  input?: string;
  detectorLevel?: number;
  model?: string;
  width: number;
  height: number;
  steps?: number;
  seed?: number;
  guidance?: number;
  sampler?: string;
  scheduler?: string;
  /** Unix seconds. */
  created?: number;
  /** The batch the picture belongs to; neighbours with the same group are variants of one batch. */
  group?: string | null;
  /** A picture that is not a work of the library: its address on a site, and a smaller copy for the strip. */
  remote?: { file: string; thumb: string };
};

export type FactKey = "model" | "size" | "steps" | "seed" | "guidance" | "sampler" | "scheduler" | "made";
export type FactRow = { key: FactKey; value: string };

/** The address of the picture's file. */
export const fileOf = (item: LightboxItem) => item.remote?.file ?? art.fileUrl(item.id);

export type PreviewItem = PreviewFrame & { jobId: string; id: string };
export type CompareItem = LightboxItem | PreviewItem;

export function itemOfPreview(jobId: string, frame: PreviewFrame): PreviewItem {
  return { ...frame, jobId, id: JSON.stringify([jobId, frame.frame, frame.width, frame.height]) };
}

export const compareFileOf = (item: CompareItem) => "jobId" in item ? art.previewUrl(item.jobId, item.frame) : item.input ? art.inputUrl(item.input) : fileOf(item);

export function itemOfWork(work: WorkSummary): LightboxItem {
  return { id: work.id, prompt: work.prompt, model: work.model, width: work.width, height: work.height, seed: work.seed, created: work.created_at, group: work.task, detectorLevel: work.detector_level };
}

export function itemOfUnit(task: TaskView, unit: UnitView, work: string): LightboxItem {
  return {
    id: work, prompt: task.prompt, model: task.model, width: unit.size.width, height: unit.size.height, group: task.id,
    seed: unit.seed, steps: unit.steps > 0 ? unit.steps : undefined,
  };
}

/** The finished pictures of a task, in the order of its units. */
export function itemsOfTask(task: TaskView): LightboxItem[] {
  return task.units.flatMap((unit) => (unit.work ? [itemOfUnit(task, unit, unit.work)] : []));
}

/** Indexes of the pictures before and after `index`; null at the ends or when the index is not a picture. */
export function neighbours(index: number, count: number): { prev: number | null; next: number | null } {
  if (index < 0 || index >= count) return { prev: null, next: null };
  return { prev: index > 0 ? index - 1 : null, next: index < count - 1 ? index + 1 : null };
}

/** The scale at which the whole picture shows in the area; never above 1, so a small picture is not enlarged. */
export function fitScale(width: number, height: number, areaWidth: number, areaHeight: number, room: Room = NO_ROOM): number {
  const innerWidth = areaWidth - room.left - room.right;
  const innerHeight = areaHeight - room.top - room.bottom;
  if (!(width > 0 && height > 0 && innerWidth > 0 && innerHeight > 0)) return 1;
  return Math.min(1, innerWidth / width, innerHeight / height);
}

const clampZoom = (value: number, fit: number, max: number) => Math.min(max, Math.max(Math.min(fit, max), value));

/** One zoom step in or out (direction 1 or -1), kept between the fitted scale and `max`. */
export function nextZoom(current: number, direction: 1 | -1, fit: number, max = MAX_ZOOM): number {
  return clampZoom(direction > 0 ? current * NOTCH : current / NOTCH, fit, max);
}

/** The scale after a wheel event: a mouse notch (deltaY 100 in pixels) is one step; a touchpad pinch is finer. */
export function wheelZoom(current: number, deltaY: number, pinch: boolean, fit: number, max = MAX_ZOOM): number {
  const exponent = pinch ? -deltaY * PINCH_RATE : (-deltaY / 100) * Math.log(NOTCH);
  return clampZoom(current * Math.exp(exponent), fit, max);
}

/** Where a double click or the zoom button goes: fitted when the picture is already enlarged, else to real pixels. */
export function toggleTarget(scale: number, fit: number): "fit" | "actual" {
  if (scale <= fit * AT_FIT || scale < 1 - AT_ACTUAL) return "actual";
  return "fit";
}

/** The offset of the picture along one axis that keeps it inside the area, or centred when it is smaller. */
export function clampPan(offset: number, scaledSize: number, areaSize: number, before = 0, after = 0): number {
  const inner = areaSize - before - after;
  if (scaledSize <= areaSize) {
    const blend = scaledSize <= inner || areaSize <= inner ? 0 : (scaledSize - inner) / (areaSize - inner);
    return before * (1 - blend) + (inner - scaledSize) / 2 * (1 - blend) + ((areaSize - scaledSize) / 2) * blend;
  }
  return Math.min(0, Math.max(areaSize - scaledSize, offset));
}

/** The offset along one axis after zooming from `from` to `to` with the point at `cursor` kept under the cursor. */
export function zoomAround(offset: number, cursor: number, from: number, to: number, size: number, areaSize: number, before = 0, after = 0): number {
  return clampPan(cursor - (cursor - offset) * (to / from), size * to, areaSize, before, after);
}

/** The offset along one axis that puts `point` (a position inside the picture, in its own pixels) in the middle. */
export function centerOn(point: number, scale: number, size: number, areaSize: number, before = 0, after = 0): number {
  return clampPan(areaSize / 2 - point * scale, size * scale, areaSize, before, after);
}

/** The facts the panel lists, in order; a fact the picture does not carry has no row. */
export function factRows(item: LightboxItem, formatDate: (seconds: number) => string): FactRow[] {
  const rows: FactRow[] = [];
  if (item.model) rows.push({ key: "model", value: item.model });
  if (item.width > 0 && item.height > 0) rows.push({ key: "size", value: `${item.width} × ${item.height}` });
  if (item.steps !== undefined && item.steps > 0) rows.push({ key: "steps", value: String(item.steps) });
  if (item.seed !== undefined && Number.isFinite(item.seed)) rows.push({ key: "seed", value: String(item.seed) });
  if (item.guidance !== undefined && Number.isFinite(item.guidance)) rows.push({ key: "guidance", value: String(item.guidance) });
  if (item.sampler) rows.push({ key: "sampler", value: item.sampler });
  if (item.scheduler) rows.push({ key: "scheduler", value: item.scheduler });
  if (item.created !== undefined && Number.isFinite(item.created)) rows.push({ key: "made", value: formatDate(item.created) });
  return rows;
}
