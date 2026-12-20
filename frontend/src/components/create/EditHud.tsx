import type { Order } from "./HudGroup";
import { useId, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, ChevronDown, GripHorizontal, PanelRightClose, PictureInPicture2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { pageZoom, UI_SCALE_EVENT } from "../../lib/uiScale";
import { fitHud, type HudBox, type PanelId } from "./hudGeometry";
import "./editHud.css";
import ToolRail from "./ToolRail";

const SNAP = 8;

/** Snaps a dragged panel to the window edges and to the edges/centres of the other panels. */
function snapPosition(x: number, y: number, w: number, h: number, self: HTMLElement | null): { x: number; y: number } {
  const z = pageZoom();
  const vw = window.innerWidth / z;
  const vh = window.innerHeight / z;
  const maxX = Math.max(4, vw - w - 4);
  const maxY = Math.max(4, vh - h - 4);
  const xs = [4, maxX];
  const ys = [4, maxY];
  for (const other of document.querySelectorAll<HTMLElement>(".cr-hud")) {
    if (other === self) continue;
    const rect = other.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    xs.push(rect.left / z, rect.right / z - w, rect.right / z + 4, rect.left / z - w - 4);
    ys.push(rect.top / z, rect.bottom / z - h, rect.bottom / z + 4, rect.top / z - h - 4);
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
  } catch (error) { console.error("[ERROR] editor panel layout could not be read", error); }
  return null;
}

type Drag = {
  x: number; y: number; start: HudBox; original: HudBox; pointer: number; target: boolean; over?: HTMLElement; space: number;
};

/** Keep the same portal and children across moves. A hidden/inert tab cannot own a floating HUD. */
function mountHud(element: HTMLElement, marker: HTMLElement, floating: boolean) {
  const parent = floating ? document.body : marker.parentElement;
  if (!parent || (element.parentElement === parent && (floating || element.nextSibling === marker))) return;
  const before = floating ? null : marker;
  const focus = document.activeElement;
  const preserve = focus instanceof HTMLElement && element.contains(focus);
  if (element.isConnected && "moveBefore" in parent && typeof parent.moveBefore === "function") parent.moveBefore(element, before);
  else parent.insertBefore(element, before);
  if (preserve && document.activeElement !== focus) focus.focus({ preventScroll: true });
}

export type EditHudProps = {
  order?: Order;
  id: PanelId; label: string; className: string; minW?: number; minH?: number; autoHeight?: boolean;
  place: (stage: DOMRect | null) => HudBox; children?: ReactNode;
  forceDock?: boolean; onDock?: () => void; headerAction?: ReactNode;
};

export default function EditHud(props: EditHudProps) {
  return props.id === "tools" ? <ToolRail {...props} mount={mountHud} load={loadBox} /> : <PanelHud {...props} />;
}

function updatePanel(element: HTMLElement, {
  className, id, label, docked, folded, generation, target, fit, vh, auto,
}: {
  className: string; id: PanelId; label: string; docked: boolean; folded: boolean;
  generation: boolean; target: boolean; fit: ReturnType<typeof fitHud>; vh: number; auto?: boolean;
}) {
  element.setAttribute("class", `cr-hud ${className}`);
  element.setAttribute("role", "group");
  element.dataset.hudId = id;
  element.setAttribute("aria-label", label);
  element.setAttribute("data-docked", String(docked));
  element.setAttribute("data-folded", String(folded));
  element.toggleAttribute("data-generation", generation);
  element.toggleAttribute("data-target", target);
  if (docked) element.removeAttribute("style");
  else {
    element.style.setProperty("left", fit.x + "px");
    element.style.setProperty("top", fit.y + "px");
    element.style.setProperty("width", fit.w + "px");
    element.style.setProperty("max-height", Math.min(fit.maxH, vh - fit.y - 4) + "px");
    element.style.setProperty("height", auto || folded ? "" : fit.h + "px");
  }
}

function PanelHud({ id, label, className, minW = 46, minH = 80, autoHeight = false, place, children,
  forceDock = false, onDock, headerAction, order }: EditHudProps) {
  const key = `art:hud3:${id}`;
  const marker = useRef<HTMLSpanElement>(null);
  const [element] = useState(() => document.createElement("div"));
  const { t } = useTranslation();
  const bodyId = useId();
  const generation = id === "model" || id === "quality" || id === "extras";
  const [box, setBox] = useState<HudBox>(() => {
    const stored = loadBox(key);
    const base = stored ?? place(document.querySelector(".cr-stage")?.getBoundingClientRect() ?? null);
    return { ...base, auto: stored?.auto ?? autoHeight, docked: stored ? !!stored.docked : true,
      collapsed: !!stored?.collapsed };
  });
  const [, refresh] = useState(0);
  const moved = useRef(false);
  const drag = useRef<Drag | null>(null);
  const [target, setTarget] = useState(false);
  const z = pageZoom();
  const vw = window.innerWidth / z;
  const vh = window.innerHeight / z;
  const fit = fitHud(id, box, minW, minH, vw, vh);
  const docked = forceDock || !!box.docked;
  const folded = !!box.collapsed;
  const neighbor = (step: -1 | 1) => {
    if (!order || !docked) return;
    const siblings = Array.from(marker.current?.parentElement?.querySelectorAll<HTMLElement>(":scope > [data-hud-id][data-docked=true]") ?? []);
    const other = siblings[siblings.indexOf(element) + step]?.dataset.hudId;
    return order.ids.find(candidate => candidate === other);
  };
  const shift = (step: -1 | 1) => {
    const to = neighbor(step);
    if (to) order?.move(id, to);
  };
  const dockLabel = `${t(docked ? "frame.panel.detach" : "frame.panel.dock")}: ${label}`;

  useLayoutEffect(() => () => {
    drag.current?.over?.removeAttribute("data-drop-edge");
    element.remove();
  }, [element]);
  useLayoutEffect(() => {
    // Moving a captured pointer's ancestor between DOM parents can cancel its drag.
    if (marker.current) {
      // Reserve the original slot so the targets do not jump under the pointer.
      const space = moved.current && drag.current?.space;
      marker.current.hidden = !space;
      if (space) marker.current.style.flex = "0 0 " + space + "px";
      else marker.current.removeAttribute("style");
      if (!drag.current) mountHud(element, marker.current, !docked);
    }
    updatePanel(element, { className, id, label, docked, folded, generation, target, fit, vh, auto: box.auto });
  });

  useEffect(() => {
    const update = () => refresh(v => v + 1);
    window.addEventListener("resize", update);
    window.addEventListener(UI_SCALE_EVENT, update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener(UI_SCALE_EVENT, update);
    };
  }, []);

  useEffect(() => {
    if (drag.current) return;
    try { localStorage.setItem(key, JSON.stringify(box)); }
    catch (error) { console.error("[ERROR] editor panel layout could not be saved", error); }
  }, [key, box]);

  function change(start: HudBox, dx: number, dy: number, resize: boolean, keyboard = false) {
    const next = resize
      ? { ...start, auto: false, w: start.w + dx, h: start.h + dy }
      : { ...start, docked: false, ...(keyboard ? { x: start.x + dx, y: start.y + dy } : snapPosition(start.x + dx, start.y + dy, start.w, start.h, element)) };
    const { x, y, w, h } = fitHud(id, next, minW, minH, vw, vh);
    setBox({ ...next, x, y, w, h });
  }

  function origin() {
    const rect = element.getBoundingClientRect();
    return { ...box, x: rect.left / z, y: rect.top / z, w: element.offsetWidth || fit.w,
      h: folded ? fit.h : element.offsetHeight || fit.h, collapsed: folded };
  }

  function onPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    if (forceDock || event.button !== 0 || drag.current) return;
    moved.current = false;
    drag.current = { start: origin(), original: box, pointer: event.pointerId, x: event.clientX, y: event.clientY, target: false,
      space: docked ? element.offsetHeight : 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(resize: boolean, event: React.PointerEvent<HTMLButtonElement>) {
    const d = drag.current;
    if (!d || d.pointer !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const dx = Math.round((event.clientX - d.x) / z);
    const dy = Math.round((event.clientY - d.y) / z);
    if (!moved.current && Math.abs(dx) + Math.abs(dy) < 4) return;
    moved.current = true;
    const edge = marker.current?.closest(".cr-edit-space, .cr-panel")?.getBoundingClientRect();
    const at = edge?.width ? edge.right : window.innerWidth;
    d.over?.removeAttribute("data-drop-edge");
    d.over = undefined;
    if (order && !resize && marker.current?.parentElement) {
      const peers = marker.current.parentElement.querySelectorAll<HTMLElement>(":scope > [data-hud-id][data-docked=true]");
      for (const peer of peers) {
        if (peer === element) continue;
        const rect = peer.getBoundingClientRect();
        if (!rect.width || !rect.height || event.clientX < rect.left || event.clientX > rect.right ||
          event.clientY < rect.top || event.clientY > rect.bottom) continue;
        const other = order.ids.find(candidate => candidate === peer.dataset.hudId);
        if (!other) continue;
        d.over = peer;
        peer.dataset.dropEdge = order.ids.indexOf(id) < order.ids.indexOf(other) ? "after" : "before";
        break;
      }
    }
    d.target = !resize && (!!d.over || Math.abs(event.clientX - at) <= 32 * z);
    setTarget(d.target);
    change(d.start, dx, dy, resize);
  }

  function onPointerCancel(event: React.PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || event.pointerId !== active.pointer) return;
    drag.current = null;
    setTarget(false);
    active.over?.removeAttribute("data-drop-edge");
    setBox(active.original);
  }

  function onPointerUp(event: React.PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || event.pointerId !== active.pointer) return;
    drag.current = null;
    if (!moved.current) return;
    active.over?.removeAttribute("data-drop-edge");
    const other = order?.ids.find(candidate => candidate === active.over?.dataset.hudId);
    if (other) order?.move(id, other);
    setBox(previous => ({ ...previous, docked: active.target }));
    if (active.target) onDock?.();
    setTarget(false);
  }

  function onKeyDown(resize: boolean, event: React.KeyboardEvent<HTMLButtonElement>) {
    if (!resize && order && docked && event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      shift(event.key === "ArrowUp" ? -1 : 1);
      return;
    }
    if (forceDock || drag.current) return;
    const step = event.shiftKey ? 1 : 12;
    const dx = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
    const dy = event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0;
    if (!dx && !dy) return;
    event.preventDefault();
    event.stopPropagation();
    change(docked ? origin() : { ...box, ...fit }, dx, dy, resize, true);
  }

  function toggleDock() {
    if (forceDock) return;
    setBox({ ...box, docked: !docked, collapsed: folded });
    if (!docked) onDock?.();
  }

  return (
    <>
      <span ref={marker} hidden aria-hidden="true" />
      {createPortal(<>
        <div className="cr-hud-head">
          <button type="button" className="cr-hud-grip" aria-expanded={!folded} aria-controls={bodyId}
            aria-keyshortcuts={order && docked ? "Alt+ArrowUp Alt+ArrowDown" : undefined} aria-label={label} title={label}
            onPointerDown={onPointerDown} onPointerCancel={onPointerCancel} onPointerUp={onPointerUp}
            onLostPointerCapture={onPointerCancel} onPointerMove={event => onPointerMove(false, event)}
            onKeyDown={event => onKeyDown(false, event)} onClick={event => {
              if (!event.detail || !moved.current) setBox({ ...box, collapsed: !folded });
            }}>
            {!forceDock && <GripHorizontal size={14} aria-hidden />}
            <span>{label}</span><ChevronDown size={14} aria-hidden />
          </button>
          {order && docked && <div className="cr-hud-order">
            <button type="button" aria-label={t("create.dockUp") + ": " + label} title={t("create.dockUp")} onClick={() => shift(-1)}><ArrowUp size={14} /></button>
            <button type="button" aria-label={t("create.dockDown") + ": " + label} title={t("create.dockDown")} onClick={() => shift(1)}><ArrowDown size={14} /></button>
          </div>}
          {headerAction}
          {!forceDock && <button type="button" className="cr-hud-pin" title={dockLabel} aria-label={dockLabel} onClick={toggleDock}>
            {docked ? <PictureInPicture2 size={15} aria-hidden /> : <PanelRightClose size={15} aria-hidden />}
          </button>}
        </div>
        <div className="cr-hud-body" id={bodyId} hidden={folded}>{children}</div>
        {!docked && !folded && (
          <button type="button" className="cr-hud-resize" aria-label={t("canvas.panelSize")} title={t("canvas.panelSize")}
            onPointerDown={onPointerDown} onPointerCancel={onPointerCancel} onPointerUp={onPointerUp}
            onLostPointerCapture={onPointerCancel} onPointerMove={event => onPointerMove(true, event)}
            onKeyDown={event => onKeyDown(true, event)} onClick={event => {
              if (!event.detail || !moved.current) setBox({ ...box, w: place(null).w, h: place(null).h, auto: autoHeight });
            }} />
        )}
      </>, element)}
    </>
  );
}
