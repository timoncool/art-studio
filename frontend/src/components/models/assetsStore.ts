import { useMemo } from "react";
import { create } from "zustand";
import { api, SetupError, type DownloadJob } from "../../lib/api";
import { CatalogFailure, type Asset, type FileAsk, type Kind } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import {
  ASSET_SORTS, assetOf, downloaderFree, dueDeletes, earlierKey, failedRow, failureView, fileJobId, finishedRow, keptFinished, keptQueue, keptWords, oldFiles, shownJob, UNDO_MS, withFinished, withRow,
  type AssetSort, type FailureView, type Finished, type OldFile, type Owned, type Staged, type Waiting,
} from "./modelsLogic";

function requireInventory(assets: Asset[]) {
  if (!Array.isArray(assets) || assets.some((item) => !item || typeof item.id !== "string" || !item.id)) {
    throw new CatalogFailure("invalid_assets", "", {});
  }
}

const SORT_KEY = "art-studio:models-mine-sort";
const QUEUE_KEY = "art-studio:models-queue";
const EARLIER_KEY = "art-studio:models-downloaded";
const TIMER_SLACK_MS = 50;
const QUEUE_POLL_MS = 2000;
/** The code of a row whose download the downloader no longer has, and which left no installed file. */
export const LOST = "lost";

function savedSort(): AssetSort {
  let kept: string | null = null;
  try { kept = localStorage.getItem(SORT_KEY); } catch (problem) { console.warn("[models] the kept order of the installed files was not read:", problem); }
  return ASSET_SORTS.find((sort) => sort === kept) ?? ASSET_SORTS[0];
}

type Kept = { waiting: Waiting[]; cancelled: Waiting[]; moved: string | null; flying: Waiting | null; finished: Finished[]; flyingJob: string | null; metadataRetries: string[]; aside: string | null };

