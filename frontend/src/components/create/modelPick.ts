import { create } from "zustand";

export type ModelView = "grid" | "list";
export type ModelExample = { work: string; prompt: string; task: string };
export const MAX_EXAMPLES = 6;

type Made = { id: string; model: string; prompt: string; units: { work: string | null }[] };

/** The pictures a person made with a model, newest first, one per task, each with the prompt it was asked with. */
export function examplesOf(modelId: string, tasks: Made[], limit = MAX_EXAMPLES): ModelExample[] {
  const found: ModelExample[] = [];
  for (const task of tasks) {
    if (found.length === limit) break;
    if (task.model !== modelId) continue;
    const work = task.units.find((unit) => unit.work)?.work;
    if (work) found.push({ work, prompt: task.prompt.trim(), task: task.id });
  }
  return found;
}

/** The view a kept word names; anything else is the cards. */
export const viewOf = (kept: string | null): ModelView => (kept === "list" ? "list" : "grid");

const VIEW_KEY = "art-studio:create-model-view";

function keptView(): ModelView {
  try {
    return viewOf(localStorage.getItem(VIEW_KEY));
  } catch (problem) {
    console.warn("[create] the view of the model list was not read:", problem);
    return "grid";
  }
}

type PickState = {
  view: ModelView;
  /** The model whose examples stay open until hidden. */
  pinned: string | null;
  setView: (view: ModelView) => void;
  pin: (modelId: string | null) => void;
};

export const useModelPick = create<PickState>((set) => ({
  view: keptView(),
  pinned: null,
  setView: (view) => {
    set({ view });
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch (problem) {
      console.warn("[create] the view of the model list was not kept:", problem);
    }
  },
  pin: (pinned) => set({ pinned }),
}));
