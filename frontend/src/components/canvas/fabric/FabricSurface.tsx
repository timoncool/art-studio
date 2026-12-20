import { useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, RotateCcw, Brush, Circle, Copy, Eraser, Lasso, Loader2, Move, PaintBucket, Palette, Scissors, SquareDashed, Type } from "lucide-react";
import {
  Canvas, FabricImage, IText, PencilBrush, Polygon, Rect, Textbox,
  type FabricObject, type ModifiedEvent, type TPointerEventInfo,
} from "fabric";
import { Paintbrush, Plus, Shapes, X } from "lucide-react";
import MaskBrush, { type BrushGesture } from "./MaskBrush";
import { ShapeOptions } from "./ShapeOptions";
import { initialShape, shapeBox, shapeObject, type ShapeStyle } from "./shapes";
import { SelectionCorners } from "./SelectionCorners";
import { DEFAULT_TEXT, readText, type StoredText, type TextDraft } from "../adjust/adjustState";
import { strokePng } from "./selectionStroke";
import { recolourPng } from "./recolour";
import { ArtError } from "../../../lib/art";
import { typingIn } from "../../../lib/shortcuts";
import { modalOpen } from "../../../lib/modal";
import { canvasError } from "../canvasApi";
import {
  centeredView, frameView, drawing, encodePng, inBounds, toDocument, toViewport, visibleStageWidth, zoomAt, type CanvasView,
} from "../canvasPixels";
import { useCanvas, type CanvasCutout, type CanvasTab, type CompositeResultDraft } from "../canvasStore";
import type { BrushSettings, CanvasBounds, CanvasSelection, LayerPatch, LayerPlacement, NewCanvasLayer } from "../canvasTypes";
import type { PixelSample, SurfaceApi } from "../CanvasSurface";
import { brushSelection, lassoSelection, rectSelection, brushRange, brushValue } from "../tools/toolsInput";
import CutoutRecovery from "../cutout/CutoutRecovery";
import { cutoutBacking, cutoutPng } from "../cutout/cutoutPixels";
import "../tools/tools.css";
import { currentProjectVersion } from "../../projects/current";
import { fitTextFrame, textFrame } from "./textFrame";
import { bindInlineText, notifyInlineText } from "./inlineText";
import { eraseStroke, healWindow } from "./healDetail";
import "./fabric.css";

export type FabricSurfaceHost = {
  setBusy(active: boolean): void;
  addRecolour(draft: CompositeResultDraft, knockout: Blob): Promise<void>;
  addCutout(cut: CanvasCutout): Promise<string>;
  compositePixels(omitTop?: string): Promise<Blob>;
  addLayer(draft: NewCanvasLayer, placement?: LayerPlacement, validate?: () => void): Promise<string>;
  patchLayer(id: string, patch: LayerPatch, expectedGeneration: number): Promise<void>;
  setSelection(value: CanvasSelection | null): void;
  setTool(id: string): void;
  setBrush(patch: Partial<BrushSettings>): void;
};

export type FabricSurfaceProps = {
  tab: CanvasTab;
  viewport: HTMLElement;
  inspector?: Element | null;
  slots?: { rail?: HTMLElement | null; options?: HTMLElement | null; regionRail?: Ref<HTMLDivElement> };
  host: FabricSurfaceHost;
  onZoom?: (scale: number) => void;
  ref?: Ref<SurfaceApi>;
};

type ShapeDrag = {
  start: { x: number; y: number }; style: ShapeStyle; object?: FabricObject; tab: CanvasTab; project: number;
};

type Drag =
  | { kind: "text"; start: { x: number; y: number }; shape: Rect }
  | { kind: "rect"; start: { x: number; y: number }; shape: Rect }
  | { kind: "lasso"; points: { x: number; y: number }[]; shape: Polygon | null };

type Cutout = { object: FabricImage; layerId: string; generation: number };

// The server keeps one MI-GAN session across documents. Later strokes only need
// feedback if inference actually takes long enough to be noticed.
let eraserWarmed = false;

type TextTarget = { id: string; draft: TextDraft; tab: CanvasTab; project: number };
type MoveTarget = TextTarget | { id: string; shape: CanvasBounds; tab: CanvasTab; project: number };
type TextMove = {
  start: { x: number; y: number }; dx: number; dy: number; released: boolean; loading: boolean;
  target?: MoveTarget; preview?: FabricImage;
};
// Pending strokes can only advance through the layers committed by this chain.
type HealChain = { expected: CanvasTab; project: number; pending: number };

const TOOLS = [
  { id: "move", Icon: Move },
  { id: "rect", Icon: SquareDashed },
  { id: "lasso", Icon: Lasso },
  { id: "maskBrush", Icon: Paintbrush },
  { id: "region" }, // Live smart selection and crop/frame portal, in tab order.
  { id: "brush", Icon: Brush },
  { id: "heal", Icon: Eraser },
  { id: "text", Icon: Type },
  { id: "shapes", Icon: Shapes },
] as const;

function navigateTools(event: KeyboardEvent) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      !(event.currentTarget instanceof HTMLElement) || !(event.target instanceof HTMLElement)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]),input[type=color]"));
  const index = buttons.indexOf(event.target);
  if (index < 0) return;
  const next = new Map([
    ["ArrowUp", index - 1], ["ArrowLeft", index - 1], ["ArrowDown", index + 1], ["ArrowRight", index + 1],
    ["Home", 0], ["End", buttons.length - 1],
  ]).get(event.key);
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  buttons[(next + buttons.length) % buttons.length]?.focus();
}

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

// A new document from a work has the same stored PNG as its only layer and
// its merged image. Do not flatten it to another PNG just to decode it again.
function originalLayer(tab: CanvasTab) {
  const { descriptor, tags } = tab;
  const [node] = descriptor.stack;
  const [tag] = tags.layers;
  if (!tab.doc.sourceWork || tab.generation || tab.previews.size || tab.transitioning || tab.painting || tab.pendingStroke ||
      descriptor.stack.length !== 1 || node?.kind !== "layer" || tag?.kind !== "raster" ||
      !node.visible || node.opacity !== 1 || node.op !== "svg:src-over" || node.x !== 0 || node.y !== 0 ||
      !("hash" in node.png) || node.png.hash !== descriptor.merged.hash) return null;
  return tag.id;
}

