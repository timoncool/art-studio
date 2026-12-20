import { ApiError } from "../../lib/api";
import { art, type ModelCard, type Size } from "../../lib/art";
import { useCanvas, type CanvasTab } from "./canvasStore";
import { captureComposite } from "./captureComposite";
import type { CanvasBounds, CanvasSelection } from "./canvasTypes";
import { coverage, outcome, pixels, regionApi, type Host, type RegionOptions } from "./region/regionApi";
import { areaForModel, regionSampling, DEFAULT_AREA, frameSides, MAX_FRAME_PIXELS, MAX_FRAME_SIDE, operationReason, prepareRun, regionMethod, rememberRun, useRegion, type Reason } from "./region/regionState";

type ContextFrame = CanvasBounds & { empty?: boolean };
type Inputs = {
  source: Size | null; frame: ContextFrame | null; mask: CanvasSelection | null; model: ModelCard | undefined;
  prompt?: string;
};

const invalidMask = "canvasRegion.error.region_empty_selection";
const invalidFrame = "canvasRegion.reason.frameInvalid";
const unsupported = "canvasRegion.reason.unsupported";

type ContextDecision = {
  kind: "create" | "refine" | "extend" | "fill" | "edit";
  reason: `canvasRegion.reason.${Reason}` | typeof invalidMask | "canvasRegion.error.area_limits" | null;
};

function validBounds(bounds: CanvasBounds) {
  return [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger)
    && bounds.width > 0 && bounds.height > 0;
}

function inside(bounds: CanvasBounds, source: Size) {
  return bounds.x >= 0 && bounds.y >= 0
    && bounds.x + bounds.width <= source.width && bounds.y + bounds.height <= source.height;
}

export function contextOperation({ source, frame, mask, model, prompt = "" }: Inputs): ContextDecision {
  if (mask && (!source || !mask.mask.size || mask.mask.type !== "image/png" ||
    !Number.isSafeInteger(mask.areas) || mask.areas < 1 || !validBounds(mask.bounds) || !inside(mask.bounds, source))) {
    return { kind: "edit", reason: invalidMask };
  }
  if (!source || (!frame && !mask)) return { kind: "create", reason: null };

  const margins = frame ? Object.values(frameSides(source, frame)) : [];
  const outside = margins.some((margin) => margin > 0);
  const kind = mask ? "edit" : outside ? "extend" : frame?.empty ? "fill" : "refine";
  if (!mask && frame && (!validBounds(frame) || (outside && margins.some((margin) => margin < 0)))) {
    return { kind, reason: invalidFrame };
  }
  if (source.width > MAX_FRAME_SIDE || source.height > MAX_FRAME_SIDE || source.width * source.height > MAX_FRAME_PIXELS) {
    return { kind, reason: "canvasRegion.error.area_limits" };
  }
  const reason = operationReason(kind, model, prompt, kind === "extend", frame);
  if (reason) return { kind, reason: `canvasRegion.reason.${reason}` };
  const caps = model?.caps;
  const needsReference = caps?.required_reference && (kind === "extend" || caps.mask === "native");
  const needsMask = caps?.required_mask && caps.mask !== "native";
  const noStrength = kind !== "extend" && caps && regionMethod(caps) === "img2img" && (caps.max_refine_strength ?? 1) <= 0;
  return { kind, reason: needsReference || needsMask || noStrength ? unsupported : null };
}

export function activeContextTab({ active, tabs }: ReturnType<typeof useCanvas.getState>) {
  return active ? tabs[active] : undefined;
}

export function canvasContext(tab: CanvasTab | undefined, model: ModelCard | undefined, prompt: string) {
  const doc = tab?.doc;
  const frame = doc?.frame && { ...doc.frame, empty: doc.layers.every((layer) => !layer.visible || layer.opacity === 0) };
  return contextOperation({ source: doc?.sourceWork ? doc : null, frame: frame ?? null, mask: tab?.selection ?? null, model, prompt });
}

