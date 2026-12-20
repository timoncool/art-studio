import { useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { currentProjectVersion } from "../projects/current";
import { useProjects } from "../projects/projectStore";
import { canvasError, documentApi } from "./canvasApi";
import { canvasDrop, type CanvasDropPreview, type CanvasDropTextKey } from "./canvasDrop";
import {
  brushDabs, brushPressure, centeredView, frameView, compositeOps, coversBounds, deviceTransform, drawBrush, drawing, drawStrokeRegion,
  inBounds, intersectBounds, isAttachedFilter, maskCoverage, maskStrokeTile, paintDab, pixelContext, renderDocument, strokeTilePadding,
  strokeTileSize, toDocument, toViewport, visibleStageWidth, zoomAt, type CanvasView, type TiledStroke,
} from "./canvasPixels";
import { useCanvas, type CanvasTab } from "./canvasStore";
import type { BrushSettings, CanvasBounds, CanvasSelection, Point } from "./canvasTypes";
import { SelectionMaskSizeError } from "./tools/toolsInput";

export type PixelSample = {
  size: number;
  rgba: Uint8ClampedArray;
  inside: Uint8Array;
  rgb: readonly [number, number, number];
  color: string;
};

export type SurfaceApi = {
  fit(): void; actual(): void; toDocument(x: number, y: number): Point; toViewport(point: Point): Point;
  sample(point: Point): Promise<PixelSample>;
};

type InkGesture = {
  kind: "ink"; pointer: number; id: string | null; above?: string; x: number; y: number; bounds: CanvasBounds;
  brush: BrushSettings; eraser: boolean; generation: number; point: Point; pressure: number;
} & (
  { mode: "plain"; raster: CanvasRenderingContext2D } |
  { mode: "masked"; masked: MaskedStroke }
);
type StrokeTile = CanvasBounds & {
  index: number; stroke: CanvasRenderingContext2D; result: CanvasRenderingContext2D;
  differences: Uint8Array; changedPixels: number;
};
type MaskedStroke = TiledStroke & {
  bitmap: ImageBitmap; bounds: CanvasBounds; area: CanvasBounds | null;
  tiles: Map<number, StrokeTile>; changed: Map<number, HTMLCanvasElement>; damage: Map<number, CanvasBounds>;
  scratch?: CanvasRenderingContext2D;
};
type PanGesture = { kind: "pan"; pointer: number; start: Point; view: CanvasView };

function activeInk(tab: CanvasTab, gesture: InkGesture | PanGesture | null): InkGesture | null {
  return gesture?.kind === "ink" && gesture.generation === tab.generation && !tab.transitioning ? gesture : null;
}

function strokePreview(tab: CanvasTab, ink: InkGesture | null): Parameters<typeof renderDocument>[6] {
  if (ink) {
    const { id, above, x, y } = ink;
    if (ink.mode === "plain") return { id, above, x, y, raster: ink.raster.canvas };
    if (ink.masked.changed.size) return { id, above, x, y, tiled: ink.masked };
  }
  return tab.pendingStroke ?? undefined;
}

type Pixels = { bitmap: ImageBitmap; coverage?: HTMLCanvasElement };
type SelectionFailure = "bounds" | "decode" | SelectionMaskSizeError;
type SelectionPreparation = {
  selection: CanvasSelection; width: number; height: number;
  state: { kind: "loading" } | { kind: "ready"; bitmap: ImageBitmap } | { kind: "failed"; reason: SelectionFailure };
};
type ConfirmedFrame = {
  tab: CanvasTab; view: CanvasView; dpr: number; width: number; height: number;
  ink: InkGesture | null; muted: string; accent: string;
};
const identity = { scale: 1, x: 0, y: 0 };

function unionBounds(first: CanvasBounds, second: CanvasBounds): CanvasBounds {
  const x = Math.min(first.x, second.x);
  const y = Math.min(first.y, second.y);
  return { x, y, width: Math.max(first.x + first.width, second.x + second.width) - x,
    height: Math.max(first.y + first.height, second.y + second.height) - y };
}

function rgbaDiffers(first: Uint8ClampedArray, second: Uint8ClampedArray, channel: number): boolean {
  return first[channel] !== second[channel] || first[channel + 1] !== second[channel + 1]
    || first[channel + 2] !== second[channel + 2] || first[channel + 3] !== second[channel + 3];
}

function paintStroke(ink: InkGesture, from: Point, to: Point, fromPressure: number, toPressure = fromPressure) {
  const { brush } = ink;
  if (ink.mode === "plain") {
    drawBrush(ink.raster, from, to, brush, ink.eraser, ink.bounds, fromPressure, toPressure);
    return;
  }
  const { masked } = ink;
  const { area } = masked;
  if (!area || brush.opacity === 0) return;
  const radius = brush.size / 2;
  const dirtyTiles = new Map<StrokeTile, CanvasBounds>();
  const columns = Math.ceil(masked.width / strokeTileSize);
  brushDabs(from, to, brush, fromPressure, toPressure, (point, alpha) => {
    const x = Math.floor(point.x - radius);
    const y = Math.floor(point.y - radius);
    const dab = intersectBounds(area, { x, y,
      width: Math.ceil(point.x + radius) - x, height: Math.ceil(point.y + radius) - y });
    if (!dab) return;
    for (let top = Math.floor(dab.y / strokeTileSize) * strokeTileSize; top < dab.y + dab.height; top += strokeTileSize) {
      for (let left = Math.floor(dab.x / strokeTileSize) * strokeTileSize; left < dab.x + dab.width; left += strokeTileSize) {
        const index = top / strokeTileSize * columns + left / strokeTileSize;
        let tile = masked.tiles.get(index);
        if (!tile) {
          const width = Math.min(strokeTileSize, masked.width - left);
          const height = Math.min(strokeTileSize, masked.height - top);
          const result = drawing(width, height);
          if (masked.source) result.drawImage(masked.source, left, top, width, height, 0, 0, width, height);
          tile = { index, x: left, y: top, width, height, stroke: drawing(width, height), result,
            differences: new Uint8Array(width * height), changedPixels: 0 };
          masked.tiles.set(index, tile);
        }
        const dirty = intersectBounds(dab, tile)!;
        const previous = dirtyTiles.get(tile);
        dirtyTiles.set(tile, previous ? unionBounds(previous, dirty) : dirty);
        paintDab(tile.stroke, brush, { x: point.x - left, y: point.y - top }, alpha);
      }
    }
  });
  for (const [tile, dirty] of dirtyTiles) {
    const scratch = masked.scratch ??= drawing(strokeTileSize, strokeTileSize);
    const { width, height } = dirty;
    const { result } = tile;
    const x = dirty.x - tile.x;
    const y = dirty.y - tile.y;
    maskStrokeTile(scratch, tile.stroke.canvas, masked.bitmap, { x: tile.x + ink.x, y: tile.y + ink.y },
      masked.bounds, { x, y, width, height });
    const previous = tile.changedPixels ? result.getImageData(x, y, width, height).data : undefined;
    result.clearRect(x, y, width, height);
    if (masked.source) result.drawImage(masked.source, dirty.x, dirty.y, width, height, x, y, width, height);
    const original = result.getImageData(x, y, width, height).data;
    result.save();
    try {
      result.globalCompositeOperation = ink.eraser ? "destination-out" : "source-over";
      result.drawImage(scratch.canvas, x, y, width, height, x, y, width, height);
    } finally {
      result.restore();
    }
    const painted = result.getImageData(x, y, width, height).data;
    const before = previous ?? original;
    let left = width;
    let top = height;
    let right = 0;
    let bottom = 0;
    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        const channel = (row * width + column) * 4;
        const changed = Number(rgbaDiffers(original, painted, channel));
        const index = (y + row) * tile.width + x + column;
        tile.changedPixels += changed - tile.differences[index];
        tile.differences[index] = changed;
        if (rgbaDiffers(before, painted, channel)) {
          left = Math.min(left, column);
          top = Math.min(top, row);
          right = Math.max(right, column + 1);
          bottom = Math.max(bottom, row + 1);
        }
      }
    }
    if (right > left) {
      const region = { x: dirty.x + left, y: dirty.y + top, width: right - left, height: bottom - top };
      const pending = masked.damage.get(tile.index);
      masked.damage.set(tile.index, pending ? unionBounds(pending, region) : region);
    }
    if (tile.changedPixels) masked.changed.set(tile.index, result.canvas);
    else masked.changed.delete(tile.index);
  }
}

