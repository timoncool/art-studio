import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
type Target = { id: string; png: Blob; url: string; start: CanvasBounds; current: CanvasBounds };

export default function CutoutTools({ host, slots }: CanvasAddonProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [hidden, setHidden] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; corner: Corner } | null>(null);
  const latest = useRef(host);
  const shown = useRef(target);
  useLayoutEffect(() => { latest.current = host; shown.current = target; });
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
    if (!element || !target) return;
    let animation = 0;
    const tick = () => {
      const current = shown.current;
      if (!current) return;
      const start = latest.current.toViewport(current.current);
      const end = latest.current.toViewport({ x: current.current.x + current.current.width, y: current.current.y + current.current.height });
      element.style.transform = `translate(${start.x}px, ${start.y}px)`;
      element.style.width = `${end.x - start.x}px`;
      element.style.height = `${end.y - start.y}px`;
      animation = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(animation);
  }, [target]);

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

  const cutout = () => void perform(async () => {
    const { selection, doc, captureComposite } = latest.current;
    if (!selection || !captureComposite) throw canvasError("canvas_mask_bounds");
    const capture = await captureComposite();
    const { bounds } = selection;
    const png = await cutoutPng(capture.png, selection.mask, bounds, { width: doc.width, height: doc.height });
    capture.checkCurrent();
    const id = await latest.current.addLayer({ name: t("canvas.cutout.layerName"), kind: "raster", png, x: bounds.x, y: bounds.y });
    setTarget({ id, png, url: URL.createObjectURL(png), start: bounds, current: bounds });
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

  const release = () => {
    drag.current = null;
    const id = hidden;
    setHidden(null);
    if (id) latest.current.setLayerPreview(id, null);
  };
  const commit = (next: CanvasBounds) => void perform(async () => {
    const current = shown.current;
    if (!current) return;
    if (sameBounds(next, current.start)) { setTarget(null); return; }
    const png = await resamplePng(current.png, next.width, next.height);
    await latest.current.patchLayer(current.id, { png, x: next.x, y: next.y });
    setTarget({ id: current.id, png, url: URL.createObjectURL(png), start: next, current: next });
  });
  const begin = async (id: string, size: { width: number; height: number }) => {
    const blank = drawing(size.width, size.height);
    latest.current.setLayerPreview(id, await encodePng(blank.canvas));
    setHidden(id);
  };
  const point = (event: { clientX: number; clientY: number }): Point => latest.current.toDocument(event.clientX, event.clientY);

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
    {target && createPortal(<div ref={box} className="cv-transform" role="group" aria-label={t("canvas.cutout.transform")}>
      <img src={target.url} alt="" draggable={false} />
      {CORNERS.map((corner) => <button key={corner} type="button" className={`cv-transform-handle ${corner}`} data-canvas-tools-ui
        aria-label={t("canvas.cutout.scale")} disabled={busy}
        onPointerDown={(event) => {
          if (event.button !== 0 || busy) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointer: event.pointerId, corner };
          void begin(target.id, { width: target.start.width, height: target.start.height });
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current || current.pointer !== event.pointerId) return;
          const next = scaleFromCorner(target.start, current.corner, point(event));
          setTarget((previous) => previous ? { ...previous, current: next } : previous);
        }}
        onPointerUp={(event) => {
          const current = drag.current;
          if (!current || current.pointer !== event.pointerId) return;
          const next = scaleFromCorner(target.start, current.corner, point(event));
          release();
          commit(next);
        }}
        onLostPointerCapture={() => { if (drag.current) release(); }} />)}
    </div>, slots.viewport)}
  </>;
}
