import { useCanvas, type CanvasTab } from "./canvasStore";
import type { HistoryStep } from "./canvasTypes";

type HistoryDirection = "undo" | "redo";

function chronological(steps: HistoryStep[]) {
  return [...steps].sort((a, b) => b.timestamp - a.timestamp);
}

export function historyRows({ head, history }: CanvasTab) {
  const retained = new Map([...history.steps, ...history.points].map((step) => [step.id, step]));
  const parent = retained.get(head)?.parent;
  const ancestors = new Set([head]);
  let previous = parent;
  while (previous && retained.has(previous) && !ancestors.has(previous)) {
    ancestors.add(previous);
    previous = retained.get(previous)?.parent;
  }
  return {
    steps: chronological(history.steps).map((step) => ({
      step,
      state: step.id === head ? "current" : ancestors.has(step.id) ? "ancestor" : "undone",
    } as const)),
    children: chronological(history.steps.filter((step) => step.parent === head)),
    points: chronological(history.points),
  };
}

export function canCheckoutHistory(tab: CanvasTab) {
  return !tab.transitioning && !tab.painting && !tab.busy && !tab.saving && !tab.pendingStroke && !tab.pendingHistory
    && !tab.problem && !tab.previews.size && tab.generation === tab.saved;
}

export function historyTarget({ head, history }: CanvasTab, direction: HistoryDirection) {
  if (direction === "undo") {
    const retained = [...history.steps, ...history.points];
    const parent = retained.find((step) => step.id === head)?.parent;
    return retained.find((step) => step.id === parent)?.id;
  }
  // Recovery points snapshot a parent; only saved edits are forward branches.
  const children = history.steps.filter((step) => step.parent === head);
  return children.length === 1 ? children[0].id : undefined;
}

export function checkoutHistory(tab: CanvasTab, target: { direction: HistoryDirection } | { step: string }) {
  const store = useCanvas.getState();
  const live = store.tabs[tab.key];
  if (store.active !== tab.key || live?.incarnation !== tab.incarnation || !canCheckoutHistory(live)) return false;
  const step = "direction" in target ? historyTarget(live, target.direction) : target.step;
  if (!step || step === live.head || ![...live.history.steps, ...live.history.points].some((one) => one.id === step)) return false;
  void store.checkout(live.key, step).catch((error: unknown) => {
    const current = useCanvas.getState();
    if (current.tabs[live.key]?.incarnation === live.incarnation) current.report(live.key, error);
  });
  return true;
}
