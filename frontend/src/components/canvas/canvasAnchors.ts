import { useState } from "react";

/** The boxes of the place that shows the picture: the editor fills them instead of drawing a screen of its own. */
export type CanvasAnchors = {
  viewport: HTMLElement;
  rail: HTMLElement;
  options: HTMLElement;
  panel: HTMLElement;
  history?: HTMLElement;
  historyActions?: HTMLElement;
  results: HTMLElement;
};

/** The anchors of a place, ready once every box is mounted and gone once any of them is. */
export function useCanvasAnchors() {
  const [anchors, setAnchors] = useState<CanvasAnchors | null>(null);
  const [refs] = useState(() => {
    const elements: Partial<CanvasAnchors> = {};
    const make = (name: keyof CanvasAnchors) => (element: HTMLElement | null) => {
      if (element) elements[name] = element;
      else delete elements[name];
      const { viewport, rail, options, panel, results, history, historyActions } = elements;
      const next = viewport && rail && options && panel && results ? { viewport, rail, options, panel, results, history, historyActions } : null;
      setAnchors((previous) => previous && next && previous.viewport === next.viewport && previous.rail === next.rail
        && previous.options === next.options && previous.panel === next.panel && previous.results === next.results
        && previous.history === next.history && previous.historyActions === next.historyActions ? previous : next);
    };
    return {
      viewportRef: make("viewport"),
      railRef: make("rail"),
      optionsRef: make("options"),
      panelRef: make("panel"),
      historyRef: make("history"),
      historyActionsRef: make("historyActions"),
      resultsRef: make("results"),
    };
  });
  return { anchors, ...refs };
}
