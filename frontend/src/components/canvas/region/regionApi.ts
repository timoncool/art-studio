import { paidTask } from "../../../lib/cloudTask";
import { outputHeaders } from "../../../lib/outputFolder";
import { api, ApiError, BASE, coded, WINDOW_ID, type JobEvent } from "../../../lib/api";
import { art, ArtError, type LoraRef, type Recipe, type Size, type Work } from "../../../lib/art";
import i18n from "../../../lib/i18n";
import type { CompositeCapture, CompositeSourceHead, CompositeStamp } from "../canvasTypes";
import { pngSha256, type GeneratedMedia, type GeneratedSource } from "../generatedLayer";

export type Point = { x: number; y: number };
export type Bounds = Point & Size;
export type Selection = { mask: Blob; bounds: Bounds; areas: number };
type Kind = "raster" | "edit" | "stroke" | "mask" | "region" | "text" | "filter" | "group";
type Layer = Point & {
  id: string; name: string; kind: Kind; opacity: number; visible: boolean; locked: boolean;
  meta: Readonly<Record<string, unknown>>;
};
type Document = Size & {
  pid: string; id: string; name: string; sourceWork: string | null; frame: Bounds | null;
  layers: ReadonlyArray<Layer>;
};
type LayerDraft = {
  name: string; kind: Exclude<Kind, "group">; png: Blob; x?: number; y?: number;
  opacity?: number; visible?: boolean; meta?: Record<string, unknown>; workId?: string; parentId?: string;
};
export type { CompositeStamp } from "../canvasTypes";
export type CompositeResultDraft = {
  name: string; png: Blob; workId: string; visible: boolean;
  meta: Record<string, unknown> & { generatedSource?: GeneratedSource };
};
export type Resize = Size & { offsetX: number; offsetY: number };
export type Host = {
  doc: Document; viewport: HTMLElement; selection: Selection | null; tool: string;
  activeLayerId: string | null; temporaryPan: boolean;
  layerPixels(id: string): Promise<Blob>;
  captureComposite?(): Promise<Pick<CompositeCapture, "png" | "stamp"> & Partial<Pick<CompositeCapture, "sourceHead" | "checkCurrent">>>;
  acceptComposite?(stamp: CompositeStamp, draft: CompositeResultDraft, signal?: AbortSignal, options?: { resize?: Resize }): Promise<string>;
  setTool(id: string): void;
  setSelection(value: Selection | null): void;
  toDocument(clientX: number, clientY: number): Point;
  toViewport(point: Point): Point;
  addLayer(draft: LayerDraft, placement?: { above?: string; hideOnAccept?: boolean; resize?: Resize }): Promise<string>;
  undoLastEdit(): Promise<void>;
  setBusy(active: boolean): void;
  setFrame(bounds: Bounds | null): void;
};
export type AddonProps = {
  host: Host;
  slots: { rail: HTMLElement; options: HTMLElement; viewport: HTMLElement; properties: HTMLElement; results: HTMLElement };
};

export type VisionStatus = { backend: "fixture" | "onnx" | "unavailable"; points: boolean; preview?: boolean; text: boolean; background: boolean; depth: boolean };
export type VisionPoint = Point & { label: "positive" | "negative" };
export type VisionAsk = { source_work: string; source_input?: string; points?: VisionPoint[]; box?: Bounds };
export type VisionResult = Size & { masks: { input_id: string; bounds: Bounds }[]; union_input_id: string | null };
type DepthResult = Size & { input_id: string; cached: boolean };
export type VisionPort = {
  status(signal: AbortSignal): Promise<VisionStatus>;
  preview?(ask: VisionAsk, signal: AbortSignal): Promise<Blob | null>;
  select(ask: VisionAsk, signal: AbortSignal): Promise<VisionResult>;
  text(ask: { source_work: string; source_input?: string; text: string }, signal: AbortSignal): Promise<VisionResult>;
  depth(ask: { source_work: string; pid: string }, signal: AbortSignal): Promise<DepthResult>;
  input(id: string, signal: AbortSignal): Promise<Blob>;
};

