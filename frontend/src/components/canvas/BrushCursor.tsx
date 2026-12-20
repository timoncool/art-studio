import { useLayoutEffect, useRef } from "react";

/** Draw in viewport pixels. Canvas exports and Fabric's object stack never see this guide. */
export default function BrushCursor({ viewport, diameter }: { viewport: HTMLElement; diameter: number }) {
  const ring = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ring.current!;
    const hide = () => { el.hidden = true; };
    const move = (ev: PointerEvent) => {
      if (ev.pointerType === "touch" || !(ev.target instanceof HTMLCanvasElement) ||
          !ev.target.classList.contains("cv-picture") || (ev.buttons & 4)) return hide();
      const box = viewport.getBoundingClientRect();
      if (!box.width || !box.height) return hide();
      const x = (ev.clientX - box.left) * viewport.clientWidth / box.width;
      const y = (ev.clientY - box.top) * viewport.clientHeight / box.height;
      if (x < 0 || y < 0 || x > viewport.clientWidth || y > viewport.clientHeight) return hide();
      el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      el.hidden = false;
    };
    viewport.addEventListener("pointermove", move, true);
    viewport.addEventListener("pointerover", move, true);
    viewport.addEventListener("pointerdown", move, true);
    viewport.addEventListener("pointerleave", hide);
    viewport.addEventListener("pointercancel", hide);
    window.addEventListener("blur", hide);
    return () => {
      viewport.removeEventListener("pointermove", move, true);
      viewport.removeEventListener("pointerover", move, true);
      viewport.removeEventListener("pointerdown", move, true);
      viewport.removeEventListener("pointerleave", hide);
      viewport.removeEventListener("pointercancel", hide);
      window.removeEventListener("blur", hide);
    };
  }, [viewport]);
  return <div ref={ring} className="cv-brush-guide" aria-hidden="true" hidden
    style={{ width: diameter, height: diameter }} data-fine={diameter < 7 || undefined} />;
}
