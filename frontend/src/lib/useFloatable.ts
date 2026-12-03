import { useCallback, useEffect, useRef, useState } from "react";
import type { PanelGeometry } from "./layouts";
import { pageZoom, UI_SCALE_EVENT } from "./uiScale";

export type Floatable = {
  floating: boolean;
  pos: { x: number; y: number };
  pop: () => void;
  dock: () => void;
  dragging: boolean;
  onDragStart: (e: React.PointerEvent) => void;
};

// Keep the panel inside the visible window: a broken saved pos (for example x=innerWidth-360 at innerWidth=0) or a shrunk window must not hide it.
function clampPos(p: { x: number; y: number }): { x: number; y: number } {
  const vw = (window.innerWidth || 1280) / pageZoom();
  const vh = (window.innerHeight || 800) / pageZoom();
  const x = Math.round(Math.max(4, Math.min(vw - 60, Number.isFinite(p.x) ? p.x : vw - 360)));
  const y = Math.round(Math.max(4, Math.min(vh - 40, Number.isFinite(p.y) ? p.y : 64)));
  return { x, y };
}

export function useFloatable(
  key: string,
  initial: { x: number; y: number },
  controlled?: { geometry: PanelGeometry; writeGeometry: (geometry: PanelGeometry) => void },
): Floatable {
  const geometry = controlled?.geometry;
  const writeGeometry = controlled?.writeGeometry;
  const [ownFloating, setFloating] = useState(() => !controlled && localStorage.getItem(`fl:${key}:on`) === "1");
  const [ownPos, setPos] = useState(() => {
    if (controlled) return initial;
    try { const s = localStorage.getItem(`fl:${key}:pos`); if (s) return clampPos(JSON.parse(s)); } catch { /* ignore */ }
    return clampPos(initial);
  });
  const [dragging, setDragging] = useState(false);
  const [, setViewportRevision] = useState(0);
  const off = useRef({ x: 0, y: 0 });
  const floating = geometry ? geometry.placement === "floating" : ownFloating;
  const raw = { x: geometry?.x ?? initial.x, y: geometry?.y ?? initial.y };
  const pos = geometry ? clampPos(raw) : ownPos;
  const isControlled = controlled !== undefined;

  useEffect(() => {
    if (!isControlled) localStorage.setItem(`fl:${key}:on`, ownFloating ? "1" : "0");
  }, [isControlled, key, ownFloating]);
  useEffect(() => {
    if (!isControlled) localStorage.setItem(`fl:${key}:pos`, JSON.stringify(ownPos));
  }, [isControlled, key, ownPos]);
  useEffect(() => {
    const onResize = () => {
      if (isControlled) setViewportRevision((revision) => revision + 1);
      else setPos((p) => clampPos(p));
    };
    window.addEventListener("resize", onResize);
    if (isControlled) window.addEventListener(UI_SCALE_EVENT, onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (isControlled) window.removeEventListener(UI_SCALE_EVENT, onResize);
    };
  }, [isControlled]);

  const onDragStart = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const z = pageZoom();
    off.current = { x: e.clientX / z - pos.x, y: e.clientY / z - pos.y };
    setDragging(true);
    e.preventDefault();
  }, [pos]);

  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      const z = pageZoom();
      if (writeGeometry) {
        if (floating) writeGeometry({ placement: "floating", x: e.clientX / z - off.current.x, y: e.clientY / z - off.current.y });
        return;
      }
      const x = Math.max(4, Math.min(window.innerWidth / z - 60, e.clientX / z - off.current.x));
      const y = Math.max(4, Math.min(window.innerHeight / z - 40, e.clientY / z - off.current.y));
      setPos({ x, y });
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
  }, [dragging, floating, writeGeometry]);

  return {
    floating, pos, dragging,
    pop: () => {
      if (writeGeometry) writeGeometry({ ...geometry, ...raw, placement: "floating" });
      else { setPos((p) => clampPos(p)); setFloating(true); }
    },
    dock: () => {
      if (writeGeometry) {
        setDragging(false);
        writeGeometry({ ...geometry, placement: "dock" });
      } else setFloating(false);
    },
    onDragStart,
  };
}

// The header slot for docked bars (portaled into).
export function dockSlot(): HTMLElement | null {
  return typeof document !== "undefined" ? document.getElementById("dock-slot") : null;
}