export const operations = ["fill", "add", "replace", "edit", "remove", "extend", "refine"] as const;
export type Operation = (typeof operations)[number];
export type Area = { expansion: number; blend: number; softness: number; context: "auto" | "selection_bounds" | "whole"; each_area: boolean; context_padding?: number; target_long_side?: number };
export type RegionOptions = {
  model: string; prompt: string; strength: number; negative?: string; steps?: number; seed?: number;
  guidance?: number; sampler?: string; scheduler?: string; loras?: LoraRef[]; raw?: Record<string, unknown>;
};
type Edit = {
  first?: boolean;
  source_work: string; source_input?: string; mask_input: string; pid: string; operation: Operation; options: RegionOptions;
  area: Area; point?: [number, number];
};
type CompositeRun = {
  first?: boolean;
  composite?: Blob; compositeStamp?: CompositeStamp; sourceHead?: CompositeSourceHead; checkComposite?: () => void;
};
export type RegionRun = Omit<Edit, "mask_input" | "source_input"> & CompositeRun & {
  kind: "region"; mask: Blob; size: Size; bounds: Bounds;
};
export type ExtendRun = CompositeRun & {
  kind: "extend"; source_work: string; pid: string; recipe: Recipe; bounds: Bounds; size: Size; resize: Resize;
};
export type Run = RegionRun | ExtendRun;
export type Progress = JobEvent & { step?: number; steps?: number; eta_s?: number; region_step?: string; details?: { code?: string } };
type Check = { name: string; passed: boolean; value: number; limit: number };
type Attempt = { step: string; checks: Check[] };
export type Review = { step: string; check: string; value: number; limit: number };
export type ReviewWork = Work & {
  recipe: Work["recipe"] & { review?: Review; attempts?: Attempt[]; options?: RegionOptions; area?: Area;
    mask_input?: string; source_input?: string; point?: [number, number] };
};
export type Outcome = { work: string; status: "accepted" | "to_check"; attempts: Attempt[] };
type ReceiptInput = Readonly<{ head: CompositeSourceHead; stamp: CompositeStamp; source: GeneratedMedia }>;
export type LaunchReceipt = ReceiptInput & (
  | Readonly<{ kind: "extend"; submitted: Recipe & { project: string }; task: string }>
  | Readonly<{ kind: "region"; submitted: Edit; mask: GeneratedMedia }>
);
export type Ticket = { jobs: string[]; task: string | null; receipt?: LaunchReceipt };

export function regionError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  const code = error instanceof ApiError || error instanceof ArtError ? error.code : "unknown";
  if (code === "canvas_stale_action") return i18n.t("canvas.stale");
  const translateCode = i18n.t as unknown as (key: string, options: { defaultValue: string }) => string;
  const specific = code === "other" ? "" : translateCode(`canvasRegion.error.${code}`, { defaultValue: "" });
  if (specific) return specific;
  return i18n.t("canvasRegion.error.other", { detail });
}

function json<T>(path: string, signal?: AbortSignal, body?: unknown): Promise<T> {
  const headers = new Headers({ "x-art-window": WINDOW_ID, ...(body === undefined ? {} : outputHeaders()) });
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return fetch(BASE + path, { headers, signal, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) }).then(coded<T>);
}

async function image(url: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(url, { signal, headers: { "x-art-window": WINDOW_ID } });
  if (!response.ok) return coded<never>(response);
  return response.blob();
}

export const vision: VisionPort = {
  async status(signal) {
    const response = await fetch(BASE + "/vision/status", {
      signal, headers: { Accept: "application/json", "x-art-window": WINDOW_ID },
    });
    // Builds without Vision can serve the SPA at this path instead of returning a 404.
    const mediaType = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
    if (response.status === 404 || (response.ok && mediaType === "text/html")) {
      throw new ApiError("vision_not_registered", "");
    }
    const status = await coded<VisionStatus | null>(response);
    if (!status || !["fixture", "onnx", "unavailable"].includes(status.backend) ||
        ![status.points, status.text, status.background, status.depth].every((flag) => typeof flag === "boolean")) {
      throw new ApiError("result_invalid", "");
    }
    return status;
  },
  async preview(ask, signal) {
    const response = await fetch(BASE + "/vision/preview", {
      method: "POST", signal, body: JSON.stringify(ask),
      headers: { "Content-Type": "application/json", "x-art-window": WINDOW_ID },
    });
    if (!response.ok) return coded<never>(response);
    if (response.status === 204) return null;
    const blob = await response.blob();
    if (!blob.size || blob.type !== "image/png") throw new ApiError("result_invalid", "");
    return blob;
  },
  select: (ask, signal) => json("/vision/select", signal, ask),
  text: (ask, signal) => json("/vision/text", signal, ask),
  depth: (ask, signal) => json("/vision/depth", signal, ask),
  input: (id, signal) => image(art.inputUrl(id), signal),
};

