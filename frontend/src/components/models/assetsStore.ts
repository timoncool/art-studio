import { useMemo } from "react";
import { create } from "zustand";
import { api, type DownloadJob } from "../../lib/api";
import type { Asset, FileAsk, Kind } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import { ASSET_SORTS, downloaderFree, dueDeletes, failedRow, failureView, fileJobId, keptQueue, UNDO_MS, withRow, type AssetSort, type FailureView, type Owned, type Staged, type Waiting } from "./modelsLogic";

const SORT_KEY = "art-studio:models-mine-sort";
const QUEUE_KEY = "art-studio:models-queue";
const TIMER_SLACK_MS = 50;
const QUEUE_POLL_MS = 2000;

function savedSort(): AssetSort {
  let kept: string | null = null;
  try { kept = localStorage.getItem(SORT_KEY); } catch (problem) { console.warn("[models] the kept order of the installed files was not read:", problem); }
  return ASSET_SORTS.find((sort) => sort === kept) ?? ASSET_SORTS[0];
}

type Kept = { waiting: Waiting[]; moved: string | null };

/** The queue and the id of the failed download last made its row, as the window kept them before it was closed or reloaded. */
function savedQueue(): Kept {
  try {
    const text = localStorage.getItem(QUEUE_KEY);
    if (text === null) return { waiting: [], moved: null };
    const kept = JSON.parse(text) as { waiting?: unknown; moved?: unknown } | null;
    return { waiting: keptQueue(kept?.waiting), moved: typeof kept?.moved === "string" ? kept.moved : null };
  } catch (problem) {
    console.warn("[models] the kept queue of downloads was not read, the queue starts empty:", problem);
    return { waiting: [], moved: null };
  }
}
function keepQueue(kept: Kept): void {
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(kept)); } catch (problem) { console.warn("[models] the queue of downloads was not kept, it will not survive a restart of the window:", problem); }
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
  /** The assets whose deletion is being confirmed. */
  asking: Asset[] | null;
  /** The assets ticked in the grid, for an action on several at once. */
  chosen: string[];
  /** The tile ticked last: a Shift+click takes every tile from it. */
  anchor: string | null;
  /** In the mode of several, a plain click on a tile ticks it instead of opening it. */
  several: boolean;
  setSeveral: (several: boolean) => void;
  choose: (chosen: string[], anchor?: string | null) => void;
  /** Why the downloader's state could not be read, in the service's or the browser's words; the queue stands until it can. */
  driveProblem: string | null;
  /** Starts again every file of the queue that has a problem: refused at its start, or failed while it was downloaded. */
  retryFailed: () => void;
  staged: Staged[];
  deleteProblem: FailureView | null;
  /** The queue. It is kept across a restart of the window, with the rows that need a person. */
  waiting: Waiting[];
  /** The id of the failed download last made a row of the queue; kept with the queue, so a restart does not make the row again after a person removed it. */
  movedJob: string | null;
  /** Where the downloader puts a file, under the data folder, by the file's job id. */
  placed: Record<string, string>;
  /** The id of a stopped download a person set aside: the bar hides it and the next file may start. */
  aside: string | null;
  setAside: (job: string | null) => void;
  /**
   * The downloader's job as it was just read. A download of a site's file that failed becomes a row of the queue with the reason, once,
   * so the files behind it go on. A job set aside is forgotten once it is gone, replaced, or runs again.
   */
  seen: (job: Seen | null) => void;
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
  askDelete: (assets: Asset[] | null) => void;
  /** Hides the assets and offers "Undo"; the files go to the bin when the offer ends. */
  stage: (assets: Asset[]) => void;
  /** Takes back the deletion of these assets, or of every one still offered. */
  undo: (ids: string[] | null) => void;
  /** Sends the deletions whose offer ended by `now`; `leaving` when the window is being closed and the requests must outlive it. */
  flush: (now: number, leaving?: boolean) => Promise<void>;
  /** `url` is the model's page on its site, for the row of a file that fails. */
  enqueue: (ask: FileAsk, name: string, bytes: number, url: string | null) => void;
  drop: (ask: FileAsk) => void;
  retry: (ask: FileAsk) => void;
  /** Hands the next waiting file to the downloader when it is free; true when a download started. */
  pump: (job: DownloadJob | null) => Promise<boolean>;
};

type Seen = Pick<DownloadJob, "id" | "ids" | "status" | "label" | "total" | "downloaded" | "errorCode" | "error">;

const same = (a: FileAsk, b: FileAsk) => fileJobId(a) === fileJobId(b);

