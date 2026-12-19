import { useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Brush, Copy, Eraser, Lasso, Move, PaintBucket, Palette, Scissors, SquareDashed, Type } from "lucide-react";
import {
  Canvas, FabricImage, IText, PencilBrush, Polygon, Rect,
  type FabricObject, type ModifiedEvent, type TPointerEventInfo,
} from "fabric";
import { SelectionCorners } from "./SelectionCorners";
import { DEFAULT_TEXT, type StoredText } from "../adjust/adjustState";
import { recolourPng } from "./recolour";
import { ArtError } from "../../../lib/art";
import { canvasError } from "../canvasApi";
import {
  centeredView, drawing, encodePng, pixelContext, inBounds, toDocument, toViewport, visibleStageWidth, zoomAt, type CanvasView,
} from "../canvasPixels";
import { useCanvas, type CanvasCutout, type CanvasTab, type CompositeResultDraft } from "../canvasStore";
import type { BrushSettings, CanvasBounds, CanvasSelection, LayerPatch, LayerPlacement, NewCanvasLayer } from "../canvasTypes";
import type { PixelSample, SurfaceApi } from "../CanvasSurface";
import { lassoSelection, rectSelection, brushRange, brushValue } from "../tools/toolsInput";
import { cutoutBacking, cutoutPng } from "../cutout/cutoutPixels";
import "../tools/tools.css";
import { healDetail } from "./healDetail";
import "./fabric.css";

export type FabricSurfaceHost = {
  setBusy(active: boolean): void;
  addRecolour(draft: CompositeResultDraft, knockout: Blob): Promise<void>;
  addCutout(cut: CanvasCutout): Promise<string>;
  compositePixels(omitTop?: string): Promise<Blob>;
  addLayer(draft: NewCanvasLayer, placement?: LayerPlacement): Promise<string>;
  patchLayer(id: string, patch: LayerPatch): Promise<void>;
  setSelection(value: CanvasSelection | null): void;
  setTool(id: string): void;
  setBrush(patch: Partial<BrushSettings>): void;
};

export type FabricSurfaceProps = {
  tab: CanvasTab;
  viewport: HTMLElement;
  inspector?: Element | null;
  slots?: { rail?: HTMLElement | null; options?: HTMLElement | null };
  host: FabricSurfaceHost;
  onZoom?: (scale: number) => void;
  ref?: Ref<SurfaceApi>;
};

type Drag =
  | { kind: "rect"; start: { x: number; y: number }; shape: Rect }
  | { kind: "lasso"; points: { x: number; y: number }[]; shape: Polygon | null };

type Cutout = { object: FabricImage; layerId: string; generation: number };

const TOOLS = [
  { id: "move", Icon: Move },
  { id: "brush", Icon: Brush },
  { id: "heal", Icon: Eraser },
  { id: "rect", Icon: SquareDashed },
  { id: "lasso", Icon: Lasso },
  { id: "text", Icon: Type },
] as const;



function cssPoint(viewport: HTMLElement, clientX: number, clientY: number) {
  const rect = viewport.getBoundingClientRect();
  return {
    x: (clientX - rect.left) * viewport.clientWidth / rect.width,
    y: (clientY - rect.top) * viewport.clientHeight / rect.height,
  };
}

function report(key: string, error: unknown) {
  useCanvas.getState().report(key, error);
}

function accentOf(viewport: HTMLElement): string {
  return getComputedStyle(viewport).getPropertyValue("--color-accent").trim();
}

async function bitmapToCanvas(blob: Blob, width: number, height: number): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none" });
  try {
    const context = drawing(width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    return context.canvas;
  } finally {
    bitmap.close();
  }
}

