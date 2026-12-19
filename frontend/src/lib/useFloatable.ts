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
function clampPos(p: { x: number; y: number }, settings = false): { x: number; y: number } {
  const vw = (window.innerWidth || 1280) / pageZoom();
  const vh = (window.innerHeight || 800) / pageZoom();
  const x = Math.round(Math.max(4, Math.min(vw - (settings ? 288 : 60), Number.isFinite(p.x) ? p.x : vw - 360)));
  const y = Math.round(Math.max(4, Math.min(vh - (settings ? 184 : 40), Number.isFinite(p.y) ? p.y : 64)));
  return { x, y };
}

export function snapPanel(x: number, y: number, w: number, h: number, vw: number, vh: number,
  peer?: { left: number; right: number; top: number; bottom: number }) {
  const axis = (value: number, max: number, adjacent: number[]) => {
    const targets = [4, max, ...adjacent].filter(n => n >= 4 && n <= max);
    const best = targets.sort((a,b) => Math.abs(value-a) - Math.abs(value-b))[0];
    return Math.max(4, Math.min(max, Math.abs(best-value) <= 12 ? best : value));
  };
  const alongY = peer && y <= peer.bottom + 12 && y + h >= peer.top - 12;
  const alongX = peer && x <= peer.right + 12 && x + w >= peer.left - 12;
  return {
    x: axis(x, vw - w - 4, alongY ? [peer.right, peer.left-w, peer.left, peer.right-w] : []),
    y: axis(y, vh - h - 4, alongX ? [peer.bottom, peer.top-h, peer.top, peer.bottom-h] : []),
  };
}

export function useFloatable(
  key: string,
  initial: { x: number; y: number },
  controlled?: { geometry: PanelGeometry; writeGeometry: (geometry: PanelGeometry) => void },
): Floatable {
  const geometry = controlled?.geometry;
  const writeGeometry = controlled?.writeGeometry;
  const [ownFloating, setFloating] = useState(() => {
    try { return !controlled && localStorage.getItem(`fl:${key}:on`) === "1"; } catch { return false; }
  });
  const [ownPos, setPos] = useState(() => {
    if (controlled) return initial;
    try { const s = localStorage.getItem(`fl:${key}:pos`); if (s) return clampPos(JSON.parse(s)); } catch { /* ignore */ }
    return clampPos(initial);
  });
  const [dragging, setDragging] = useState(false);
  const [, setViewportRevision] = useState(0);
  const dragged = useRef<HTMLElement | null>(null);
  const off = useRef({ x: 0, y: 0 });
  const origin = useRef({ x: 0, y: 0 });
  const floating = geometry ? geometry.placement === "floating" : ownFloating;
  const raw = { x: geometry?.x ?? initial.x, y: geometry?.y ?? initial.y };
  const pos = geometry ? clampPos(raw, key === "create.settings") : ownPos;
  const isControlled = controlled !== undefined;

  useEffect(() => {
    try { if (!isControlled) localStorage.setItem(`fl:${key}:on`, ownFloating ? "1" : "0"); } catch { /* Session only. */ }
  }, [isControlled, key, ownFloating]);
  useEffect(() => {
    try { if (!isControlled) localStorage.setItem(`fl:${key}:pos`, JSON.stringify(ownPos)); } catch { /* Session only. */ }
  }, [isControlled, key, ownPos]);
  useEffect(() => {
    const onResize = () => {
      if (isControlled) setViewportRevision((revision) => revision + 1);
      else setPos((p) => clampPos(p));
    };
    window.addEventListener("resize", onResize);
    window.addEventListener(UI_SCALE_EVENT, onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener(UI_SCALE_EVENT, onResize);
    };
  }, [isControlled]);

  const onDragStart = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const z = pageZoom();
    dragged.current = e.currentTarget?.closest<HTMLElement>(".cr-strip-float,.cr-float") ?? null;
    origin.current = pos;
    off.current = { x: e.clientX / z - pos.x, y: e.clientY / z - pos.y };
    setDragging(true);
    e.preventDefault();
  }, [pos]);

  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      const z = pageZoom();
      const panel = dragged.current;
      const rawX = e.clientX / z - off.current.x;
      const rawY = e.clientY / z - off.current.y;
      const peer = panel?.parentElement?.querySelector<HTMLElement>(panel.matches(".cr-strip-float")
        ? '.cr-panel[aria-hidden="false"]' : '.cr-strip[aria-hidden="false"]')?.getBoundingClientRect();
      const point = panel && panel.offsetWidth ? snapPanel(rawX, rawY, panel.offsetWidth, panel.offsetHeight,
        window.innerWidth / z, window.innerHeight / z, peer && {
          left: peer.left / z, right: peer.right / z, top: peer.top / z, bottom: peer.bottom / z,
        }) : { x: rawX, y: rawY };
      if (writeGeometry) {
        if (floating) writeGeometry({ placement: "floating", ...point });
      } else setPos(clampPos(point));
    };
    const up = () => setDragging(false);
    const cancel = () => {
      if (writeGeometry) {
        if (floating) writeGeometry({ placement: "floating", ...origin.current });
      } else setPos(origin.current);
      setDragging(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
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
