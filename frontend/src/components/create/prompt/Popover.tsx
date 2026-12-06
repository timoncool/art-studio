import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

type Spot = { left: number; top: number; maxHeight: number };

/** A panel pinned to its anchor outside the composer (which clips what overflows it); clamped inside the viewport. */
export default function Popover({ anchor, className, role, label, id, focus = false, children, align = "left" }: { anchor: RefObject<HTMLElement | null>; className: string; role?: string; label?: string; id?: string; focus?: boolean; children: ReactNode; align?: "left" | "right" }) {
  const [spot, setSpot] = useState<Spot | null>(null);
  const own = useRef<HTMLDivElement>(null);
  const placed = spot !== null;
  useLayoutEffect(() => {
    const place = () => {
      const box = anchor.current?.getBoundingClientRect();
      const el = own.current;
      if (!box || !el) return;
      const pad = 16;
      const avail = Math.max(160, window.innerHeight - pad * 2);
      const width = el.offsetWidth;
      const height = Math.min(el.offsetHeight, avail);
      const rawLeft = align === "left" ? box.left : box.right - width;
      const left = Math.max(pad, Math.min(rawLeft, window.innerWidth - width - pad));
      const fitsBelow = box.bottom + 8 + height <= window.innerHeight - pad;
      const fitsAbove = box.top - 8 - height >= pad;
      let top = box.bottom + 8;
      if (!fitsBelow && fitsAbove) top = box.top - 8 - height;
      else if (!fitsBelow) top = Math.max(pad, window.innerHeight - pad - height);
      const maxHeight = Math.max(160, Math.min(avail, window.innerHeight - top - pad));
      setSpot({ left, top, maxHeight });
    };
    place();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    if (ro && own.current) ro.observe(own.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, align, children]);
  useEffect(() => {
    if (focus && placed) own.current?.focus();
  }, [focus, placed]);
  return createPortal(
    <div ref={own} id={id} tabIndex={focus ? -1 : undefined} className={`pf-pop ${className}`} role={role} aria-label={label} style={{ left: spot?.left ?? 0, top: spot?.top ?? 0, maxHeight: spot?.maxHeight, overflowY: "auto", visibility: spot ? "visible" : "hidden" }}>
      {children}
    </div>,
    document.body,
  );
}
