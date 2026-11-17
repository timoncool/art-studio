import { create } from "zustand";
import { api, type DownloadJob } from "../../lib/api";
import type { Asset, FileAsk, Kind } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import { ASSET_SORTS, downloaderFree, dueDeletes, failureView, fileJobId, UNDO_MS, type AssetSort, type FailureView, type Staged, type Waiting } from "./modelsLogic";

const SORT_KEY = "art-studio:models-mine-sort";
const TIMER_SLACK_MS = 50;
const QUEUE_POLL_MS = 2000;

function savedSort(): AssetSort {
  let kept: string | null = null;
  try { kept = localStorage.getItem(SORT_KEY); } catch { return ASSET_SORTS[0]; }
  return ASSET_SORTS.find((sort) => sort === kept) ?? ASSET_SORTS[0];
}

type State = {
  assets: Asset[];
  phase: "idle" | "loading" | "ready" | "failed";
  problem: FailureView | null;
  scanning: boolean;
  /** Files the last scan saw for the first time or still growing: the next scan takes them. */
  pending: string[];
  kind: Kind | null;
  sort: AssetSort;
  /** The asset whose page is open. */
  opened: string | null;
  /** The asset whose deletion is being confirmed. */
  asking: Asset | null;
  staged: Staged[];
  deleteProblem: FailureView | null;
  waiting: Waiting[];
  /** Where the downloader puts a file, under the data folder, by the file's job id. */
  placed: Record<string, string>;
  /** The id of a stopped download a person set aside: the bar hides it and the next file may start. */
  aside: string | null;
  setAside: (job: string | null) => void;
  /** Only the files that suit the set chosen on the Create screen are shown. */
  fits: boolean;
  setFits: (fits: boolean) => void;
  /** Counts the downloads the queue started: a screen that shows the downloader reads its state again on each. */
  starts: number;
  /** Runs the queue: reads the downloader's state and starts the next waiting file, again and again while files wait, whatever screen is shown. */
  drive: () => Promise<void>;
  load: () => Promise<void>;
  rescan: () => Promise<void>;
  setKind: (kind: Kind | null) => void;
  setSort: (sort: AssetSort) => void;
  open: (id: string | null) => void;
  askDelete: (asset: Asset | null) => void;
  /** Hides the asset and offers "Undo"; the file goes to the bin when the offer ends. */
  stage: (asset: Asset) => void;
  undo: (id: string) => void;
  /** Sends the deletions whose offer ended by `now`. */
  flush: (now: number) => Promise<void>;
  enqueue: (ask: FileAsk, name: string, bytes: number) => void;
  drop: (ask: FileAsk) => void;
  retry: (ask: FileAsk) => void;
  /** Hands the next waiting file to the downloader when it is free; true when a download started. */
  pump: (job: DownloadJob | null) => Promise<boolean>;
};

const same = (a: FileAsk, b: FileAsk) => fileJobId(a) === fileJobId(b);

export const useAssets = create<State>((set, get) => {
  let loadAsk = 0;
  let starting = false;
  let driving = false;
  let again: ReturnType<typeof setTimeout> | undefined;
  return {
    assets: [], phase: "idle", problem: null, scanning: false, pending: [], kind: null, sort: savedSort(), opened: null, asking: null,
    staged: [], deleteProblem: null, waiting: [], placed: {}, aside: null, fits: false, starts: 0,
    setAside: (aside) => {
      set({ aside });
      void get().drive();
    },
    setFits: (fits) => set({ fits }),
    load: async () => {
      const mine = ++loadAsk;
      set((state) => ({ phase: state.phase === "ready" ? "ready" : "loading", problem: null }));
      try {
        const assets = await catalog.assets();
        if (mine === loadAsk) set({ assets, phase: "ready" });
      } catch (problem) {
        if (mine === loadAsk) set({ phase: "failed", problem: failureView(problem) });
      }
    },
    rescan: async () => {
      if (get().scanning) return;
      const mine = ++loadAsk;
      set({ scanning: true, problem: null });
      try {
        const found = await catalog.scan();
        // The scan's answer is newer than any list asked for while it ran.
        loadAsk++;
        set({ assets: found.assets, pending: found.pending, phase: "ready" });
      } catch (problem) {
        if (mine === loadAsk) set({ phase: "failed", problem: failureView(problem) });
      }
      set({ scanning: false });
    },
    setKind: (kind) => set({ kind }),
    setSort: (sort) => {
      try { localStorage.setItem(SORT_KEY, sort); } catch (problem) { console.warn("[models] the order of the installed files was not kept:", problem); }
      set({ sort });
    },
    open: (opened) => set({ opened }),
    askDelete: (asking) => set({ asking }),
    stage: (asset) => {
      set((state) => ({
        asking: null, deleteProblem: null, opened: state.opened === asset.id ? null : state.opened,
        staged: [...state.staged.filter((one) => one.asset.id !== asset.id), { asset, at: Date.now() }],
      }));
      setTimeout(() => { void get().flush(Date.now()); }, UNDO_MS + TIMER_SLACK_MS);
    },
    undo: (id) => set((state) => ({ staged: state.staged.filter((one) => one.asset.id !== id) })),
    flush: async (now) => {
      const due = dueDeletes(get().staged, now);
      if (due.length === 0) return;
      const ids = new Set(due.map((one) => one.asset.id));
      set((state) => ({ staged: state.staged.filter((one) => !ids.has(one.asset.id)) }));
      for (const { asset } of due) {
        try {
          await catalog.deleteAsset(asset.id);
          set((state) => ({ assets: state.assets.filter((one) => one.id !== asset.id) }));
        } catch (problem) {
          set({ deleteProblem: failureView(problem) });
        }
      }
    },
    enqueue: (ask, name, bytes) => {
      set((state) => (state.waiting.some((one) => same(one.ask, ask)) ? state : { waiting: [...state.waiting, { ask, name, bytes, problem: null }] }));
      void get().drive();
    },
    drop: (ask) => set((state) => ({ waiting: state.waiting.filter((one) => !same(one.ask, ask)) })),
    retry: (ask) => {
      set((state) => ({ waiting: state.waiting.map((one) => (same(one.ask, ask) ? { ...one, problem: null } : one)) }));
      void get().drive();
    },
    drive: async () => {
      clearTimeout(again);
      const owed = () => get().waiting.some((one) => !one.problem);
      if (driving || !owed()) return;
      driving = true;
      try {
        const status = await api.setupStatus();
        if (await get().pump(status.active)) set((state) => ({ starts: state.starts + 1 }));
      } catch (problem) {
        console.warn("[models] the downloader's state was not read; the queue asks again:", problem);
      }
      driving = false;
      if (owed()) again = setTimeout(() => { void get().drive(); }, QUEUE_POLL_MS);
    },
    pump: async (job) => {
      if (starting || !downloaderFree(job, get().aside)) return false;
      const next = get().waiting.find((one) => !one.problem);
      if (!next) return false;
      starting = true;
      try {
        const answer = await catalog.install(next.ask);
        get().drop(next.ask);
        if ("installed" in answer) {
          await get().load();
          return false;
        }
        set((state) => ({ placed: { ...state.placed, [fileJobId(next.ask)]: answer.file } }));
        return true;
      } catch (problem) {
        const view = failureView(problem);
        // Another download took the downloader between the check and the start: the file keeps waiting.
        if (view.code !== "busy") set((state) => ({ waiting: state.waiting.map((one) => (same(one.ask, next.ask) ? { ...one, problem: view } : one)) }));
        return false;
      } finally {
        starting = false;
      }
    },
  };
});
