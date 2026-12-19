import interact from "interactjs";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { GripHorizontal } from "lucide-react";

type HudBox = { x: number; y: number; w: number; h: number; auto?: boolean };

const SNAP = 8;

/** Snaps a dragged panel to the window edges and to the edges/centres of the other panels. */
function snapPosition(x: number, y: number, w: number, h: number, self: HTMLElement | null): { x: number; y: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxX = Math.max(4, vw - w - 4);
  const maxY = Math.max(4, vh - h - 4);
  const xs = [4, maxX];
  const ys = [4, maxY];
  for (const other of document.querySelectorAll<HTMLElement>(".cr-hud")) {
    if (other === self) continue;
    const rect = other.getBoundingClientRect();
    xs.push(rect.left, rect.right - w, rect.left + rect.width / 2 - w / 2);
    ys.push(rect.top, rect.bottom - h, rect.top + rect.height / 2 - h / 2);
  }
  const closest = (value: number, targets: number[], max: number) => {
    let best = Math.max(4, Math.min(max, value));
    let distance = SNAP + 0.01;
    for (const target of targets) {
      const clamped = Math.max(4, Math.min(max, target));
      const gap = Math.abs(clamped - value);
      if (gap < distance) { distance = gap; best = clamped; }
    }
    return best;
  };
  return { x: closest(x, xs, maxX), y: closest(y, ys, maxY) };
}

function loadBox(key: string): HudBox | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const box = JSON.parse(raw) as HudBox;
    if ([box.x, box.y, box.w, box.h].every((value) => Number.isFinite(value))) return box;
  } catch { /* session only */ }
  return null;
}

/** A floating panel of the in-place editor: drag it by the grip, resize it from the corner. */
export default function EditHud({ id, label, className, minW = 46, minH = 80, autoHeight = false, place, children }: {
  id: string; label: string; className: string; minW?: number; minH?: number; autoHeight?: boolean;
  place: (stage: DOMRect | null) => HudBox; children?: ReactNode;
}) {
  const key = `art:hud3:${id}`;
  const element = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<HudBox>(() => {
    const stored = loadBox(key);
    const base = stored ?? place(document.querySelector(".cr-stage")?.getBoundingClientRect() ?? null);
    const maxW = Math.max(minW, window.innerWidth - 8);
    const maxH = Math.max(minH, window.innerHeight - 8);
    const w = Math.min(Math.max(base.w, minW), maxW);
    const h = Math.min(Math.max(base.h, minH), maxH);
    return {
      x: Math.max(4, Math.min(base.x, window.innerWidth - w - 4)),
      y: Math.max(4, Math.min(base.y, window.innerHeight - h - 4)),
      w, h, auto: stored?.auto ?? autoHeight,
    };
  });
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ dx: number; dy: number } | null>(null);

  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(box)); } catch { /* session only */ }
  }, [key, box]);

  useEffect(() => {
    const fit = () => setBox((previous) => {
      const maxW = Math.max(minW, window.innerWidth - 8);
      const maxH = Math.max(minH, window.innerHeight - 8);
      const w = Math.min(Math.max(previous.w, minW), maxW);
      const h = Math.min(Math.max(previous.h, minH), maxH);
      const x = Math.max(4, Math.min(previous.x, window.innerWidth - w - 4));
      const y = Math.max(4, Math.min(previous.y, window.innerHeight - h - 4));
      return x === previous.x && y === previous.y && w === previous.w && h === previous.h ? previous : { x, y, w, h };
    });
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [minW, minH]);

  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent) => {
      const start = drag.current;
      if (!start) return;
      const el = element.current;
      const w = el?.offsetWidth ?? box.w;
      const h = el?.offsetHeight ?? box.h;
      const snapped = snapPosition(event.clientX - start.dx, event.clientY - start.dy, w, h, el);
      setBox((previous) => ({ ...previous, x: Math.round(snapped.x), y: Math.round(snapped.y) }));
    };
    const up = () => setDragging(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [dragging, box.w, box.h]);

  useEffect(() => {
    const el = element.current;
    if (!el) return;
    const instance = interact(el).resizable({
      edges: { right: ".cr-hud-resize", bottom: ".cr-hud-resize" },
      modifiers: [interact.modifiers.restrictSize({ min: { width: minW, height: minH } })],
      listeners: {
        start() {
          setBox((previous) => (previous.auto ? { ...previous, auto: false } : previous));
        },
        move(event) {
          const target = event.target as HTMLElement;
          target.style.width = `${Math.round(event.rect.width)}px`;
          target.style.height = `${Math.round(event.rect.height)}px`;
        },
      },
    });
    const observer = new ResizeObserver(() => {
      const live = element.current;
      if (!live) return;
      const w = Math.round(live.offsetWidth);
      const h = Math.round(live.offsetHeight);
      setBox((previous) => (previous.w === w && previous.h === h ? previous : { ...previous, w, h }));
    });
    observer.observe(el);
    return () => { instance.unset(); observer.disconnect(); };
  }, [minW, minH]);

  return (
    <div ref={element} className={`cr-hud ${className}`} role="group" aria-label={label}
      style={{ left: box.x, top: box.y, width: box.w, height: box.auto ? undefined : box.h }}>
      <div className="cr-hud-grip" role="separator" tabIndex={0} aria-label={label} onPointerDown={(event) => {
        if (event.button !== 0 || (event.target as Element).closest("button,input,select,textarea")) return;
        drag.current = { dx: event.clientX - box.x, dy: event.clientY - box.y };
        setDragging(true);
        event.preventDefault();
      }}><GripHorizontal size={13} aria-hidden /></div>
      <div className="cr-hud-body">{children}</div>
      <div className="cr-hud-resize" role="separator" tabIndex={0} aria-label={label} />
    </div>
  );
}