function requireQueueId(id: unknown): string {
  if (typeof id !== "string" || !id.trim() || id !== id.trim()) throw new ApiError("result_invalid", "");
  return id;
}

export const regionApi = {
  file: (id: string, signal: AbortSignal) => image(art.fileUrl(id), signal),
  work: (id: string): Promise<ReviewWork> => art.work(id),
  async launch(run: Run, signal: AbortSignal): Promise<Ticket> {
    const check = () => {
      signal.throwIfAborted();
      run.checkComposite?.();
    };
    check();
    if (run.compositeStamp && !run.composite) throw new ApiError("source_changed", "");
    const { sourceHead, compositeStamp, composite } = run;
    if (sourceHead && (!composite || !compositeStamp || sourceHead.pid !== run.pid ||
      sourceHead.width !== run.size.width || sourceHead.height !== run.size.height)) throw new ApiError("source_changed", "");
    const upload = async (png: Blob): Promise<string> => {
      check();
      const input = await art.addInput(png);
      check();
      requireSize(input, run.size);
      if (typeof input.id !== "string" || !input.id.trim()) throw new ApiError("result_invalid", "");
      return input.id;
    };
    const uploadComposite = async (png: Blob) => {
      const sha256 = sourceHead ? await pngSha256(png) : undefined;
      if (sourceHead && sha256 !== sourceHead.compositeSha256) throw new ApiError("source_changed", "");
      return upload(png);
    };
    if (run.kind === "extend") {
      const { source_work, resize, pid } = run;
      const recipe = structuredClone(run.recipe);
      if (composite && !compositeStamp) throw new ApiError("source_changed", "");
      const input = composite ? await uploadComposite(composite) : undefined;
      const source = input === undefined ? recipe.source : { input, of: source_work, preserve_alpha: true };
      const request = composite ? { ...recipe, width: resize.width, height: resize.height, source } : recipe;
      check();
      const task = await art.create(request, { project: pid, ahead: run.first === true });
      requireQueueId(task?.id);
      if (!Array.isArray(task.units) || !task.units.length) throw new ApiError("result_invalid", "");
      const jobs = task.units.map((unit) => requireQueueId(unit?.job_id));
      if (new Set(jobs).size !== jobs.length) throw new ApiError("result_invalid", "");
      if (sourceHead && compositeStamp && input !== undefined) {
        const receipt: LaunchReceipt = {
          kind: "extend", head: sourceHead, stamp: compositeStamp, task: task.id,
          submitted: { ...request, project: pid }, source: { id: input, sha256: sourceHead.compositeSha256 },
        };
        return { task: task.id, jobs, receipt };
      }
      return { task: task.id, jobs };
    }
    const { source_work, pid, operation, options, area, point } = structuredClone({
      source_work: run.source_work, pid: run.pid, operation: run.operation, options: run.options, area: run.area, point: run.point,
    });
    const maskSha256 = sourceHead ? await pngSha256(run.mask) : undefined;
    const mask_input = await upload(run.mask);
    const edit: Edit = { source_work, mask_input, pid, operation, options, area, point };
    if (run.first !== undefined) edit.first = run.first;
    if (composite !== undefined) edit.source_input = await uploadComposite(composite);
    check();
    // Once submitted, read the answer even if the watcher closes so the job id is not lost.
    const submit = (payment?: unknown) => json<{ job_id: string }>("/region/edit", undefined,
      payment ? { ...edit, cloud_approval: payment } : edit);
    const answer = options.model.startsWith("cloud:")
      ? await paidTask(signal => json("/region/quote", signal, edit), approval => { check(); return submit(approval); })
      : await submit();
    requireQueueId(answer?.job_id);
    if (sourceHead && compositeStamp && edit.source_input !== undefined && maskSha256 !== undefined) {
      const receipt: LaunchReceipt = {
        kind: "region", head: sourceHead, stamp: compositeStamp, submitted: edit,
        source: { id: edit.source_input, sha256: sourceHead.compositeSha256 }, mask: { id: mask_input, sha256: maskSha256 },
      };
      return { task: null, jobs: [answer.job_id], receipt };
    }
    return { task: null, jobs: [answer.job_id] };
  },
  watch: (job: string, update: (event: Progress) => void, signal: AbortSignal) => api.watchJob(job, update, signal),
};

