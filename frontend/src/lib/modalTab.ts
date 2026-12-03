import type { KeyboardEvent } from "react";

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

export function containModalTab(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.key !== "Tab" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;

  const modal = event.currentTarget;
  const target = event.target;
  if (!(target instanceof Element) || target.closest(MODAL) !== modal) return;

  const controls = Array.from(modal.querySelectorAll<HTMLElement>(CONTROLS))
    .filter((control) => control.closest(MODAL) === modal && isTabStop(control))
    .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
  const first = controls[0];
  const last = controls[controls.length - 1];
  const active = modal.ownerDocument.activeElement;
  const boundary = event.shiftKey ? first : last;
  if (active !== boundary && controls.some((control) => control === active)) return;

  event.preventDefault();
  (event.shiftKey ? last ?? modal : first ?? modal).focus();
}
