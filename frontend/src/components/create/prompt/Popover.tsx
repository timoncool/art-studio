import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

type Spot = { left: number; top: number; transform: string };

/** A panel pinned to its anchor outside the composer (which clips what overflows it); it opens above the anchor when there is no room below. */
export default function Popover({ anchor, className, role, label, id, focus = false, children, align = "left" }: { anchor: RefObject<HTMLElement | null>; className: string; role?: string; label?: string; id?: string; focus?: boolean; children: ReactNode; align?: "left" | "right" }) {
  const [spot, setSpot] = useState<Spot | null>(null);
  const own = useRef<HTMLDivElement>(null);
  const placed = spot !== null;
  useLayoutEffect(() => {
    const place = () => {
      const box = anchor.current?.getBoundingClientRect();
      if (!box) return;
      const height = own.current?.offsetHeight ?? 0;
      const above = box.bottom + height + 8 > window.innerHeight && box.top > height + 8;
      setSpot({
        left: align === "left" ? box.left : box.right,
        top: above ? box.top - 8 : box.bottom + 8,
        transform: `translate(${align === "left" ? "0" : "-100%"}, ${above ? "-100%" : "0"})`,
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, align, children]);
  useEffect(() => {
    if (focus && placed) own.current?.focus();
  }, [focus, placed]);
  return createPortal(
    <div ref={own} id={id} tabIndex={focus ? -1 : undefined} className={`pf-pop ${className}`} role={role} aria-label={label} style={{ left: spot?.left ?? 0, top: spot?.top ?? 0, transform: spot?.transform, visibility: spot ? "visible" : "hidden" }}>
      {children}
    </div>,
    document.body,
  );
}
