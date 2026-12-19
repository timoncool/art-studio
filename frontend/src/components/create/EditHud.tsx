import interact from "interactjs";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { GripHorizontal } from "lucide-react";

type HudBox = { x: number; y: number; w: number; h: number };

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
export default function EditHud({ id, label, className, minW = 46, minH = 80, place, children }: {
  id: string; label: string; className: string; minW?: number; minH?: number;
  place: (stage: DOMRect | null) => HudBox; children?: ReactNode;
}) {
  const key = `art:hud:${id}`;
  const element = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<HudBox>(() => loadBox(key)
    ?? place(document.querySelector(".cr-stage")?.getBoundingClientRect() ?? null));
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ dx: number; dy: number } | null>(null);

  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(box)); } catch { /* session only */ }
  }, [key, box]);

  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent) => {
      const start = drag.current;
      if (!start) return;
      const el = element.current;
      const w = el?.offsetWidth ?? box.w;
      const h = el?.offsetHeight ?? box.h;
      const x = Math.max(4, Math.min(window.innerWidth - w - 4, event.clientX - start.dx));
      const y = Math.max(4, Math.min(window.innerHeight - h - 4, event.clientY - start.dy));
      setBox((previous) => ({ ...previous, x: Math.round(x), y: Math.round(y) }));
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
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>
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
