import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as Key, type PointerEvent as Pointer } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { GripHorizontal } from "lucide-react";
import { pageZoom, UI_SCALE_EVENT } from "../../lib/uiScale";
import { fitHud, type HudBox } from "./hudGeometry";
import { horizontal, railDensity, railOffset, railPosition, railTarget, type RailBox, type ToolPosition } from "./toolDock";
import type { EditHudProps } from "./EditHud";
import "./toolRail.css";

const key = "art:hud3:tools";
type Handle = HTMLButtonElement;
type Drag = {
  source: RailBox; pointer: number; x: number; y: number; resize: boolean;
  handle: Handle; pending: Preview | null;
};
type Preview = {
  position: RailBox; target: ToolPosition | null;
};
type Props = EditHudProps & {
  mount(element: HTMLElement, marker: HTMLElement, floating: boolean): void;
  load(key: string): HudBox | null;
};

function updateRail(element: HTMLElement, {
  className, label, docked, edge, row, target, rect, along, floating,
}: ToolPosition & {
  className: string; label: string; docked: boolean; row: boolean;
  target: ToolPosition | null | undefined; rect: DOMRect | undefined; floating: HudBox;
}) {
  element.className = "cr-hud " + className;
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", label);
  element.dataset.docked = String(docked);
  element.dataset.folded = "false";
  element.dataset.edge = edge;
  element.dataset.axis = row ? "row" : "column";
  element.toggleAttribute("data-rail-target", !!target);
  element.querySelector('[role="toolbar"]')?.setAttribute("aria-orientation", row ? "horizontal" : "vertical");
  const z = pageZoom();
  element.removeAttribute("style");
  const length = rect && (docked || target) ? (row ? rect.width : rect.height) / z : floating.h;
  const { size, gap } = railDensity(length);
  element.style.setProperty("--rail-size", size + "px");
  element.style.setProperty("--rail-gap", gap + "px");
  if (rect && (docked || target)) {
    const width = rect.width / z, height = rect.height / z;
    if (target) {
      element.style.maxWidth = width + "px";
      element.style.maxHeight = height + "px";
      if (!row) element.style.width = "56px";
    }
    const x = row ? railOffset(width, element.offsetWidth, along) : edge === "right" ? width - element.offsetWidth : 0;
    const y = !row ? railOffset(height, element.offsetHeight, along) : edge === "bottom" ? height - element.offsetHeight : 0;
    // In the grid the perpendicular axis is already positioned by the track.
    if (row || target) element.style.left = (target ? rect.left / z + x : x) + "px";
    if (!row || target) element.style.top = (target ? rect.top / z + y : y) + "px";
  } else if (!docked) {
    Object.assign(element.style, { left: floating.x + "px", top: floating.y + "px", width: floating.w + "px", height: floating.h + "px" });
  }
}

