import { useEffect, type RefObject } from "react";

const unsaved = new Map<string, number>();

const holds = (selector: string): boolean => (unsaved.get(selector) ?? 0) > 0;

/** While `dirty`, the panel matched by `selector` holds an unsaved draft and is not closed by Escape or by a press outside it; its own close and cancel buttons still are. Other panels close as usual. */
export function useUnsavedDraft(selector: string, dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    unsaved.set(selector, (unsaved.get(selector) ?? 0) + 1);
    return () => {
      const left = (unsaved.get(selector) ?? 1) - 1;
      if (left > 0) unsaved.set(selector, left);
      else unsaved.delete(selector);
    };
  }, [selector, dirty]);
}

/** Closes a panel pinned to `anchor` on a press outside it (the anchor itself is the button that toggles it) and on Escape pressed inside it. */
export function useAway(anchor: RefObject<HTMLElement | null>, selector: string, onClose: () => void): void {
  useEffect(() => {
    const inside = (target: EventTarget | null) => target instanceof Node && (anchor.current?.contains(target) || (target instanceof Element && target.closest(selector) !== null));
    const away = (event: MouseEvent) => {
      if (inside(event.target) || holds(selector)) return;
      onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !inside(event.target)) return;
      if (event.target instanceof Element && event.target.closest("[role=listbox]")) return;
      event.stopPropagation();
      if (holds(selector)) return;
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
