import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useEscapeLayer } from "../lib/escape";

const rows = "[data-chat-model], [data-local-model]";
export const dropdownStyle = "absolute inset-x-0 top-full z-40 mt-1 max-h-[min(50dvh,400px)] overflow-y-auto overscroll-contain rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-1 text-[var(--color-text)] shadow-lg";

export function useAssistantDropdown(open: boolean, setOpen: (open: boolean) => void) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  useEscapeLayer(() => {
    setOpen(false);
    trigger.current?.focus();
  }, open, false);

  useLayoutEffect(() => {
    const node = list.current;
    if (!open || !node) return;
    const panel = node.closest("aside");
    const resize = () => {
      if (!panel || !panel.clientHeight) return;
      const bounds = panel.getBoundingClientRect();
      const zoom = bounds.height / panel.clientHeight || 1;
      const space = (Math.min(window.innerHeight, bounds.bottom) - node.getBoundingClientRect().top) / zoom;
      node.style.maxHeight = Math.max(84, Math.min(400, space - 8)) + "px";
    };
    resize();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    if (panel) observer?.observe(panel);
    if (trigger.current) observer?.observe(trigger.current);
    window.addEventListener("resize", resize);
    (node.querySelector<HTMLElement>('input[type="search"], [aria-pressed="true"]') ?? node.querySelector<HTMLElement>(rows))?.focus();
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [open, setOpen]);

  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    const target = event.target as HTMLElement;
    const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(rows));
    const index = options.indexOf(target as HTMLButtonElement);
    if (index < 0 && !(target instanceof HTMLInputElement && event.key === "ArrowDown")) return;
    event.preventDefault();
    if (event.key === "Home") options[0]?.focus();
    else if (event.key === "End") options.at(-1)?.focus();
    else if (event.key === "ArrowDown") options[index + 1]?.focus();
    else if (index > 0) options[index - 1].focus();
    else (list.current?.querySelector<HTMLInputElement>("input") ?? trigger.current)?.focus();
  };

  return { root, trigger, list, id, navigate };
}
