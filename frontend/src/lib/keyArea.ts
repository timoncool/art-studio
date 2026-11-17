import { useEffect, useSyncExternalStore } from "react";
import { AREAS, type AreaId } from "./keymap";
import { useStore, type Section } from "../store";

const BY_SELECTOR: readonly [string, AreaId][] = [
  [".cr-composer textarea", "prompt"],
  [".cr-task-list", "feed"],
  [".lb-screen", "library"],
  [".md-grid, .md-vgrid", "models"],
];

const BY_SECTION: Partial<Record<Section, AreaId>> = {
  create: "feed", library: "library", models: "models", training: "training", scenarios: "scenarios", queue: "queue",
};

const isArea = (value: string | undefined): value is AreaId => AREAS.some((area) => area === value);

/** The area that has the keys and the element it is drawn by (null when the keys act on the whole screen). The open viewer first, then the nearest marked area around the focus (`data-key-area`), then the known parts of the screens, then the screen itself. */
export function areaOf(focus: Element | null, section: Section, root: ParentNode = document): { area: AreaId; element: Element | null } {
  const viewer = root.querySelector(".lx-overlay");
  if (viewer) return { area: "viewer", element: viewer };
  const marked = focus?.closest<HTMLElement>("[data-key-area]");
  if (marked && isArea(marked.dataset.keyArea)) return { area: marked.dataset.keyArea, element: marked };
  for (const [selector, area] of BY_SELECTOR) {
    const element = focus?.closest(selector);
    if (element) return { area, element };
  }
  return { area: BY_SECTION[section] ?? "everywhere", element: null };
}

export const areaAt = (focus: Element | null, section: Section): AreaId => areaOf(focus, section).area;

/** Marks the element of the area that has the keys with `data-key-active`, so it is outlined while the focus is inside it by keyboard. */
export function markActive(element: Element | null, root: ParentNode = document): void {
  root.querySelectorAll("[data-key-active]").forEach((old) => { if (old !== element) old.removeAttribute("data-key-active"); });
  element?.setAttribute("data-key-active", "");
}

let activeArea: AreaId = "everywhere";
const areaListeners = new Set<() => void>();
const subscribeArea = (listener: () => void) => { areaListeners.add(listener); return () => { areaListeners.delete(listener); }; };
function setActiveArea(area: AreaId): void {
  if (area === activeArea) return;
  activeArea = area;
  areaListeners.forEach((listener) => listener());
}

/** The area that has the keys now, following the focus and the screen; its element carries the outline. */
export function useFocusArea(): AreaId {
  return useSyncExternalStore(subscribeArea, () => activeArea);
}

/** Follows the focus and the screen, outlines the area that has the keys and publishes it for `useFocusArea`. Mounted once, by the window's key handler. */
export function useTrackFocusArea(): void {
  const section = useStore((s) => s.section);
  useEffect(() => {
    const update = () => {
      const found = areaOf(document.activeElement, section);
      markActive(found.element);
      setActiveArea(found.area);
    };
    update();
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    document.addEventListener("click", update);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
      document.removeEventListener("click", update);
      markActive(null);
    };
  }, [section]);
}