/** One persistent portal: the drawing tools and their focus survive every docking transition. */
export default function ToolRail({ className, children, label, place, minW = 52, minH = 120,
  forceDock, onDock, load, mount }: Props) {
  const { t } = useTranslation();
  const [element] = useState(() => document.createElement("div"));
  const marker = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<RailBox>(() => {
    const saved = load(key);
    return { ...(saved ?? place(null)), ...railPosition(saved as RailBox | null), docked: saved?.docked ?? true, collapsed: false };
  });
  const drag = useRef<Drag | null>(null);
  const moved = useRef(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [, update] = useState(0);
  const docked = !!forceDock || (!preview && !!box.docked);
  const target = preview?.target;
  const edge = target?.edge ?? box.edge;
  const row = (docked || !!target) && horizontal(edge);
  const dockLabel = t(docked ? "canvas.detachTools" : "canvas.dockTools");
  const space = () => marker.current?.closest<HTMLElement>(".cr-edit-space");
  function fit(value: RailBox) {
    const z = pageZoom();
    const { x, y, w, h } = fitHud("tools", value, minW, minH, window.innerWidth / z, window.innerHeight / z);
    return { ...value, x, y, w, h };
  }

  useLayoutEffect(() => () => element.remove(), [element]);
  useLayoutEffect(() => {
    if (!drag.current && marker.current) mount(element, marker.current, !docked);
    updateRail(element, {
      className, label, docked, edge, row, target, rect: space()?.getBoundingClientRect(),
      along: target?.along ?? box.along, floating: fit(preview?.position ?? box),
    });
  });
  useLayoutEffect(() => {
    const refresh = () => update(v => v + 1);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(refresh) : null;
    const parent = space();
    if (parent) observer?.observe(parent);
    observer?.observe(element);
    window.addEventListener("resize", refresh);
    window.addEventListener(UI_SCALE_EVENT, refresh);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", refresh);
      window.removeEventListener(UI_SCALE_EVENT, refresh);
    };
  }, [element]);
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(box)); }
    catch (error) { console.error("[ERROR] tool palette position could not be saved", error); }
  }, [box]);

  function cancel() {
    const current = drag.current;
    drag.current = null;
    setPreview(null);
    if (current?.handle.hasPointerCapture?.(current.pointer)) current.handle.releasePointerCapture?.(current.pointer);
  }
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, []);

  function origin() {
    if (!docked) return fit(box);
    const rect = element.getBoundingClientRect();
    // Preserve the grip offset until after the delta, even from the bottom/right track.
    return { ...box, x: rect.left / pageZoom(), y: rect.top / pageZoom(), docked: false };
  }
  function position(start: RailBox, dx: number, dy: number, resize: boolean) {
    return fit(resize ? { ...start, w: start.w + dx, h: start.h + dy } :
      { ...start, docked: false, x: start.x + dx, y: start.y + dy });
  }
  function move(event: Pointer<Handle>) {
    const d = drag.current;
    if (!d || d.pointer !== event.pointerId || !d.handle.hasPointerCapture(event.pointerId)) return;
    const z = pageZoom();
    const dx = Math.round((event.clientX - d.x) / z), dy = Math.round((event.clientY - d.y) / z);
    if (!moved.current && Math.abs(dx) + Math.abs(dy) < 4) return;
    moved.current = true;
    d.pending = {
      target: d.resize ? null : railTarget(space()?.getBoundingClientRect(), event.clientX, event.clientY, z),
      position: position(d.source, dx, dy, d.resize),
    };
    setPreview(d.pending);
  }
  function finish(event: Pointer<Handle>) {
    const d = drag.current;
    if (!d || event.pointerId !== d.pointer) return;
    drag.current = null;
    if (!d.pending) return;
    setPreview(null);
    if (d.pending.target) {
      setBox({ ...box, ...d.pending.target, docked: true });
      onDock?.();
    } else setBox(d.pending.position);
  }
  function keyboard(event: Key<Handle>, resize: boolean) {
    if (forceDock || drag.current) return;
    const step = event.shiftKey ? 1 : 12;
    const dx = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
    const dy = event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0;
    if (!dx && !dy) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.altKey && !resize) {
      setBox({ ...box, docked: true, edge: dx ? (dx < 0 ? "left" : "right") : (dy < 0 ? "top" : "bottom") });
      onDock?.();
    } else setBox(position(origin(), dx, dy, resize));
  }
  function begin(event: Pointer<Handle>, resize: boolean) {
    if (forceDock || event.button !== 0 || drag.current) return;
    moved.current = false;
    drag.current = { source: origin(), pointer: event.pointerId, x: event.clientX, y: event.clientY,
      pending: null, handle: event.currentTarget, resize };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function interrupt(event: Pointer<Handle>) {
    if (drag.current?.pointer === event.pointerId) cancel();
  }
  const pointerHandlers = {
    onPointerMove: move, onPointerUp: finish, onPointerCancel: interrupt, onLostPointerCapture: interrupt,
  };
  return <>
    <span ref={marker} hidden />
    {createPortal(<>
      <div className="cr-hud-head">
        {!forceDock && <button type="button" className="cr-hud-grip cr-hud-handle" aria-label={dockLabel} title={dockLabel}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight" {...pointerHandlers}
          onPointerDown={event => begin(event, false)} onKeyDown={event => keyboard(event, false)}
          onClick={event => {
            if (event.detail && moved.current) return;
            setBox(docked ? fit(origin()) : { ...box, docked: true });
            if (!docked) onDock?.();
          }}><GripHorizontal size={18} aria-hidden /></button>}
      </div>
      <div className="cr-hud-body">{children}</div>
      {!docked && !target && <button type="button" className="cr-hud-resize" {...pointerHandlers}
          onPointerDown={event => begin(event, true)} onKeyDown={event => keyboard(event, true)}
        aria-label={t("canvas.panelSize")} title={t("canvas.panelSize")} onClick={event => {
          if (!event.detail || !moved.current) setBox({ ...box, w: minW, h: place(null).h });
        }} />}
    </>, element)}
  </>;
}