/** The queue as the window kept it before it was closed or reloaded. */
function savedQueue(): Kept {
  const none: Kept = { waiting: [], cancelled: [], moved: null, flying: null, finished: [], flyingJob: null, metadataRetries: [], aside: null };
  try {
    const text = localStorage.getItem(QUEUE_KEY);
    if (text === null) return none;
    const kept = JSON.parse(text) as { waiting?: unknown; cancelled?: unknown; moved?: unknown; flying?: unknown; finished?: unknown; flyingJob?: unknown; metadataRetries?: unknown; aside?: unknown } | null;
    const [flying] = keptQueue([kept?.flying]);
    return { waiting: keptQueue(kept?.waiting), cancelled: keptQueue(kept?.cancelled), moved: typeof kept?.moved === "string" ? kept.moved : null, flying: flying ?? null,
      finished: keptFinished(kept?.finished).map((row) => row.then === "ask" ? row : { ...row, old: [] }),
      flyingJob: flying && typeof kept?.flyingJob === "string" ? kept.flyingJob : null, metadataRetries: keptWords(kept?.metadataRetries),
      aside: typeof kept?.aside === "string" ? kept.aside : null };
  } catch (problem) {
    console.warn("[models] the kept queue of downloads was not read, the queue starts empty:", problem);
    return none;
  }
}
function keepQueue(kept: Kept): void {
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(kept)); } catch (problem) { console.warn("[models] the queue of downloads was not kept, it will not survive a restart of the window:", problem); }
}
/** The versions this window downloaded before, each as `source:entry:version`. */
function savedEarlier(): string[] {
  try {
    const text = localStorage.getItem(EARLIER_KEY);
    return text === null ? [] : keptWords(JSON.parse(text));
  } catch (problem) {
    console.warn("[models] the kept list of versions downloaded before was not read, it starts empty:", problem);
    return [];
  }
}
function keepEarlier(earlier: string[]): void {
  try { localStorage.setItem(EARLIER_KEY, JSON.stringify(earlier)); } catch (problem) { console.warn("[models] the list of versions downloaded before was not kept:", problem); }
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
  /** The id of the download last made a row (failed or finished); kept with the queue, so a restart does not make the row again after a person removed it. */
  movedJob: string | null;
  /** The file the queue handed to the downloader and has not seen end: the queue keeps reading the downloader while it is there, on any screen. */
  flying: Waiting | null;
  flyingJob: string | null;
  metadataRetries: string[];
  cancelling: boolean;
  cancelProblem: string | null;
  cancelled: Waiting[];
  dropCancelled: (ask: FileAsk) => void;
  cancelDownloads: (job: DownloadJob | null, batch: boolean, consent?: ReadonlySet<Waiting>) => Promise<void>;
  /** The files that were downloaded, oldest first, until a person clears them. */
  finished: Finished[];
  clearFinished: () => void;
  dropFinished: (ask: Finished["ask"]) => void;
  /** Answers a finished row's question about the installed files it replaced: to the bin (with Undo), or they stay. */
  answerOld: (ask: Finished["ask"], bin: boolean) => void;
  /** The versions this window downloaded before, each as `source:entry:version`. */
  earlier: string[];
  /** The downloader's job as it was last read, for the mark of the downloads in the window's frame. */
  job: DownloadJob | null;
  /** Where the downloader puts a file, under the data folder, by the file's job id. */
  placed: Record<string, string>;
  /** The id of a stopped download a person set aside: the bar hides it and the next file may start. */
  aside: string | null;
  setAside: (job: string | null) => void;
  /**
   * The downloader's job as it was just read. A download of a site's file that ended becomes a row, once: a finished row when it completed,
   * a row of the queue with the reason when it failed, so the files behind it go on. A job set aside is forgotten once it is gone, replaced,
   * or runs again. `own` is the queue's own reading, made after its last start: only it can tell that the file in flight is gone.
   */
  seen: (job: DownloadJob | null, own?: boolean) => void;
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
  /** `url` is the model's page on its site, for the row of a file that fails; `old` are the installed files the download replaces and `then` what becomes of them. */
  enqueue: (ask: FileAsk, name: string, bytes: number, url: string | null, old?: string[], then?: OldFile) => void;
  drop: (ask: FileAsk) => void;
  retry: (ask: FileAsk) => void;
  /** Hands the next waiting file to the downloader when it is free; true when a download started. */
  pump: (job: DownloadJob | null) => Promise<boolean>;
};

const same = (a: FileAsk, b: FileAsk) => fileJobId(a) === fileJobId(b);

