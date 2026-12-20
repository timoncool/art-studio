import { canvasError } from "../canvasApi";
import { isCanvasConflict, useCanvas, type CanvasTab } from "../canvasStore";
import type { CanvasLayer, Point } from "../canvasTypes";

export type TextStyle = {
  family: string; size: number; weight: number; italic: boolean; align: "left" | "center" | "right";
  tracking: number; lineSpacing: number; outline: number; opacity: number; colour: string; wider: number;
};
export type TextRecipe = { text: string; boxWidth: number; boxHeight?: number; style: TextStyle };
export type StoredText = TextRecipe & { anchorOffset: Point };
export type TextDraft = TextRecipe & { anchor: Point };

export const DEFAULT_TEXT: TextStyle = {
  family: "Onest", size: 48, weight: 400, italic: false, align: "left",
  tracking: 0, lineSpacing: 1.3, outline: 0, opacity: 1, colour: "#ffffff", wider: 0,
};

export function readText(layer: CanvasLayer): TextDraft | null {
  if (layer.kind !== "text") return null;
  const recipe = layer.meta.text as StoredText | undefined;
  if (!recipe || typeof recipe.text !== "string" || !Number.isSafeInteger(recipe.boxWidth) || recipe.boxWidth < 1
    || !Number.isSafeInteger(recipe.anchorOffset?.x) || !Number.isSafeInteger(recipe.anchorOffset?.y)) return null;
  const style = recipe.style;
  if (!style || typeof style.family !== "string" || typeof style.italic !== "boolean"
    || !["left", "center", "right"].includes(style.align) || !/^#[\da-f]{6}$/i.test(style.colour)
    || ![style.size, style.weight, style.tracking, style.lineSpacing, style.outline, style.opacity, style.wider].every(Number.isFinite)) return null;
  return {
    text: recipe.text, boxWidth: recipe.boxWidth, style: { ...style },
    ...(recipe.boxHeight && Number.isSafeInteger(recipe.boxHeight) && recipe.boxHeight > 0 ? { boxHeight: recipe.boxHeight } : {}),
    anchor: { x: layer.x + recipe.anchorOffset.x, y: layer.y + recipe.anchorOffset.y },
  };
}

type CanvasStore = Pick<typeof useCanvas, "getState" | "subscribe">;
type TextAction = (state: ReturnType<CanvasStore["getState"]>, tab: CanvasTab) => number;

export type TextSession = {
  tab: CanvasTab;
  layerId: string | null;
  signal: AbortSignal;
  ready(): Promise<void>;
  check(): void;
  commit(action: TextAction): Promise<number>;
  cancel(): void;
};

export function startTextSession(tab: CanvasTab, layerId: string | null, store: CanvasStore = useCanvas): TextSession {
  const controller = new AbortController();
  const original = layerId === null ? undefined : tab.layers.find(layer => layer.id === layerId);
  const { key, incarnation, generation, activeLayerId, doc } = tab;
  let pin: Pick<CanvasTab, "head" | "revision"> | undefined = generation === tab.saved && !tab.pendingHistory ? tab : undefined;
  let writing = false;
  const valid = (state: ReturnType<CanvasStore["getState"]>) => {
    const live = state.tabs[key];
    if (state.active !== key || live?.incarnation !== incarnation || live.generation !== generation
      || live.activeLayerId !== activeLayerId || live.doc.id !== doc.id || live.doc.pid !== doc.pid || live.doc.sourceWork !== doc.sourceWork
      || live.doc.width !== doc.width || live.doc.height !== doc.height || live.transitioning || live.painting || live.pendingStroke
      || isCanvasConflict(live) || pin && (live.head !== pin.head || live.revision !== pin.revision)) return false;
    if (layerId === null) return true;
    const layer = live.layers.find(layer => layer.id === layerId);
    return original !== undefined && activeLayerId === layerId && layer?.kind === "text" && layer.editable
      && layer.x === original.x && layer.y === original.y;
  };
  const check = () => {
    if (controller.signal.aborted || !valid(store.getState())) throw canvasError("canvas_stale_action");
  };
  check();
  const unsubscribe = store.subscribe(state => { if (!writing && !valid(state)) controller.abort(); });
  const ready = async () => {
    check();
    if (!await store.getState().flush(key)) throw canvasError("canvas_unsaved");
    check();
    pin = store.getState().tabs[key];
  };
  return {
    tab, layerId, signal: controller.signal, ready, check,
    commit: async action => {
      await ready();
      check();
      const state = store.getState();
      writing = true;
      try {
        const generation = action(state, state.tabs[key]);
        unsubscribe();
        return generation;
      } finally {
        writing = false;
      }
    },
    cancel: () => {
      unsubscribe();
      controller.abort();
    },
  };
}