export function outcome(value: unknown, run: Pick<Run, "kind" | "source_work">): Outcome {
  const result = value as Partial<Outcome> & { work_id?: string } | null;
  if (!result || typeof result.work !== "string" || !result.work || result.work === run.source_work) {
    throw new ApiError("result_invalid", "");
  }
  if (run.kind === "extend") return { work: result.work, status: "accepted", attempts: [] };
  if (result.work_id !== result.work || (result.status !== "accepted" && result.status !== "to_check") || !Array.isArray(result.attempts)) {
    throw new ApiError("result_invalid", "");
  }
  return { work: result.work, status: result.status, attempts: result.attempts };
}

export function requireSize(actual: Size, expected: Size): void {
  if (actual.width !== expected.width || actual.height !== expected.height) throw new ApiError("region_size_mismatch", "");
}

export function surface({ width, height }: Size): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new ApiError("mask_encoding", "");
  return ctx;
}

export async function pixels(blob: Blob, size: Size): Promise<ImageData> {
  const bitmap = await createImageBitmap(blob);
  try {
    requireSize(bitmap, size);
    const ctx = surface(size);
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, size.width, size.height);
  } finally {
    bitmap.close();
  }
}

export function png(ctx: CanvasRenderingContext2D): Promise<Blob> {
  return new Promise((resolve, reject) => ctx.canvas.toBlob((blob) => {
    if (blob && blob.type === "image/png") resolve(blob);
    else reject(new ApiError("mask_encoding", ""));
  }, "image/png"));
}

export function coverage({ data, width, height }: ImageData): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let i = 0, at = 0; i < out.length; i++, at += 4) out[i] = Math.round(data[at] * data[at + 3] / 255);
  return out;
}

export async function maskPng(size: Size, mask: Uint8Array): Promise<Blob> {
  const ctx = surface(size);
  const rgba = ctx.createImageData(size.width, size.height);
  mask.forEach((gray, i) => {
    const start = 4 * i;
    rgba.data[start] = gray;
    rgba.data[start + 1] = gray;
    rgba.data[start + 2] = gray;
    rgba.data[start + 3] = 255;
  });
  ctx.putImageData(rgba, 0, 0);
  return png(ctx);
}

export async function depthPixels(blob: Blob, size: Size): Promise<Uint16Array> {
  const bytes = await blob.arrayBuffer();
  const view = new DataView(bytes);
  const invalid = () => new ApiError("depth_format", "");
  if (bytes.byteLength < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452 ||
      view.getUint8(24) !== 16 || [25, 26, 27, 28].some((index) => view.getUint8(index) !== 0)) throw invalid();
  requireSize({ width: view.getUint32(16), height: view.getUint32(20) }, size);
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  for (let start = 8; start + 12 <= bytes.byteLength;) {
    const length = view.getUint32(start);
    const end = start + length + 12;
    if (end > bytes.byteLength) throw invalid();
    const type = view.getUint32(start + 4);
    if (type === 0x49444154) chunks.push(new Uint8Array(bytes, start + 8, length));
    if (type === 0x49454e44) break;
    start = end;
  }
  if (!chunks.length) throw invalid();
  const stream = new Blob(chunks).stream().pipeThrough(new DecompressionStream("deflate"));
  const raw = new Uint8Array(await new Response(stream).arrayBuffer());
  const stride = size.width * 2 + 1;
  if (raw.length !== stride * size.height) throw invalid();
  const values = new Uint16Array(size.width * size.height);
  for (let row = 0; row < size.height; row++) {
    const start = row * stride;
    const filter = raw[start];
    if (filter > 4) throw invalid();
    for (let x = 1; x < stride; x++) {
      const i = start + x;
      const left = x > 2 ? raw[i - 2] : 0;
      const up = row > 0 ? raw[i - stride] : 0;
      const corner = x > 2 && row > 0 ? raw[i - stride - 2] : 0;
      const prediction = left + up - corner;
      const a = Math.abs(prediction - left), b = Math.abs(prediction - up), c = Math.abs(prediction - corner);
      const paeth = a <= b && a <= c ? left : b <= c ? up : corner;
      raw[i] += [0, left, up, (left + up) >> 1, paeth][filter];
    }
    for (let x = 0; x < size.width; x++) {
      values[row * size.width + x] = (raw[start + 1 + x * 2] << 8) | raw[start + 2 + x * 2];
    }
  }
  return values;
}
