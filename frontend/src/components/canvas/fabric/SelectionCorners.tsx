import { useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { pageZoom } from "../../../lib/uiScale";
import { resizedSelection, type Corner } from "./resizedSelection";
import type { CanvasBounds, CanvasSelection } from "../canvasTypes";

type Size = { width: number; height: number };
type Grip = { id: number; x: number; y: number; corner: Corner; zoom: number; selection: CanvasSelection };
type Props = {
  selection: CanvasSelection;
  doc: Size;
  onScale: (area: CanvasBounds) => void;
};

const cssSize = (pixels: number) => "calc(var(--cv-zoom, 1) * " + pixels + "px)";

export function SelectionCorners({ selection, doc, onScale }: Props) {
  const { t } = useTranslation();
  const grip = useRef<Grip | null>(null);
  const [preview, setPreview] = useState<{ selection: CanvasSelection; area: CanvasBounds } | null>(null);
  const box = selection.bounds;
  const active = preview?.selection === selection;
  const area = active ? preview.area : box;
  const cancel = () => { grip.current = null; setPreview(null); };
  function commit(result: CanvasBounds) {
    if (result.width !== box.width || result.height !== box.height) onScale(result);
  }
  function move(event: PointerEvent<HTMLButtonElement>, finish: boolean) {
    const start = grip.current;
    if (!start || start.id !== event.pointerId || start.selection !== selection) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const result = Math.hypot(dx, dy) < 3 ? box : resizedSelection(box, doc, start.corner, dx / start.zoom, dy / start.zoom);
    if (finish) { cancel(); commit(result); }
    else setPreview({ selection, area: result });
  }
  return (
    <div data-region-ui="" data-canvas-tools-ui="" className="cv-selection-grips" data-dragging={active}
      style={{ left: cssSize(area.x), top: cssSize(area.y), width: cssSize(area.width), height: cssSize(area.height) }}>
      {(["nw", "ne", "sw", "se"] as const).map(corner => (
        <button type="button" key={corner} data-corner={corner}
          title={t("canvas.cutout.dragScale")} aria-label={[
            t("canvas.cutout.dragScale"), corner.startsWith("n") ? t("zones.top") : t("zones.bottom"),
            corner.endsWith("w") ? t("zones.left") : t("zones.right"),
          ].join(" ")}
          onPointerDown={event => {
            if (event.button !== 0 || grip.current) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture?.(event.pointerId);
            const zoom = Number(getComputedStyle(event.currentTarget).getPropertyValue("--cv-zoom")) || 1;
            grip.current = { id: event.pointerId, x: event.clientX, y: event.clientY, corner, zoom: zoom * pageZoom(), selection };
          }}
          onPointerMove={event => move(event, false)} onPointerUp={event => move(event, true)}
          onPointerCancel={cancel} onLostPointerCapture={cancel}
          onKeyDown={event => {
            if (event.key === "Escape") { event.stopPropagation(); cancel(); return; }
            if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            const sign = event.key === "ArrowUp" || event.key === "ArrowRight" ? 1 : -1;
            const amount = sign * Math.max(.1, 1 / Math.max(box.width, box.height));
            commit(resizedSelection(box, doc, corner, amount * box.width * (corner.endsWith("w") ? -1 : 1),
              amount * box.height * (corner.startsWith("n") ? -1 : 1)));
          }}
        />
      ))}
      {active && <span>{area.width} × {area.height}</span>}
    </div>
  );
}
