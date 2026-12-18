import { createContext, useContext, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { isVisibleLayerElement, MODAL, topModal } from "./modal";

type Scope = RefObject<Element | null>;
type Layer = { close: () => void; scope?: Scope; legacyTop: Element | null };
const layers: Layer[] = [];
const interceptors = new Set<(event: KeyboardEvent) => boolean>();
let heldEscape = false;
export const LocalEscapeScope = createContext<Scope | undefined>(undefined);

/** Fired when a window opens over the page: what the page plays stops, its controls being under that window. */
export const LAYER_OPENED = "art:layer-opened";

function onKey(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.isComposing) return;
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
  const top = topModal(document);
  const handlerIn = (modal: Element) => layers.findLast(({ scope }) => scope?.current?.closest(MODAL) === modal);
  let layer = top ? handlerIn(top) : undefined;
  if (!layer && top) {
    // A modal without an Escape handler can leave keyboard focus in the dialog underneath.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && isVisibleLayerElement(focused)) {
      const owner = focused.closest(MODAL);
      if (owner) layer = handlerIn(owner);
    }
  }
  if (!layer && !top?.hasAttribute("data-escape-disabled")) {
    layer = layers.findLast(({ scope, legacyTop }) => !scope && legacyTop === top);
  }
  if (!layer) return;
  e.stopPropagation();
  e.preventDefault();
  layer.close();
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

/** Later registrations win within an owner; an unscoped handler cannot override a scoped owner.
 * `covers` signals that the layer covers the page's player. */
export function useEscapeLayer(onEscape: () => void, active = true, covers = true, scope?: Scope): void {
  const localScope = useContext(LocalEscapeScope);
  const owner = scope ?? localScope;
  const latest = useRef(onEscape);
  useLayoutEffect(() => {
    latest.current = onEscape;
  });
  useEffect(() => {
    if (!active) return;
    const layer = { close: () => latest.current(), scope: owner, legacyTop: owner ? null : topModal(document) };
    layers.push(layer);
    syncListeners();
    if (covers) window.dispatchEvent(new Event(LAYER_OPENED));
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      syncListeners();
    };
  }, [active, covers, owner]);
}
