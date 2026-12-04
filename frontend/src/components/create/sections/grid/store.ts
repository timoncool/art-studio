import { create } from "zustand";
import { art, ArtError, type Recipe } from "../../../../lib/art";
import { cellCount, MOST_AXES, type GridAxis, type GridPlan, type GridView } from "../../../../lib/grids";
import { touchSections, touchShown, useSections } from "../../sections";
import { blank, type Draft, type What } from "./logic";

export type GridPlanLine =
  | { state: "idle" }
  | { state: "asking" }
  | { state: "ok"; plan: GridPlan }
  | { state: "refused"; code: string; text: string; cell: number | null };

type State = {
  /** The main button makes a grid while this is on; it goes off after a grid was made, the axes stay. */
  on: boolean;
  drafts: Draft[];
  plan: GridPlanLine;
  planKey: string | null;
  /** The service is queueing the cells of a grid the main button asked for. */
  launching: boolean;
  /** The draft whose first control takes the focus once it is drawn. */
  focus: number | null;
  add: (what: What, field?: string, values?: string[]) => void;
  update: (id: number, patch: Partial<Draft>) => void;
  remove: (id: number) => void;
  /** Puts the axis one place earlier: the second becomes the columns, the first the rows. */
  earlier: (id: number) => void;
  setOn: (on: boolean) => void;
  focused: () => void;
  askPlan: (base: Recipe, axes: GridAxis[] | null) => Promise<void>;
  /** A current refusal belongs to the plan; a superseded refusal belongs to the caller. */
  launch: (base: Recipe, axes: GridAxis[], isCurrent: () => boolean, project?: string) => Promise<GridView | null>;
};

/** `focus` asking the empty section's first button to take the focus. */
export const EMPTY_FOCUS = -1;

let nextId = 1;
let asked = 0;
export const gridPlanKey = (base: Recipe, axes: GridAxis[]) => JSON.stringify([useSections.getState().revision, base, axes]);
const message = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));
const refusalOf = (problem: unknown): GridPlanLine => {
  const code = problem instanceof ArtError ? problem.code : "failed";
  const cell = problem instanceof ArtError ? problem.refusal.cell ?? null : null;
  return { state: "refused", code, text: message(problem), cell };
};

export const useGrid = create<State>((set, get) => ({
  on: false, drafts: [], plan: { state: "idle" }, planKey: null, focus: null, launching: false,
  add: (what, field = "", values = []) => {
    const { drafts } = get();
    const same = drafts.find((draft) => draft.what === what && draft.field === field && what !== "replace");
    if (same) return set({ on: true, focus: same.id });
    if (drafts.length >= MOST_AXES) return set({ on: true });
    const draft = { ...blank(nextId++, what, field), values };
    set({ on: true, drafts: [...drafts, draft], focus: draft.id });
  },
  update: (id, patch) => set({ drafts: get().drafts.map((draft) => (draft.id === id ? { ...draft, ...patch } : draft)) }),
  remove: (id) => {
    const drafts = get().drafts.filter((draft) => draft.id !== id);
    set({ drafts, on: get().on && drafts.length > 0 });
  },
  earlier: (id) => {
    const drafts = [...get().drafts];
    const at = drafts.findIndex((draft) => draft.id === id);
    if (at <= 0) return;
    [drafts[at - 1], drafts[at]] = [drafts[at], drafts[at - 1]];
    set({ drafts });
  },
  setOn: (on) => set({ on: on && get().drafts.length > 0 }),
  focused: () => set({ focus: null }),
  askPlan: async (base, axes) => {
    const mine = ++asked;
    if (!get().on || !axes || cellCount(axes) === 0) return set({ plan: { state: "idle" }, planKey: null });
    const key = gridPlanKey(base, axes);
    set({ plan: { state: "asking" }, planKey: key });
    try {
      const plan = await art.gridPlan({ base, axes });
      if (mine === asked) set({ plan: { state: "ok", plan }, planKey: key });
    } catch (problem) {
      if (mine === asked) set({ plan: refusalOf(problem), planKey: key });
    }
  },
  launch: async (base, axes, isCurrent, project) => {
    const key = gridPlanKey(base, axes);
    set({ launching: true });
    try {
      const view = await art.gridCreate({ base, axes, ...(project ? { project } : {}) });
      if (isCurrent()) {
        ++asked;
        set({ on: false, plan: { state: "idle" }, planKey: null });
      }
      return view;
    } catch (problem) {
      if (!isCurrent()) throw problem;
      ++asked;
      set({ plan: refusalOf(problem), planKey: key });
      return null;
    } finally {
      set({ launching: false });
    }
  },
}));

useGrid.subscribe((state, before) => {
  if (state.on !== before.on || state.drafts !== before.drafts) touchSections();
  else if (state.plan !== before.plan) touchShown();
});
