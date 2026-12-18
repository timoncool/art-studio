import { create } from "zustand";
import { art, type PromptStyle, type Recipe } from "../../../../lib/art";
import { faultOf, type Fault } from "../../prompt/faults";
import { touchSections } from "../../sections";
import { moved, toRender, toggled } from "./logic";

export type Phase = "idle" | "loading" | "ready" | "error";

type State = {
  chosen: string[];
  paused: string[] | null;
  toggleLayer: () => void;
  list: PromptStyle[];
  /** Per style, how many previews finished in this window: the cover address changes with it, so a cover made again under the same model and subject is fetched again. */
  covers: Record<string, number>;
  phase: Phase;
  error: Fault | null;
  picker: boolean;
  /** Why the last "render previews" stopped, in the service's words. */
  renderError: Fault | null;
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
  render: (modelId: string, all?: boolean, liveModelId?: () => string | null) => Promise<void>;
};

/** The counts of finished previews after a new listing: a style whose preview job was running and is gone counts one more. */
export function coversAfter(covers: Record<string, number>, before: PromptStyle[], after: PromptStyle[]): Record<string, number> {
  const finished = after.filter((style) => !style.preview_job && before.some((old) => old.id === style.id && old.preview_job));
  if (finished.length === 0) return covers;
  const next = { ...covers };
  for (const style of finished) next[style.id] = (next[style.id] ?? 0) + 1;
  return next;
}

let reading = false;
let askedAgain = false;

export const useStyle = create<State>((set, get) => ({
  paused: null,
  toggleLayer: () => set(({ chosen, paused }) => paused ? { chosen: paused, paused: null } :
    chosen.length ? { chosen: [], paused: chosen } : {}),
  chosen: [], list: [], covers: {}, phase: "idle", error: null, picker: false, renderError: null, queuing: false, subject: "",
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
          const list = await art.styles();
          set((state) => ({ list, phase: "ready", error: null, covers: coversAfter(state.covers, state.list, list) }));
        } catch (problem) {
          set({ phase: "error", error: faultOf(problem) });
        }
      } while (askedAgain);
    } finally {
      reading = false;
    }
  },
  toggle: (id) => set((state) => { const next = toggled((state.paused ?? state.chosen), id); return state.paused ? { paused: next.length ? next : null } : { chosen: next }; }),
  move: (id, step) => set((state) => { const next = moved((state.paused ?? state.chosen), id, step); return state.paused ? { paused: next.length ? next : null } : { chosen: next }; }),
  remove: (id) => set((state) => { const next = (state.paused ?? state.chosen).filter((one) => one !== id); return state.paused ? { paused: next.length ? next : null } : { chosen: next }; }),
  clear: () => set({ chosen: [], paused: null }),
  recall: (recipe) => set({ chosen: recipe.styles ?? [], paused: null }),
  open: () => set({ picker: true }),
  close: () => set({ picker: false }),
  setSubject: (subject) => set({ subject }),
  render: async (modelId, all = false, liveModelId) => {
    if (get().queuing) return;
    set({ queuing: true, renderError: null });
    try {
      const subject = get().subject.trim() || undefined;
      const wanted = all ? get().list : toRender(get().list, modelId, subject);
      const queued: string[] = [];
      for (const style of wanted) {
        if (liveModelId && liveModelId() !== modelId) break;
        try {
          await art.previewStyle(style.id, { model: modelId, subject });
          queued.push(style.id);
        } catch (problem) {
          set({ renderError: faultOf(problem) });
          break;
        }
      }
      await get().load();
      const done = get().list.filter((style) => queued.includes(style.id) && !style.preview_job);
      if (done.length > 0) set((state) => ({ covers: Object.fromEntries([...Object.entries(state.covers), ...done.map((style) => [style.id, (state.covers[style.id] ?? 0) + 1] as const)]) }));
    } finally {
      set({ queuing: false });
    }
  },
}));

useStyle.subscribe((state, before) => {
  if (state.paused !== before.paused || state.chosen !== before.chosen || state.list !== before.list || state.phase !== before.phase) touchSections();
});
