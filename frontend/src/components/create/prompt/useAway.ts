import { useEffect, type RefObject } from "react";

// One panel with a draft is open at a time, so a shared count is enough.
let unsaved = 0;

/** While `dirty`, a panel that holds an unsaved draft is not closed by Escape or by a press outside it; its own close and cancel buttons still are. */
export function useUnsavedDraft(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    unsaved += 1;
    return () => {
      unsaved -= 1;
    };
  }, [dirty]);
}

/** Closes a panel pinned to `anchor` on a press outside it (the anchor itself is the button that toggles it) and on Escape pressed inside it. */
export function useAway(anchor: RefObject<HTMLElement | null>, selector: string, onClose: () => void): void {
  useEffect(() => {
    const inside = (target: EventTarget | null) => target instanceof Node && (anchor.current?.contains(target) || (target instanceof Element && target.closest(selector) !== null));
    const away = (event: MouseEvent) => {
      if (inside(event.target) || unsaved > 0) return;
      onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !inside(event.target)) return;
      if (event.target instanceof Element && event.target.closest("[role=listbox]")) return;
      event.stopPropagation();
      if (unsaved > 0) return;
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
