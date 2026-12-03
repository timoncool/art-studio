import { useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { currentProjectVersion } from "../projects/current";
import { useProjects } from "../projects/projectStore";
import { canvasError, documentApi } from "./canvasApi";
import { canvasDrop, type CanvasDropPreview, type CanvasDropTextKey } from "./canvasDrop";
import {
  brushPressure, centeredView, compositeOps, coversBounds, drawBrush, drawing, inBounds, isAttachedFilter, maskCoverage, renderDocument, toDocument,
  toViewport, visibleStageWidth, zoomAt, type CanvasView,
} from "./canvasPixels";
import { useCanvas, type CanvasTab } from "./canvasStore";
import type { BrushSettings, Point } from "./canvasTypes";

export type SurfaceApi = {
  fit(): void; actual(): void; toDocument(x: number, y: number): Point; toViewport(point: Point): Point; sample(point: Point): Promise<string>;
};

type InkGesture = {
  kind: "ink"; pointer: number; id: string | null; above?: string; x: number; y: number;
  brush: BrushSettings; eraser: boolean; generation: number; raster: HTMLCanvasElement; point: Point;
  pressure: number;
};
type PanGesture = { kind: "pan"; pointer: number; start: Point; view: CanvasView };
type Pixels = { bitmap: ImageBitmap; coverage?: HTMLCanvasElement };
const identity = { scale: 1, x: 0, y: 0 };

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
  const status = useRef<"loading" | "ready" | "unsupported" | "failed">("loading");
  const { descriptor, layers, previews, acknowledgedMedia, doc: { pid, id }, key } = tab;
  const bounds = { x: 0, y: 0, width: tab.doc.width, height: tab.doc.height };

  function draw() {
    const picture = pixels.current;
    const overlay = outline.current;
    if (!picture || !overlay) return;
    const dpr = window.devicePixelRatio;
    const width = Math.round(viewport.clientWidth * dpr);
    const height = Math.round(viewport.clientHeight * dpr);
    if (!width || !height) return;
    for (const canvas of [picture, overlay]) {
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    }
    const context = picture.getContext("2d");
    const guides = overlay.getContext("2d");
    if (!context || !guides) throw canvasError("canvas_no_context");
    const current = latest.current;
    const transform = view.current;
    if (status.current === "ready") {
      const ink = gesture.current?.kind === "ink" ? gesture.current : current.pendingStroke;
      renderDocument(context, current.descriptor, current.tags, (media, id, coverage) => {
        const entry = cache.current.get(current.previews.get(id) ?? (media instanceof Blob ? media : media.hash));
        return coverage ? entry?.coverage : entry?.bitmap;
      }, transform, dpr, ink ?? undefined);
    } else if (status.current !== "loading") {
      context.clearRect(0, 0, width, height);
      if (status.current === "unsupported") {
        const merged = cache.current.get(current.descriptor.merged.hash)?.bitmap;
        if (merged) context.drawImage(merged, transform.x * dpr, transform.y * dpr, current.doc.width * transform.scale * dpr, current.doc.height * transform.scale * dpr);
      }
    }
    guides.setTransform(dpr, 0, 0, dpr, 0, 0);
    guides.clearRect(0, 0, width / dpr, height / dpr);
    guides.lineWidth = 1;
    const style = getComputedStyle(viewport);
    const mark = (box: { x: number; y: number; width: number; height: number }) => {
      const point = toViewport(transform, box);
      guides.strokeRect(point.x, point.y, box.width * transform.scale, box.height * transform.scale);
    };
    guides.setLineDash([]);
    guides.strokeStyle = style.getPropertyValue("--color-muted");
    mark({ x: 0, y: 0, width: current.doc.width, height: current.doc.height });
    guides.setLineDash([5, 4]);
    guides.strokeStyle = style.getPropertyValue("--color-accent");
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

  function schedule() {
    if (!pixels.current || animation.current) return;
    animation.current = requestAnimationFrame(() => {
      animation.current = 0;
      try { draw(); } catch (error) {
        status.current = "failed";
        useCanvas.getState().report(latest.current.key, error);
      }
    });
  }

  function center(actual: boolean) {
    fitted.current = !actual;
    const width = inspector
      ? visibleStageWidth(viewport.getBoundingClientRect(), viewport.clientWidth, inspector.getBoundingClientRect())
      : viewport.clientWidth;
    const height = viewport.clientHeight;
    if (!width || !height) return;
    view.current = centeredView(latest.current.doc.width, latest.current.doc.height, width, height, actual);
    onZoom?.(view.current.scale);
    schedule();
  }
  const resized = useEffectEvent(() => { if (fitted.current) center(false); else schedule(); });
  const refresh = useEffectEvent(() => schedule());
  const dropText = useEffectEvent((key: CanvasDropTextKey) => t(key));
  const wheel = useEffectEvent((event: WheelEvent) => {
    if (event.ctrlKey || gesture.current) return;
    event.preventDefault();
    const at = cssPoint(viewport, event.clientX, event.clientY);
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
    view.current = zoomAt(view.current, at, Math.exp(-event.deltaY * scale * 0.002));
    fitted.current = false;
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
      if (!inBounds({ x: 0, y: 0, width: current.doc.width, height: current.doc.height }, { x, y })) throw canvasError("canvas_outside");
      if (status.current !== "ready") throw canvasError("canvas_missing_pixels");
      const sample = drawing(1, 1);
      renderDocument(sample, current.descriptor, current.tags, (media, id, coverage) => {
        const entry = cache.current.get(current.previews.get(id) ?? (media instanceof Blob ? media : media.hash));
        return coverage ? entry?.coverage : entry?.bitmap;
      }, { scale: 1, x: -x, y: -y });
      const data = sample.getImageData(0, 0, 1, 1).data;
      if (data[3] === 0) return "transparent";
      return `#${Array.from(data.slice(0, 3), (channel) => channel.toString(16).padStart(2, "0")).join("")}`;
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
      for (const bitmap of new Set([...images.values()].map((entry) => entry.bitmap))) bitmap.close();
      images.clear();
      if (gesture.current?.kind === "ink") {
        gesture.current = null;
        useCanvas.getState().changeView(key, { painting: false });
      }
    };
  }, [viewport, inspector, key]);
  useEffect(() => { resized(); }, [tab.doc.width, tab.doc.height]);
  useEffect(() => { refresh(); }, [tab.doc.frame, tab.pendingStroke]);

  useLayoutEffect(() => {
    let cancelled = false;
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
  }, [descriptor.merged.hash, layers, previews, acknowledgedMedia, pid, id, key]);

  const pointAt = (x: number, y: number) => toDocument(view.current, cssPoint(viewport, x, y), { left: 0, top: 0 });
  const pointInRaster = (point: Point, ink: InkGesture) => ({
    x: Math.max(-ink.brush.size, Math.min(tab.doc.width + ink.brush.size, point.x)) - ink.x,
    y: Math.max(-ink.brush.size, Math.min(tab.doc.height + ink.brush.size, point.y)) - ink.y,
  });

  const start = (event: PointerEvent<HTMLCanvasElement>) => {
    if (gesture.current || tab.transitioning || (event.button !== 0 && event.button !== 1)) return;
    const { tool } = tab;
    const pan = event.button === 1 || tool === "hand" || tab.temporaryPan;
    if (!pan && tool !== "brush" && tool !== "eraser") return;
    if (pan) {
      gesture.current = { kind: "pan", pointer: event.pointerId, start: cssPoint(viewport, event.clientX, event.clientY), view: view.current };
    } else {
      const point = pointAt(event.clientX, event.clientY);
      if (useCanvas.getState().tabs[tab.key]?.pendingStroke || status.current !== "ready" || !inBounds(bounds, point)) return;
      const selected = tab.layers.find((one) => one.id === tab.activeLayerId);
      const filtered = selected && tab.layers.some((layer) => layer.kind === "filter" && layer.rendered && layer.meta.parentId === selected.id);
      const editable = selected?.kind === "stroke" && selected.editable && !filtered && selected.node.kind === "layer" ? selected : null;
      const eraser = tool === "eraser";
      if (eraser && !editable) {
        useCanvas.getState().report(tab.key, canvasError("canvas_eraser_layer"));
        return;
      }
      try {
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
        const context = drawing(source ? source.width : tab.doc.width, source ? source.height : tab.doc.height);
        if (source) context.drawImage(source, 0, 0);
        const above = selected?.inheritedLock || (selected && !selected.rendered && selected.depth > 0)
          ? undefined : selected?.compositeParentId ?? selected?.id;
        const ink: InkGesture = { kind: "ink", pointer: event.pointerId, id: target?.id ?? null,
          brush: tab.settings, generation: tab.generation, above, raster: context.canvas,
          x: target?.x ?? 0, y: target?.y ?? 0, eraser, point,
          pressure: brushPressure(event.pointerType, event.pressure) };
        const local = pointInRaster(point, ink);
        drawBrush(context, local, local, ink.brush, eraser, { ...bounds, x: -ink.x, y: -ink.y }, ink.pressure);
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
    } else {
      const context = active.raster.getContext("2d")!;
      const points = event.nativeEvent.getCoalescedEvents?.();
      for (const sample of points?.length ? points : [event]) {
        const next = pointAt(sample.clientX, sample.clientY);
        const pressure = brushPressure(event.pointerType, sample.pressure);
        if (next.x !== active.point.x || next.y !== active.point.y) {
          drawBrush(context, pointInRaster(active.point, active), pointInRaster(next, active), active.brush, active.eraser,
            { ...bounds, x: -active.x, y: -active.y }, active.pressure, pressure);
        }
        active.point = next;
        active.pressure = pressure;
      }
    }
    schedule();
  };

  const finish = (event: PointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    if (commit) move(event);
    gesture.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    schedule();
    if (active.kind !== "ink") return;
    const store = useCanvas.getState();
    if (!commit) { store.changeView(tab.key, { painting: false }); return; }
    const { id, above, x, y, raster, generation } = active;
    store.releaseStroke(tab.key, tab.incarnation, { id, above, x, y, raster, generation, name: t("canvas.kind.stroke") });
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