function documentArea(object: FabricObject, width: number, height: number): CanvasBounds | null {
  const bounds = object.getBoundingRect();
  const left = Math.max(0, Math.floor(bounds.left));
  const top = Math.max(0, Math.floor(bounds.top));
  const right = Math.min(width, Math.ceil(bounds.left + bounds.width));
  const bottom = Math.min(height, Math.ceil(bounds.top + bounds.height));
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function renderArea(canvas: Canvas, object: FabricObject, area: CanvasBounds): HTMLCanvasElement {
  const transform = canvas.viewportTransform.slice() as [number, number, number, number, number, number];
  const background = canvas.backgroundImage;
  const colour = canvas.backgroundColor;
  canvas.backgroundImage = undefined;
  canvas.backgroundColor = "";
  canvas.setViewportTransform([1, 0, 0, 1, 0, 0]);
  try {
    return canvas.toCanvasElement(1, {
      left: area.x, top: area.y, width: area.width, height: area.height,
      filter: (candidate) => candidate === object,
    });
  } finally {
    canvas.backgroundImage = background;
    canvas.backgroundColor = colour;
    canvas.setViewportTransform(transform);
    canvas.requestRenderAll();
  }
}

function previewPaint(accent: string) {
  return { fill: accent, stroke: accent, strokeWidth: 1, strokeUniform: true, opacity: 0.18, selectable: false, evented: false };
}

export default function FabricSurface({ tab, viewport, inspector, slots, host, onZoom, ref }: FabricSurfaceProps) {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<Canvas | null>(null);
  const brushRef = useRef<PencilBrush | null>(null);
  const viewRef = useRef<CanvasView>({ scale: 1, x: 0, y: 0 });
  const fittedRef = useRef(true);
  const sizeRef = useRef({ width: 0, height: 0 });
  const dragRef = useRef<Drag | null>(null);
  const selectionRectRef = useRef<Rect | null>(null);
  const backgroundStamp = useRef<Pick<CanvasTab, "incarnation" | "generation" | "previews"> | null>(null);
  const backgroundSourceRef = useRef<HTMLCanvasElement | null>(null);
  const backgroundSeq = useRef(0);
  const cutoutRef = useRef<Cutout | null>(null);
  const [cutoutScale, setCutoutScale] = useState<number | null>(null);
  const textObjects = useRef(new Set<IText>());
  const committingRef = useRef(false);
  const deferBackgroundRef = useRef(false);
  const commitQueue = useRef<Promise<void>>(Promise.resolve());
  const busyRef = useRef(false);
  const latest = useRef({ tab, host, viewport, inspector, onZoom });
  useLayoutEffect(() => { latest.current = { tab, host, viewport, inspector, onZoom }; });

  function applyTool(canvas: Canvas) {
    const { tool, settings } = latest.current.tab;
    const brush = brushRef.current;
    canvas.isDrawingMode = tool === "brush" || tool === "heal";
    if (brush) {
      brush.color = tool === "heal" ? accentOf(latest.current.viewport) : settings.foreground;
      brush.width = settings.size;
    }
    canvas.selection = tool === "move";
    canvas.skipTargetFind = !(tool === "move" || tool === "text");
    canvas.defaultCursor = tool === "move" ? "default" : "crosshair";
    canvas.upperCanvasEl.dataset.tool = tool;
    if (tool !== "move") {
      if (cutoutRef.current) clearCutout();
      const active = canvas.getActiveObject();
      if (active && !(tool === "text" && active instanceof IText && active.isEditing)) canvas.discardActiveObject();
    }
    canvas.requestRenderAll();
  }

  function drawSelection(canvas: Canvas) {
    const previous = selectionRectRef.current;
    if (previous) canvas.remove(previous);
    selectionRectRef.current = null;
    const selection = latest.current.tab.selection;
    if (selection && latest.current.tab.tool !== "smart") {
      const { bounds } = selection;
      const rect = new Rect({
        left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height, originX: "left", originY: "top",
        fill: "transparent", stroke: accentOf(latest.current.viewport), strokeWidth: 1, strokeUniform: true,
        selectable: false, evented: false,
      });
      canvas.add(rect);
      selectionRectRef.current = rect;
    }
    canvas.requestRenderAll();
  }

  function applyView() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const view = viewRef.current;
    const frame = container.current?.parentElement;
    frame?.style.setProperty("--cv-origin-x", view.x + "px");
    frame?.style.setProperty("--cv-origin-y", view.y + "px");
    frame?.style.setProperty("--cv-zoom", String(view.scale));
    canvas.setViewportTransform([view.scale, 0, 0, view.scale, view.x, view.y]);
    canvas.requestRenderAll();
    latest.current.onZoom?.(view.scale);
  }

  function center(actual: boolean) {
    fittedRef.current = !actual;
    const element = latest.current.viewport;
    const stageInspector = latest.current.inspector;
    const width = stageInspector
      ? visibleStageWidth(element.getBoundingClientRect(), element.clientWidth, stageInspector.getBoundingClientRect())
      : element.clientWidth;
    const height = element.clientHeight;
    if (!width || !height) return;
    const doc = latest.current.tab.doc;
    viewRef.current = centeredView(doc.width, doc.height, width, height, actual);
    applyView();
  }

  async function refreshBackground(omitTop?: string) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const seq = ++backgroundSeq.current;
    const { host: current, tab: live } = latest.current;
    const snapshot = useCanvas.getState().tabs[live.key];
    if (snapshot?.incarnation !== live.incarnation) return;
    try {
      const png = await current.compositePixels(omitTop);
      if (seq !== backgroundSeq.current || canvasRef.current !== canvas) return;
      const { width, height } = latest.current.tab.doc;
      if (width !== live.doc.width || height !== live.doc.height) return;
      const source = await bitmapToCanvas(png, width, height);
      if (seq !== backgroundSeq.current || canvasRef.current !== canvas) return;
      const active = useCanvas.getState().tabs[live.key];
      if (active?.incarnation !== snapshot.incarnation || active.generation !== snapshot.generation ||
          active.previews !== snapshot.previews) return;
      backgroundSourceRef.current = source;
      backgroundStamp.current = omitTop ? null : {
        incarnation: snapshot.incarnation, generation: snapshot.generation, previews: snapshot.previews,
      };
      canvas.backgroundImage = new FabricImage(source, {
        left: 0, top: 0, originX: "left", originY: "top", selectable: false, evented: false,
      });
      canvas.requestRenderAll();
    } catch (error) {
      if (canvasRef.current === canvas && seq === backgroundSeq.current && !(error instanceof ArtError && error.code === "canvas_stale_action")) report(live.key, error);
    }
  }

  function clearCutout(refresh = true) {
    const cut = cutoutRef.current;
    if (!cut) return;
    cutoutRef.current = null;
    setCutoutScale(null);
    canvasRef.current?.remove(cut.object);
    canvasRef.current?.discardActiveObject();
    canvasRef.current?.requestRenderAll();
    if (refresh) void refreshBackground();
  }

  async function healStroke(path: FabricObject) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { host: owner, tab: live } = latest.current;
    const snapshot = useCanvas.getState().tabs[live.key];
    try {
      if (!snapshot || snapshot.incarnation !== live.incarnation) throw canvasError("canvas_stale_action");
      const { width, height } = snapshot.doc;
      const area = documentArea(path, width, height);
      if (!area) return;
      if (area.width * area.height > 1024 * 1024) throw canvasError("canvas_mask_bounds", t("canvas.tool.healHint"));
      const stamp = backgroundStamp.current;
      if (!stamp || stamp.incarnation !== snapshot.incarnation || stamp.generation !== snapshot.generation ||
          stamp.previews !== snapshot.previews) throw canvasError("canvas_stale_action");
      const source = backgroundSourceRef.current;
      if (!source || source.width !== width || source.height !== height) throw canvasError("canvas_mask_loading");
      const margin = Math.min(384, Math.max(area.width, area.height) + 26);
      const x = Math.max(0, area.x - margin);
      const y = Math.max(0, area.y - margin);
      const crop = pixelContext(source).getImageData(x, y,
        Math.min(width, area.x + area.width + margin) - x,
        Math.min(height, area.y + area.height + margin) - y);
      path.set({ opacity: 1 });
      const patch = pixelContext(renderArea(canvas, path, area));
      const image = patch.getImageData(0, 0, area.width, area.height);
      const restored = healDetail(crop.data, crop.width, { ...area, x: area.x - x, y: area.y - y }, image.data);
      if (!restored) throw canvasError("canvas_mask_bounds", t("canvas.tool.healHint"));
      image.data.set(restored);
      patch.putImageData(image, 0, 0);
      const png = await encodePng(patch.canvas);
      const current = useCanvas.getState().tabs[live.key];
      if (canvasRef.current !== canvas) return;
      if (current?.incarnation !== snapshot.incarnation || current.generation !== snapshot.generation ||
          current.previews !== snapshot.previews) throw canvasError("canvas_stale_action");
      await owner.addLayer({ kind: "raster", name: t("canvas.tool.heal"), png, x: area.x, y: area.y });
      if (canvasRef.current === canvas) await refreshBackground();
    } finally {
      if (canvasRef.current === canvas) {
        canvas.remove(path);
        canvas.requestRenderAll();
      }
    }
  }

  async function commitObject(object: FabricObject, draft: { name: string; kind: "stroke" | "text" }) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { tab: live, host: hostAtCommit } = latest.current;
    try {
      const area = documentArea(object, live.doc.width, live.doc.height);
      if (!area) { canvas.remove(object); canvas.requestRenderAll(); return; }
      const png = await encodePng(renderArea(canvas, object, area));
      if (canvasRef.current !== canvas) return;
      // The raster is the shared canvas preview; TextLayers also needs the editable recipe after reload.
      const text: StoredText | null = object instanceof IText ? {
        text: object.text,
        boxWidth: Math.max(1, Math.ceil(object.width)),
        anchorOffset: { x: Math.round(object.left) - area.x, y: Math.round(object.top) - area.y },
        style: { ...DEFAULT_TEXT, family: object.fontFamily, size: object.fontSize, lineSpacing: object.lineHeight,
          colour: typeof object.fill === "string" ? object.fill : DEFAULT_TEXT.colour },
      } : null;
      await hostAtCommit.addLayer({ ...draft, png, x: area.x, y: area.y, ...(text ? { meta: { text } } : {}) });
      if (canvasRef.current !== canvas) return;
      await refreshBackground();
      canvas.remove(object);
      canvas.requestRenderAll();
    } catch (error) {
      if (canvasRef.current === canvas) { canvas.remove(object); report(live.key, error); void refreshBackground(); }
    }
  }

  function enqueueCommit(task: () => Promise<void>) {
    const owner = canvasRef.current;
    const { host: source, tab: live } = latest.current;
    source.setBusy(true);
    const next = commitQueue.current.then(async () => {
      if (owner !== canvasRef.current) return;
      committingRef.current = true;
      try { await task(); } finally { committingRef.current = false; }
    }).catch((error: unknown) => report(live.key, error)).finally(() => {
      if (commitQueue.current === next) source.setBusy(false);
    });
    commitQueue.current = next;
  }

  async function scaleCutout(target: FabricObject) {
    const cut = cutoutRef.current;
    const canvas = canvasRef.current;
    if (!cut || cut.object !== target || !canvas) return;
    const live = latest.current.tab;
    try {
      const area = documentArea(target, live.doc.width, live.doc.height);
      if (!area) { clearCutout(); return; }
      const { host: owner } = latest.current;
      const png = await encodePng(renderArea(canvas, target, area));
      if (canvasRef.current !== canvas) return;
      await owner.patchLayer(cut.layerId, { png, x: area.x, y: area.y });
      const updated = useCanvas.getState().tabs[live.key];
      if (canvasRef.current !== canvas || updated?.incarnation !== live.incarnation) return;
      if (updated.layers[0]?.id !== cut.layerId) { clearCutout(); return; }
      cut.generation = updated.generation;
      if (canvasRef.current === canvas && !cutoutRef.current) await refreshBackground();
    } catch (error) {
      if (canvasRef.current === canvas) { report(live.key, error); clearCutout(); }
    }
  }

  function resizeCutout(percent: number) {
    const cut = cutoutRef.current;
    if (!cut || !Number.isFinite(percent) || percent < 1 || percent > 1000) return;
    const object = cut.object;
    object.scale(percent / 100);
    object.setCoords();
    canvasRef.current?.requestRenderAll();
    setCutoutScale(percent);
    enqueueCommit(() => scaleCutout(object));
  }

  async function recolour(live: CanvasTab, owner: FabricSurfaceHost) {
    const { selection, incarnation, generation, doc, settings } = live;
    const canvas = canvasRef.current;
    if (!selection || !canvas || live.previews.size) throw canvasError("canvas_stale_action");
    const source = await owner.compositePixels();
    const { png, knockout } = await recolourPng(source, selection, doc, settings.foreground);
    if (canvas !== canvasRef.current) return;
    try {
      await owner.addRecolour({
        incarnation, generation, width: doc.width, height: doc.height, selection, png,
        name: t("canvas.cutout.recolour"), knockoutName: t("canvas.kind.mask"),
      }, knockout);
      if (canvas === canvasRef.current && latest.current.tab.selection === selection) owner.setSelection(null);
    } finally {
      if (canvas === canvasRef.current) await refreshBackground();
    }
  }

  async function runCutout(mode: "cut" | "fill" | "copy", live: CanvasTab, destination?: CanvasBounds) {
    if (busyRef.current || live.selection !== latest.current.tab.selection || live.generation !== latest.current.tab.generation) return;
    const selection = live.selection;
    if (!selection) { report(live.key, canvasError("canvas_mask_bounds")); return; }
    busyRef.current = true;
    deferBackgroundRef.current = true;
    try {
      const { host: owner } = latest.current;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const composite = await owner.compositePixels();
      const bounds = selection.bounds;
      const fill = mode === "fill";
      const [originalPng, backing] = await Promise.all([
        cutoutPng(composite, selection.mask, bounds, live.doc),
        mode === "copy" ? null : cutoutBacking(selection.mask, bounds, live.doc, fill ? live.settings.background : null),
      ]);
      if (canvasRef.current !== canvas || latest.current.tab.selection !== selection) return;
      const target = destination ?? bounds;
      // Keep the original raster for subsequent transforms; only the saved layer is resampled.
      const source = await bitmapToCanvas(originalPng, bounds.width, bounds.height);
      let png = originalPng;
      if (destination) {
        const scaled = drawing(target.width, target.height);
        scaled.drawImage(source, 0, 0, target.width, target.height);
        png = await encodePng(scaled.canvas);
      }
      if (canvasRef.current !== canvas || latest.current.tab.selection !== selection) return;
      const id = await owner.addCutout({ destination, name: t("canvas.cutout.layerName"), generation: live.generation, selection,
        backingName: fill ? t("canvas.brush.background") : t("canvas.kind.mask"), fill, png, backing });
      if (canvasRef.current !== canvas || latest.current.tab.selection !== selection) return;
      owner.setSelection(null);
      owner.setTool("move");
      if (cutoutRef.current) clearCutout(false);
      await refreshBackground(id);
      const updated = useCanvas.getState().tabs[live.key];
      if (canvasRef.current !== canvas || updated?.tool !== "move" || updated.layers[0]?.id !== id) return;
      const image = new FabricImage(source, {
        scaleX: target.width / bounds.width, scaleY: target.height / bounds.height,
        left: target.x, top: target.y, originX: "left", originY: "top", selectable: true, evented: true, hasControls: true,
      });
      cutoutRef.current = { object: image, layerId: id, generation: updated.generation };
      setCutoutScale(Math.round(image.scaleX * 100));
      canvas.add(image);
      canvas.setActiveObject(image);
      canvas.requestRenderAll();
    } catch (error) {
      report(live.key, error);
    } finally {
      deferBackgroundRef.current = false;
      busyRef.current = false;
      if (!cutoutRef.current) void refreshBackground();
    }
  }

  function beginText(canvas: Canvas, left: number, top: number) {
    const { tab: live, viewport: area } = latest.current;
    if (live.busy || live.transitioning || !inBounds({ x: 0, y: 0, width: live.doc.width, height: live.doc.height }, { x: left, y: top })) return;
    const text = new IText("", {
      left, top, originX: "left", originY: "top",
      fontFamily: DEFAULT_TEXT.family, lineHeight: DEFAULT_TEXT.lineSpacing,
      fontSize: Math.min(512, Math.max(12, Math.round(live.doc.height / 16))), fill: live.settings.foreground,
    });
    textObjects.current.add(text);
    canvas.add(text);
    canvas.setActiveObject(text);
    text.enterEditing();
    const input = text.hiddenTextarea;
    input?.setAttribute("aria-label", t("canvas.tool.text"));
    input?.setAttribute("aria-description", t("canvas.tool.textKeys"));
    input?.addEventListener("keydown", event => {
      if (event.isComposing || !text.isEditing || event.defaultPrevented) return;
      if (event.key !== "Escape" && event.key !== "Tab" &&
          !(event.key === "Enter" && (event.ctrlKey || event.metaKey))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      text.exitEditing();
      if (canvas === canvasRef.current && area.isConnected) area.focus({ preventScroll: true });
    }, true);
    canvas.requestRenderAll();
  }

  function bindEvents(canvas: Canvas) {
    canvas.on("path:created", ({ path }) => {
      if (latest.current.tab.tool === "heal") {
        path.set({ selectable: false, evented: false, opacity: 0.45 });
        enqueueCommit(() => healStroke(path));
        return;
      }
      const opacity = latest.current.tab.settings.opacity;
      path.set({ selectable: false, evented: false, opacity });
      canvas.requestRenderAll();
      enqueueCommit(() => commitObject(path, { name: t("canvas.kind.stroke"), kind: "stroke" }));
    });

    canvas.on("mouse:down", (opt: TPointerEventInfo) => {
      const tool = latest.current.tab.tool;
      if (tool === "rect") {
        if (dragRef.current) return;
        const start = { x: opt.scenePoint.x, y: opt.scenePoint.y };
        const shape = new Rect({ left: start.x, top: start.y, width: 1, height: 1, originX: "left", originY: "top", ...previewPaint(accentOf(latest.current.viewport)) });
        canvas.add(shape);
        dragRef.current = { kind: "rect", start, shape };
        canvas.requestRenderAll();
      } else if (tool === "lasso") {
        if (dragRef.current) return;
        dragRef.current = { kind: "lasso", points: [{ x: opt.scenePoint.x, y: opt.scenePoint.y }], shape: null };
      } else if (tool === "text") {
        if (opt.target instanceof IText) return;
        beginText(canvas, opt.scenePoint.x, opt.scenePoint.y);
      }
    });

    canvas.on("mouse:move", (opt: TPointerEventInfo) => {
      const drag = dragRef.current;
      if (!drag) return;
      const point = { x: opt.scenePoint.x, y: opt.scenePoint.y };
      if (drag.kind === "rect") {
        const left = Math.min(drag.start.x, point.x);
        const top = Math.min(drag.start.y, point.y);
        drag.shape.set({ left, top, width: Math.max(1, Math.abs(point.x - drag.start.x)), height: Math.max(1, Math.abs(point.y - drag.start.y)) });
        canvas.requestRenderAll();
      } else {
        drag.points.push(point);
        if (drag.shape) canvas.remove(drag.shape);
        drag.shape = drag.points.length >= 3
          ? new Polygon(drag.points.map((at) => ({ x: at.x, y: at.y })), previewPaint(accentOf(latest.current.viewport)))
          : null;
        if (drag.shape) canvas.add(drag.shape);
        canvas.requestRenderAll();
      }
    });

    canvas.on("mouse:up", (opt: TPointerEventInfo) => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      const point = { x: opt.scenePoint.x, y: opt.scenePoint.y };
      const { doc, selection } = latest.current.tab;
      const hostAtRelease = latest.current.host;
      if (drag.kind === "rect") canvas.remove(drag.shape);
      else if (drag.shape) canvas.remove(drag.shape);
      canvas.requestRenderAll();
      void (async () => {
        try {
          const result = drag.kind === "rect"
            ? await rectSelection(drag.start, point, doc.width, doc.height)
            : await lassoSelection([...drag.points, point], doc.width, doc.height);
          if (result && canvasRef.current === canvas && latest.current.tab.selection === selection &&
              latest.current.tab.tool === drag.kind) hostAtRelease.setSelection(result);
        } catch (error) {
          if (canvasRef.current === canvas) report(latest.current.tab.key, error);
        }
      })();
    });

    canvas.on("object:modified", (event: ModifiedEvent) => {
      if (!(event.target instanceof FabricImage)) return;
      const cut = cutoutRef.current;
      if (!cut || cut.object !== event.target) return;
      setCutoutScale(Math.round(event.target.scaleX * 100));
      enqueueCommit(() => scaleCutout(event.target));
    });

    canvas.on("text:editing:exited", ({ target }) => {
      if (!textObjects.current.delete(target)) return;
      if (!target.text.trim()) {
        canvas.remove(target);
        canvas.requestRenderAll();
        return;
      }
      if (target.fill !== latest.current.tab.settings.foreground) target.set({ fill: latest.current.tab.settings.foreground });
      enqueueCommit(() => commitObject(target, { name: t("canvas.kind.text"), kind: "text" }));
    });

    canvas.on("selection:cleared", () => {
      if (cutoutRef.current && busyRef.current === false) clearCutout();
    });
  }

  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const dispose = () => {
      backgroundSeq.current++;
      const canvas = canvasRef.current;
      if (!canvas) return;
      latest.current.host.setBusy(false);
      canvasRef.current = null;
      brushRef.current = null;
      dragRef.current = null;
      selectionRectRef.current = null;
      backgroundSourceRef.current = null;
      cutoutRef.current = null;
      textObjects.current.clear();
      canvas.dispose();
      element.replaceChildren();
    };
    const setup = () => {
      if (canvasRef.current) return;
      const width = viewport.clientWidth;
      const height = viewport.clientHeight;
      if (!width || !height) return;
      try {
        const lower = document.createElement("canvas");
        element.appendChild(lower);
        const canvas = new Canvas(lower, {
          width, height, enablePointerEvents: true, selection: false, skipTargetFind: true, preserveObjectStacking: true,
        });
        canvasRef.current = canvas;
        canvas.upperCanvasEl.classList.add("cv-picture");
        const brush = new PencilBrush(canvas);
        canvas.freeDrawingBrush = brush;
        brushRef.current = brush;
        sizeRef.current = { width, height };
        bindEvents(canvas);
        center(false);
        applyTool(canvas);
        drawSelection(canvas);
        void refreshBackground();
      } catch (error) {
        element.replaceChildren();
        canvasRef.current = null;
        report(tab.key, error);
      }
    };
    const resize = () => {
      const canvas = canvasRef.current;
      if (!canvas) { setup(); return; }
      const width = viewport.clientWidth;
      const height = viewport.clientHeight;
      if (!width || !height) return;
      if (sizeRef.current.width === width && sizeRef.current.height === height) return;
      sizeRef.current = { width, height };
      canvas.setDimensions({ width, height });
      if (fittedRef.current) center(false); else applyView();
    };
    const wheel = (event: WheelEvent) => {
      const canvas = canvasRef.current;
      if (!canvas || event.ctrlKey) return;
      event.preventDefault();
      const at = cssPoint(viewport, event.clientX, event.clientY);
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      viewRef.current = zoomAt(viewRef.current, at, Math.exp(-event.deltaY * scale * 0.002));
      fittedRef.current = false;
      applyView();
    };
    const keyboardText = (event: KeyboardEvent) => {
      if (event.target !== viewport || event.key !== "Enter" || event.defaultPrevented || event.isComposing ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat) return;
      const canvas = canvasRef.current;
      const live = latest.current.tab;
      if (!canvas || live.tool !== "text" || live.busy || live.transitioning) return;
      const view = viewRef.current;
      const at = toDocument(view, { x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 }, { left: 0, top: 0 });
      event.preventDefault();
      event.stopPropagation();
      beginText(canvas, Math.floor(Math.min(live.doc.width - 1, Math.max(0, at.x))),
        Math.floor(Math.min(live.doc.height - 1, Math.max(0, at.y))));
    };
    setup();
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    window.addEventListener("resize", resize);
    viewport.addEventListener("keydown", keyboardText);
    viewport.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      viewport.removeEventListener("keydown", keyboardText);
      viewport.removeEventListener("wheel", wheel);
      dispose();
    };
    // The Fabric canvas belongs to one document incarnation and viewport box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.key, tab.incarnation, viewport]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    applyTool(canvas);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.tool, tab.settings.foreground, tab.settings.size]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawSelection(canvas);
  }, [tab.selection, tab.tool, viewport]);

  const syncDocument = useEffectEvent(() => {
    if (!canvasRef.current || tab.transitioning || tab.painting || tab.pendingStroke) return;
    if (committingRef.current || deferBackgroundRef.current) return;
    if (cutoutRef.current?.generation === tab.generation && !tab.previews.size) return;
    clearCutout(false);
    void refreshBackground();
  });
  useLayoutEffect(() => {
    syncDocument();
  }, [tab.incarnation, tab.generation, tab.pixelGeneration, tab.previews, tab.transitioning, tab.painting, tab.pendingStroke]);

  useImperativeHandle(ref, () => ({
    fit: () => center(false),
    actual: () => center(true),
    toDocument: (x, y) => toDocument(viewRef.current, cssPoint(viewport, x, y), { left: 0, top: 0 }),
    toViewport: (point) => toViewport(viewRef.current, point),
    sample: async (point) => {
      const live = latest.current.tab;
      const x = Math.floor(point.x);
      const y = Math.floor(point.y);
      const bounds = { x: 0, y: 0, width: live.doc.width, height: live.doc.height };
      if (!inBounds(bounds, { x, y })) throw canvasError("canvas_outside");
      const source = backgroundSourceRef.current;
      if (!source) throw canvasError("canvas_missing_pixels");
      const radius = 3;
      const size = radius * 2 + 1;
      const left = x - radius;
      const top = y - radius;
      const sample = drawing(size, size);
      sample.drawImage(source, left, top, size, size, 0, 0, size, size);
      const rgba = sample.getImageData(0, 0, size, size).data;
      const inside = Uint8Array.from({ length: size * size }, (_, index) =>
        Number(inBounds(bounds, { x: left + index % size, y: top + Math.floor(index / size) })));
      const center = (radius * size + radius) * 4;
      const rgb = [rgba[center], rgba[center + 1], rgba[center + 2]] as const;
      const color = rgba[center + 3] === 0 ? "transparent"
        : `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
      return { size, rgba, inside, rgb, color } satisfies PixelSample;
    },
  }));

  const rail = (
    <div className="canvas-manual-rail cv-fabric-rail" data-key-area="canvas" role="group" aria-label={t("canvas.tool.label")}>
      {TOOLS.map(({ id, Icon }) => (
        <button key={id} type="button" aria-label={t(`canvas.tool.${id}`)} title={t(`canvas.tool.${id}`)}
          aria-pressed={tab.tool === id} onClick={event => {
            host.setTool(id);
            if (id === "text" && event.detail === 0) viewport.focus({ preventScroll: true });
          }}>
          <Icon size={17} aria-hidden />
        </button>
      ))}
    </div>
  );

  const options = (
    <div className="canvas-manual-options cv-fabric-options" data-canvas-tools-ui data-key-area="canvas">
      {(tab.tool === "brush" || tab.tool === "heal" || tab.tool === "text") && (
        <>
          {(tab.tool === "brush" || tab.tool === "heal") && <label className="cv-fabric-field">{t("canvas.brush.size")}
            <input type="number" aria-label={t("canvas.brush.size")} min={brushRange.size.min} max={brushRange.size.max} step={brushRange.size.step}
              value={tab.settings.size}
              onChange={(event) => {
                const value = brushValue("size", event.currentTarget.valueAsNumber);
                if (value !== null) host.setBrush({ size: value });
              }} />
          </label>}
          {tab.tool === "heal" ? <span className="cv-fabric-field">{t("canvas.tool.healTip")}</span> : <label className="cv-fabric-field">{t("canvas.brush.foreground")}
            <input type="color" aria-label={t("canvas.brush.foreground")} value={tab.settings.foreground}
              onChange={(event) => {
                const foreground = event.currentTarget.value;
                host.setBrush({ foreground });
                const canvas = canvasRef.current;
                const text = canvas?.getActiveObject();
                if (text instanceof IText && text.isEditing) {
                  text.set({ fill: foreground });
                  canvas?.requestRenderAll();
                }
              }} />
          </label>}
          {tab.tool === "brush" && <label className="cv-fabric-field">{t("canvas.brush.background")}
            <input type="color" aria-label={t("canvas.brush.background")} value={tab.settings.background}
              onChange={(event) => host.setBrush({ background: event.currentTarget.value })} />
          </label>}
        </>
      )}
      {cutoutScale !== null && tab.tool === "move" && (
        <label className="cv-fabric-field">{t("canvas.cutout.scale")}
          <input key={cutoutScale} type="number" className="cr-input" min={1} max={1000} step={1}
            defaultValue={cutoutScale} disabled={tab.busy}
            onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
            onBlur={event => {
              const field = event.currentTarget;
              if (field.validity.valid && Number.isFinite(field.valueAsNumber) && field.valueAsNumber !== cutoutScale) {
                resizeCutout(field.valueAsNumber);
              } else field.value = String(cutoutScale);
            }} />%
        </label>
      )}
      {tab.selection && <>
      <div className="cv-fabric-field" role="group" aria-label={t("canvas.cutout.recolour")}>
        {tab.tool !== "brush" && tab.tool !== "text" &&
          <input type="color" aria-label={t("canvas.brush.foreground")} value={tab.settings.foreground}
            onChange={event => host.setBrush({ foreground: event.currentTarget.value })} />}
        <button type="button" className="cr-chip cr-small" disabled={tab.busy || !!tab.previews.size}
          title={t("canvas.cutout.recolourHint")} onClick={() => enqueueCommit(() => recolour(tab, host))}>
          <Palette size={14} aria-hidden />{t("canvas.cutout.recolour")}
        </button>
      </div>
      <button type="button" className="cr-chip cr-small" disabled={tab.busy || !!tab.previews.size} onClick={() => enqueueCommit(() => runCutout("copy", tab))}>
        <Copy size={14} aria-hidden />{t("canvas.cutout.copy")}
      </button>
      <button type="button" className="cr-chip cr-small" disabled={tab.busy || !!tab.previews.size} onClick={() => enqueueCommit(() => runCutout("cut", tab))}>
        <Scissors size={14} aria-hidden />{t("canvas.cutout.action")}
      </button>
      <button type="button" className="cr-chip cr-small" disabled={tab.busy || !!tab.previews.size} onClick={() => enqueueCommit(() => runCutout("fill", tab))}>
        <PaintBucket size={14} aria-hidden />{t("canvas.cutout.fillAction")}
      </button>
      </>}
      {tab.selection && tab.tool !== "brush" && (
        <label className="cv-fabric-field">{t("canvas.brush.background")}
          <input type="color" aria-label={t("canvas.brush.background")} value={tab.settings.background}
            onChange={(event) => host.setBrush({ background: event.currentTarget.value })} />
        </label>
      )}
    </div>
  );

  return (
    <>
      <div className="cv-fabric-root" data-tool={tab.tool}>
        <div ref={container} className="cv-fabric" data-fabric-surface="" />
        {tab.selection && !tab.busy && !tab.temporaryPan && !tab.previews.size &&
          ["rect", "lasso", "smart", "move"].includes(tab.tool) && (
          <SelectionCorners selection={tab.selection} doc={tab.doc}
            onScale={target => enqueueCommit(() => runCutout("cut", tab, target))} />
        )}
        {!slots?.rail && rail}
        {!slots?.options && options}
      </div>
      {slots?.rail && createPortal(rail, slots.rail)}
      {slots?.options && createPortal(options, slots.options)}
    </>
  );
}
