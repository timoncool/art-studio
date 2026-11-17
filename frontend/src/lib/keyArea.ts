import { useEffect, useState } from "react";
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

/** The area the keys act on: the open viewer, then the nearest marked area around the focus (`data-key-area`), then the known parts of the screens, then the screen itself. */
export function areaAt(focus: Element | null, section: Section): AreaId {
  if (document.querySelector(".lx-overlay")) return "viewer";
  const marked = focus?.closest<HTMLElement>("[data-key-area]")?.dataset.keyArea;
  if (isArea(marked)) return marked;
  for (const [selector, area] of BY_SELECTOR) if (focus?.closest(selector)) return area;
  return BY_SECTION[section] ?? "everywhere";
}

/** The area that has the keys now, following the focus and the screen. */
export function useFocusArea(): AreaId {
  const section = useStore((s) => s.section);
  const [area, setArea] = useState<AreaId>(() => areaAt(document.activeElement, section));
  useEffect(() => {
    const update = () => setArea(areaAt(document.activeElement, section));
    update();
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    document.addEventListener("click", update);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
      document.removeEventListener("click", update);
    };
  }, [section]);
  return area;
}
