import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { GripHorizontal, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useEscapeLayer } from "../../lib/escape";
import { pageZoom, UI_SCALE_EVENT } from "../../lib/uiScale";
import { useFloatable } from "../../lib/useFloatable";
import "./utilityWindow.css";

type Point = { x: number; y: number };
const widthOf = () => (window.innerWidth || 1280) / pageZoom();
const heightOf = () => (window.innerHeight || 800) / pageZoom();

export default function UtilityWindow({ id, title, width, anchor, close, children }: {
  id: string; title: string; width: number; anchor: RefObject<HTMLButtonElement | null>;
  close: () => void; children: ReactNode;
}) {
  const { t } = useTranslation();
  const root = useRef<HTMLElement>(null);
  const key = "art.window." + id;
  const [point, setPoint] = useState<Point>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) return saved;
    } catch { /* Use the trigger instead. */ }
    const box = anchor.current?.getBoundingClientRect();
    return { x: (box ? box.right / pageZoom() : widthOf()) - width, y: box ? box.bottom / pageZoom() + 8 : 64 };
  });
  const [bounds, setBounds] = useState({ w: widthOf(), h: heightOf(), panel: 0 });
  const w = Math.max(0, Math.min(width, bounds.w - 12));
  const x = Math.max(6, Math.min(bounds.w - w - 6, point.x));
  const y = Math.max(6, Math.min(bounds.h - bounds.panel - 6, point.y));
  const writeGeometry = useCallback((next: { x?: number; y?: number }) => {
    if (next.x == null || next.y == null) return;
    const point = { x: next.x, y: next.y };
    setPoint(point);
    try { localStorage.setItem(key, JSON.stringify(point)); } catch { /* Session only. */ }
  }, [key]);
  const fl = useFloatable(id, { x, y }, { geometry: { placement: "floating", x, y }, writeGeometry });
  useLayoutEffect(() => {
    const el = root.current!;
    const measure = () => setBounds({ w: widthOf(), h: heightOf(), panel: el.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener("resize", measure);
    window.addEventListener(UI_SCALE_EVENT, measure);
    el.focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener(UI_SCALE_EVENT, measure);
    };
  }, []);
  const dismiss = () => {
    close();
    anchor.current?.focus({ preventScroll: true });
  };
  // This is a non-modal tool. A modal scope would never match topModal(),
  // leaving Escape inert even while focus is inside the tool.
  useEscapeLayer(dismiss, true, false);
  return createPortal(<section id={id} ref={root} tabIndex={-1} className="cr-float utility-window" role="dialog"
    aria-label={title} style={{ left: x, top: y, width: w, maxHeight: Math.max(80, bounds.h - 12) }}>
    <div className="utility-head">
      <button type="button" className="utility-grip" title={t("transfers.move")} aria-label={t("transfers.move")}
        onPointerDown={fl.onDragStart} onKeyDown={event => {
          const distance = event.shiftKey ? 48 : 12;
          const dx = event.key === "ArrowRight" ? distance : event.key === "ArrowLeft" ? -distance : 0;
          const dy = event.key === "ArrowDown" ? distance : event.key === "ArrowUp" ? -distance : 0;
          if (!dx && !dy) return;
          event.preventDefault();
          event.stopPropagation();
          writeGeometry({ x: x + dx, y: y + dy });
        }}><GripHorizontal size={16} />{title}</button>
      <button type="button" className="md-icon" aria-label={t("a11y.close")} title={t("a11y.close")} onClick={dismiss}><X size={16} /></button>
    </div>
    <div className="utility-scroll">{children}</div>
  </section>, document.body);
}