function cssPoint(viewport: HTMLElement, x: number, y: number): Point {
  const rect = viewport.getBoundingClientRect();
  return { x: (x - rect.left) * viewport.clientWidth / rect.width, y: (y - rect.top) * viewport.clientHeight / rect.height };
}

export default function CanvasSurface({ tab, viewport, inspector, onZoom, ref }: {
  tab: CanvasTab; viewport: HTMLElement; inspector?: Element | null; onZoom?: (scale: number) => void; ref: Ref<SurfaceApi>;
}) {
  const { t } = useTranslation();
  const [dropPreview, setDropPreview] = useState<CanvasDropPreview | null>(null);
  const dropFrame = useRef<HTMLDivElement>(null);
  const pixels = useRef<HTMLCanvasElement>(null);
  const outline = useRef<HTMLCanvasElement>(null);
  const latest = useRef(tab);
  const view = useRef<CanvasView>(identity);
  const fitted = useRef(true);
  const gesture = useRef<InkGesture | PanGesture | null>(null);
  const animation = useRef(0);
  const cache = useRef(new Map<string | Blob, Pixels>());
  const preparedSelection = useRef<SelectionPreparation | null>(null);
  const status = useRef<"loading" | "ready" | "unsupported" | "failed">("loading");
  const confirmedFrame = useRef<ConfirmedFrame | null>(null);
  const frameNeedsRestore = useRef(false);
  const { descriptor, layers, previews, acknowledgedMedia, selection, doc: { pid, id, width: docWidth, height: docHeight }, key, incarnation } = tab;
  const bounds = { x: 0, y: 0, width: docWidth, height: docHeight };

  function selectionFailure(reason: SelectionFailure) {
    if (reason instanceof SelectionMaskSizeError) return canvasError(reason.code, t("canvas.tool.selectionSizeMismatch", {
      actualWidth: reason.actual.width, actualHeight: reason.actual.height,
      expectedWidth: reason.expected.width, expectedHeight: reason.expected.height,
    }));
    const help = t("canvas.tool.selectionFailed");
    if (reason === "bounds") return canvasError("canvas_mask_bounds", `${t("canvasRegion.context.selection_bounds")}: ${help}`);
    return canvasError("canvas_mask_decode", help);
  }

  const selectionSettled = useEffectEvent((preparation: SelectionPreparation | null) => {
    const store = useCanvas.getState();
    const current = store.tabs[key];
    if (current?.incarnation !== incarnation || current.selection !== (preparation?.selection ?? null)) return;
    const code = current.notice?.code;
    if (code !== "canvas_mask_loading" && code !== "canvas_mask_bounds" && code !== "canvas_mask_decode"
      && code !== "canvas_mask_size_mismatch") return;
    if (preparation?.state.kind === "failed") store.report(key, selectionFailure(preparation.state.reason));
    else store.clearNotice(key);
  });

  function detachGesture(active: InkGesture | PanGesture, picture: HTMLCanvasElement | null) {
    gesture.current = null;
    if (picture?.hasPointerCapture(active.pointer)) picture.releasePointerCapture(active.pointer);
    if (active.kind === "ink") {
      confirmedFrame.current = null;
      if (active.mode === "masked") {
        const prepared = preparedSelection.current?.state;
        if (prepared?.kind !== "ready" || prepared.bitmap !== active.masked.bitmap) active.masked.bitmap.close();
      }
    }
  }

  function stopPainting() {
    const store = useCanvas.getState();
    if (store.tabs[key]?.incarnation === incarnation) store.changeView(key, { painting: false });
  }

  function draw() {
    const previous = confirmedFrame.current;
    confirmedFrame.current = null;
    const picture = pixels.current;
    const overlay = outline.current;
    if (!picture || !overlay) return false;
    const dpr = window.devicePixelRatio;
    const width = Math.round(viewport.clientWidth * dpr);
    const height = Math.round(viewport.clientHeight * dpr);
    if (!width || !height) return false;
    const backingChanged = picture.width !== width || picture.height !== height || overlay.width !== width || overlay.height !== height;
    for (const canvas of [picture, overlay]) {
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    }
    const context = pixelContext(picture);
    const guides = overlay.getContext("2d");
    if (!guides) throw canvasError("canvas_no_context");
    const current = latest.current;
    const transform = view.current;
    const ink = activeInk(current, gesture.current);
    const style = getComputedStyle(viewport);
    const muted = style.getPropertyValue("--color-muted");
    const accent = style.getPropertyValue("--color-accent");
    let damage: CanvasBounds[] | undefined;
    if (status.current === "ready") {
      const preview = strokePreview(current, ink);
      if (ink?.mode === "masked" && previous && !backingChanged && !frameNeedsRestore.current
        && previous.view === transform && previous.dpr === dpr && previous.width === width && previous.height === height
        && previous.muted === muted && previous.accent === accent && (previous.ink === null || previous.ink === ink)
        && previous.tab.incarnation === current.incarnation && previous.tab.generation === current.generation
        && previous.tab.doc === current.doc && previous.tab.descriptor === current.descriptor && previous.tab.tags === current.tags
        && previous.tab.previews === current.previews && previous.tab.pendingStroke === current.pendingStroke) {
        const [scale, , , , translateX, translateY] = deviceTransform(transform, dpr);
        const originX = ink.x * scale + translateX;
        const originY = ink.y * scale + translateY;
        const viewportBounds = { x: 0, y: 0, width, height };
        damage = [];
        for (const region of ink.masked.damage.values()) {
          const x = Math.floor(originX + (region.x - strokeTilePadding) * scale);
          const y = Math.floor(originY + (region.y - strokeTilePadding) * scale);
          const right = Math.ceil(originX + (region.x + region.width + strokeTilePadding) * scale);
          const bottom = Math.ceil(originY + (region.y + region.height + strokeTilePadding) * scale);
          const visible = intersectBounds(viewportBounds, { x, y, width: right - x, height: bottom - y });
          if (visible) damage.push(visible);
        }
      }
      renderDocument(context, current.descriptor, current.tags, (media, id, coverage) => {
        const entry = cache.current.get(current.previews.get(id) ?? (media instanceof Blob ? media : media.hash));
        return coverage ? entry?.coverage : entry?.bitmap;
      }, transform, dpr, preview, damage);
    } else if (status.current !== "loading") {
      context.clearRect(0, 0, width, height);
      if (status.current === "unsupported") {
        const merged = cache.current.get(current.descriptor.merged.hash)?.bitmap;
        if (merged) context.drawImage(merged, transform.x * dpr, transform.y * dpr, current.doc.width * transform.scale * dpr, current.doc.height * transform.scale * dpr);
      }
    }
    if (!damage) {
      guides.setTransform(dpr, 0, 0, dpr, 0, 0);
      guides.clearRect(0, 0, width / dpr, height / dpr);
      guides.lineWidth = 1;
      const mark = (box: CanvasBounds) => {
        const point = toViewport(transform, box);
        guides.strokeRect(point.x, point.y, box.width * transform.scale, box.height * transform.scale);
      };
      guides.setLineDash([]);
      guides.strokeStyle = muted;
      mark({ x: 0, y: 0, width: current.doc.width, height: current.doc.height });
      guides.setLineDash([5, 4]);
      guides.strokeStyle = accent;
      if (current.doc.frame) mark(current.doc.frame);
      const frame = current.doc.frame ?? { x: 0, y: 0, width: current.doc.width, height: current.doc.height };
      const dropStyle = dropFrame.current?.style;
      if (dropStyle) {
        const position = toViewport(transform, frame);
        dropStyle.left = `${position.x}px`;
        dropStyle.top = `${position.y}px`;
        dropStyle.width = `${frame.width * transform.scale}px`;
        dropStyle.height = `${frame.height * transform.scale}px`;
      }
    }
    if (status.current !== "ready") return false;
    if (ink?.mode === "masked") ink.masked.damage.clear();
    confirmedFrame.current = { tab: current, view: transform, dpr, width, height, ink, muted, accent };
    return true;
  }

  function renderFrame() {
    try {
      if (!draw()) return false;
      frameNeedsRestore.current = false;
      return true;
    } catch (error) {
      frameNeedsRestore.current = true;
      const current = latest.current;
      const store = useCanvas.getState();
      const active = gesture.current;
      if (active?.kind === "ink") {
        detachGesture(active, pixels.current);
        stopPainting();
        store.report(current.key, error);
        try {
          frameNeedsRestore.current = !draw();
        } catch (restoreError) {
          store.report(current.key, restoreError);
        }
      } else store.report(current.key, error);
      return false;
    }
  }

  function schedule() {
    if (!pixels.current || animation.current) return;
    animation.current = requestAnimationFrame(() => {
      animation.current = 0;
      renderFrame();
    });
  }

  function center(actual: boolean, keep?: CanvasView) {
    fitted.current = !actual;
    const width = inspector
      ? visibleStageWidth(viewport.getBoundingClientRect(), viewport.clientWidth, inspector.getBoundingClientRect())
      : viewport.clientWidth;
    const height = viewport.clientHeight;
    if (!width || !height) return;
    const { doc, tool } = latest.current;
    view.current = tool === "frame"
      ? frameView(doc, width, height, keep ?? (actual ? centeredView(doc.width, doc.height, width, height, true) : undefined))
      : centeredView(doc.width, doc.height, width, height, actual);
    onZoom?.(view.current.scale);
    schedule();
  }
  const resized = useEffectEvent(() => { if (fitted.current) center(false); else if (latest.current.tool === "frame") center(true, view.current); else schedule(); });
  const refresh = useEffectEvent(() => schedule());
  const dropText = useEffectEvent((key: CanvasDropTextKey) => t(key));
  const wheel = useEffectEvent((event: WheelEvent) => {
    if (event.ctrlKey || gesture.current) return;
    event.preventDefault();
    const at = cssPoint(viewport, event.clientX, event.clientY);
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
    view.current = zoomAt(view.current, at, Math.exp(-event.deltaY * scale * 0.002));
    fitted.current = false;
    if (latest.current.tool === "frame") return center(true, view.current);
    onZoom?.(view.current.scale);
    schedule();
  });

  useImperativeHandle(ref, () => ({
    fit: () => center(false),
    actual: () => center(true),
    toDocument: (x, y) => toDocument(view.current, cssPoint(viewport, x, y), { left: 0, top: 0 }),
    toViewport: (point) => toViewport(view.current, point),
    sample: async (point) => {
      const current = latest.current;
      const x = Math.floor(point.x);
      const y = Math.floor(point.y);
      const documentBounds = { x: 0, y: 0, width: current.doc.width, height: current.doc.height };
      if (!inBounds(documentBounds, { x, y })) throw canvasError("canvas_outside");
      if (status.current !== "ready") throw canvasError("canvas_missing_pixels");
      const radius = 3;
      const size = radius * 2 + 1;
      const left = x - radius;
      const top = y - radius;
      const sample = drawing(size, size);
      const ink = activeInk(current, gesture.current);
      renderDocument(sample, current.descriptor, current.tags, (media, id, coverage) => {
        const entry = cache.current.get(current.previews.get(id) ?? (media instanceof Blob ? media : media.hash));
        return coverage ? entry?.coverage : entry?.bitmap;
      }, { scale: 1, x: -left, y: -top }, 1, strokePreview(current, ink));
      const rgba = sample.getImageData(0, 0, size, size).data;
      const inside = Uint8Array.from({ length: size * size }, (_, index) =>
        Number(inBounds(documentBounds, { x: left + index % size, y: top + Math.floor(index / size) })));
      const center = (radius * size + radius) * 4;
      const rgb = [rgba[center], rgba[center + 1], rgba[center + 2]] as const;
      const color = rgba[center + 3] === 0 ? "transparent"
        : `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
      return { size, rgba, inside, rgb, color };
    },
  }));

  useLayoutEffect(() => { latest.current = tab; }, [tab]);
  useLayoutEffect(() => {
    const element = pixels.current;
    if (!element) return;
    const drop = canvasDrop({ key, pid, incarnation: tab.incarnation }, useCanvas.getState, (message) => dropText(message),
      setDropPreview, (x, y) => toDocument(view.current, cssPoint(viewport, x, y), { left: 0, top: 0 }));
    const unsubscribe = useCanvas.subscribe((next, previous) => {
      if (next.active !== previous.active || next.tabs[key]?.incarnation !== previous.tabs[key]?.incarnation
        || next.tabs[key]?.doc.pid !== previous.tabs[key]?.doc.pid) drop.abort();
      else if (next.tabs[key] !== previous.tabs[key]) drop.refresh();
    });
    let projectVersion = currentProjectVersion();
    const unsubscribeProject = useProjects.subscribe(() => {
      const version = currentProjectVersion();
      if (version === projectVersion) return;
      projectVersion = version;
      drop.abort();
    });
    const leaveWindow = (event: DragEvent) => { if (!event.relatedTarget) drop.clear(); };
    window.addEventListener("dragstart", drop.dragstart);
    window.addEventListener("dragenter", drop.dragenter, true);
    window.addEventListener("dragleave", leaveWindow, true);
    window.addEventListener("drop", drop.clear, true);
    element.addEventListener("dragover", drop.dragover);
    element.addEventListener("dragleave", drop.leave);
    element.addEventListener("drop", drop.drop);
    window.addEventListener("dragend", drop.clear, true);
    viewport.addEventListener("paste", drop.paste);
    return () => {
      unsubscribe();
      unsubscribeProject();
      drop.abort();
      window.removeEventListener("dragstart", drop.dragstart);
      window.removeEventListener("dragenter", drop.dragenter, true);
      window.removeEventListener("dragleave", leaveWindow, true);
      window.removeEventListener("drop", drop.clear, true);
      element.removeEventListener("dragover", drop.dragover);
      element.removeEventListener("dragleave", drop.leave);
      element.removeEventListener("drop", drop.drop);
      window.removeEventListener("dragend", drop.clear, true);
      viewport.removeEventListener("paste", drop.paste);
    };
  }, [key, pid, tab.incarnation, viewport]);
  useLayoutEffect(() => {
    const element = pixels.current;
    const images = cache.current;
    const observer = new ResizeObserver(() => resized());
    observer.observe(viewport);
    if (inspector) observer.observe(inspector);
    const onResize = () => resized();
    window.addEventListener("resize", onResize);
    resized();
    const onWheel = (event: WheelEvent) => wheel(event);
    element?.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", onResize);
      element?.removeEventListener("wheel", onWheel);
      cancelAnimationFrame(animation.current);
      animation.current = 0;
      confirmedFrame.current = null;
      for (const bitmap of new Set([...images.values()].map((entry) => entry.bitmap))) bitmap.close();
      images.clear();
      const active = gesture.current;
      if (active) {
        detachGesture(active, element);
        if (active.kind === "ink") {
          const store = useCanvas.getState();
          if (store.tabs[key]?.incarnation === incarnation) store.changeView(key, { painting: false });
        }
      }
    };
  }, [viewport, inspector, key, incarnation]);
  const framing = tab.tool === "frame";
  const wasFraming = useRef(false);
  useLayoutEffect(() => {
    const entered = !wasFraming.current && framing;
    const exited = wasFraming.current && !framing;
    wasFraming.current = framing;
    if (entered || exited || (framing && !tab.doc.frame && fitted.current)) center(false);
    else if (framing) center(!fitted.current, view.current);
    // Only a switch of tool or a new frame should change this view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [framing, tab.doc.frame]);

  useEffect(() => { resized(); }, [tab.doc.width, tab.doc.height]);
  useEffect(() => { refresh(); }, [tab.doc.frame, tab.pendingStroke, tab.transitioning]);

  useLayoutEffect(() => {
    if (!selection) { selectionSettled(null); return; }
    const preparation: SelectionPreparation = { selection, width: docWidth, height: docHeight, state: { kind: "loading" } };
    preparedSelection.current = preparation;
    const load = async () => {
      const bounds = selection.bounds;
      if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger)
        || bounds.width <= 0 || bounds.height <= 0 || !coversBounds({ x: 0, y: 0, width: docWidth, height: docHeight }, bounds)) {
        preparation.state = { kind: "failed", reason: "bounds" };
      } else {
        try {
          const bitmap = await createImageBitmap(selection.mask, { colorSpaceConversion: "none" });
          if (preparedSelection.current !== preparation) { bitmap.close(); return; }
          if (bitmap.width === docWidth && bitmap.height === docHeight) preparation.state = { kind: "ready", bitmap };
          else {
            preparation.state = { kind: "failed",
              reason: new SelectionMaskSizeError({ width: bitmap.width, height: bitmap.height }, { width: docWidth, height: docHeight }) };
            bitmap.close();
          }
        } catch {
          if (preparedSelection.current !== preparation) return;
          preparation.state = { kind: "failed", reason: "decode" };
        }
      }
      selectionSettled(preparation);
    };
    void load();
    return () => {
      preparedSelection.current = null;
      const active = gesture.current;
      const state = preparation.state;
      // A captured gesture owns its original mask until release.
      if (state.kind === "ready" && (active?.kind !== "ink" || active.mode !== "masked" || active.masked.bitmap !== state.bitmap)) state.bitmap.close();
    };
  }, [selection, docWidth, docHeight, key, incarnation]);

  useLayoutEffect(() => {
    let cancelled = false;
    confirmedFrame.current = null;
    const images = cache.current;
    const unsupported = layers.find((layer) => layer.rendered && !isAttachedFilter(layer) && !compositeOps.has(layer.node.op));
    const needed = new Map<string | Blob, { coverage: boolean; local?: Blob }>();
    if (unsupported) {
      needed.set(descriptor.merged.hash, { coverage: false });
      useCanvas.getState().report(key, canvasError("canvas_unsupported_blend", unsupported.node.op));
    } else for (const layer of layers) {
      if (!layer.rendered || layer.node.kind !== "layer") continue;
      const media = layer.node.png;
      const source = previews.get(layer.id) ?? (media instanceof Blob ? media : media.hash);
      const previous = needed.get(source);
      const local = typeof source === "string" && !(media instanceof Blob) ? acknowledgedMedia.get(media)?.deref() : undefined;
      needed.set(source, { local: previous?.local ?? local,
        coverage: !!previous?.coverage || (layer.kind === "mask" && typeof layer.meta.parentId === "string") });
    }
    for (const [source, { local }] of needed) {
      const resident = local && images.get(local);
      if (resident && !images.has(source)) images.set(source, resident);
    }
    const expired = new Set<ImageBitmap>();
    for (const [source, entry] of images) {
      if (!needed.has(source)) { expired.add(entry.bitmap); images.delete(source); }
    }
    for (const { bitmap } of images.values()) expired.delete(bitmap);
    for (const bitmap of expired) bitmap.close();
    const missing = [...needed].filter(([source, { coverage }]) => !images.has(source) || (coverage && !images.get(source)?.coverage));
    if (!missing.length) {
      status.current = unsupported ? "unsupported" : "ready";
      refresh();
    } else {
      status.current = "loading";
      const load = async () => {
        try {
          await Promise.all(missing.map(async ([source, { coverage, local }]) => {
            const resident = images.get(source);
            const bitmap = resident?.bitmap ?? await createImageBitmap(local ?? (typeof source === "string" ? await documentApi.media(pid, id, source) : source));
            if (cancelled) { if (!resident) bitmap.close(); return; }
            images.set(source, { bitmap, coverage: coverage ? maskCoverage(bitmap) : undefined });
          }));
          if (cancelled) return;
          status.current = unsupported ? "unsupported" : "ready";
          refresh();
        } catch (error) {
          if (cancelled) return;
          status.current = "failed";
          useCanvas.getState().report(key, error);
          refresh();
        }
      };
      void load();
    }
    return () => { cancelled = true; };
  }, [descriptor.merged.hash, layers, previews, acknowledgedMedia, pid, id, key, incarnation, viewport, inspector]);

  const pointAt = (x: number, y: number) => toDocument(view.current, cssPoint(viewport, x, y), { left: 0, top: 0 });
  const pointInRaster = (point: Point, ink: InkGesture) => ({
    x: Math.max(-ink.brush.size, Math.min(ink.bounds.width + ink.brush.size, point.x)) - ink.x,
    y: Math.max(-ink.brush.size, Math.min(ink.bounds.height + ink.brush.size, point.y)) - ink.y,
  });

  const start = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.defaultPrevented || gesture.current || tab.transitioning || (event.button !== 0 && event.button !== 1)) return;
    const { tool } = tab;
    const pan = event.button === 1 || tool === "hand" || tab.temporaryPan;
    if (!pan && tool !== "brush" && tool !== "eraser") return;
    if (pan) {
      gesture.current = { kind: "pan", pointer: event.pointerId, start: cssPoint(viewport, event.clientX, event.clientY), view: view.current };
    } else {
      const point = pointAt(event.clientX, event.clientY);
      const store = useCanvas.getState();
      const current = store.tabs[key];
      if (store.active !== key || current?.incarnation !== incarnation || current.generation !== tab.generation || current.transitioning
        || current.pendingStroke || !inBounds(bounds, point)) return;
      const selected = current.layers.find((one) => one.id === current.activeLayerId);
      const filtered = selected && current.layers.some((layer) => layer.kind === "filter" && layer.rendered && layer.meta.parentId === selected.id);
      const editable = selected?.kind === "stroke" && selected.editable && !filtered && selected.node.kind === "layer" ? selected : null;
      const eraser = tool === "eraser";
      try {
        let mask: { bitmap: ImageBitmap; bounds: CanvasBounds } | undefined;
        if (current.selection) {
          const preparation = preparedSelection.current;
          if (preparation?.selection !== current.selection || preparation.width !== docWidth
            || preparation.height !== docHeight || preparation.state.kind === "loading") {
            throw canvasError("canvas_mask_loading", t("canvas.working"));
          }
          if (preparation.state.kind === "failed") throw selectionFailure(preparation.state.reason);
          mask = { bitmap: preparation.state.bitmap, bounds: current.selection.bounds };
        }
        if (status.current !== "ready" || (frameNeedsRestore.current && !renderFrame())) return;
        if (eraser && !editable) throw canvasError("canvas_eraser_layer");
        let target: { id: string; x: number; y: number } | null = null;
        let source: ImageBitmap | undefined;
        if (editable?.node.kind === "layer") {
          const media = editable.node.png;
          const bitmap = cache.current.get(media instanceof Blob ? media : media.hash)?.bitmap;
          if (!bitmap) throw canvasError("canvas_missing_pixels");
          if (eraser || coversBounds({ x: editable.x, y: editable.y, width: bitmap.width, height: bitmap.height }, bounds)) {
            target = editable;
            source = bitmap;
          }
        }
        const x = target?.x ?? 0;
        const y = target?.y ?? 0;
        const width = source?.width ?? docWidth;
        const height = source?.height ?? docHeight;
        const above = selected?.inheritedLock || (selected && !selected.rendered && selected.depth > 0)
          ? undefined : selected?.compositeParentId ?? selected?.id;
        const common = { kind: "ink" as const, pointer: event.pointerId, id: target?.id ?? null,
          brush: current.settings, generation: current.generation, above, bounds: { ...bounds, x: -x, y: -y }, x, y, eraser, point,
          pressure: brushPressure(event.pointerType, event.pressure) };
        let ink: InkGesture;
        if (mask) {
          const left = Math.floor(mask.bounds.x - x);
          const top = Math.floor(mask.bounds.y - y);
          const area = intersectBounds({ x: 0, y: 0, width, height }, { x: left, y: top,
            width: Math.ceil(mask.bounds.x - x + mask.bounds.width) - left,
            height: Math.ceil(mask.bounds.y - y + mask.bounds.height) - top });
          ink = { ...common, mode: "masked", masked: { ...mask, area, width, height, source,
            tiles: new Map(), changed: new Map(), damage: new Map() } };
        } else {
          const raster = drawing(width, height);
          if (source) raster.drawImage(source, 0, 0);
          ink = { ...common, mode: "plain", raster };
        }
        const local = pointInRaster(point, ink);
        paintStroke(ink, local, local, ink.pressure);
        gesture.current = ink;
        useCanvas.getState().changeView(tab.key, { painting: true });
      } catch (error) {
        useCanvas.getState().report(tab.key, error);
        return;
      }
    }
    event.preventDefault();
    viewport.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    schedule();
  };

  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    if (active.kind === "pan") {
      const next = cssPoint(viewport, event.clientX, event.clientY);
      fitted.current = false;
      view.current = { scale: active.view.scale, x: active.view.x + next.x - active.start.x, y: active.view.y + next.y - active.start.y };
      if (latest.current.tool === "frame") center(true, view.current);
    } else {
      const store = useCanvas.getState();
      const current = store.tabs[key];
      if (store.active !== key || current?.incarnation !== incarnation || current.generation !== active.generation || current.transitioning) {
        detachGesture(active, event.currentTarget);
        stopPainting();
        schedule();
        return;
      }
      try {
        const points = event.nativeEvent.getCoalescedEvents?.();
        for (const sample of points?.length ? points : [event]) {
          const next = pointAt(sample.clientX, sample.clientY);
          const pressure = brushPressure(event.pointerType, sample.pressure);
          if (next.x !== active.point.x || next.y !== active.point.y) {
            paintStroke(active, pointInRaster(active.point, active), pointInRaster(next, active), active.pressure, pressure);
          }
          active.point = next;
          active.pressure = pressure;
        }
      } catch (error) {
        detachGesture(active, event.currentTarget);
        frameNeedsRestore.current = true;
        stopPainting();
        useCanvas.getState().report(key, error);
      }
    }
    schedule();
  };

  const finish = (event: PointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    if (commit) move(event);
    if (gesture.current !== active) return;
    if (commit && active.kind === "ink" && active.mode === "masked" && active.masked.changed.size) {
      // Validate the current surface before release, even when pointerup beats the preview frame.
      if (animation.current) cancelAnimationFrame(animation.current);
      animation.current = 0;
      commit = renderFrame();
      if (gesture.current !== active) return;
    }
    detachGesture(active, event.currentTarget);
    schedule();
    if (active.kind !== "ink") return;
    const store = useCanvas.getState();
    const current = store.tabs[key];
    if (current?.incarnation !== incarnation) return;
    if (!commit || store.active !== key || current.generation !== active.generation || current.transitioning
      || (active.mode === "masked" && !active.masked.changed.size)) {
      stopPainting();
      return;
    }
    const { id, above, x, y, generation } = active;
    try {
      let raster: CanvasRenderingContext2D;
      if (active.mode === "plain") raster = active.raster;
      else {
        const { width, height } = active.masked;
        raster = drawing(width, height);
        drawStrokeRegion(raster, active.masked, { x: 0, y: 0, width, height });
      }
      store.releaseStroke(key, incarnation, { id, above, x, y, raster: raster.canvas, generation, name: t("canvas.kind.stroke") });
    } catch (error) {
      stopPainting();
      store.report(key, error);
    }
  };

  return (
    <>
      <canvas ref={pixels} className="cv-picture" data-tool={tab.temporaryPan ? "hand" : tab.tool} aria-label={t("canvas.title")}
        onPointerDown={start} onPointerMove={move} onPointerUp={(event) => finish(event, true)}
        onPointerCancel={(event) => finish(event, false)} onLostPointerCapture={(event) => finish(event, false)} />
      <canvas ref={outline} className="cv-guides" aria-hidden="true" />
      <div ref={dropFrame} className="cv-drop-frame" hidden={!dropPreview} data-active={dropPreview?.active ?? undefined}>
        {dropPreview && <div className="cv-drop-choices" role="status">
          {dropPreview.layer && <span data-selected={dropPreview.active === "raster"}>{t("canvas.drop.layer")}</span>}
          {dropPreview.mask && <span data-selected={dropPreview.active === "mask"}>
            <kbd>{t("canvas.drop.altKey")}</kbd> {t("canvas.drop.mask")}
          </span>}
        </div>}
      </div>
    </>
  );
}
