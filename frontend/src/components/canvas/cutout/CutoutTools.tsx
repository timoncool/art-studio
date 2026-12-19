import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Scissors, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { canvasError } from "../canvasApi";
import { drawing, encodePng } from "../canvasPixels";
import type { CanvasAddonProps, CanvasBounds, Point } from "../canvasTypes";
import { rectSelection } from "../tools/toolsInput";
import { scaleFromCorner, sameBounds, type Corner } from "./cutoutLogic";
import { cutoutPng, resamplePng } from "./cutoutPixels";
import "./cutout.css";

const CORNERS: readonly Corner[] = ["nw", "ne", "sw", "se"];
/** `id: null` is a selection that is not a layer yet: the corner drag cuts it out and scales it in one step. */
type Target = { id: string | null; png: Blob; url: string; start: CanvasBounds; current: CanvasBounds };
type Drag = {
  pointer: number; corner: Corner; base: CanvasBounds; id: string | null;
  png: Promise<Blob> | null; latest: CanvasBounds | null;
};

export default function CutoutTools({ host, slots }: CanvasAddonProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [hidden, setHidden] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const latest = useRef(host);
  const shown = useRef<Target | null>(target);
  const bounds = target?.current ?? host.selection?.bounds ?? null;
  const hasBounds = bounds !== null;
  const shownBounds = useRef(bounds);
  useLayoutEffect(() => { latest.current = host; shown.current = target; shownBounds.current = bounds; });
  useEffect(() => () => { if (target) URL.revokeObjectURL(target.url); }, [target]);
  useEffect(() => {
    host.setBusy(busy);
    return () => host.setBusy(false);
  // The busy owner is this session, not the lifetime of each Host view.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);
  useEffect(() => () => {
    if (hidden) latest.current.setLayerPreview(hidden, null);
  }, [hidden]);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    let animation = 0;
    const tick = () => {
      const current = shownBounds.current;
      if (!current) return;
      const start = latest.current.toViewport(current);
      const end = latest.current.toViewport({ x: current.x + current.width, y: current.y + current.height });
      element.style.transform = `translate(${start.x}px, ${start.y}px)`;
      element.style.width = `${end.x - start.x}px`;
      element.style.height = `${end.y - start.y}px`;
      animation = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(animation);
  }, [hasBounds]);

  const perform = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await action();
    } catch (error) {
      setProblem(error);
    } finally {
      setBusy(false);
    }
  };

  const cutFromSelection = async (base: CanvasBounds) => {
    const { selection, doc, captureComposite } = latest.current;
    if (!selection || !captureComposite) throw canvasError("canvas_mask_bounds");
    const capture = await captureComposite();
    const png = await cutoutPng(capture.png, selection.mask, base, { width: doc.width, height: doc.height });
    capture.checkCurrent();
    return png;
  };

  const cutout = () => void perform(async () => {
    const base = latest.current.selection?.bounds;
    if (!base) throw canvasError("canvas_mask_bounds");
    const png = await cutFromSelection(base);
    const id = await latest.current.addLayer({ name: t("canvas.cutout.layerName"), kind: "raster", png, x: base.x, y: base.y });
    setTarget({ id, png, url: URL.createObjectURL(png), start: base, current: base });
    latest.current.setSelection(null);
  });

  const toImg2Img = () => void perform(async () => {
    const { activeLayerId, doc, layerPixels } = latest.current;
    const layer = doc.layers.find((one) => one.id === activeLayerId);
    if (!layer) throw canvasError("canvas_invalid_layer", String(activeLayerId));
    const bitmap = await createImageBitmap(await layerPixels(layer.id));
    try {
      const selection = await rectSelection({ x: layer.x, y: layer.y },
        { x: layer.x + bitmap.width, y: layer.y + bitmap.height }, doc.width, doc.height);
      if (!selection) throw canvasError("canvas_mask_bounds");
      latest.current.setSelection(selection);
    } finally {
      bitmap.close();
    }
  });

  const point = (event: { clientX: number; clientY: number }): Point => latest.current.toDocument(event.clientX, event.clientY);
  const release = () => {
    drag.current = null;
    const id = hidden;
    setHidden(null);
    if (id) latest.current.setLayerPreview(id, null);
  };

  const beginDrag = (event: ReactPointerEvent<HTMLButtonElement>, corner: Corner) => {
    if (event.button !== 0 || busy || !bounds) return;
    const base = target ? target.start : bounds;
    event.currentTarget.setPointerCapture(event.pointerId);
    const started: Drag = { pointer: event.pointerId, corner, base, id: target?.id ?? null, png: target ? Promise.resolve(target.png) : null, latest: null };
    drag.current = started;
    if (target) {
      const blank = drawing(base.width, base.height);
      void encodePng(blank.canvas).then((png) => {
        if (drag.current === started && started.id) {
          latest.current.setLayerPreview(started.id, png);
          setHidden(started.id);
        }
      });
      return;
    }
    started.png = cutFromSelection(base).then((png) => {
      if (drag.current === started) setTarget({ id: null, png, url: URL.createObjectURL(png), start: base, current: started.latest ?? base });
      return png;
    });
  };
  const moveDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const started = drag.current;
    if (!started || started.pointer !== event.pointerId) return;
    started.latest = scaleFromCorner(started.base, started.corner, point(event));
    const next = started.latest;
    setTarget((previous) => previous && previous.start === started.base ? { ...previous, current: next } : previous);
  };
  const endDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const started = drag.current;
    if (!started || started.pointer !== event.pointerId) return;
    const next = scaleFromCorner(started.base, started.corner, point(event));
    release();
    void perform(async () => {
      if (!started.png) return;
      const source = await started.png;
      const png = sameBounds(next, started.base) ? source : await resamplePng(source, next.width, next.height);
      if (started.id === null) {
        const id = await latest.current.addLayer({ name: t("canvas.cutout.layerName"), kind: "raster", png, x: next.x, y: next.y });
        setTarget({ id, png, url: URL.createObjectURL(png), start: next, current: next });
        latest.current.setSelection(null);
        return;
      }
      await latest.current.patchLayer(started.id, { png, x: next.x, y: next.y });
      setTarget({ id: started.id, png, url: URL.createObjectURL(png), start: next, current: next });
    });
  };

  return <>
    {createPortal(<div className="cv-cutout-options" data-canvas-tools-ui data-key-area="canvas">
      <button type="button" className="cr-chip cr-small" disabled={busy || !host.selection || !host.captureComposite || host.tool === "frame"}
        onClick={cutout}><Scissors size={14} aria-hidden />{t("canvas.cutout.action")}</button>
      <button type="button" className="cr-chip cr-small" disabled={busy || !host.activeLayerId || host.tool === "frame"}
        onClick={toImg2Img}><Sparkles size={14} aria-hidden />{t("canvas.cutout.toImg2Img")}</button>
      {problem != null && <span role="alert">{t("canvas.error", {
        code: problem instanceof Error && "code" in problem ? String((problem as { code?: unknown }).code) : "canvas_operation_failed",
        detail: problem instanceof Error ? problem.message : String(problem),
      })}</span>}
    </div>, slots.options)}
    {bounds && createPortal(<div ref={box} className="cv-transform" role="group" aria-label={t("canvas.cutout.transform")}>
      {target && <img src={target.url} alt="" draggable={false} />}
      {CORNERS.map((corner) => <button key={corner} type="button" className={`cv-transform-handle ${corner}`} data-canvas-tools-ui
        aria-label={t("canvas.cutout.scale")} disabled={busy}
        onPointerDown={(event) => beginDrag(event, corner)}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onLostPointerCapture={() => { if (drag.current) release(); }} />)}
    </div>, slots.viewport)}
  </>;
}