async function bitmapToCanvas(blob: Blob, width: number, height: number, original = false): Promise<HTMLCanvasElement> {
  const bitmap = original ? await createImageBitmap(blob) : await createImageBitmap(blob, { colorSpaceConversion: "none" });
  try {
    const context = drawing(width, height);
    // Match mergeCanvas/renderDocument: draw the base at its natural size.
    if (original) context.drawImage(bitmap, 0, 0);
    else context.drawImage(bitmap, 0, 0, width, height);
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
  const shapeDrag = useRef<ShapeDrag | null>(null);
  const [shapeStyle, setShapeStyle] = useState(initialShape);
  const shapeStyleRef = useRef(shapeStyle);
  useLayoutEffect(() => { shapeStyleRef.current = shapeStyle; }, [shapeStyle]);
  const selectionRectRef = useRef<Rect | null>(null);
  const backgroundStamp = useRef<Pick<CanvasTab, "incarnation" | "generation" | "previews"> | null>(null);
  const backgroundSourceRef = useRef<HTMLCanvasElement | null>(null);
  const backgroundSeq = useRef(0);
  const cutoutRef = useRef<Cutout | null>(null);
  const [erasing, setErasing] = useState<"loading" | "removing" | null>(null);
  const [subtract, setSubtract] = useState(false);
  const maskChain = useRef<{ selection: CanvasSelection | null; pending: number } | null>(null);
  const [strokeWidth, setStrokeWidth] = useState("3");
  const strokeLimit = Math.max(tab.doc.width, tab.doc.height);
  const thickness = Number(strokeWidth);
  const canStroke = !tab.busy && !tab.transitioning && !tab.previews.size && !!tab.selection?.areas &&
    Number.isSafeInteger(thickness) && thickness >= 1 && thickness <= strokeLimit;
  const [cutoutScale, setCutoutScale] = useState<number | null>(null);
  const textObjects = useRef(new Map<IText | Textbox, TextTarget | undefined>());
  const textCommit = useRef<{ done: Promise<void>; failure?: unknown } | null>(null);
  const textFrames = useRef(new WeakMap<IText | Textbox, { bounds: CanvasBounds; outline: Rect }>());
  const textRequest = useRef(0);
  const textMove = useRef<TextMove | null>(null);
  const moveOutline = useRef<Rect | null>(null);
  const cancelledText = useRef(new WeakSet<IText | Textbox>());
  const committingRef = useRef(false);
  const deferBackgroundRef = useRef(false);
  const healChain = useRef<HealChain | null>(null);
  const commitQueue = useRef<Promise<void>>(Promise.resolve());
  const busyRef = useRef(false);
  const latest = useRef({ tab, host, viewport, inspector, onZoom });
  useLayoutEffect(() => { latest.current = { tab, host, viewport, inspector, onZoom }; });

  function cancelShape(canvas: Canvas) {
    const drag = shapeDrag.current;
    if (!drag) return;
    shapeDrag.current = null;
    if (drag.object) canvas.remove(drag.object);
    latest.current.host.setBusy(false);
    canvas.requestRenderAll();
  }

  function shapeCurrent(drag: ShapeDrag) {
    const state = useCanvas.getState();
    const active = state.tabs[drag.tab.key];
    return state.active === drag.tab.key && active?.incarnation === drag.tab.incarnation &&
      active.generation === drag.tab.generation && !active.transitioning && !active.previews.size &&
      currentProjectVersion() === drag.project;
  }

  function updateShape(canvas: Canvas, opt: TPointerEventInfo, release: boolean) {
    const drag = shapeDrag.current;
    if (!drag) return;
    if (latest.current.tab.tool !== "shapes" || !shapeCurrent(drag) || opt.e.type === "pointercancel") {
      cancelShape(canvas);
      return;
    }
    if (drag.object) canvas.remove(drag.object);
    const object = shapeObject(drag.start, opt.scenePoint, drag.style, opt.e.shiftKey);
    drag.object = object ?? undefined;
    if (object) canvas.add(object);
    canvas.requestRenderAll();
    if (!release) return;
    if (!object) { cancelShape(canvas); return; }
    shapeDrag.current = null;
    enqueueCommit(() => commitObject(object, {
      name: t(`canvas.tool.shape_${drag.style.kind}`), kind: "raster",
    }, undefined, drag));
  }

  function applyTool(canvas: Canvas) {
    const { tool, settings } = latest.current.tab;
    const brush = brushRef.current;
    if (tool !== "shapes") cancelShape(canvas);
    canvas.isDrawingMode = tool === "brush" || tool === "heal";
    if (brush) {
      brush.color = tool === "heal" ? accentOf(latest.current.viewport) : settings.foreground;
      brush.width = settings.size;
    }
    if (tool !== "text") {
      for (const text of textObjects.current.keys()) if (text.isEditing) text.exitEditing();
    }
    if (tool !== "move" && textMove.current) stopTextMove(canvas);
    canvas.selection = tool === "move" && !!cutoutRef.current;
    canvas.skipTargetFind = !(tool === "move" || tool === "text");
    canvas.defaultCursor = tool === "move" ? "grab" : "crosshair";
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
    if (selection && latest.current.tab.tool !== "smart" && latest.current.tab.tool !== "maskBrush") {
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
    const { tab: { doc, tool }, viewport: area } = latest.current;
    const next = viewRef.current;
    // Keep a grabbable part of the image in sight even after a resize or a
    // zoom in a corner. Framing has its own stricter constraints.
    const keep = (origin: number, extent: number, room: number) => {
      if (!room) return origin;
      const grip = Math.min(32, extent / 2, room / 4);
      return Math.max(grip - extent, Math.min(room - grip, origin));
    };
    const view = tool === "frame" ? next : {
      scale: next.scale,
      x: keep(next.x, doc.width * next.scale, area.clientWidth),
      y: keep(next.y, doc.height * next.scale, area.clientHeight),
    };
    viewRef.current = view;
    const frame = container.current?.parentElement;
    frame?.style.setProperty("--cv-origin-x", view.x + "px");
    frame?.style.setProperty("--cv-origin-y", view.y + "px");
    frame?.style.setProperty("--cv-zoom", String(view.scale));
    canvas.setViewportTransform([view.scale, 0, 0, view.scale, view.x, view.y]);
    canvas.requestRenderAll();
    latest.current.onZoom?.(view.scale);
  }

  function center(actual: boolean, keep?: CanvasView) {
    fittedRef.current = !actual;
    const element = latest.current.viewport;
    const stageInspector = latest.current.inspector;
    const width = stageInspector
      ? visibleStageWidth(element.getBoundingClientRect(), element.clientWidth, stageInspector.getBoundingClientRect())
      : element.clientWidth;
    const height = element.clientHeight;
    if (!width || !height) return;
    const { doc, tool } = latest.current.tab;
    viewRef.current = tool === "frame"
      ? frameView(doc, width, height, keep ?? (actual ? centeredView(doc.width, doc.height, width, height, true) : undefined))
      : centeredView(doc.width, doc.height, width, height, actual);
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
      const base = !omitTop && useCanvas.getState().active === live.key ? originalLayer(snapshot) : null;
      const png = base ? await useCanvas.getState().layerPixels(live.key, base) : await current.compositePixels(omitTop);
      if (seq !== backgroundSeq.current || canvasRef.current !== canvas) return;
      const { width, height } = latest.current.tab.doc;
      if (width !== live.doc.width || height !== live.doc.height) return;
      const source = await bitmapToCanvas(png, width, height, !!base);
      if (seq !== backgroundSeq.current || canvasRef.current !== canvas) return;
      const active = useCanvas.getState().tabs[live.key];
      if (useCanvas.getState().active !== live.key || active?.incarnation !== snapshot.incarnation ||
          active.generation !== snapshot.generation || active.previews !== snapshot.previews) return;
      backgroundSourceRef.current = source;
      backgroundStamp.current = omitTop ? null : {
        incarnation: snapshot.incarnation, generation: snapshot.generation, previews: snapshot.previews,
      };
      canvas.backgroundImage = new FabricImage(source, {
        left: 0, top: 0, originX: "left", originY: "top", selectable: false, evented: false,
      });
      canvas.requestRenderAll();
      return true;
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

  async function healStroke(path: FabricObject, chain: HealChain) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { host: owner, tab: live } = latest.current;
    const snapshot = useCanvas.getState().tabs[live.key];
    let feedback: ReturnType<typeof setTimeout> | undefined;
    try {
      const { expected, project } = chain;
      if (!snapshot || snapshot.incarnation !== live.incarnation || snapshot.key !== expected.key ||
          snapshot.incarnation !== expected.incarnation || snapshot.head !== expected.head ||
          snapshot.generation !== expected.generation || snapshot.previews !== expected.previews ||
          snapshot.transitioning || project !== currentProjectVersion() || useCanvas.getState().active !== live.key)
        throw canvasError("canvas_stale_action");
      const { width, height } = snapshot.doc;
      const area = documentArea(path, width, height);
      if (!area) return;
      if (!healWindow(area, width, height)) throw canvasError("canvas_mask_bounds", t("canvas.tool.healHint"));
      const stamp = backgroundStamp.current;
      if (!stamp || stamp.incarnation !== snapshot.incarnation || stamp.generation !== snapshot.generation ||
          stamp.previews !== snapshot.previews) throw canvasError("canvas_stale_action");
      const source = backgroundSourceRef.current;
      if (!source || source.width !== width || source.height !== height) throw canvasError("canvas_mask_loading");
      const assertCurrent = () => {
        const state = useCanvas.getState();
        const current = state.tabs[live.key];
        if (canvasRef.current !== canvas || state.active !== live.key || project !== currentProjectVersion() ||
            current?.incarnation !== snapshot.incarnation || current.transitioning || current.head !== expected.head ||
            current.generation !== snapshot.generation || current.previews !== snapshot.previews)
          throw canvasError("canvas_stale_action");
      };
      path.set({ opacity: 1 });
      const stroke = renderArea(canvas, path, area);
      path.set({ opacity: 0.45 });
      if (eraserWarmed) feedback = setTimeout(() => {
        if (canvasRef.current === canvas) setErasing("removing");
      }, 250);
      else setErasing("loading");
      const png = await eraseStroke(source, stroke, area, assertCurrent, t("canvas.tool.healHint"));
      eraserWarmed = true;
      assertCurrent();
      const added = await owner.addLayer({ kind: "raster", name: t("canvas.tool.heal"), png, x: area.x, y: area.y });
      const committed = useCanvas.getState().tabs[live.key];
      if (canvasRef.current !== canvas || committed?.incarnation !== snapshot.incarnation ||
          project !== currentProjectVersion()) return;
      if (committed.generation !== snapshot.generation + 1 || committed.saved !== committed.generation ||
          committed.lastEdit?.parent !== snapshot.head || committed.layers[0]?.id !== added ||
          committed.previews !== snapshot.previews) throw canvasError("canvas_stale_action");
      chain.expected = committed;
      await refreshBackground();
    } catch (error) {
      const state = useCanvas.getState();
      const current = state.tabs[live.key];
      // A replacement document owns its own feedback. A concurrent edit in the same
      // document must refresh here because syncDocument skips an in-flight commit.
      if (canvasRef.current !== canvas || current?.incarnation !== live.incarnation ||
          state.active !== live.key || chain.project !== currentProjectVersion()) return;
      if (!current.transitioning && (current.generation !== backgroundStamp.current?.generation ||
          current.previews !== backgroundStamp.current?.previews)) await refreshBackground();
      throw error;
    } finally {
      clearTimeout(feedback);
      if (canvasRef.current === canvas) {
        setErasing(null);
        canvas.remove(path);
        canvas.requestRenderAll();
      }
    }
  }

  function textIsCurrent(target: MoveTarget) {
    const state = useCanvas.getState();
    const current = state.tabs[target.tab.key];
    return state.active === target.tab.key && current?.incarnation === target.tab.incarnation &&
      current.head === target.tab.head && current.generation === target.tab.generation &&
      current.previews === target.tab.previews && !current.transitioning &&
      currentProjectVersion() === target.project &&
      current.layers.some(layer => layer.id === target.id && layer.editable &&
        ("shape" in target ? !!shapeBox(layer) : layer.kind === "text"));
  }

  async function commitObject(object: FabricObject, draft: { name: string; kind: "stroke" | "text" | "raster" }, editing?: TextTarget, shape?: ShapeDrag) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { tab: live, host: hostAtCommit } = latest.current;
    try {
      const frame = object instanceof IText ? textFrames.current.get(object)?.bounds : undefined;
      const area = documentArea(object, live.doc.width, live.doc.height);
      if (!area) {
        canvas.remove(object);
        if (editing) await refreshBackground();
        canvas.requestRenderAll();
        if (draft.kind === "text") throw canvasError("canvas_invalid_layer");
        return;
      }
      // Layer opacity belongs to the stack, not the saved raster.
      if (editing) object.set({ opacity: editing.draft.style.opacity });
      const png = await encodePng(renderArea(canvas, object, area));
      if (canvasRef.current !== canvas) return;
      // The raster is the shared canvas preview; TextLayers also needs the editable recipe after reload.
      const stored = editing?.tab.layers.find(layer => layer.id === editing.id)?.meta.text as StoredText | undefined;
      const text: StoredText | null = object instanceof IText ? {
        ...stored,
        text: object.text,
        boxWidth: frame?.width ?? Math.max(1, Math.ceil(object.width)),
        ...(frame ? { boxHeight: frame.height } : {}),
        anchorOffset: { ...stored?.anchorOffset, x: Math.round(object.left) - area.x, y: Math.round(object.top) - area.y },
        style: { ...(editing?.draft.style ?? DEFAULT_TEXT), family: object.fontFamily, size: object.fontSize, lineSpacing: object.lineHeight,
          colour: typeof object.fill === "string" ? object.fill : DEFAULT_TEXT.colour },
      } : null;
      const raster = { png, x: area.x, y: area.y, ...(text ? { meta: { text } } : {}) };
      if (editing) {
        if (!textIsCurrent(editing)) throw canvasError("canvas_stale_action");
        await hostAtCommit.patchLayer(editing.id, raster, editing.tab.generation);
      } else if (shape) {
        await hostAtCommit.addLayer({ ...draft, ...raster,
          meta: { shape: shape.style.kind, width: area.width, height: area.height },
        }, undefined, () => {
          if (canvasRef.current !== canvas || !shapeCurrent(shape)) throw canvasError("canvas_stale_action");
        });
      } else await hostAtCommit.addLayer({ ...draft, ...raster });
      if (canvasRef.current !== canvas) return;
      await refreshBackground();
      canvas.remove(object);
      canvas.requestRenderAll();
    } catch (error) {
      if (canvasRef.current === canvas) { canvas.remove(object); void refreshBackground(); }
      throw error;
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
    return next;
  }

  function commitMask(stroke: BrushGesture) {
    const canvas = canvasRef.current;
    const { tab: start, project } = stroke;
    // Two consecutive gestures can overlap PNG encoding. Only our preceding
    // stroke may change the selection between enqueuing and applying this one.
    const chain = maskChain.current ?? { selection: tab.selection, pending: 0 };
    maskChain.current = chain;
    chain.pending++;
    const current = () => {
      const state = useCanvas.getState();
      const active = state.tabs[start.key];
      return canvasRef.current === canvas && state.active === start.key && active?.incarnation === start.incarnation &&
        active.generation === start.generation && active.selection === chain.selection &&
        !active.transitioning && !active.previews.size && currentProjectVersion() === project;
    };
    enqueueCommit(async () => {
      try {
        if (!current()) return;
        const next = await brushSelection(chain.selection, start.doc, stroke);
        if (current() && next !== chain.selection) {
          host.setSelection(next);
          chain.selection = next;
        }
      } finally {
        if (--chain.pending === 0 && maskChain.current === chain) maskChain.current = null;
      }
    });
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
      await owner.patchLayer(cut.layerId, { png, x: area.x, y: area.y }, cut.generation);
      const updated = useCanvas.getState().tabs[live.key];
      if (canvasRef.current !== canvas || updated?.incarnation !== live.incarnation) return;
      if (updated.layers[0]?.id !== cut.layerId || updated.generation !== cut.generation + 1) { clearCutout(); return; }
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

  async function strokeSelection(live: CanvasTab, owner: FabricSurfaceHost) {
    const { selection, doc, settings } = live;
    const canvas = canvasRef.current;
    const project = currentProjectVersion();
    if (!selection || !canvas) throw canvasError("canvas_stale_action");
    const validate = () => {
      const state = useCanvas.getState();
      const current = state.tabs[live.key];
      if (canvasRef.current !== canvas || currentProjectVersion() !== project || state.active !== live.key ||
          current?.incarnation !== live.incarnation || current.generation !== live.generation ||
          current.selection !== selection || current.previews.size || current.transitioning || current.painting ||
          current.pendingStroke) throw canvasError("canvas_stale_action");
    };
    try {
      validate();
      const png = await strokePng(selection, doc, thickness, settings.foreground, t("canvasRegion.error.region_empty_selection"));
      validate();
      const { x, y } = selection.bounds;
      await owner.addLayer({ kind: "raster", name: t("canvas.cutout.stroke"), x, y, png }, undefined, validate);
      if (canvasRef.current === canvas && useCanvas.getState().tabs[live.key]?.selection === selection) owner.setSelection(null);
    } finally {
      if (canvas === canvasRef.current) await refreshBackground();
    }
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
      const id = await owner.addCutout({ source: composite, destination, name: t("canvas.cutout.layerName"), generation: live.generation, selection,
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

  function hitText(x: number, y: number, live = latest.current.tab) {
    for (const layer of live.layers) {
      if (!layer.editable || layer.kind !== "text" || !layer.opacity) continue;
      const draft = readText(layer);
      if (!draft) continue;
      const { anchor, style, boxWidth } = draft;
      const left = Math.min(layer.x, anchor.x);
      const top = Math.min(layer.y, anchor.y);
      const lines = draft.text.split("\n").length;
      const right = anchor.x + boxWidth + style.outline;
      const bottom = anchor.y + (draft.boxHeight ?? (style.size * (1.13 + (lines - 1) * style.lineSpacing) + style.outline));
      if (x >= left && x < right && y >= top && y < bottom) return { layer, draft };
    }
    return null;
  }

  // A shape is a normal raster layer. Move only its position, never resample
  // its PNG. Follow the same transient overlay and undo path as text.
  function hitMovable(x: number, y: number, live = latest.current.tab) {
    const text = hitText(x, y, live);
    for (const layer of live.layers) {
      if (layer === text?.layer) return text;
      const shape = shapeBox(layer);
      if (shape && inBounds(shape, { x, y })) return { layer, shape };
    }
    return text;
  }

  function showTextSelection(canvas: Canvas, live: CanvasTab) {
    const previous = moveOutline.current;
    if (previous) canvas.remove(previous);
    moveOutline.current = null;
    if (live.tool !== "move" || cutoutRef.current) return;
    const layer = live.layers.find(item => item.id === live.activeLayerId);
    const draft = layer?.editable && layer.opacity ? readText(layer) : null;
    const box = layer && shapeBox(layer);
    if (!draft && !box) return;
    const outline = frameOutline();
    if (box) outline.set({ left: box.x, top: box.y, width: box.width, height: box.height });
    else if (draft) outline.set({
      left: draft.anchor.x, top: draft.anchor.y, width: draft.boxWidth,
      height: draft.boxHeight ?? draft.style.size * (1.13 + (draft.text.split("\n").length - 1) * draft.style.lineSpacing),
    });
    moveOutline.current = outline;
    canvas.add(outline);
    canvas.requestRenderAll();
  }

  function stopTextMove(canvas: Canvas) {
    const drag = textMove.current;
    textMove.current = null;
    if (drag?.preview) canvas.remove(drag.preview);
    if (drag?.loading) void refreshBackground();
    showTextSelection(canvas, latest.current.tab);
  }

  function positionTextMove(canvas: Canvas, drag: TextMove) {
    const target = drag.target;
    if (!target) return;
    const layer = target.tab.layers.find(item => item.id === target.id)!;
    const anchor = "shape" in target ? target.shape : target.draft.anchor;
    moveOutline.current?.set({ left: anchor.x + drag.dx, top: anchor.y + drag.dy });
    drag.preview?.set({ left: layer.x + drag.dx, top: layer.y + drag.dy });
    canvas.requestRenderAll();
  }

  async function previewTextMove(canvas: Canvas, drag: TextMove, target: MoveTarget) {
    drag.loading = true;
    const active = () => textMove.current === drag && canvasRef.current === canvas && textIsCurrent(target);
    try {
      const data = await useCanvas.getState().layerPixels(target.tab.key, target.id);
      if (!active()) return;
      const bitmap = await createImageBitmap(data);
      const raster = drawing(bitmap.width, bitmap.height);
      try { raster.drawImage(bitmap, 0, 0); } finally { bitmap.close(); }
      if (!active() || !await refreshBackground(target.id) || !active()) return;
      const layer = target.tab.layers.find(item => item.id === target.id)!;
      drag.preview = new FabricImage(raster.canvas, {
        originX: "left", originY: "top", opacity: layer.opacity, selectable: false, evented: false,
      });
      canvas.add(drag.preview);
      if (moveOutline.current) canvas.bringObjectToFront(moveOutline.current);
      positionTextMove(canvas, drag);
    } catch (error) {
      if (active()) report(target.tab.key, error);
    }
  }

  function updateTextMove(canvas: Canvas, drag: TextMove) {
    const target = drag.target;
    if (textMove.current !== drag || !target) return;
    if (!textIsCurrent(target)) { stopTextMove(canvas); return; }
    const moved = drag.dx !== 0 || drag.dy !== 0;
    if (!drag.released) {
      positionTextMove(canvas, drag);
      if (moved && !drag.loading) void previewTextMove(canvas, drag, target);
      return;
    }
    if (!moved) { stopTextMove(canvas); return; }
    textMove.current = null;
    const layer = target.tab.layers.find(item => item.id === target.id)!;
    const owner = latest.current.host;
    enqueueCommit(async () => {
      try {
        if (!textIsCurrent(target)) throw canvasError("canvas_stale_action");
        // Only translate the layer. readText derives the anchor from its stored
        // offset, so no recipe changes, re-rasterization or new layer are needed.
        await owner.patchLayer(target.id, { x: layer.x + drag.dx, y: layer.y + drag.dy }, target.tab.generation);
      } finally {
        if (canvasRef.current === canvas) {
          await refreshBackground();
          if (drag.preview) canvas.remove(drag.preview);
          canvas.requestRenderAll();
        }
      }
    });
  }

  function startTextMove(canvas: Canvas, opt: TPointerEventInfo) {
    if (textMove.current || cutoutRef.current || (opt.target && !(opt.target instanceof IText))) return;
    const { key, incarnation } = latest.current.tab;
    const project = currentProjectVersion();
    const drag: TextMove = {
      start: { x: opt.scenePoint.x, y: opt.scenePoint.y }, dx: 0, dy: 0, released: false, loading: false,
    };
    textMove.current = drag;
    const grab = () => {
      if (textMove.current !== drag || canvasRef.current !== canvas) return;
      const state = useCanvas.getState();
      const live = state.tabs[key];
      if (state.active !== key || live?.incarnation !== incarnation || currentProjectVersion() !== project ||
          live.tool !== "move" || live.busy || live.transitioning || live.previews.size) {
        textMove.current = null;
        return;
      }
      const hit = hitMovable(drag.start.x, drag.start.y, live);
      if (!hit) { textMove.current = null; return; }
      const id = hit.layer.id;
      drag.target = "shape" in hit ? { id, shape: hit.shape, tab: live, project } : { id, draft: hit.draft, tab: live, project };
      state.changeView(key, { activeLayerId: id });
      showTextSelection(canvas, { ...live, activeLayerId: id });
      updateTextMove(canvas, drag);
    };
    // A click on Move can blur the textarea and start an async PNG save.
    // Buffer even a complete first gesture while that exact commit finishes.
    const pending = textCommit.current;
    if (pending) void pending.done.then(() => {
      if (!pending.failure) grab();
      else if (textMove.current === drag) textMove.current = null;
    });
    else grab();
  }

  async function openText(canvas: Canvas, hit: NonNullable<ReturnType<typeof hitText>>) {
    const { tab: live, host: owner } = latest.current;
    if (live.busy || live.transitioning || textObjects.current.size) return;
    const request = ++textRequest.current;
    const { layer, draft } = hit;
    const target = { id: layer.id, draft, tab: live, project: currentProjectVersion() };
    if (!textIsCurrent(target)) return;
    if (live.tool !== "text") owner.setTool("text");
    useCanvas.getState().changeView(live.key, { activeLayerId: layer.id });
    if (!await refreshBackground(layer.id) || canvasRef.current !== canvas || request !== textRequest.current) return;
    const current = useCanvas.getState().tabs[live.key];
    if (!textIsCurrent(target) || current.tool !== "text" || current.activeLayerId !== layer.id || current.busy) {
      await refreshBackground();
      return;
    }
    beginText(canvas, draft.anchor.x, draft.anchor.y, target);
  }

  function frameOutline() {
    return new Rect({
      left: 0, top: 0, width: 1, height: 1, originX: "left", originY: "top", selectable: false,
      evented: false, fill: "transparent", stroke: accentOf(latest.current.viewport), strokeUniform: true,
      strokeWidth: 1 / viewRef.current.scale, strokeDashArray: [5 / viewRef.current.scale, 3 / viewRef.current.scale],
    });
  }

  function beginText(canvas: Canvas, left: number, top: number, editing?: TextTarget, bounds?: CanvasBounds) {
    const { tab: live, viewport: area } = latest.current;
    if (live.busy || live.transitioning || (!editing && !inBounds({ x: 0, y: 0, width: live.doc.width, height: live.doc.height }, { x: left, y: top }))) return;
    const style = editing?.draft.style ?? { ...DEFAULT_TEXT, colour: live.settings.foreground,
      size: Math.min(512, Math.max(12, Math.round(live.doc.height / 16))) };
    const frame = bounds ?? (editing?.draft.boxHeight ? {
      x: left, y: top, width: editing.draft.boxWidth, height: editing.draft.boxHeight,
    } : undefined);
    const options = {
      left, top, originX: "left", originY: "top",
      fontFamily: style.family, lineHeight: style.lineSpacing, fontSize: style.size,
      fontWeight: style.weight, fontStyle: style.italic ? "italic" : "normal", textAlign: style.align,
      fill: style.colour, charSpacing: style.tracking * 1000 / Math.max(1, style.size),
      stroke: style.outline ? style.colour : null, strokeWidth: style.outline ? style.outline * 2 : frame ? 0 : 1,
      opacity: style.opacity * (live.layers.find(layer => layer.id === editing?.id)?.opacity ?? 1),
    } as const;
    const value = editing?.draft.text ?? "";
    const text = frame ? new Textbox(value, { ...options, width: frame.width, minWidth: 1 }) : new IText(value, options);
    if (frame && text instanceof Textbox) {
      const outline = frameOutline();
      outline.set({ left, top, width: frame.width, height: frame.height });
      canvas.add(outline);
      textFrames.current.set(text, { bounds: frame, outline });
      fitTextFrame(text, frame, style.tracking);
    }
    textObjects.current.set(text, editing);
    canvas.add(text);
    canvas.setActiveObject(text);
    text.enterEditing();
    const input = text.hiddenTextarea;
    if (editing) text.selectAll();
    input?.addEventListener("blur", event => {
      if (event.relatedTarget instanceof HTMLInputElement && event.relatedTarget.type === "color") return;
      if (text.isEditing && canvasRef.current === canvas) text.exitEditing();
    });
    input?.setAttribute("aria-label", t("canvas.tool.text"));
    input?.setAttribute("aria-description", t("canvas.tool.textKeys"));
    input?.addEventListener("keydown", event => {
      if (event.isComposing || !text.isEditing || event.defaultPrevented) return;
      if (event.key !== "Escape" && event.key !== "Tab" &&
          !(event.key === "Enter" && (event.ctrlKey || event.metaKey))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") cancelledText.current.add(text);
      text.exitEditing();
      if (canvas === canvasRef.current && area.isConnected) area.focus({ preventScroll: true });
    }, true);
    canvas.requestRenderAll();
  }

  function bindEvents(canvas: Canvas) {
    canvas.on("path:created", ({ path }) => {
      if (latest.current.tab.tool === "heal") {
        path.set({ selectable: false, evented: false, opacity: 0.45 });
        const chain = healChain.current ?? {
          project: currentProjectVersion(), expected: latest.current.tab, pending: 0,
        };
        healChain.current = chain;
        chain.pending++;
        enqueueCommit(async () => {
          try { await healStroke(path, chain); }
          finally {
            if (--chain.pending === 0 && healChain.current === chain) healChain.current = null;
          }
        });
        return;
      }
      const opacity = latest.current.tab.settings.opacity;
      path.set({ selectable: false, evented: false, opacity });
      canvas.requestRenderAll();
      enqueueCommit(() => commitObject(path, { name: t("canvas.kind.stroke"), kind: "stroke" }));
    });

    canvas.on("mouse:down", (opt: TPointerEventInfo) => {
      const tool = latest.current.tab.tool;
      if (tool === "shapes") {
        const live = latest.current.tab;
        const start = { x: opt.scenePoint.x, y: opt.scenePoint.y };
        if (("button" in opt.e && opt.e.button > 0) || shapeDrag.current || live.busy || live.transitioning || live.temporaryPan ||
            live.previews.size || !inBounds({ ...live.doc, x: 0, y: 0 }, start)) return;
        shapeDrag.current = { start, style: shapeStyleRef.current, tab: live, project: currentProjectVersion() };
        latest.current.host.setBusy(true);
      } else if (tool === "move") startTextMove(canvas, opt);
      else if (tool === "rect") {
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
        if (opt.target instanceof IText || dragRef.current || useCanvas.getState().tabs[latest.current.tab.key]?.busy) return;
        const hit = hitText(opt.scenePoint.x, opt.scenePoint.y);
        if (hit) void openText(canvas, hit);
        else {
          const start = { x: opt.scenePoint.x, y: opt.scenePoint.y };
          const { width, height } = latest.current.tab.doc;
          if (!inBounds({ x: 0, y: 0, width, height }, start)) return;
          textRequest.current++;
          const shape = frameOutline();
          shape.set({ visible: false });
          canvas.add(shape);
          dragRef.current = { kind: "text", start, shape };
        }
      }
    });

    canvas.on("mouse:dblclick", (opt: TPointerEventInfo) => {
      if (opt.target || latest.current.tab.tool !== "move") return;
      const hit = hitText(opt.scenePoint.x, opt.scenePoint.y);
      if (hit) void openText(canvas, hit);
    });

    canvas.on("mouse:move", (opt: TPointerEventInfo) => {
      if (shapeDrag.current) { updateShape(canvas, opt, false); return; }
      const moving = textMove.current;
      if (moving) {
        canvas.setCursor("move");
        moving.dx = Math.round(opt.scenePoint.x - moving.start.x);
        moving.dy = Math.round(opt.scenePoint.y - moving.start.y);
        updateTextMove(canvas, moving);
        return;
      }
      const drag = dragRef.current;
      if (!drag) {
        if (latest.current.tab.tool === "move" && !cutoutRef.current && !opt.target) {
          canvas.setCursor(hitMovable(opt.scenePoint.x, opt.scenePoint.y) ? "move" : "grab");
        }
        return;
      }
      const point = { x: opt.scenePoint.x, y: opt.scenePoint.y };
      if (drag.kind === "text") {
        const box = textFrame(drag.start, point, latest.current.tab.doc, viewRef.current.scale);
        drag.shape.set(box ? {
          left: box.x, top: box.y, width: box.width, height: box.height, visible: true,
        } : { visible: false });
        canvas.requestRenderAll();
      } else if (drag.kind === "rect") {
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
      if (shapeDrag.current) { updateShape(canvas, opt, true); return; }
      const moving = textMove.current;
      if (moving) {
        moving.dx = Math.round(opt.scenePoint.x - moving.start.x);
        moving.dy = Math.round(opt.scenePoint.y - moving.start.y);
        moving.released = true;
        updateTextMove(canvas, moving);
        return;
      }
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      const point = { x: opt.scenePoint.x, y: opt.scenePoint.y };
      const { doc, selection } = latest.current.tab;
      const hostAtRelease = latest.current.host;
      if (drag.kind === "text") {
        canvas.remove(drag.shape);
        canvas.requestRenderAll();
        if (latest.current.tab.tool !== "text") return;
        const box = textFrame(drag.start, point, doc, viewRef.current.scale);
        beginText(canvas, box?.x ?? drag.start.x, box?.y ?? drag.start.y, undefined, box ?? undefined);
        return;
      }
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

    canvas.on("text:editing:entered", notifyInlineText);
    canvas.on("text:changed", ({ target }) => {
      const frame = textFrames.current.get(target);
      if (frame && target instanceof Textbox) {
        fitTextFrame(target, frame.bounds, textObjects.current.get(target)?.draft.style.tracking ?? 0);
      }
      notifyInlineText();
    });
    canvas.on("text:editing:exited", ({ target }) => {
      const editing = textObjects.current.get(target);
      if (!textObjects.current.delete(target)) return;
      const frame = textFrames.current.get(target);
      if (frame) canvas.remove(frame.outline);
      if (!target.text.trim() || cancelledText.current.delete(target) ||
          (editing && target.text === editing.draft.text && target.fill === editing.draft.style.colour)) {
        // Fabric fires object:modified on this same canvas after editing:exited.
        queueMicrotask(() => {
          if (canvasRef.current !== canvas) return;
          canvas.remove(target);
          if (editing) void refreshBackground();
          canvas.requestRenderAll();
        });
        notifyInlineText();
        return;
      }
      // While the PNG is encoding a new Move gesture targets the future layer,
      // not Fabric's outgoing edit object.
      target.set({ selectable: false, evented: false });
      // Keep the pending marker through blur -> click, including the host's save.
      const pending: NonNullable<typeof textCommit.current> = { done: Promise.resolve() };
      textCommit.current = pending;
      pending.done = enqueueCommit(async () => {
        try { await commitObject(target, { name: t("canvas.kind.text"), kind: "text" }, editing); }
        catch (error) {
          pending.failure = error ?? canvasError("canvas_unsaved");
          throw pending.failure;
        }
      }).finally(() => {
        if (textCommit.current === pending && !pending.failure) textCommit.current = null;
        notifyInlineText();
      });
      notifyInlineText();
    });

    canvas.on("selection:cleared", () => {
      if (cutoutRef.current && busyRef.current === false) clearCutout();
    });
  }

  const syncDocument = useEffectEvent(() => {
    if (!canvasRef.current || tab.transitioning || tab.painting || tab.pendingStroke) return;
    if (committingRef.current || deferBackgroundRef.current) return;
    if (cutoutRef.current?.generation === tab.generation && !tab.previews.size) return;
    clearCutout(false);
    void refreshBackground();
  });

  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const releaseText = bindInlineText(tab.key, {
      hasText: () => textCommit.current !== null || [...textObjects.current.keys()].some(text => !!text.text.trim()),
      flush: async () => {
        for (const text of textObjects.current.keys()) {
          if (text.isEditing && text.text.trim()) text.exitEditing();
        }
        const pending = textCommit.current;
        if (!pending) return;
        await pending.done;
        if (pending.failure) throw pending.failure;
        if (textCommit.current || [...textObjects.current.keys()].some(text => !!text.text.trim()))
          throw canvasError("canvas_stale_action");
      },
    });
    const dispose = () => {
      releaseText();
      textCommit.current = null;
      backgroundSeq.current++;
      const canvas = canvasRef.current;
      if (!canvas) return;
      latest.current.host.setBusy(false);
      setErasing(null);
      healChain.current = null;
      maskChain.current = null;
      delete viewport.dataset.compositeReady;
      canvasRef.current = null;
      brushRef.current = null;
      dragRef.current = null;
      shapeDrag.current = null;
      textMove.current = null;
      moveOutline.current = null;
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
        // Setup, selection and sizing all schedule empty paints before the
        // async composite arrives. Only a painted background may cover Hero.
        canvas.on("after:render", ({ ctx }) => {
          if (canvasRef.current === canvas && ctx === canvas.getContext() && canvas.backgroundImage && !viewport.dataset.compositeReady) {
            viewport.dataset.compositeReady = "true";
          }
        });
        canvas.upperCanvasEl.classList.add("cv-picture");
        const brush = new PencilBrush(canvas);
        canvas.freeDrawingBrush = brush;
        brushRef.current = brush;
        sizeRef.current = { width, height };
        bindEvents(canvas);
        center(false);
        applyTool(canvas);
        drawSelection(canvas);
        // syncDocument owns the first background load; don't start it twice.
      } catch (error) {
        element.replaceChildren();
        canvasRef.current = null;
        report(tab.key, error);
      }
    };
    const resize = () => {
      const canvas = canvasRef.current;
      if (!canvas) {
        // An initially hidden viewport had no backing canvas at mount.
        setup();
        if (canvasRef.current) syncDocument();
        return;
      }
      const width = viewport.clientWidth;
      const height = viewport.clientHeight;
      if (!width || !height) return;
      if (sizeRef.current.width === width && sizeRef.current.height === height) return;
      sizeRef.current = { width, height };
      canvas.setDimensions({ width, height });
      if (fittedRef.current) center(false);
      else if (latest.current.tab.tool === "frame") center(true, viewRef.current);
      else applyView();
      // setDimensions clears both backing stores. Repaint before the next
      // browser paint instead of flashing the viewport fill on resize.
      if (canvas.backgroundImage) canvas.renderAll();
    };
    // Take ownership before Fabric starts a stroke or a selection. The
    // surrounding result actions (including drag to chat) are not canvas hits.
    let space = false;
    let pan: { id: number; start: ReturnType<typeof cssPoint>; view: CanvasView; fitted: boolean } | null = null;
    const cursor = () => {
      if (pan || space) viewport.dataset.fabricPan = pan ? "grabbing" : "grab";
      else delete viewport.dataset.fabricPan;
    };
    const finishPan = (cancel: boolean) => {
      const held = pan;
      if (!held) return;
      pan = null;
      if (viewport.hasPointerCapture?.(held.id)) viewport.releasePointerCapture(held.id);
      cursor();
      if (cancel) {
        fittedRef.current = held.fitted;
        viewRef.current = held.view;
        applyView();
      }
    };
    const panKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && pan) {
        event.preventDefault();
        event.stopPropagation();
        finishPan(true);
        return;
      }
      if (event.code !== "Space" && event.key !== " ") return;
      if (event.type === "keyup") { space = false; cursor(); return; }
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.isComposing ||
          typingIn(event.target) || modalOpen() || !viewport.clientWidth) return;
      const target = event.target;
      const inside = target instanceof Element && viewport.contains(target);
      if (!inside && !viewport.matches(":hover")) return;
      if (target instanceof Element && target.closest("input,select,textarea,button,a,[role=button]")) return;
      event.preventDefault();
      space = true;
      cursor();
    };
    const startPan = (event: PointerEvent) => {
      const canvas = canvasRef.current;
      const live = latest.current.tab;
      if (!canvas || pan || event.defaultPrevented || event.button > 1 || (event.button === 0 && !event.isPrimary) ||
          !(event.target instanceof Element) || event.target.closest("button,input,textarea,select,a,:not(canvas)[draggable=true]")) return;
      const forced = event.button === 1 || space;
      if (!forced && (live.tool !== "move" || (event.target !== viewport && !element.contains(event.target)))) return;
      const start = cssPoint(viewport, event.clientX, event.clientY);
      if (!forced) {
        const point = toDocument(viewRef.current, start, { left: 0, top: 0 });
        if (textCommit.current || hitMovable(point.x, point.y) ||
            (cutoutRef.current && canvas.findTarget(event).target) || textObjects.current.size) return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      pan = { id: event.pointerId, start, view: viewRef.current, fitted: fittedRef.current };
      if (viewport.setPointerCapture && event.isTrusted) viewport.setPointerCapture(event.pointerId);
      if (!textObjects.current.size) viewport.focus({ preventScroll: true });
      cursor();
    };
    const movePan = (event: PointerEvent) => {
      if (!pan || pan.id !== event.pointerId) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === "pointercancel" || event.type === "lostpointercapture") return finishPan(true);
      const at = cssPoint(viewport, event.clientX, event.clientY);
      const dx = at.x - pan.start.x, dy = at.y - pan.start.y;
      if (dx || dy || !fittedRef.current) {
        fittedRef.current = false;
        viewRef.current = { scale: pan.view.scale, x: pan.view.x + dx, y: pan.view.y + dy };
        if (latest.current.tab.tool === "frame") center(true, viewRef.current);
        else applyView();
      }
      if (event.type === "pointerup") finishPan(false);
    };
    const losePan = () => { space = false; finishPan(true); cursor(); };
    const wheel = (event: WheelEvent) => {
      const canvas = canvasRef.current;
      if (!canvas || event.ctrlKey) return;
      event.preventDefault();
      if (pan) return;
      const at = cssPoint(viewport, event.clientX, event.clientY);
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      viewRef.current = zoomAt(viewRef.current, at, Math.exp(-event.deltaY * scale * 0.002));
      fittedRef.current = false;
      if (latest.current.tab.tool === "frame") center(true, viewRef.current);
      else applyView();
    };
    const cancelLostShape = () => {
      if (canvasRef.current) cancelShape(canvasRef.current);
    };
    const cancelTextFrame = (event: Event) => {
      const drag = dragRef.current;
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (shapeDrag.current && canvasRef.current) {
        cancelShape(canvasRef.current);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (textMove.current && canvasRef.current) {
        stopTextMove(canvasRef.current);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (drag?.kind !== "text") return;
      dragRef.current = null;
      canvasRef.current?.remove(drag.shape);
      canvasRef.current?.requestRenderAll();
      event.preventDefault();
      event.stopPropagation();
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
    document.addEventListener("keydown", cancelTextFrame, true);
    document.addEventListener("pointercancel", cancelTextFrame, true);
    window.addEventListener("blur", cancelLostShape);
    viewport.addEventListener("keydown", keyboardText);
    viewport.addEventListener("pointerdown", startPan, true);
    viewport.addEventListener("lostpointercapture", movePan);
    const panEvents = ["pointermove", "pointerup", "pointercancel"] as const;
    for (const name of panEvents) document.addEventListener(name, movePan, true);
    window.addEventListener("keydown", panKey, true);
    window.addEventListener("keyup", panKey, true);
    window.addEventListener("blur", losePan);
    viewport.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      document.removeEventListener("keydown", cancelTextFrame, true);
      document.removeEventListener("pointercancel", cancelTextFrame, true);
      window.removeEventListener("blur", cancelLostShape);
      viewport.removeEventListener("keydown", keyboardText);
      viewport.removeEventListener("pointerdown", startPan, true);
      viewport.removeEventListener("lostpointercapture", movePan);
      for (const name of panEvents) document.removeEventListener(name, movePan, true);
      window.removeEventListener("keydown", panKey, true);
      window.removeEventListener("keyup", panKey, true);
      window.removeEventListener("blur", losePan);
      losePan();
      viewport.removeEventListener("wheel", wheel);
      dispose();
    };
    // The Fabric canvas belongs to one document incarnation and viewport box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.key, tab.incarnation, viewport]);

  const framing = tab.tool === "frame";
  const wasFraming = useRef(false);
  useLayoutEffect(() => {
    const entered = !wasFraming.current && framing;
    const exited = wasFraming.current && !framing;
    wasFraming.current = framing;
    if (entered || exited || (framing && !tab.doc.frame && fittedRef.current)) center(false);
    else if (framing) center(!fittedRef.current, viewRef.current);
    // Only a switch of tool or a new frame should change this view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [framing, tab.doc.frame]);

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

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas && !textMove.current) showTextSelection(canvas, tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.activeLayerId, tab.layers, tab.tool, viewport]);

  useLayoutEffect(() => {
    syncDocument();
  }, [viewport, tab.key, tab.incarnation, tab.generation, tab.pixelGeneration, tab.previews, tab.transitioning, tab.painting, tab.pendingStroke]);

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

  // Region tools come from a separate React portal; listen on the actual
  // shared DOM rail so keyboard navigation follows its visible order.
  const railSlot = slots?.rail;
  useLayoutEffect(() => {
    railSlot?.addEventListener("keydown", navigateTools);
    return () => railSlot?.removeEventListener("keydown", navigateTools);
  }, [railSlot]);

  const setColors = (colors: Partial<Pick<BrushSettings, "foreground" | "background">>) => {
    host.setBrush(colors);
    const canvas = canvasRef.current;
    const text = canvas?.getActiveObject();
    if (colors.foreground && text instanceof IText && text.isEditing) {
      text.set({ fill: colors.foreground });
      canvas?.requestRenderAll();
    }
  };
  const rail = (
    <div className="canvas-manual-rail cv-fabric-rail" data-key-area="canvas" role="group" aria-label={t("canvas.tool.label")}>
      {TOOLS.map(tool => {
        if (tool.id === "region") return <div key={tool.id} ref={slots?.regionRail} className="cv-fabric-region-slot" />;
        const { id, Icon } = tool;
        return (
          <button key={id} type="button" aria-label={t(`canvas.tool.${id}`)} title={t(`canvas.tool.${id}`)}
            aria-pressed={tab.tool === id} onClick={event => {
              host.setTool(id);
              if (id === "text" && event.detail === 0) viewport.focus({ preventScroll: true });
            }}>
            <Icon size={17} aria-hidden />
          </button>
        );
      })}
      <div className="cv-rail-colors">
        <div className="cv-rail-pair">
          {(["foreground", "background"] as const).map(field => (
            <input key={field} type="color" data-color={field} value={tab.settings[field]}
              aria-label={t(`canvas.brush.${field}`)} title={t(`canvas.brush.${field}`)}
              onChange={event => setColors({ [field]: event.currentTarget.value })} />
          ))}
        </div>
        <div className="cv-rail-color-actions">
          <button type="button" title={t("canvas.brush.swap")} aria-label={t("canvas.brush.swap")}
            onClick={() => setColors({ foreground: tab.settings.background, background: tab.settings.foreground })}>
            <ArrowLeftRight size={14} aria-hidden />
          </button>
          <button type="button" title={t("canvas.brush.reset")} aria-label={t("canvas.brush.reset")}
            onClick={() => setColors({ foreground: "#000000", background: "#ffffff" })}>
            <RotateCcw size={14} aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );

  const options = (
    <div className="canvas-manual-options cv-fabric-options" data-canvas-tools-ui data-key-area="canvas">
      {tab.tool === "shapes" && <ShapeOptions value={shapeStyle} change={setShapeStyle} />}
      {(tab.tool === "brush" || tab.tool === "heal" || tab.tool === "maskBrush" || tab.tool === "text") && (
        <>
          {(tab.tool === "brush" || tab.tool === "heal" || tab.tool === "maskBrush") && (
            <div className="cv-fabric-field cv-fabric-size" role="group" aria-label={t("canvas.brush.size")}>
              <span>{t("canvas.brush.size")}</span>
              <input type="range" aria-label={t("canvas.brush.size")} {...brushRange.size} value={tab.settings.size}
                onChange={event => host.setBrush({ size: event.currentTarget.valueAsNumber })} />
              <input type="number" aria-label={t("canvas.brush.size")} {...brushRange.size} value={tab.settings.size}
                onFocus={event => event.currentTarget.select()}
                onChange={event => {
                  const value = brushValue("size", event.currentTarget.valueAsNumber);
                  if (value !== null) host.setBrush({ size: Math.round(value) });
                }} />
            </div>
          )}
          {tab.tool === "maskBrush" ? (
            <div className="cv-mask-modes" role="group" aria-label={t("canvas.tool.maskBrush")}>
              <button type="button" className="cr-chip cr-small" aria-pressed={!subtract} onClick={() => setSubtract(false)}>
                <Plus size={14} aria-hidden />{t("canvas.tool.maskAdd")}
              </button>
              <button type="button" className="cr-chip cr-small" aria-pressed={subtract} onClick={() => setSubtract(true)}>
                <Eraser size={14} aria-hidden />{t("canvas.tool.maskErase")}
              </button>
              <button type="button" className="cr-chip cr-small" disabled={!tab.selection || tab.busy}
                onClick={() => { host.setSelection(null); setSubtract(false); }}>
                <X size={14} aria-hidden />{t("canvas.tool.maskClear")}
              </button>
            </div>
          ) : tab.tool === "heal" ? <span className="cv-fabric-field">{t("canvas.tool.healTip")}</span> : <label className="cv-fabric-field">{t("canvas.brush.foreground")}
            <input type="color" aria-label={t("canvas.brush.foreground")} value={tab.settings.foreground}
              onChange={(event) => setColors({ foreground: event.currentTarget.value })} />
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
      {tab.selection && tab.tool !== "shapes" && tab.tool !== "maskBrush" && <>
      <div className="cv-fabric-field" role="group" aria-label={t("canvas.cutout.recolour")}>
        {tab.tool !== "brush" && tab.tool !== "text" &&
          <input type="color" aria-label={t("canvas.brush.foreground")} value={tab.settings.foreground}
            onChange={event => host.setBrush({ foreground: event.currentTarget.value })} />}
        <button type="button" className="cr-chip cr-small" disabled={tab.busy || !!tab.previews.size}
          title={t("canvas.cutout.recolourHint")} onClick={() => enqueueCommit(() => recolour(tab, host))}>
          <Palette size={14} aria-hidden />{t("canvas.cutout.recolour")}
        </button>
      </div>
      <div className="cv-fabric-field cv-selection-stroke" role="group" aria-label={t("canvas.cutout.stroke")}>
        <input type="number" min={1} max={strokeLimit} step={1} value={strokeWidth}
          aria-label={t("canvas.cutout.strokeWidth")} title={t("canvas.cutout.strokeWidth")}
          onFocus={event => event.currentTarget.select()}
          onChange={event => setStrokeWidth(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.repeat && canStroke) {
              event.preventDefault();
              event.stopPropagation();
              enqueueCommit(() => strokeSelection(tab, host));
            }
          }} />
        <span aria-hidden>{t("create.pixelUnit")}</span>
        <button type="button" className="cr-chip cr-small" disabled={!canStroke}
          title={t("canvas.cutout.strokeHint")} onClick={() => enqueueCommit(() => strokeSelection(tab, host))}>
          <Circle size={14} aria-hidden />{t("canvas.cutout.stroke")}
        </button>
      </div>
      <button type="button" className="cr-chip cr-small" disabled={tab.busy || !!tab.previews.size} onClick={() => enqueueCommit(() => runCutout("copy", tab))}>
        <Copy size={14} aria-hidden />{t("canvas.cutout.copy")}
      </button>
      <CutoutRecovery tab={tab} />
      <button type="button" className="cr-chip cr-small" disabled={tab.busy || !!tab.previews.size} onClick={() => enqueueCommit(() => runCutout("cut", tab))}>
        <Scissors size={14} aria-hidden />{t("canvas.cutout.action")}
      </button>
      <button type="button" className="cr-chip cr-small" disabled={tab.busy || !!tab.previews.size} onClick={() => enqueueCommit(() => runCutout("fill", tab))}>
        <PaintBucket size={14} aria-hidden />{t("canvas.cutout.fillAction")}
      </button>
      </>}
      {tab.selection && tab.tool !== "brush" && tab.tool !== "maskBrush" && tab.tool !== "shapes" && (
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
        {tab.tool === "maskBrush" && <MaskBrush key={tab.incarnation} tab={tab} subtract={subtract} commit={commitMask} />}
        {erasing && <div className="cv-erase-feedback" role="status" aria-atomic="true">
          <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden />
          {t(erasing === "loading" ? "canvas.tool.healLoading" : "canvas.tool.healBusy")}
        </div>}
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
