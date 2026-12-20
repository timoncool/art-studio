import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { useEscapeLayer } from "../../lib/escape";

type Item = { label: string; icon: LucideIcon; disabled?: boolean; run: () => void };
const enabled = (node: HTMLElement) => [...node.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];

export default function QueueMenu({ label, icon: Icon, iconOnly, items, describedBy }: {
  label: string; icon: LucideIcon; iconOnly?: boolean; items: Item[]; describedBy?: string;
}) {
  const menu = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  const [edge, setEdge] = useState<"first" | "last" | null>(null);
  const open = edge !== null;
  const close = () => {
    trigger.current?.focus({ preventScroll: true });
    setEdge(null);
  };
  useEscapeLayer(close, open, false);
  useLayoutEffect(() => {
    const anchor = trigger.current, pop = panel.current;
    if (!edge || !anchor || !pop) return;
    // The top layer is not clipped by the scrolling queue, including its floating panel.
    if (pop.isConnected) pop.showPopover?.();
    const place = () => {
      const box = anchor.getBoundingClientRect();
      const { width, height } = pop.getBoundingClientRect();
      const above = box.bottom + height + 12 > window.innerHeight && box.top > window.innerHeight - box.bottom;
      const top = above ? box.top - height - 4 : box.bottom + 4;
      pop.style.left = Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8)) + "px";
      pop.style.top = Math.max(8, Math.min(top, window.innerHeight - height - 8)) + "px";
    };
    const outside = (event: PointerEvent) => {
      if (!anchor.parentElement?.contains(event.target as Node)) setEdge(null);
    };
    place();
    enabled(pop).at(edge === "last" ? -1 : 0)?.focus({ preventScroll: true });
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", outside, true);
      if (pop.isConnected) pop.hidePopover?.();
    };
  }, [edge]);
  return (
    <span className="qu-menu" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setEdge(null);
    }}>
      <button type="button" ref={trigger} className={iconOnly ? "qu-btn icon quiet" : "qu-btn"}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menu : undefined}
        aria-label={label} title={label} aria-describedby={describedBy} disabled={items.every(item => item.disabled)}
        onClick={() => setEdge(open ? null : "first")}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          event.stopPropagation();
          setEdge(event.key === "ArrowDown" ? "first" : "last");
        }}>
        <Icon size={15} aria-hidden="true" />{!iconOnly && <>{label}<ChevronDown size={14} aria-hidden="true" /></>}
      </button>
      {open && <span id={menu} role="menu" aria-label={label} ref={panel} popover="manual" className="qu-pop"
        onKeyDown={(event) => {
          if (event.key === "Tab") {
            close();
            return;
          }
          const list = enabled(event.currentTarget);
          const at = list.indexOf(document.activeElement as HTMLButtonElement);
          const index = event.key === "ArrowDown" ? (at + 1) % list.length
            : event.key === "ArrowUp" ? (at + list.length - 1) % list.length
            : event.key === "Home" ? 0 : event.key === "End" ? list.length - 1 : null;
          if (index === null) return;
          event.preventDefault();
          event.stopPropagation();
          list[index]?.focus();
        }}>
        {items.map(({ label: text, icon: Glyph, run, disabled }) => (
          <button key={text} type="button" role="menuitem" tabIndex={-1} disabled={disabled} className="qu-item"
            onClick={() => { close(); run(); }}>
            <Glyph size={14} aria-hidden="true" />{text}
          </button>
        ))}
      </span>}
    </span>
  );
}