export function isCurrentContext(tab: CanvasTab) {
  const active = activeContextTab(useCanvas.getState());
  // Autosave replaces transient PNGs with media hashes and rebuilds doc,
  // without making an edit. A different generation or frame is still stale.
  const saving = tab.saving || !!tab.pendingHistory || tab.saved !== tab.generation;
  const sameDocument = active?.doc === tab.doc || (saving && active?.doc.id === tab.doc.id &&
    active.doc.pid === tab.doc.pid && active.doc.sourceWork === tab.doc.sourceWork &&
    active.doc.frame === tab.doc.frame && active.doc.width === tab.doc.width && active.doc.height === tab.doc.height);
  return active?.key === tab.key && active.incarnation === tab.incarnation
    && active.generation === tab.generation && sameDocument
    && active.selection === tab.selection && active.previews === tab.previews
    && !active.previews.size && !active.busy && !active.transitioning && !active.painting && !active.pendingStroke;
}

export async function launchCanvasContext(tab: CanvasTab, model: ModelCard, options: RegionOptions & { extendContext?: number }, controller: AbortController, onAccepted?: () => void, first = false) {
  const decision = canvasContext(tab, model, options.prompt);
  const { signal } = controller;
  if (decision.kind === "create" || decision.reason || options.model !== model.id) throw new ApiError("result_invalid", "");
  const { doc, selection, key } = tab;
  const regionKey = JSON.stringify([doc.pid, doc.id, doc.sourceWork]);
  const draft = useRegion.getState().documents[regionKey]?.draft;
  const area = areaForModel(draft?.area ?? DEFAULT_AREA, model);
  const patch = selection && draft && decision.kind !== "extend" ? draft : null;
  const stale = () => new ApiError("canvas_stale_action", "");
  const check = () => {
    signal.throwIfAborted();
    if (!isCurrentContext(tab)) throw stale();
  };
  const unsubscribe = useCanvas.subscribe(() => { if (!isCurrentContext(tab)) controller.abort(stale()); });
  try {
    check();
    const readMask = decision.kind === "extend" ? undefined : async () => {
      if (selection) return coverage(await pixels(selection.mask, doc));
      const frame = doc.frame;
      if (!frame) throw stale();
      const mask = new Uint8Array(doc.width * doc.height);
      for (let y = frame.y; y < frame.y + frame.height; y++) {
        const start = y * doc.width + frame.x;
        mask.fill(255, start, start + frame.width);
      }
      return mask;
    };
    const mask = readMask && await readMask();
    check();
    if (mask && !mask.some((value) => value > 0)) throw new ApiError("region_empty_selection", "");

    const host: Pick<Host, "doc" | "selection" | "captureComposite" | "layerPixels"> = {
      doc, selection,
      layerPixels: (id) => useCanvas.getState().layerPixels(key, id),
      captureComposite: () => captureComposite(key, () => {
        check();
        return useCanvas.getState();
      }),
    };
    // The run only needs the document and its pixels; the composer has no canvas viewport.
    const limit = decision.kind !== "extend" && regionMethod(model.caps) === "img2img" ? model.caps.max_refine_strength ?? 1 : 1;
    const run = await prepareRun(host as Host, decision.kind, {
      ...options, ...(patch && regionSampling(model, patch)), strength: Math.min(patch?.strength ?? options.strength, limit),
    }, area,
      decision.kind === "extend" ? doc.frame : null, false, signal, mask ? async () => mask : undefined);
    check();
    const ticket = await regionApi.launch({ ...run, first }, signal);
    if (!ticket.jobs.length) throw new ApiError("result_invalid", "");
    onAccepted?.();
    try {
      for (const job of ticket.jobs) {
        check();
        const value = await regionApi.watch(job, () => {}, signal);
        check();
        const result = outcome(value, run);
        const attempt = result.attempts.at(-1);
        const failed = attempt?.checks.find((item) => !item.passed);
        useRegion.getState().stage(regionKey, {
          id: result.work, source: run.source_work, status: result.status, size: run.size, bounds: run.bounds,
          run: rememberRun(run), sourceStamp: run.compositeStamp,
          ...(ticket.receipt ? { receipt: { workId: result.work, launch: ticket.receipt } } : {}),
          review: attempt && failed ? { step: attempt.step, check: failed.name, value: failed.value, limit: failed.limit } : null,
        });
      }
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      if (signal.aborted && signal.reason?.code !== "canvas_stale_action") {
        await Promise.all(ticket.jobs.map((job) => art.cancelJob(job)));
      }
    }
  } finally {
    unsubscribe();
  }
}
