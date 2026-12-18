import { useEffect, useRef, useState } from "react";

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
  return { open, setOpen, box, trigger };
}
