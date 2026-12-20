import { ArrowLeftRight, ArrowUpDown } from "lucide-react";
import ExtendContext from "./ExtendContext";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Sides, Size } from "../../lib/art";
import { anchoredFrame, dragSide, extended, SIDES, type Side } from "./createLogic";
import { useCreate } from "./createStore";

type Drag = {
  side: Side; x: number; y: number; scale: number; sides: Sides;
  pointer: number; handle: HTMLButtonElement; box: DOMRect; area: DOMRect;
};

const OUTWARD: Record<Side, string> = { left: "ArrowLeft", right: "ArrowRight", top: "ArrowUp", bottom: "ArrowDown" };
const INWARD: Record<Side, string> = { left: "ArrowRight", right: "ArrowLeft", top: "ArrowDown", bottom: "ArrowUp" };

/** The frame an extension fills: the picture where it stands on the new canvas, an edge to drag on each side. */
type FrameProps = { source: Size; src: string; preview?: { sides: Sides; url: string } };
export default function ExtendFrame(props: FrameProps) {
  return <Frame key={props.src} {...props} />;
}

function Frame({ source, src, preview }: FrameProps) {
  const { t } = useTranslation();
  const sides = useCreate((s) => s.sides);
  const set = useCreate((s) => s.set);
  const grid = useCreate((s) => s.models.find((card) => card.id === s.modelId)?.size);
  const frame = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  useEffect(() => {
    if (!drag) return;
    const cancel = () => {
      setDrag(null);
      set({ sides: drag.sides });
      if (drag.handle.hasPointerCapture?.(drag.pointer)) drag.handle.releasePointerCapture(drag.pointer);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
    };
  }, [drag, set]);
  const total = extended(source, sides);
  const ratio = { "--cr-fr": total.width / total.height, ...(drag && anchoredFrame(drag, total)) } as CSSProperties;
  const picture: CSSProperties = {
    left: `${(sides.left / total.width) * 100}%`, top: `${(sides.top / total.height) * 100}%`,
    width: `${(source.width / total.width) * 100}%`, height: `${(source.height / total.height) * 100}%`, backgroundImage: `url("${src}")`,
  };

  const begin = (side: Side) => (event: PointerEvent<HTMLButtonElement>) => {
    const box = frame.current?.getBoundingClientRect();
    const area = frame.current?.parentElement?.getBoundingClientRect();
    if (!grid || drag || event.button !== 0 || !box?.width || !area?.width || !area.height) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ side, x: event.clientX, y: event.clientY, scale: total.width / box.width, sides,
      box, area, pointer: event.pointerId, handle: event.currentTarget });
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const at = drag;
    if (!at || at.pointer !== event.pointerId || !grid) return;
    const dx = (event.clientX - at.x) * at.scale;
    const dy = (event.clientY - at.y) * at.scale;
    const outward = at.side === "left" ? -dx : at.side === "right" ? dx : at.side === "top" ? -dy : dy;
    const next = dragSide(at.sides, at.side, outward, source, grid);
    if (next[at.side] !== sides[at.side]) set({ sides: next[at.side] === at.sides[at.side] ? at.sides : next });
  };
  const end = (event: PointerEvent<HTMLButtonElement>) => {
    if (!drag || drag.pointer !== event.pointerId) return;
    if (event.type !== "pointerup") set({ sides: drag.sides });
    setDrag(null);
  };
  const nudge = (side: Side) => (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!grid || drag) return;
    const step = Math.max(1, grid.multiple) * (event.shiftKey ? 4 : 1);
    const delta = event.key === "Home" ? -Infinity : event.key === "End" ? Infinity
      : event.key === OUTWARD[side] ? step : event.key === INWARD[side] ? -step : 0;
    if (delta === 0) return;
    event.preventDefault();
    event.stopPropagation();
    set({ sides: dragSide(sides, side, delta, source, grid) });
  };

  return (
    <div className="cr-oc">
      <div className="cr-xarea">
        <div ref={frame} className={`cr-xframe${drag ? " dragging" : ""}`} style={ratio}>
          <div className="cr-xpic" style={preview && SIDES.every((side) => preview.sides[side] === sides[side])
            ? { left: 0, top: 0, width: "100%", height: "100%", backgroundImage: `url("${preview.url}")` }
            : picture} />
          {SIDES.map((side) => (
            <button
              key={side}
              type="button"
              className={`cr-handle ${side}`}
              aria-label={t(`create.side.${side}`)}
              title={t(`create.side.${side}`) + " · " + sides[side] + " " + t("create.pixelUnit")}
              role="slider"
              tabIndex={0}
              aria-orientation={side === "left" || side === "right" ? "horizontal" : "vertical"}
              aria-valuemin={0}
              aria-valuemax={grid ? dragSide(sides, side, Infinity, source, grid)[side] : sides[side]}
              aria-valuenow={sides[side]}
              aria-valuetext={sides[side] + " " + t("create.pixelUnit")}
              data-dragging={drag?.side === side || undefined}
              onPointerDown={begin(side)}
              onPointerMove={move}
              onPointerUp={end}
              onPointerCancel={end}
              onLostPointerCapture={end}
              onKeyDown={nudge(side)}
            >
              {side === "left" || side === "right" ? <ArrowLeftRight size={16} /> : <ArrowUpDown size={16} />}
            </button>
          ))}
        </div>
      </div>
      <span className="cr-osz mono">
        {source.width} × {source.height} → {total.width} × {total.height}<span> · {t("create.dragHint")}</span>
      </span>
      <div className="cr-xcontext"><ExtendContext source={source} sides={sides} /></div>
    </div>
  );
}