export const useAssets = create<State>((set, get) => {
  const kept = savedQueue();
  /** The ids of the downloads that were made rows: a download becomes a row once, whatever a person does with the row after. */
  const moved = new Set<string>(kept.moved === null ? [] : [kept.moved]);
  let loadAsk = 0;
  let starting: { row: Waiting; settled: Promise<boolean> } | null = null;
  const retired = new Set<string>(kept.aside === null ? [] : [kept.aside]);
  let driving = false;
  let first = true;
  let asideStopped = false;
  let again: ReturnType<typeof setTimeout> | undefined;
  /** Whether the downloader is to be read again: a file waits, the file the queue started is in flight, or the job last read is one the frame's mark shows and may have changed. */
  const owed = () => get().flying !== null || get().waiting.some((one) => !one.problem) || shownJob(get().job, get().aside) !== null;
  /** Starts the readings when something learnt outside the queue's own reading is to be followed. */
  const wake = () => {
    if (!driving && again === undefined && owed()) again = setTimeout(() => { void get().drive(); }, QUEUE_POLL_MS);
  };
  const patchFinished = (ask: Finished["ask"], patch: Partial<Finished>) =>
    set((state) => ({ finished: state.finished.map((one) => (fileJobId(one.ask) === fileJobId(ask) ? { ...one, ...patch } : one)) }));
  const done = async (row: Finished, acceptUnverified: boolean, installedId?: string) => {
    const version = earlierKey(row.ask);
    set((state) => ({ finished: withFinished(state.finished, { ...row, old: [] }), earlier: state.earlier.includes(version) ? state.earlier : [...state.earlier, version] }));
    await get().load();
    const { assets, phase } = get();
    if (phase !== "ready") return;
    const made = installedId === undefined ? assetOf(row.ask, assets) : assets.find((asset) => asset.id === installedId);
    if (made && row.path === null) patchFinished(row.ask, { path: made.file });
    if (row.then === "keep" || acceptUnverified || made?.verified !== true || !assetOf(row.ask, [made])) return;
    const old = oldFiles(row, assets).filter((asset) => asset.id !== made.id);
    if (row.then === "bin") {
      if (old.length > 0) get().stage(old);
    } else if (old.length > 0) {
      patchFinished(row.ask, { old: old.map((asset) => asset.id) });
    }
  };
  /** The downloader no longer has the file the queue started: it is a finished row when the library has the file, else a row that says so and can be started again. */
  const lost = async (row: Waiting) => {
    await get().load();
    const { assets, phase } = get();
    const made = phase === "ready" ? assetOf(row.ask, assets) : null;
    if (made) return done({ ask: row.ask, name: row.name, bytes: row.bytes, path: made.file, old: row.old, then: row.then }, row.ask.accept_unverified);
    set((state) => ({ waiting: withRow(state.waiting, { ...row, ran: true, problem: { code: LOST, text: null, seconds: null, keyOf: null, url: row.url } }) }));
  };
  return {
    assets: [], phase: "idle", problem: null, scanning: false, pending: [], kind: null, sort: savedSort(), opened: null, asking: null,
    staged: [], deleteProblem: null, waiting: kept.waiting, movedJob: kept.moved, flying: kept.flying, finished: kept.finished, earlier: savedEarlier(), job: null,
    flyingJob: kept.flyingJob, metadataRetries: kept.metadataRetries, cancelling: false, cancelProblem: null, cancelled: kept.cancelled,
    placed: {}, aside: kept.aside, fits: false, starts: 0, chosen: [], anchor: null, several: false, driveProblem: null,
    setSeveral: (several) => set(several ? { several } : { several, chosen: [], anchor: null }),
    choose: (chosen, anchor) => set((state) => ({ chosen, anchor: anchor === undefined ? state.anchor : anchor })),
    retryFailed: () => {
      set((state) => ({ waiting: state.waiting.map((one) => (one.problem ? { ...one, problem: null, ran: false } : one)) }));
      void get().drive();
    },
    clearFinished: () => set({ finished: [] }),
    dropFinished: (ask) => set((state) => ({ finished: state.finished.filter((one) => fileJobId(one.ask) !== fileJobId(ask)) })),
    answerOld: (ask, bin) => {
      const state = get();
      const row = state.finished.find((one) => fileJobId(one.ask) === fileJobId(ask));
      if (!row) return;
      const made = state.phase === "ready" ? assetOf(row.ask, state.assets) : null;
      if (bin && row.then === "ask" && made?.verified === true) {
        const old = oldFiles(row, state.assets).filter((asset) => asset.id !== made.id);
        if (old.length > 0) get().stage(old);
      }
      patchFinished(ask, { old: [] });
    },
    setAside: (aside) => {
      asideStopped = false;
      set({ aside });
      void get().drive();
    },
    dropCancelled: (ask) => set((state) => ({ cancelled: state.cancelled.filter((one) => !same(one.ask, ask)) })),
    cancelDownloads: async (selected, batch, consent) => {
      const snapshot = get();
      if (snapshot.cancelling) return;
      const visible = batch ? shownJob(snapshot.job, snapshot.aside) : selected;
      if (consent && (visible?.id ?? null) !== (selected?.id ?? null)) return;
      let target = batch && visible?.status === "failed" ? null : visible;
      const approved = (row: Waiting) => !row.problem && (consent === undefined || consent.has(row));
      const start = batch && starting && approved(starting.row) ? starting : null;
      const startId = start ? fileJobId(start.row.ask) : null;
      const targetFile = target?.ids[0];
      const activeWaiting = batch ? snapshot.waiting.find((one) => approved(one) && fileJobId(one.ask) === targetFile) : undefined;
      const flying = snapshot.flying;
      const activeRow = flying && fileJobId(flying.ask) === targetFile ? flying : activeWaiting;
      let owned = batch && target ? failedRow(target, activeRow) : null;
      const unsent = batch ? snapshot.waiting.filter((one) => {
        const id = fileJobId(one.ask);
        return approved(one) && id !== startId && id !== targetFile;
      }) : [];
      const unsentRows = new Set(unsent);
      set({ cancelling: true, cancelProblem: null, ...(unsent.length > 0 ? {
        waiting: snapshot.waiting.filter((one) => !unsentRows.has(one)),
        cancelled: unsent.reduce(withRow, snapshot.cancelled),
      } : {}) });
      try {
        if (start) {
          await start.settled;
          const { job, flying, flyingJob, waiting } = get();
          if (flying === start.row) {
            if (!job || job.id !== flyingJob || job.ids[0] !== startId) {
              throw new Error(`setup/cancel: no matching job for ${startId}`);
            }
            if (!target || target.id === job.id) {
              target = job;
              owned = failedRow(job, flying);
            }
          } else if (waiting.includes(start.row)) {
            set((state) => ({ waiting: state.waiting.filter((one) => one !== start.row), cancelled: withRow(state.cancelled, start.row) }));
          }
        }
        if (target && target.status !== "completed" && target.status !== "failed" && !moved.has(target.id)) {
          let stopped = !batch && target.status !== "downloading";
          if (!stopped) {
            stopped = (await api.setupCancel(target.id)).paused;
            if (!stopped) {
              const { active } = await api.setupStatus();
              get().seen(active);
              stopped = active?.id === target.id && (active.status === "paused" || active.status === "interrupted");
              if (!stopped && !moved.has(target.id)) throw new Error(`setup/cancel: paused=false (${target.id})`);
            }
          }
          if (stopped && !moved.has(target.id)) {
            retired.add(target.id);
            const { job, flying: currentFlight, flyingJob, metadataRetries, cancelled } = get();
            const latest = job?.id === target.id ? job : target;
            const id = latest.ids[0];
            const clearFlight = flyingJob === latest.id || (flyingJob === null && owned && currentFlight && same(currentFlight.ask, owned.ask));
            set((state) => ({
              cancelled: owned ? withRow(cancelled, { ...owned, problem: null, part: latest.downloaded }) : cancelled,
              waiting: activeWaiting ? state.waiting.filter((one) => one !== activeWaiting) : state.waiting,
              metadataRetries: owned && latest.phase === "metadata" && !metadataRetries.includes(id) ? [...metadataRetries, id] : metadataRetries,
              ...(job?.id === latest.id || job === null ? { job: { ...latest, status: "paused" }, aside: latest.id } : {}),
              ...(clearFlight ? { flying: null, flyingJob: null } : {}),
            }));
          }
        }
        set({ driveProblem: null });
      } catch (problem) {
        set({ cancelProblem: problem instanceof Error ? problem.message : String(problem) });
      } finally {
        set({ cancelling: false });
        void get().drive();
      }
    },
    seen: (job, own = false) => {
      if (job && retired.has(job.id)) return;
      const { job: previous, flying, flyingJob } = get();
      const id = job?.ids[0] ?? "";
      const sameFile = flying !== null && fileJobId(flying.ask) === id;
      const replaces = job && flyingJob !== null && flyingJob !== job.id;
      const resumes = replaces && sameFile && previous?.id === flyingJob &&
        (previous.status === "paused" || previous.status === "interrupted");
      if (sameFile && replaces && !resumes && !own) return;
      if (resumes) retired.add(flyingJob);
      if (job && previous?.id === job.id &&
        (job.phase === undefined || (previous.phase === "metadata" && job.status === "downloading"))) {
        job = { ...job, phase: previous.phase };
      }
      set({ job, flyingJob: resumes && job ? job.id : flyingJob });
      const mine = sameFile && (!replaces || resumes) ? flying : null;
      const landed = (patch: Partial<State>) => set((state) => ({ ...patch, movedJob: job ? job.id : state.movedJob, flying: mine ? null : state.flying, flyingJob: mine ? null : state.flyingJob }));
      if (job && job.status === "failed" && !moved.has(job.id)) {
        const row = failedRow(job, mine ?? get().waiting.find((one) => fileJobId(one.ask) === id));
        if (row) {
          moved.add(job.id);
          const { waiting, metadataRetries } = get();
          landed({ waiting: withRow(waiting, row), metadataRetries: job.phase === "metadata" && !metadataRetries.includes(id) ? [...metadataRetries, id] : metadataRetries });
          void get().drive();
        }
      } else if (job && job.status === "completed" && !moved.has(job.id)) {
        const row = finishedRow(id, mine, job, get().placed[id] ?? null);
        if (row) {
          moved.add(job.id);
          landed({ metadataRetries: get().metadataRetries.filter((file) => file !== id) });
          void done(row, mine?.ask.accept_unverified === true);
        }
      } else if (own && flying && !mine && !get().cancelling) {
        set({ flying: null, flyingJob: null });
        void lost(flying);
      }
      if (!own) wake();
      const { aside } = get();
      if (aside === null) return;
      if (!job || job.id !== aside) return set({ aside: null });
      // A download set aside while it ran is still running until its pause lands; only one seen stopped and running again was started anew.
      if (job.status !== "downloading") {
        asideStopped = true;
        // The file in flight that a person set aside is no longer followed: the files behind it start.
        if (mine) set({ flying: null, flyingJob: null });
      } else if (asideStopped) set({ aside: null });
    },
    setFits: (fits) => set({ fits }),
    load: async () => {
      const mine = ++loadAsk;
      set((state) => ({ phase: state.phase === "ready" ? "ready" : "loading", problem: null }));
      try {
        const assets = await catalog.assets();
        requireInventory(assets);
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
        requireInventory(found.assets);
        if (!Array.isArray(found.pending) || found.pending.some((id) => typeof id !== "string")) {
          throw new CatalogFailure("invalid_assets", "", {});
        }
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
    enqueue: (ask, name, bytes, url, old = [], then = "ask") => {
      set((state) => (state.waiting.some((one) => same(one.ask, ask)) ? state : { waiting: [...state.waiting, { ask, name, bytes, url, problem: null, ran: false, part: 0, old, then }] }));
      void get().drive();
    },
    drop: (ask) => set((state) => {
      const waiting = state.waiting.filter((one) => !same(one.ask, ask));
      return { waiting, driveProblem: state.flying !== null || waiting.some((one) => !one.problem) ? state.driveProblem : null };
    }),
    retry: (ask) => {
      set((state) => ({ waiting: state.waiting.map((one) => (same(one.ask, ask) ? { ...one, problem: null, ran: false } : one)) }));
      void get().drive();
    },
    drive: async () => {
      clearTimeout(again);
      again = undefined;
      // The first reading is made whatever waits: a download stopped or failed behind the window is shown in the frame.
      if (driving || get().cancelling || (!owed() && !first)) return;
      first = false;
      driving = true;
      try {
        const status = await api.setupStatus();
        if (!get().cancelling && get().driveProblem !== null) set({ driveProblem: null });
        get().seen(status.active, true);
        if (await get().pump(status.active)) set((state) => ({ starts: state.starts + 1 }));
      } catch (problem) {
        if (owed()) set({ driveProblem: problem instanceof Error ? problem.message : String(problem) });
        else console.warn("[models] the downloader's state was not read:", problem);
      }
      driving = false;
      if (owed()) again = setTimeout(() => { void get().drive(); }, QUEUE_POLL_MS);
    },
    pump: async (job) => {
      if (starting || get().cancelling || !downloaderFree(job, get().aside)) return false;
      const next = get().waiting.find((one) => !one.problem);
      if (!next) return false;
      const id = fileJobId(next.ask);
      const settled = (async () => {
        try {
          const request = get().metadataRetries.includes(id) ? api.setupDownload([id]) : catalog.install(next.ask);
          const answer = await request;
          if (get().waiting.includes(next)) get().drop(next.ask);
          if ("installed" in answer) {
            const old = next.old.filter((id) => id !== answer.installed);
            await done({ ask: next.ask, name: next.name, bytes: next.bytes, path: null, old, then: next.then }, next.ask.accept_unverified, answer.installed);
            return false;
          }
          if (moved.has(answer.download.id)) return false;
          if (answer.download.ids.includes(id)) {
            const prior = get().job;
            if (prior && prior.id !== answer.download.id) retired.add(prior.id);
            set({ flying: next, flyingJob: answer.download.id, job: answer.download, aside: null });
          } else {
            set({ flying: next, flyingJob: null });
          }
          if ("file" in answer) set((state) => ({ placed: { ...state.placed, [id]: answer.file } }));
          return true;
        } catch (problem) {
          const view = problem instanceof SetupError ? { code: problem.code, text: problem.detail, seconds: null, keyOf: null, url: next.url } : failureView(problem);
          // Another download took the downloader between the check and the start: the file keeps waiting.
          if (view.code !== "busy") set((state) => ({ waiting: state.waiting.map((one) => (one === next ? { ...one, problem: { ...view, url: view.url ?? one.url } } : one)) }));
          return false;
        }
      })();
      starting = { row: next, settled };
      try {
        return await settled;
      } finally {
        starting = null;
      }
    },
  };
});

useAssets.subscribe((state, before) => {
  if (state.waiting !== before.waiting || state.cancelled !== before.cancelled || state.movedJob !== before.movedJob || state.flying !== before.flying || state.finished !== before.finished || state.flyingJob !== before.flyingJob || state.metadataRetries !== before.metadataRetries || state.aside !== before.aside) {
    keepQueue({ waiting: state.waiting, cancelled: state.cancelled, moved: state.movedJob, flying: state.flying, finished: state.finished, flyingJob: state.flyingJob, metadataRetries: state.metadataRetries, aside: state.aside });
  }
  if (state.earlier !== before.earlier) keepEarlier(state.earlier);
  if (state.assets !== before.assets) {
    const installed = (assets: Asset[]) => assets.filter(a => a.kind === "checkpoint" && a.verified)
      .map(a => [a.sha256, a.file, a.family].join(":")).sort().join("\n");
    if (installed(state.assets) !== installed(before.assets)) {
      // Re-read the server's compatible routes, not just the downloaded files.
      // Do not switch the user's model merely because a download finished.
      void import("../create/createStore").then(({ useCreate }) => {
        if (useCreate.getState().loaded) void useCreate.getState().load();
      });
    }
  }
});
// A window that is being closed sends the deletions whose Undo is still offered, whatever screen it shows.
window.addEventListener("pagehide", () => { void useAssets.getState().flush(Infinity, true); });
void useAssets.getState().drive();

/** The installed files the marks of the site tiles go by: the library without the files being deleted; null until it is read. */
export function useOwned(): Owned {
  const assets = useAssets((s) => s.assets);
  const staged = useAssets((s) => s.staged);
  const read = useAssets((s) => s.phase === "ready");
  return useMemo(() => (read ? assets.filter((asset) => !staged.some((one) => one.asset.id === asset.id)) : null), [assets, staged, read]);
}
