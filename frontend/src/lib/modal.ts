import { useLayoutEffect } from "react";

const ARIA_MODAL = '[aria-modal="true"]';
const NATIVE_MODAL = "dialog:modal";
export const MODAL = `${ARIA_MODAL}, ${NATIVE_MODAL}`;
const VIEWER = ".lx-overlay";
/** Marks a window the picture viewer opens over: it stays mounted under the viewer and must not block the palette. */
export const UNDER_VIEWER = "data-under-viewer";

/** Whether a modal window is open. With `overViewer` the picture viewer and the windows marked as under it are skipped, since the palette opens over the viewer. */
export const modalOpen = (overViewer = false, root: ParentNode = document): boolean =>
  root.querySelector(NATIVE_MODAL) !== null ||
  root.querySelector(overViewer ? `${ARIA_MODAL}:not(${VIEWER}):not([${UNDER_VIEWER}])` : ARIA_MODAL) !== null;

export function isVisibleLayerElement(element: HTMLElement): boolean {
  if (!element.isConnected || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const visibility = getComputedStyle(element).visibility;
  if (visibility === "hidden" || visibility === "collapse") return false;
  for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor);
    if (style.display === "none" || style.contentVisibility === "hidden") return false;
  }
  return true;
}

function stackingPath(dialog: HTMLElement) {
  const layers: { element: HTMLElement; z: number }[] = [];
  for (let element: HTMLElement | null = dialog; element; element = element.parentElement) {
    const style = getComputedStyle(element);
    const z = Number(style.zIndex) || 0;
    const positioned = ["absolute", "relative", "fixed", "sticky"].includes(style.position);
    const parentDisplay = !positioned && element.parentElement ? getComputedStyle(element.parentElement).display : "";
    const indexed = style.zIndex !== "auto" && style.zIndex !== "" &&
      (positioned || /(?:flex|grid)$/.test(parentDisplay));
    if (indexed || style.position === "fixed" || style.position === "sticky" ||
        style.isolation === "isolate" || (style.opacity !== "" && Number(style.opacity) < 1) ||
        [style.transform, style.translate, style.scale, style.rotate, style.filter, style.backdropFilter, style.perspective]
          .some((value) => value && value !== "none")) {
      layers.unshift({ element, z: indexed ? z : 0 });
    }
  }
  return layers;
}

export function topModal(root: Document, leaving?: HTMLElement): HTMLElement | null {
  // Native modal dialogs are in the browser top layer, above every CSS stacking context.
  const nativeDialogs = Array.from(root.querySelectorAll<HTMLDialogElement>(NATIVE_MODAL))
    .filter((dialog) => !leaving?.contains(dialog)).reverse();
  const native = nativeDialogs.find((dialog) => dialog.contains(root.activeElement)) ?? nativeDialogs[0];
  if (native) return native;

  let top: HTMLElement | null = null;
  let topPath: ReturnType<typeof stackingPath> = [];
  const fullscreen = root.fullscreenElement;
  for (const dialog of root.querySelectorAll<HTMLElement>(ARIA_MODAL)) {
    if (leaving?.contains(dialog)) continue;
    if (fullscreen && !fullscreen.contains(dialog)) continue;
    if (!isVisibleLayerElement(dialog)) continue;
    const path = stackingPath(dialog);
    let shared = 0;
    while (path[shared] && path[shared].element === topPath[shared]?.element) shared += 1;
    const layer = path[shared];
    const topLayer = topPath[shared];
    const zDifference = (layer?.z ?? 0) - (topLayer?.z ?? 0);
    const previous = topLayer?.element ?? top;
    if (!previous || zDifference > 0 || (zDifference === 0 &&
        previous.compareDocumentPosition(layer?.element ?? dialog) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      top = dialog;
      topPath = path;
    }
  }
  return top;
}

export function isLiveLayerFocus(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element !== element.ownerDocument.body &&
    element !== element.ownerDocument.documentElement && !element.matches(":disabled") &&
    isVisibleLayerElement(element);
}

function captureLoadingSettingsFocus(opener: HTMLElement | null) {
  const loading = opener?.closest(MODAL)?.querySelector("[data-settings-loading-close]");
  const scope = loading?.closest("[data-settings-monitor-scope]");
  if (!opener || !scope || (opener !== loading && !opener.closest("[data-pending-monitor-slot]"))) return;

  const control = opener.getAttribute("data-monitor-focus");
  return (dialog: HTMLElement | null) => {
    if (opener.isConnected || !dialog || dialog.closest("[data-settings-monitor-scope]") !== scope) return null;
    const close = dialog.querySelector<HTMLElement>("[data-settings-close]");
    if (close?.closest(MODAL) !== dialog) return null;
    const target = control ? dialog.querySelector<HTMLElement>(`[data-monitor-focus="${CSS.escape(control)}"]`) : null;
    return isLiveLayerFocus(target) && target.closest(MODAL) === dialog ? target : close;
  };
}

export type ModalReturnIntent = {
  opener: HTMLElement | null;
  owner: Element | null;
  loadingTarget: ReturnType<typeof captureLoadingSettingsFocus>;
  commandFocus: HTMLElement | null;
};

export function captureModalReturn(active: Element | null): ModalReturnIntent {
  const opener = isLiveLayerFocus(active) ? active : null;
  return {
    opener,
    owner: opener?.closest(MODAL) ?? null,
    loadingTarget: captureLoadingSettingsFocus(opener),
    commandFocus: null,
  };
}

export const paletteOpeners = new WeakMap<HTMLElement, HTMLElement | null>();

export const confirmationReturns = new WeakMap<HTMLElement, {
  intent: ModalReturnIntent;
}>();

let settingsLayers = 0;

export function useSettingsAboveViewer(active = true) {
  useLayoutEffect(() => {
    if (!active) return;
    const body = document.body;
    if (++settingsLayers === 1) body.setAttribute("data-settings-layer", "");
    return () => {
      if (--settingsLayers === 0) body.removeAttribute("data-settings-layer");
    };
  }, [active]);
}
