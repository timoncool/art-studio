import { useImperativeHandle, useLayoutEffect, useRef, type Ref } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Brush, Lasso, Move, PaintBucket, Scissors, SquareDashed, Type } from "lucide-react";
import {
  Canvas, FabricImage, IText, PencilBrush, Polygon, Rect,
  type FabricObject, type ModifiedEvent, type TPointerEventInfo,
} from "fabric";
import { ArtError } from "../../../lib/art";
import { canvasError } from "../canvasApi";
import {
  centeredView, drawing, encodePng, inBounds, toDocument, toViewport, visibleStageWidth, zoomAt, type CanvasView,
} from "../canvasPixels";
import { useCanvas, type CanvasTab } from "../canvasStore";
import type { BrushSettings, CanvasBounds, CanvasSelection, LayerPatch, LayerPlacement, NewCanvasLayer } from "../canvasTypes";
import type { PixelSample, SurfaceApi } from "../CanvasSurface";
import { lassoSelection, rectSelection, brushRange, brushValue } from "../tools/toolsInput";
import { carveLayerPng, cutoutPng } from "../cutout/cutoutPixels";
import "./fabric.css";

export type FabricSurfaceHost = {
  layerPixels(id: string): Promise<Blob>;
  compositePixels(): Promise<Blob>;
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

type Cutout = { object: FabricImage; layerId: string };

const TOOLS = [
  { id: "move", Icon: Move },
  { id: "brush", Icon: Brush },
  { id: "rect", Icon: SquareDashed },
  { id: "lasso", Icon: Lasso },
  { id: "text", Icon: Type },
] as const;

const CUTTABLE = new Set(["raster", "edit", "stroke", "region"]);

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
  return getComputedStyle(viewport).getPropertyValue("--color-accent").trim() || "#000000";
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
  const backgroundSourceRef = useRef<HTMLCanvasElement | null>(null);
  const backgroundSeq = useRef(0);
  const cutoutRef = useRef<Cutout | null>(null);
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
    canvas.isDrawingMode = tool === "brush";
    if (brush) {
      brush.color = settings.foreground;
      brush.width = settings.size;
    }
    canvas.selection = tool === "move";
    canvas.skipTargetFind = !(tool === "move" || tool === "text");
    canvas.defaultCursor = tool === "move" ? "default" : "crosshair";
    canvas.upperCanvasEl.dataset.tool = tool;
    if (tool !== "move") {
      if (cutoutRef.current) clearCutout();
      if (canvas.getActiveObject() && !canvas.isDrawingMode) canvas.discardActiveObject();
    }
    canvas.requestRenderAll();
  }

  function drawSelection(canvas: Canvas) {
    const previous = selectionRectRef.current;
    if (previous) canvas.remove(previous);
    selectionRectRef.current = null;
    const selection = latest.current.tab.selection;
    if (selection) {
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

  async function refreshBackground() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const seq = ++backgroundSeq.current;
    const { host: current, tab: live } = latest.current;
    try {
      const png = await current.compositePixels();
      if (seq !== backgroundSeq.current || canvasRef.current !== canvas) return;
      const { width, height } = latest.current.tab.doc;
      if (width !== live.doc.width || height !== live.doc.height) return;
      const source = await bitmapToCanvas(png, width, height);
      if (seq !== backgroundSeq.current || canvasRef.current !== canvas) return;
      backgroundSourceRef.current = source;
      canvas.backgroundImage = new FabricImage(source, {
        left: 0, top: 0, originX: "left", originY: "top", selectable: false, evented: false,
      });
      canvas.requestRenderAll();
    } catch (error) {
      if (!(error instanceof ArtError && error.code === "canvas_stale_action")) report(live.key, error);
    }
  }

  function clearCutout(refresh = true) {
    const cut = cutoutRef.current;
    if (!cut) return;
    cutoutRef.current = null;
    canvasRef.current?.remove(cut.object);
    canvasRef.current?.discardActiveObject();
    canvasRef.current?.requestRenderAll();
    if (refresh) void refreshBackground();
  }

  async function commitObject(object: FabricObject, draft: { name: string; kind: "stroke" | "text" }) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const live = latest.current.tab;
    try {
      const area = documentArea(object, live.doc.width, live.doc.height);
      if (!area) { canvas.remove(object); canvas.requestRenderAll(); return; }
      const png = await encodePng(renderArea(canvas, object, area));
      await latest.current.host.addLayer({ ...draft, png, x: area.x, y: area.y });
      await refreshBackground();
      canvas.remove(object);
      canvas.requestRenderAll();
    } catch (error) {
      report(latest.current.tab.key, error);
    }
  }

  function enqueueCommit(task: () => Promise<void>) {
    const run = async () => {
      committingRef.current = true;
      try { await task(); } finally { committingRef.current = false; }
    };
    const next = commitQueue.current.then(run, run);
    commitQueue.current = next.catch(() => undefined);
  }

  async function scaleCutout(target: FabricObject) {
    const cut = cutoutRef.current;
    const canvas = canvasRef.current;
    if (!cut || cut.object !== target || !canvas) return;
    const live = latest.current.tab;
    try {
      const area = documentArea(target, live.doc.width, live.doc.height);
      if (!area) return;
      const png = await encodePng(renderArea(canvas, target, area));
      await latest.current.host.patchLayer(cut.layerId, { png, x: area.x, y: area.y });
    } catch (error) {
      report(latest.current.tab.key, error);
    }
  }

  async function runCutout(mode: "cut" | "fill") {
    if (busyRef.current) return;
    const live = latest.current.tab;
    const selection = live.selection;
    if (!selection) { report(live.key, canvasError("canvas_mask_bounds")); return; }
    busyRef.current = true;
    deferBackgroundRef.current = true;
    try {
      const composite = await latest.current.host.compositePixels();
      if (latest.current.tab.selection !== selection) return;
      const bounds = selection.bounds;
      const doc = { width: live.doc.width, height: live.doc.height };
      const png = await cutoutPng(composite, selection.mask, bounds, doc);
      const id = await latest.current.host.addLayer({
        name: t("canvas.cutout.layerName"), kind: "raster", png, x: bounds.x, y: bounds.y,
      });
      const fill = mode === "fill" ? latest.current.tab.settings.background : null;
      for (const layer of live.doc.layers) {
        if (!layer.visible || layer.opacity <= 0 || layer.locked || !CUTTABLE.has(layer.kind)) continue;
        const source = await latest.current.host.layerPixels(layer.id);
        const carved = await carveLayerPng(source, selection.mask, doc, { x: layer.x, y: layer.y }, fill);
        if (carved) await latest.current.host.patchLayer(layer.id, { png: carved });
      }
      if (latest.current.tab.selection !== selection) return;
      latest.current.host.setSelection(null);
      latest.current.host.setTool("move");
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (cutoutRef.current) clearCutout(false);
      const source = await bitmapToCanvas(png, bounds.width, bounds.height);
      const image = new FabricImage(source, {
        left: bounds.x, top: bounds.y, originX: "left", originY: "top", selectable: true, evented: true, hasControls: true,
      });
      cutoutRef.current = { object: image, layerId: id };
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

  function bindEvents(canvas: Canvas) {
    canvas.on("path:created", ({ path }) => {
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
        const doc = latest.current.tab.doc;
        const text = new IText("", {
          left: opt.scenePoint.x, top: opt.scenePoint.y, originX: "left", originY: "top",
          fontSize: Math.max(12, Math.round(doc.height / 16)), fill: latest.current.tab.settings.foreground,
        });
        textObjects.current.add(text);
        canvas.add(text);
        canvas.setActiveObject(text);
        text.enterEditing();
        canvas.requestRenderAll();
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
      const doc = latest.current.tab.doc;
      if (drag.kind === "rect") canvas.remove(drag.shape);
      else if (drag.shape) canvas.remove(drag.shape);
      canvas.requestRenderAll();
      void (async () => {
        try {
          const result = drag.kind === "rect"
            ? await rectSelection(drag.start, point, doc.width, doc.height)
            : await lassoSelection([...drag.points, point], doc.width, doc.height);
          if (result) latest.current.host.setSelection(result);
        } catch (error) {
          report(latest.current.tab.key, error);
        }
      })();
    });

    canvas.on("object:modified", (event: ModifiedEvent) => {
      if (!(event.target instanceof FabricImage)) return;
      const cut = cutoutRef.current;
      if (!cut || cut.object !== event.target) return;
      void scaleCutout(event.target);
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
    setup();
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    window.addEventListener("resize", resize);
    viewport.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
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
  }, [tab.selection, viewport]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (tab.transitioning || tab.painting || tab.pendingStroke) return;
    if (committingRef.current || cutoutRef.current || deferBackgroundRef.current) return;
    void refreshBackground();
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
          aria-pressed={tab.tool === id} onClick={() => host.setTool(id)}>
          <Icon size={17} aria-hidden />
        </button>
      ))}
    </div>
  );

  const options = (
    <div className="canvas-manual-options cv-fabric-options" data-canvas-tools-ui data-key-area="canvas">
      {tab.tool === "brush" && (
        <>
          <label className="cv-fabric-field">{t("canvas.brush.size")}
            <input type="number" aria-label={t("canvas.brush.size")} min={brushRange.size.min} max={brushRange.size.max} step={brushRange.size.step}
              value={tab.settings.size}
              onChange={(event) => {
                const value = brushValue("size", event.currentTarget.valueAsNumber);
                if (value !== null) host.setBrush({ size: value });
              }} />
          </label>
          <label className="cv-fabric-field">{t("canvas.brush.foreground")}
            <input type="color" aria-label={t("canvas.brush.foreground")} value={tab.settings.foreground}
              onChange={(event) => host.setBrush({ foreground: event.currentTarget.value })} />
          </label>
          <label className="cv-fabric-field">{t("canvas.brush.background")}
            <input type="color" aria-label={t("canvas.brush.background")} value={tab.settings.background}
              onChange={(event) => host.setBrush({ background: event.currentTarget.value })} />
          </label>
        </>
      )}
      <button type="button" className="cr-chip cr-small" disabled={!tab.selection} onClick={() => void runCutout("cut")}>
        <Scissors size={14} aria-hidden />{t("canvas.cutout.action")}
      </button>
      <button type="button" className="cr-chip cr-small" disabled={!tab.selection} onClick={() => void runCutout("fill")}>
        <PaintBucket size={14} aria-hidden />{t("canvas.cutout.fillAction")}
      </button>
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
        {!slots?.rail && rail}
        {!slots?.options && options}
      </div>
      {slots?.rail && createPortal(rail, slots.rail)}
      {slots?.options && createPortal(options, slots.options)}
    </>
  );
}
