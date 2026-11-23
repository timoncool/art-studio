import { create } from "zustand";
import { art } from "../../../lib/art";
import type { GridSummary, GridView } from "../../../lib/grids";

type State = {
  list: GridSummary[];
  /** Every grid read so far, by id: the open one is kept current while a cell of it waits or runs. */
  views: Record<string, GridView>;
  /** The grid the stage shows instead of a task; null shows the task. */
  shown: string | null;
  page: number;
  /** An order on the open grid that failed, in the service's words. */
  failure: string | null;
  busy: boolean;
  /** Grids a stop was asked for that still have cells waiting or running. */
  stopping: Record<string, boolean>;
  load: () => Promise<void>;
  open: (id: string) => Promise<void>;
  close: () => void;
  setPage: (page: number) => void;
  refresh: (id: string) => Promise<void>;
  /** A grid the window has just made: listed first and shown. */
  made: (view: GridView) => void;
  stop: (id: string, when: "after_current" | "now") => Promise<void>;
  resume: (id: string) => Promise<void>;
  retry: (id: string) => Promise<void>;
  remove: (id: string) => Promise<boolean>;
  /** Keeps the page as a work; the work's id, or null when it failed. */
  savePicture: (id: string, page: number) => Promise<string | null>;
};

/** The newest grids whose state the strip shows without opening them. */
export const WATCHED = 12;

const message = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));

const summaryOf = (view: GridView): GridSummary => ({
  id: view.id, created_at: view.created_at, project: view.project, cells: view.cells.length,
  tasks: view.cells.flatMap((cell) => (cell.task ? [cell.task] : [])), axes: view.axes, labels: view.labels,
  model: view.base.model, prompt: view.base.prompt ?? "",
});

export const useGrids = create<State>((set, get) => {
  const keep = (view: GridView) => set((state) => ({
    views: { ...state.views, [view.id]: view }, failure: null,
    stopping: view.live ? state.stopping : { ...state.stopping, [view.id]: false },
  }));
  const order = async (run: () => Promise<GridView>) => {
    set({ busy: true });
    try {
      keep(await run());
    } catch (problem) {
      set({ failure: message(problem) });
    } finally {
      set({ busy: false });
    }
  };
  return {
    list: [], views: {}, shown: null, page: 0, failure: null, busy: false, stopping: {},
    load: async () => {
      try {
        const list = await art.grids();
        set({ list });
        await Promise.all(list.slice(0, WATCHED).map((grid) => get().refresh(grid.id)));
      } catch (problem) {
        console.error("[ERROR] the grids could not be listed:", problem);
      }
    },
    open: async (id) => {
      set({ shown: id, page: get().shown === id ? get().page : 0, failure: null });
      await get().refresh(id);
    },
    close: () => set({ shown: null, failure: null }),
    setPage: (page) => set({ page }),
    refresh: async (id) => {
      try {
        keep(await art.grid(id));
      } catch (problem) {
        if (get().shown === id) set({ failure: message(problem) });
      }
    },
    made: (view) => set((state) => ({
      views: { ...state.views, [view.id]: view }, list: [summaryOf(view), ...state.list.filter((one) => one.id !== view.id)], shown: view.id, page: 0, failure: null,
    })),
    stop: (id, when) => {
      set((state) => ({ stopping: { ...state.stopping, [id]: true } }));
      return order(() => art.gridStop(id, when));
    },
    resume: (id) => order(() => art.gridContinue(id)),
    retry: (id) => order(() => art.gridRetry(id)),
    remove: async (id) => {
      set({ busy: true });
      try {
        await art.gridRemove(id);
        set((state) => {
          const views = { ...state.views };
          delete views[id];
          return { views, list: state.list.filter((one) => one.id !== id), shown: state.shown === id ? null : state.shown, failure: null };
        });
        return true;
      } catch (problem) {
        set({ failure: message(problem) });
        return false;
      } finally {
        set({ busy: false });
      }
    },
    savePicture: async (id, page) => {
      set({ busy: true });
      try {
        const answer = await art.gridPictureSave(id, page);
        set({ failure: null });
        return answer.work.id;
      } catch (problem) {
        set({ failure: message(problem) });
        return null;
      } finally {
        set({ busy: false });
      }
    },
  };
});

/** The tasks that are cells of a grid: the strip shows the grid once instead of each of them. */
export function gridTasks(list: GridSummary[]): Map<string, string> {
  const owner = new Map<string, string>();
  for (const grid of list) for (const task of grid.tasks ?? []) owner.set(task, grid.id);
  return owner;
}
