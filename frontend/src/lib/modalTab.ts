import { useLayoutEffect, type RefObject } from "react";
import { topModal } from "./modal";

const MODAL = '[aria-modal="true"]:is([role="dialog"], [role="alertdialog"])';
const CONTROLS = 'a[href], button, input, select, textarea, summary, [contenteditable="true"], [tabindex]';

function isTabStop(control: HTMLElement): boolean {
  if (control.tabIndex < 0 || control.matches(':disabled, input[type="hidden"]') ||
    control.closest("[hidden], [inert]")) return false;
  if (control.checkVisibility?.({ visibilityProperty: true, contentVisibilityAuto: true }) === false) return false;

  const visibility = getComputedStyle(control).visibility;
  if (visibility === "hidden" || visibility === "collapse") return false;
  for (let element: HTMLElement | null = control; element; element = element.parentElement) {
    const style = getComputedStyle(element);
    if (style.display === "none" || style.contentVisibility === "hidden") return false;
  }
  return true;
}

function containModalTab(modal: HTMLDivElement, event: KeyboardEvent, entering = false): void {
  if (event.key !== "Tab" || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    event.altKey || event.ctrlKey || event.metaKey) return;

  const path = event.composedPath();
  if (entering) {
    if (path.includes(modal)) return;
  } else if (path.find((node) => node instanceof Element && node.matches(MODAL)) !== modal) return;
  if (topModal(modal.ownerDocument) !== modal) return;

  const controls = Array.from(modal.querySelectorAll<HTMLElement>(CONTROLS))
    .filter((control) => control.closest(MODAL) === modal && isTabStop(control))
    .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
  const first = controls[0];
  const last = controls[controls.length - 1];
  const active = modal.ownerDocument.activeElement;
  const boundary = event.shiftKey ? first : last;
  if (!entering && active !== boundary && controls.some((control) => control === active)) return;

  event.preventDefault();
  if (entering) event.stopPropagation();
  (event.shiftKey ? last ?? modal : first ?? modal).focus();
}

export function useModalTab(ref: RefObject<HTMLDivElement | null>, enabled = true): void {
  useLayoutEffect(() => {
    const modal = ref.current;
    if (!enabled || !modal) return;
    // Portaled controls can belong to a different React subtree.
    const keydown = (event: KeyboardEvent) => containModalTab(modal, event);
    // The foreground dialog owns entry before background controls can consume Tab.
    const enter = (event: KeyboardEvent) => containModalTab(modal, event, true);
    const ownerDocument = modal.ownerDocument;
    modal.addEventListener("keydown", keydown);
    ownerDocument.addEventListener("keydown", enter, true);
    return () => {
      ownerDocument.removeEventListener("keydown", enter, true);
      modal.removeEventListener("keydown", keydown);
    };
  }, [ref, enabled]);
}
