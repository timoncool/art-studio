import { useLayoutEffect, useRef, type PointerEvent } from "react";
import { maskSegment, type MaskStroke } from "../tools/toolsInput";
import type { CanvasTab } from "../canvasStore";
import { currentProjectVersion } from "../../projects/current";

export type BrushGesture = MaskStroke & { tab: CanvasTab; project: number; pointerId: number };

function pixel(event: PointerEvent<HTMLCanvasElement>) {
  const element = event.currentTarget;
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  return {
    x: (event.clientX - rect.left) * element.width / rect.width,
    y: (event.clientY - rect.top) * element.height / rect.height,
  };
}

export default function MaskBrush({ tab, subtract, commit }: {
  tab: CanvasTab;
  subtract: boolean;
  commit: (gesture: BrushGesture) => void;
}) {
  const drag = useRef<BrushGesture | null>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const { width, height } = tab.doc;
  useLayoutEffect(() => {
    const element = overlay.current!;
    const cancel = (event: Event) => {
      if (!drag.current) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
      }
      const id = drag.current.pointerId;
      drag.current = null;
      element.getContext("2d")?.clearRect(0, 0, width, height);
      if (element.hasPointerCapture?.(id)) element.releasePointerCapture(id);
    };
    window.addEventListener("keydown", cancel, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", cancel, true);
      window.removeEventListener("blur", cancel);
      drag.current = null;
    };
  }, [width, height]);
  function extend(event: PointerEvent<HTMLCanvasElement>) {
    const stroke = drag.current;
    if (!stroke || event.pointerId !== stroke.pointerId) return;
    const point = pixel(event);
    const ctx = event.currentTarget.getContext("2d");
    if (!point || !ctx) return;
    const last = stroke.points.at(-1);
    if (last && last.x === point.x && last.y === point.y) return;
    stroke.points.push(point);
    maskSegment(ctx, last ?? point, point, stroke.size);
  }
  function finish(event: PointerEvent<HTMLCanvasElement>) {
    const stroke = drag.current;
    if (!stroke || event.pointerId !== stroke.pointerId) return;
    const save = event.type === "pointerup";
    if (save) extend(event);
    drag.current = null;
    event.currentTarget.getContext("2d")?.clearRect(0, 0, width, height);
    if (save && stroke.points.length) commit(stroke);
  }
  return <canvas className="cv-picture cv-mask-brush" aria-hidden="true" ref={overlay}
    width={width} height={height} style={{ width, height }} data-tool="maskBrush"
    onPointerDown={event => {
      if (event.defaultPrevented || (event.button !== 0 && event.button !== 5) || drag.current || tab.transitioning ||
          tab.temporaryPan || tab.painting || tab.previews.size) return;
      const element = event.currentTarget;
      const context = element.getContext("2d");
      if (!context) return;
      event.preventDefault();
      if (event.isTrusted) element.setPointerCapture(event.pointerId);
      const erase = subtract || event.altKey || event.nativeEvent.button === 5;
      context.fillStyle = context.strokeStyle = getComputedStyle(element).getPropertyValue(erase ? "--color-bad" : "--color-accent").trim() || (erase ? "red" : "magenta");
      drag.current = { tab, pointerId: event.pointerId, points: [], size: tab.settings.size,
        project: currentProjectVersion(), subtract: erase };
      extend(event);
    }}
    onPointerMove={extend} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />;
}
