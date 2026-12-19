import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as MenuKey } from "react";

export function menuNavigation(event: MenuKey<HTMLElement>, leave: () => void) {
  if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
  if (event.key === "Tab") { leave(); return; }
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  if (!buttons.length) return;
  const at = buttons.indexOf(event.target as HTMLButtonElement);
  const next = new Map([["ArrowDown", (at + 1) % buttons.length], ["ArrowUp", at <= 0 ? buttons.length - 1 : at - 1],
    ["Home", 0], ["End", buttons.length - 1]]).get(event.key);
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  buttons[next].focus();
}

/** A menu that opens under a button and closes on a press elsewhere or Esc. */
export function useMenu() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const focused = document.activeElement;
      if (trigger.current && focused !== trigger.current && box.current?.contains(focused)) {
        trigger.current.focus();
      }
      setOpen(false);
    };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", escape); };
  }, [open]);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [open]);
  const menuProps = {
    ref: menu,
    onKeyDown: (event: MenuKey<HTMLDivElement>) => menuNavigation(event, () => {
      trigger.current?.focus({ preventScroll: true });
      setOpen(false);
    }),
  };
  return { open, setOpen, box, trigger, menuProps };
}