export const useAssets = create<State>((set, get) => {
  const kept = savedQueue();
  /** The ids of the failed downloads that were made rows of the queue: a download becomes a row once, whatever a person does with the row after. */
  const moved = new Set<string>(kept.moved === null ? [] : [kept.moved]);
  /** The rows the downloads were started from, by the file's job id: a failed download gets its question and its name back from here. */
  const sent = new Map<string, Waiting>();
  let loadAsk = 0;
  let starting = false;
  let driving = false;
  let asideStopped = false;
  let again: ReturnType<typeof setTimeout> | undefined;
  return {
    assets: [], phase: "idle", problem: null, scanning: false, pending: [], kind: null, sort: savedSort(), opened: null, asking: null,
    staged: [], deleteProblem: null, waiting: kept.waiting, movedJob: kept.moved, placed: {}, aside: null, fits: false, starts: 0, chosen: [], anchor: null, several: false, driveProblem: null,
    setSeveral: (several) => set(several ? { several } : { several, chosen: [], anchor: null }),
    choose: (chosen, anchor) => set((state) => ({ chosen, anchor: anchor === undefined ? state.anchor : anchor })),
    retryFailed: () => {
      set((state) => ({ waiting: state.waiting.map((one) => (one.problem ? { ...one, problem: null, ran: false } : one)) }));
      void get().drive();
    },
    setAside: (aside) => {
      asideStopped = false;
      set({ aside });
      void get().drive();
    },
    seen: (job) => {
      if (job && job.status === "failed" && !moved.has(job.id)) {
        const row = failedRow(job, sent.get(job.ids[0] ?? ""));
        if (row) {
          moved.add(job.id);
          set((state) => ({ waiting: withRow(state.waiting, row), movedJob: job.id }));
          void get().drive();
        }
      }
      const { aside } = get();
      if (aside === null) return;
      if (!job || job.id !== aside) return set({ aside: null });
      // A download set aside while it ran is still running until its pause lands; only one seen stopped and running again was started anew.
      if (job.status !== "downloading") asideStopped = true;
      else if (asideStopped) set({ aside: null });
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
      loadAsk++;
      set({ scanning: true, problem: null });
      try {
        const found = await catalog.scan();
        // The scan's answer is newer than any list asked for while it ran.
        loadAsk++;
        set({ assets: found.assets, pending: found.pending, phase: "ready" });
      } catch (problem) {
        set((state) => ({ phase: state.phase === "ready" ? "ready" : "failed", problem: failureView(problem) }));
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
    stage: (assets) => {
      const ids = new Set(assets.map((asset) => asset.id));
      const at = Date.now();
      set((state) => ({
        asking: null, deleteProblem: null, opened: state.opened !== null && ids.has(state.opened) ? null : state.opened,
        chosen: state.chosen.filter((id) => !ids.has(id)),
        staged: [...state.staged.filter((one) => !ids.has(one.asset.id)), ...assets.map((asset) => ({ asset, at }))],
      }));
      setTimeout(() => { void get().flush(Date.now()); }, UNDO_MS + TIMER_SLACK_MS);
    },
    undo: (ids) => set((state) => ({ staged: ids === null ? [] : state.staged.filter((one) => !ids.includes(one.asset.id)) })),
    flush: async (now, leaving = false) => {
      const due = dueDeletes(get().staged, now);
      if (due.length === 0) return;
      const ids = new Set(due.map((one) => one.asset.id));
      set((state) => ({ staged: state.staged.filter((one) => !ids.has(one.asset.id)) }));
      const send = ({ asset }: Staged) => catalog.deleteAsset(asset.id, leaving).then(
        () => set((state) => ({ assets: state.assets.filter((one) => one.id !== asset.id) })),
        (problem: unknown) => set({ deleteProblem: failureView(problem) }),
      );
      // A window that is being closed sends only the requests issued at once, so then every one is issued before any answer is awaited.
      if (leaving) await Promise.all(due.map(send));
      else for (const one of due) await send(one);
    },
    enqueue: (ask, name, bytes, url) => {
      set((state) => (state.waiting.some((one) => same(one.ask, ask)) ? state : { waiting: [...state.waiting, { ask, name, bytes, url, problem: null, ran: false, part: 0 }] }));
      void get().drive();
    },
    drop: (ask) => set((state) => {
      const waiting = state.waiting.filter((one) => !same(one.ask, ask));
      return { waiting, driveProblem: waiting.some((one) => !one.problem) ? state.driveProblem : null };
    }),
    retry: (ask) => {
      set((state) => ({ waiting: state.waiting.map((one) => (same(one.ask, ask) ? { ...one, problem: null, ran: false } : one)) }));
      void get().drive();
    },
    drive: async () => {
      clearTimeout(again);
      const owed = () => get().waiting.some((one) => !one.problem);
      if (driving || !owed()) return;
      driving = true;
      try {
        const status = await api.setupStatus();
        if (get().driveProblem !== null) set({ driveProblem: null });
        get().seen(status.active);
        if (await get().pump(status.active)) set((state) => ({ starts: state.starts + 1 }));
      } catch (problem) {
        set({ driveProblem: problem instanceof Error ? problem.message : String(problem) });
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
        sent.set(fileJobId(next.ask), next);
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

useAssets.subscribe((state, before) => {
  if (state.waiting !== before.waiting || state.movedJob !== before.movedJob) keepQueue({ waiting: state.waiting, moved: state.movedJob });
});
void useAssets.getState().drive();

/** The installed files the marks of the site tiles go by: the library without the files being deleted; null until it is read. */
export function useOwned(): Owned {
  const assets = useAssets((s) => s.assets);
  const staged = useAssets((s) => s.staged);
  const read = useAssets((s) => s.phase === "ready");
  return useMemo(() => (read ? assets.filter((asset) => !staged.some((one) => one.asset.id === asset.id)) : null), [assets, staged, read]);
}
