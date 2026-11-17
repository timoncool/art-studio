import { create } from "zustand";
import { art, type PromptStyle, type Recipe } from "../../../../lib/art";
import { touchSections } from "../../sections";
import { moved, toRender, toggled } from "./logic";

export type Phase = "idle" | "loading" | "ready" | "error";

type State = {
  chosen: string[];
  list: PromptStyle[];
  phase: Phase;
  error: string | null;
  picker: boolean;
  /** Why the last "render previews" stopped, in the service's words. */
  renderError: string | null;
  /** True from the press of "make pictures" until every style is queued; a second press in that time does nothing. */
  queuing: boolean;
  /** What the covers show, in words; empty is the studio's own subject. */
  subject: string;
  setSubject: (subject: string) => void;
  load: () => Promise<void>;
  toggle: (id: string) => void;
  move: (id: string, step: -1 | 1) => void;
  remove: (id: string) => void;
  clear: () => void;
  recall: (recipe: Recipe) => void;
  open: () => void;
  close: () => void;
  render: (modelId: string, all?: boolean) => Promise<void>;
};

let reading = false;
let askedAgain = false;
const message = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));

export const useStyle = create<State>((set, get) => ({
  chosen: [], list: [], phase: "idle", error: null, picker: false, renderError: null, queuing: false, subject: "",
  load: async () => {
    if (reading) {
      askedAgain = true;
      return;
    }
    reading = true;
    try {
      do {
        askedAgain = false;
        if (get().phase !== "ready") set({ phase: "loading", error: null });
        try {
          set({ list: await art.styles(), phase: "ready", error: null });
        } catch (problem) {
          set({ phase: "error", error: message(problem) });
        }
      } while (askedAgain);
    } finally {
      reading = false;
    }
  },
  toggle: (id) => set((state) => ({ chosen: toggled(state.chosen, id) })),
  move: (id, step) => set((state) => ({ chosen: moved(state.chosen, id, step) })),
  remove: (id) => set((state) => ({ chosen: state.chosen.filter((one) => one !== id) })),
  clear: () => set({ chosen: [] }),
  recall: (recipe) => set({ chosen: recipe.styles ?? [] }),
  open: () => set({ picker: true }),
  close: () => set({ picker: false }),
  setSubject: (subject) => set({ subject }),
  render: async (modelId, all = false) => {
    if (get().queuing) return;
    set({ queuing: true, renderError: null });
    try {
      const subject = get().subject.trim() || undefined;
      const wanted = all ? get().list : toRender(get().list, modelId, subject);
      for (const style of wanted) {
        try {
          await art.previewStyle(style.id, { model: modelId, subject });
        } catch (problem) {
          set({ renderError: message(problem) });
          break;
        }
      }
      await get().load();
    } finally {
      set({ queuing: false });
    }
  },
}));

useStyle.subscribe((state, before) => {
  if (state.chosen !== before.chosen || state.list !== before.list || state.phase !== before.phase) touchSections();
});
