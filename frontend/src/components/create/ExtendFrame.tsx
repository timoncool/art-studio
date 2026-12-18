import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Sides, Size } from "../../lib/art";
import { dragSide, extended, SIDES, type Side } from "./createLogic";
import { useCreate } from "./createStore";

type Drag = { side: Side; x: number; y: number; scale: number; sides: Sides };

const OUTWARD: Record<Side, string> = { left: "ArrowLeft", right: "ArrowRight", top: "ArrowUp", bottom: "ArrowDown" };
const INWARD: Record<Side, string> = { left: "ArrowRight", right: "ArrowLeft", top: "ArrowDown", bottom: "ArrowUp" };

/** The frame an extension fills: the picture where it stands on the new canvas, an edge to drag on each side. */
export default function ExtendFrame({ source, src, preview }: { source: Size; src: string; preview?: { sides: Sides; url: string } }) {
  const { t } = useTranslation();
  const sides = useCreate((s) => s.sides);
  const set = useCreate((s) => s.set);
  const grid = useCreate((s) => s.models.find((card) => card.id === s.modelId)?.size);
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [dragging, setDragging] = useState(false);
  const total = extended(source, sides);
  const ratio = { "--cr-fr": total.width / total.height } as CSSProperties;
  const picture: CSSProperties = {
    left: `${(sides.left / total.width) * 100}%`, top: `${(sides.top / total.height) * 100}%`,
    width: `${(source.width / total.width) * 100}%`, height: `${(source.height / total.height) * 100}%`, backgroundImage: `url("${src}")`,
  };

  const begin = (side: Side) => (event: PointerEvent<HTMLButtonElement>) => {
    const box = frame.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { side, x: event.clientX, y: event.clientY, scale: total.width / box.width, sides };
    setDragging(true);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const at = drag.current;
    if (!at || !grid) return;
    const dx = (event.clientX - at.x) * at.scale;
    const dy = (event.clientY - at.y) * at.scale;
    const outward = at.side === "left" ? -dx : at.side === "right" ? dx : at.side === "top" ? -dy : dy;
    set({ sides: dragSide(at.sides, at.side, outward, source, grid) });
  };
  const end = () => {
    drag.current = null;
    setDragging(false);
  };
  const nudge = (side: Side) => (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!grid) return;
    const step = Math.max(1, grid.multiple);
    const delta = event.key === OUTWARD[side] ? step : event.key === INWARD[side] ? -step : 0;
    if (delta === 0) return;
    event.preventDefault();
    set({ sides: dragSide(sides, side, delta, source, grid) });
  };

  return (
    <div className="cr-oc">
      <div ref={frame} className={`cr-xframe${dragging ? " dragging" : ""}`} style={ratio}>
        <div className="cr-xpic" style={preview?.sides === sides
          ? { left: 0, top: 0, width: "100%", height: "100%", backgroundImage: `url("${preview.url}")` }
          : picture} />
        {SIDES.map((side) => (
          <button
            key={side}
            type="button"
            className={`cr-handle ${side}`}
            aria-label={t(`create.side.${side}`)}
            title={t(`create.side.${side}`)}
            onPointerDown={begin(side)}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
            onKeyDown={nudge(side)}
          />
        ))}
      </div>
      <span className="cr-osz mono">
        {source.width} × {source.height} → {total.width} × {total.height} · {t("create.dragHint")}
      </span>
    </div>
  );
}
