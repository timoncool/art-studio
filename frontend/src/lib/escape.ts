import { useEffect, useLayoutEffect, useRef } from "react";

// Open windows in opening order: Escape reaches only the last one (a confirmation inside settings closes itself, not the settings).
const layers: { close: () => void }[] = [];
const interceptors = new Set<(event: KeyboardEvent) => boolean>();
let heldEscape = false;

/** Fired when a window opens over the page: what the page plays stops, its controls being under that window. */
export const LAYER_OPENED = "art:layer-opened";

function onKey(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  if (!e.repeat && heldEscape) releaseEscape();
  if (!heldEscape && [...interceptors].some((intercept) => intercept(e))) {
    heldEscape = true;
    syncListeners();
  }
  if (heldEscape) {
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
  if (layers.length === 0) return;
  e.stopPropagation();
  e.preventDefault();
  layers[layers.length - 1].close();
}

function releaseEscape() {
  heldEscape = false;
  syncListeners();
}

function onKeyup(event: KeyboardEvent) {
  if (event.key === "Escape" && heldEscape) releaseEscape();
}

function syncListeners() {
  if (heldEscape || layers.length > 0 || interceptors.size > 0) {
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKeyup, true);
    window.addEventListener("blur", releaseEscape);
  } else {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKeyup, true);
    window.removeEventListener("blur", releaseEscape);
  }
}

export function interceptEscape(intercept: (event: KeyboardEvent) => boolean) {
  interceptors.add(intercept);
  syncListeners();
  return () => {
    interceptors.delete(intercept);
    syncListeners();
  };
}

/** While mounted and `active`, Escape runs `onEscape` when this is the window opened last. `covers`: the window lies
 * over the page's player (a dialog), not beside it (a side panel, a bar in the page). */
export function useEscapeLayer(onEscape: () => void, active = true, covers = true): void {
  const latest = useRef(onEscape);
  useLayoutEffect(() => {
    latest.current = onEscape;
  });
  useEffect(() => {
    if (!active) return;
    const layer = { close: () => latest.current() };
    layers.push(layer);
    syncListeners();
    if (covers) window.dispatchEvent(new Event(LAYER_OPENED));
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      syncListeners();
    };
  }, [active, covers]);
}
