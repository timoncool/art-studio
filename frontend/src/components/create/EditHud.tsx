import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, GripHorizontal, PanelLeftClose, PanelRightClose, PictureInPicture2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { pageZoom, UI_SCALE_EVENT } from "../../lib/uiScale";
import { fitHud, type HudBox, type PanelId } from "./hudGeometry";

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

/** A floating panel of the in-place editor: drag it by the grip, resize it from the corner. */
export default function EditHud({ id, label, className, minW = 46, minH = 80, autoHeight = false, place, children }: {
  id: PanelId; label: string; className: string; minW?: number; minH?: number; autoHeight?: boolean;
  place: (stage: DOMRect | null) => HudBox; children?: ReactNode;
}) {
  const key = `art:hud3:${id}`;
  const element = useRef<HTMLDivElement>(null);

  const { t } = useTranslation();
  const [box, setBox] = useState<HudBox>(() => {
    const stored = loadBox(key);
    const base = stored ?? place(document.querySelector(".cr-stage")?.getBoundingClientRect() ?? null);
    return { ...base, auto: stored?.auto ?? autoHeight, docked: stored ? !!stored.docked : true };
  });
  const [, refresh] = useState(0);
  const moved = useRef(false);
  const drag = useRef<{ x: number; y: number; start: HudBox; original: HudBox; pointer: number } | null>(null);
  const [target, setTarget] = useState(false);
  const z = pageZoom();
  const vw = window.innerWidth / z;
  const vh = window.innerHeight / z;
  const fit = fitHud(id, box, minW, minH, vw, vh);
  const tools = id === "tools";
  const dockLabel = t(box.docked ? "frame.panel.detach" : "frame.panel.dock");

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
      : { ...start, docked: false, ...(keyboard ? { x: start.x + dx, y: start.y + dy } : snapPosition(start.x + dx, start.y + dy, start.w, start.h, element.current)) };
    const { x, y, w, h } = fitHud(id, next, minW, minH, vw, vh);
    setBox({ ...next, x, y, w, h });
  }

  function onPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || drag.current) return;
    const el = element.current!;
    const rect = el.getBoundingClientRect();
    const start = { ...box, x: rect.left / z, y: rect.top / z, w: el.offsetWidth,
      h: box.collapsed ? fit.h : el.offsetHeight };
    moved.current = false;
    drag.current = { start, original: box, pointer: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(resize: boolean, event: React.PointerEvent<HTMLButtonElement>) {
    const d = drag.current;
    if (!d || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const dx = Math.round((event.clientX - d.x) / z);
    const dy = Math.round((event.clientY - d.y) / z);
    if (!moved.current && Math.abs(dx) + Math.abs(dy) < 4) return;
    moved.current = true;
    const edge = element.current?.closest(".cr-edit-space")?.getBoundingClientRect();
    setTarget(!resize && !!edge && (tools ? event.clientX < edge.left + 32 : event.clientX > edge.right - 32));
    change(d.start, dx, dy, resize);
  }

  function onPointerCancel(event: React.PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || event.pointerId !== active.pointer) return;
    drag.current = null;
    setTarget(false);
    setBox(active.original);
  }

  function onLostPointerCapture(event: React.PointerEvent<HTMLButtonElement>) {
    if (!drag.current || event.pointerId !== drag.current.pointer) return;
    drag.current = null;
    setBox(previous => ({ ...previous, docked: target || previous.docked }));
    setTarget(false);
  }

  function onKeyDown(resize: boolean, event: React.KeyboardEvent<HTMLButtonElement>) {
    const step = event.shiftKey ? 1 : 12;
    const dx = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
    const dy = event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0;
    if (!dx && !dy) return;
    event.preventDefault();
    event.stopPropagation();
    change({ ...box, ...fit }, dx, dy, resize, true);
  }

  const Dock = tools ? PanelLeftClose : PanelRightClose;
  return (
    <div ref={element} className={`cr-hud ${className}`} role="group" aria-label={label}
      data-docked={!!box.docked} data-target={target || undefined} data-folded={!!box.collapsed}
      style={box.docked ? undefined : { left: fit.x, top: fit.y, width: fit.w,
        maxHeight: Math.min(fit.maxH, vh - fit.y - 4), height: box.auto || box.collapsed ? undefined : fit.h }}>
      <div className="cr-hud-head">
        <button type="button" className="cr-hud-grip" aria-expanded={!box.collapsed} aria-label={label} title={label}
          onPointerDown={onPointerDown} onPointerCancel={onPointerCancel} onLostPointerCapture={onLostPointerCapture}
          onPointerMove={event => onPointerMove(false, event)} onKeyDown={event => onKeyDown(false, event)} onClick={event => {
            if (!event.detail || !moved.current) setBox({ ...box, collapsed: !box.collapsed });
          }}>
          <GripHorizontal size={14} aria-hidden />
          {!tools && <><span>{label}</span><ChevronDown size={14} aria-hidden /></>}
        </button>
        <button type="button" className="cr-hud-pin" title={dockLabel} aria-label={dockLabel}
          onClick={() => setBox({ ...box, docked: !box.docked })}>
          {box.docked ? <PictureInPicture2 size={15} /> : <Dock size={15} />}
        </button>
      </div>
      <div className="cr-hud-body">{children}</div>
      {!box.docked && !box.collapsed && (
        <button type="button" className="cr-hud-resize" aria-label={t("canvas.panelSize")} title={t("canvas.panelSize")}
          onPointerDown={onPointerDown} onPointerCancel={onPointerCancel} onLostPointerCapture={onLostPointerCapture}
          onPointerMove={event => onPointerMove(true, event)} onKeyDown={event => onKeyDown(true, event)} onClick={event => {
            if (!event.detail || !moved.current) setBox({ ...box, w: place(null).w, h: place(null).h, auto: autoHeight });
          }} />
      )}
    </div>
  );
}
