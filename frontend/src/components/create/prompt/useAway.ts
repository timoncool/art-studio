import { useEffect, type RefObject } from "react";

/** Closes a panel pinned to `anchor` on a press outside it (the anchor itself is the button that toggles it) and on Escape. */
export function useAway(anchor: RefObject<HTMLElement | null>, selector: string, onClose: () => void): void {
  useEffect(() => {
    const away = (event: MouseEvent) => {
      const target = event.target as Node;
      if (anchor.current?.contains(target) || (target instanceof Element && target.closest(selector))) return;
      onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
      anchor.current?.focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", key, true);
    };
  }, [anchor, selector, onClose]);
}
