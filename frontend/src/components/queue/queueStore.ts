import { create } from "zustand";
import { api } from "../../lib/api";
import { art, ArtError, followJob, type QueueState, type QueueTask, type QueueTaskStatus, type TaskDuplicatePatch, type ZoneBoundarySettings } from "../../lib/art";
import { errorText } from "../../lib/errorText";
import i18n from "../../lib/i18n";
import { playSend, playSfx } from "../../lib/sfx";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { askPromptFocus } from "../create/promptFocus";
import { useFeed } from "../create/feedStore";
import { withoutWorks } from "../create/feedLogic";
import type { RecallFailure } from "../create/createLogic";
import { showInLibrary } from "../library/libraryNav";
import { currentProjectId } from "../projects/current";
import { isAdvancedUpscaleRecipe, restoreUpscaleRecipe } from "../upscale/upscaleState";
import { endedBetween, livingUndo, paceWorks, placeFor, problemOf, rowsOf, startOfDay, statusesOf, UNDO_MS, type Live, type Paces, type QueueProblem, type QueueRow, type Slot, type Undo } from "./queueLogic";

/** What waits for the person's yes; a stop is asked about only when it cancels pictures that wait, since a cancelled task cannot be put back. */
export type Confirm = { kind: "discard"; id: string } | { kind: "stopAll" } | { kind: "clearAll" } | { kind: "clearErrors" } | { kind: "stop"; id: string; when: "now" | "after_current" };

const FORM_FAILS = { model: "queue.noModel", source: "queue.noSource", mode: "queue.noMode", operation: "queue.noForm" } as const;

export type LiveProgress = Live & { loadingBps?: number };

type DuplicateFields = { operation: "fill" | "edit"; prompt: string } | { operation: "refine"; settings: ZoneBoundarySettings };
type ReadStamp = { issued: number; settled: number };
type QueueSnapshot = ReadStamp & { tasks: ReadonlyMap<string, QueueTask> };
type RetryResult = { settled: number; outcome: QueueTask | null };
type RetryOrder = {
  issued: number;
  failedJobs: ReadonlyMap<number, string>;
  terminal: { copy: QueueTask; jobs: string } | null;
};
type Posting = {
  kind: "posting";
  issued: number;
  sightings: ReadonlyMap<string, number>;
  retries: ReadonlyMap<string, RetryResult>;
  // A dropped acknowledgment cannot make a pre-ack snapshot authoritative.
  evictedRetryAt: number;
};
type Tracking = {
  kind: "tracking";
  attempt: number;
  copyId: string;
  seenAt: number | null;
  readAfter: number;
  observedAt: number;
  lookup: "idle" | "needed" | "used";
} & ({ phase: "retry"; order: RetryOrder } | { phase: "unknown" | "active" | "terminal" });
const PREBIND_LIMIT = 256;

export type DuplicateDraft = {
  original: DuplicateFields;
  values: DuplicateFields;
  createdAt: number;
  operation: { kind: "idle" } | Posting | Tracking;
  problem: QueueProblem | null;
};

export const duplicateBusy = ({ operation }: DuplicateDraft): boolean =>
  operation.kind === "posting" || (operation.kind === "tracking" && operation.phase !== "terminal");

type SendAction = "repeat" | "retry" | "continue" | "duplicate";
type Dispatch = { action: SendAction; pending: boolean };

type State = {
  dispatches: ReadonlyMap<string, Dispatch>;
  tasks: QueueTask[];
  queue: QueueState | null;
  loaded: boolean;
  /** Why the queue could not be read or an order did not go through, shown on the screen until the next success. */
  problem: QueueProblem | null;
  asked: Record<string, "now" | "after_current">;
  live: LiveProgress | null;
  undo: Undo[];
  /** The pictures made since midnight; null while they are not counted or could not be. */
  today: number | null;
  /** Seconds a made picture took, read from the library for the time left of the waiting tasks. */
  paces: Paces;
  panelOpen: boolean;
  selected: string | null;
  load: () => Promise<void>;
  setPanel: (open: boolean) => void;
  select: (id: string | null) => void;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  clearFinished: () => Promise<void>;
  clearErrors: () => Promise<void>;
  clearAll: () => Promise<void>;
  stop: (id: string, when: "now" | "after_current") => Promise<void>;
  cancel: (id: string) => Promise<void>;
  move: (id: string, slot: Slot) => Promise<void>;
  top: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  restore: (id: string) => Promise<void>;
  repeat: (id: string) => Promise<void>;
  retry: (id: string) => Promise<void>;
  resumeTask: (id: string) => Promise<void>;
  discard: (id: string) => Promise<void>;
  /** What waits for the person's yes: dropping a task for good, or stopping everything now. */
  confirm: Confirm | null;
  ask: (what: Confirm | null) => void;
  stopAll: () => Promise<void>;
  /** The line shown after an order went through that has something to tell (where the queue file was written). */
  info: string | null;
  save: () => Promise<void>;
  duplicateDrafts: Map<string, DuplicateDraft>;
  editingDuplicate: string | null;
  editDuplicate: (id: string, values: DuplicateFields) => void;
  cancelDuplicate: (id: string) => void;
  duplicate: (id: string, patch?: TaskDuplicatePatch) => Promise<boolean>;
  dismiss: () => void;
  /** Runs again the read that failed: Create's when that was the problem, the queue's otherwise; the problem goes when it succeeds. */
  again: () => Promise<void>;
  open: (id: string, picture?: string) => Promise<void>;
};

let ask = 0;
let readProblem: QueueProblem | null = null;
let madeSeen = -1;
let followed: { job: string; stop: () => void } | null = null;
let seen: Map<string, QueueTaskStatus> | null = null;
let todayAsk = 0;
const measuring = new Set<string>();
const unmeasured = new Set<string>();

async function madeToday(): Promise<number> {
  const since = startOfDay(Date.now());
  let count = 0;
  let before: number | undefined;
  for (;;) {
    const page = await art.works({ limit: 200, before }, true);
    count += page.works.filter((work) => work.created_at >= since).length;
    const last = page.works[page.works.length - 1];
    if (page.next == null || !last || last.created_at < since) return count;
    before = page.next;
  }
}

/** One look at the running picture's events keeps the step and the countdown of its row; the queue's notices do the rest. */
function follow(tasks: QueueTask[], set: (patch: Partial<State>) => void): void {
  const running = tasks.flatMap((task) => task.units).find((unit) => unit.status === "running" && unit.job_id);
  if (followed && followed.job === running?.job_id) return;
  followed?.stop();
  followed = null;
  set({ live: null });
  if (!running) return;
  const job = running.job_id;
  const stop = followJob(job, (event) => {
    if (event.type === "progress") {
      useQueue.setState((state) => {
        const before = state.live?.jobId === job ? state.live : null;
        const stage = event.stage ?? before?.stage ?? null;
        const now = Date.now();
        const rate = "asset_read_bps" in event ? event.asset_read_bps : undefined;
        return { live: {
          jobId: job, stage, step: event.step ?? before?.step ?? 0, steps: event.steps ?? before?.steps ?? 0,
          eta: event.eta_s ?? null, etaAt: now, stageAt: stage === before?.stage ? before.stageAt : now,
          loadingBps: stage === "loading" && typeof rate === "number" ? rate : undefined,
        } };
      });
    } else if (event.type === "done" || event.type === "error" || event.type === "cancelled") {
      useQueue.setState((state) => state.live?.jobId === job
        ? { live: { ...state.live, eta: null, loadingBps: undefined } }
        : state);
    }
  });
  followed = { job, stop };
}

/** Ends the following of the running picture's events, when the queue is no longer watched. */
export function stopFollowing(): void {
  followed?.stop();
  followed = null;
}

/** Reads, once per work, how long a made picture took, for every waiting task that has one like its own pictures; a work that cannot be read is said once and not asked again until Try again. */
function measure(tasks: QueueTask[]): void {
  const rows = rowsOf(tasks);
  for (const row of rows.filter((one) => one.state === "waiting")) {
    const work = paceWorks(row, rows).find((one) => !unmeasured.has(one));
    if (work === undefined || work in useQueue.getState().paces || measuring.has(work)) continue;
    measuring.add(work);
    art.work(work).then(
      (read) => {
        measuring.delete(work);
        useQueue.setState((state) => ({ paces: { ...state.paces, [work]: (read.timings.steps_ms + read.timings.decode_ms) / 1000 } }));
      },
      (problem: unknown) => {
        measuring.delete(work);
        unmeasured.add(work);
        useQueue.setState({ problem: windowProblem("works_unreadable", i18n.t("queue.paceFailed", { text: errorText(problem) })) });
      },
    );
  }
}

/** The words under a notice: the task's prompt, or its operation and model when it has none. */
const noticeBody = (task: QueueTask): string =>
  task.recipe?.prompt || (task.recipe ? `${i18n.t(`queue.operation.${task.recipe.operation ?? "create"}`)} · ${task.recipe.model}` : "");

function announce(tasks: QueueTask[], previous: QueueTask[]): void {
  const ended = endedBetween(seen, tasks).filter(({ id }) => {
    const task = tasks.find((one) => one.id === id);
    if (!task) return false;
    if (!task.units.some((unit) => unit.status === "cancelled")) return true;
    const before = previous.find((one) => one.id === id);
    if (!before) return true;
    const changed = task.units.filter((unit) => !before.units.some((old) => old.job_id === unit.job_id && old.status === unit.status));
    return !changed.some((unit) => unit.status === "cancelled")
      || changed.some((unit) => unit.status === "done" || unit.status === "error");
  });
  const known = seen;
  if (known && !ended.length && tasks.some(task => !known.has(task.id) && (task.status === "queued" || task.status === "running"))) {
    playSend();
  }
  seen = statusesOf(tasks);
  for (const { id, outcome } of ended) {
    const task = tasks.find((one) => one.id === id);
    if (!task) continue;
    playSfx(outcome === "done" ? "success" : "error");
    if (document.hasFocus() || typeof Notification === "undefined" || Notification.permission !== "granted") continue;
    const made = task.units.filter((unit) => unit.status === "done").length;
    new Notification(outcome === "done" ? i18n.t("create.launch.doneTitle", { count: made }) : i18n.t("create.launch.failedTitle"), { body: noticeBody(task), tag: id });
  }
}

const problemFrom = (problem: unknown): QueueProblem =>
  problem instanceof ArtError && !problem.code.startsWith("http_")
    ? { kind: "refused", code: problem.code, text: problem.message }
    : { kind: "unreachable", code: problem instanceof ArtError ? problem.code : "unreachable", text: errorText(problem) };

const windowProblem = (code: string, text: string): QueueProblem => ({ kind: "window", code, text });

function copyOutcome(draft: DuplicateDraft, operation: Tracking, copy: QueueTask, settled: number): DuplicateDraft | null {
  if (copy.status === "done") return null;
  let problem: QueueProblem | null = null;
  if (copy.status === "cancelled") {
    problem = windowProblem("cancelled", i18n.t("queue.state.cancelled"));
  } else if (copy.status === "failed" || copy.status === "broken") {
    const reason = problemOf(copy);
    problem = reason ? { kind: "refused", ...reason } : windowProblem("task_failed", i18n.t("queue.notMadeBare"));
  }
  return { ...draft, operation: problem
    ? { ...operation, phase: "terminal", readAfter: settled }
    : { ...operation, phase: "active" }, problem };
}

const canObserve = (operation: Tracking, issued: number): boolean =>
  operation.phase !== "retry" && issued > operation.readAfter && issued > operation.observedAt;

function observeCopy(draft: DuplicateDraft, operation: Tracking, snapshot: QueueSnapshot): DuplicateDraft | null {
  if (!canObserve(operation, snapshot.issued)) return draft;
  const copy = snapshot.tasks.get(operation.copyId);
  if (copy) return copyOutcome(draft, {
    ...operation, seenAt: operation.seenAt ?? snapshot.settled, observedAt: snapshot.issued, lookup: "idle",
  }, copy, snapshot.settled);
  // A list started after a settled sighting proves absence; otherwise resolve the exact ID.
  if (operation.seenAt !== null && snapshot.issued > operation.seenAt) return null;
  if (operation.phase === "terminal" || operation.lookup !== "idle") return draft;
  return { ...draft, operation: { ...operation, phase: "unknown", lookup: "needed" } };
}

function updateDuplicates(state: State, update: (id: string, draft: DuplicateDraft) => DuplicateDraft | null) {
  let duplicateDrafts = state.duplicateDrafts;
  for (const [id, draft] of state.duplicateDrafts) {
    const next = update(id, draft);
    if (next === draft) continue;
    if (duplicateDrafts === state.duplicateDrafts) duplicateDrafts = new Map(duplicateDrafts);
    if (next) duplicateDrafts.set(id, next);
    else duplicateDrafts.delete(id);
  }
  const { editingDuplicate } = state;
  return { duplicateDrafts, editingDuplicate: editingDuplicate !== null && duplicateDrafts.has(editingDuplicate) ? editingDuplicate : null };
}

function observeDuplicates(state: State, snapshot: QueueSnapshot, accepted: boolean) {
  return updateDuplicates(state, (id, draft) => {
    if (snapshot.issued <= draft.createdAt) return draft;
    if (accepted && !snapshot.tasks.has(id)) return null;
    const { operation } = draft;
    if (operation.kind === "posting" && snapshot.issued > operation.issued && snapshot.tasks.has(id)) {
      if (operation.sightings.size === PREBIND_LIMIT) return draft;
      const sightings = new Map(operation.sightings);
      for (const copyId of snapshot.tasks.keys()) {
        if (sightings.size === PREBIND_LIMIT) break;
        if (copyId !== id && !sightings.has(copyId)) sightings.set(copyId, snapshot.settled);
      }
      if (sightings.size === operation.sightings.size) return draft;
      return { ...draft, operation: { ...operation, sightings } };
    }
    if (operation.kind !== "tracking") return draft;
    if (accepted) return observeCopy(draft, operation, snapshot);
    if (operation.seenAt === null && canObserve(operation, snapshot.issued) && snapshot.tasks.has(operation.copyId)) {
      return { ...draft, operation: { ...operation, seenAt: snapshot.settled } };
    }
    return draft;
  });
}

// A terminal read overlapping Retry can only outrank the acknowledgment if it shows the acknowledged jobs.
function retryJobs(order: RetryOrder, copy: QueueTask): string | undefined {
  if (order.failedJobs.size === 0) return;
  const jobs: string[] = [];
  for (const [index, previous] of order.failedJobs) {
    const job = copy.units.find((unit) => unit.index === index)?.job_id;
    if (!job || job === previous) return;
    jobs.push(job);
  }
  return JSON.stringify(jobs);
}

function applyRetryResult(draft: DuplicateDraft, operation: Tracking, { settled, outcome }: RetryResult): DuplicateDraft | null {
  const afterRetry = { ...operation, readAfter: Math.max(operation.readAfter, settled), lookup: "idle" } as const;
  return outcome ? copyOutcome(draft, afterRetry, outcome, afterRetry.readAfter)
    : { ...draft, operation: { ...afterRetry, phase: "unknown" }, problem: null };
}

const runningJobOf = (tasks: QueueTask[], id: string): string | undefined =>
  tasks.find((task) => task.id === id)?.units.find((unit) => unit.status === "running" && unit.job_id)?.job_id;

/** Reads Create's models and tasks again when the last read failed or never happened, or always when a task made since is wanted; a failure comes back as a problem with Create's own words. */
async function readCreate(always = false): Promise<QueueProblem | null> {
  const form = useCreate.getState();
  if (always || !form.loaded || form.loadError) await form.load();
  const { loadError } = useCreate.getState();
  return loadError ? { kind: "unreachable", code: "create_unreadable", text: loadError } : null;
}

const two = (n: number): string => String(n).padStart(2, "0");

/** A local date and time that is safe in a file name. */
const stampOf = (at: Date): string => `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;

export const useQueue = create<State>((set, get) => {
  let recallRequest = 0;
  let orderRequest = 0;
  let causalTime = 0;
  let lastAcceptedRead: ReadStamp | null = null;
  let readFailedAt = 0;
  const retryOrders = new Map<string, RetryOrder>();
  const probing = new Set<number>();
  // A cancellation can reach a running job before the window sees it start.
  const finishing = new Map<string, string>();
  /** The outcome of an order the person gave: off the Queue section the panel slides out, so it is seen where the order was given. */
  const tell = (patch: Partial<State>) => set(useStore.getState().section === "queue" ? patch : { ...patch, panelOpen: true });
  const attempt = async (order: () => Promise<unknown>): Promise<boolean> => {
    const mine = ++orderRequest;
    try {
      await order();
      if (mine === orderRequest) set({ problem: null });
      return true;
    } catch (problem) {
      if (mine === orderRequest) tell({ problem: problemFrom(problem) });
      return false;
    }
  };
  const done = async (order: () => Promise<unknown>) => {
    await attempt(order);
    await get().load();
  };
  const forgetDispatch = (id: string, expected: Dispatch) => {
    if (get().dispatches.get(id) !== expected) return;
    const dispatches = new Map(get().dispatches);
    dispatches.delete(id);
    set({ dispatches });
  };
  const receiptFor = (id: string, action: SendAction) => {
    const receipt = { action, pending: false };
    set({ dispatches: new Map(get().dispatches).set(id, receipt) });
    setTimeout(() => forgetDispatch(id, receipt), 1800);
  };
  // One POST per source while the service is accepting it. Reading the
  // refreshed queue and waiting for the GPU are not part of this lock.
  const submit = async (id: string, action: SendAction, order: () => Promise<unknown>, rejected?: () => void) => {
    if (get().dispatches.get(id)?.pending) return;
    const pending = { action, pending: true };
    set({ dispatches: new Map(get().dispatches).set(id, pending) });
    const ok = await attempt(order);
    if (!ok) rejected?.();
    if (!ok) forgetDispatch(id, pending);
    else if (get().dispatches.get(id) === pending) receiptFor(id, action);
    await get().load();
  };
  const finishRetry = (id: string, order: RetryOrder, ack: QueueTask | null) => {
    const settled = ++causalTime;
    const jobs = ack && (ack.status === "queued" || ack.status === "running") ? retryJobs(order, ack) : undefined;
    const terminal = order.terminal?.jobs === jobs ? order.terminal : null;
    const result: RetryResult = { settled, outcome: terminal?.copy ?? ack };
    retryOrders.delete(id);
    set((state) => updateDuplicates(state, (_sourceId, draft) => {
      const { operation } = draft;
      if (operation.kind === "tracking" && operation.phase === "retry" && operation.order === order) {
        return applyRetryResult(draft, operation, result);
      }
      if (operation.kind !== "posting" || order.issued <= operation.issued) return draft;
      const retries = new Map(operation.retries);
      retries.delete(id);
      retries.set(id, result);
      let { evictedRetryAt } = operation;
      if (retries.size > PREBIND_LIMIT) {
        const oldest = retries.entries().next().value;
        if (oldest) {
          retries.delete(oldest[0]);
          evictedRetryAt = oldest[1].settled;
        }
      }
      return { ...draft, operation: { ...operation, retries, evictedRetryAt } };
    }));
  };
  const probeMissingCopies = () => {
    for (const [id, draft] of get().duplicateDrafts) {
      const { operation } = draft;
      if (operation.kind !== "tracking" || operation.phase === "retry" || operation.lookup !== "needed" || probing.has(operation.attempt)) continue;
      const { attempt, copyId } = operation;
      const issued = ++causalTime;
      probing.add(attempt);
      set((state) => updateDuplicates(state, (_sourceId, current) =>
        current === draft ? { ...draft, operation: { ...operation, lookup: "used" } } : current));
      const reconcile = (resolve: (current: DuplicateDraft, tracking: Tracking) => DuplicateDraft | null) => {
        set((state) => updateDuplicates(state, (sourceId, current) => {
          const tracking = current.operation;
          return sourceId === id && tracking.kind === "tracking" && tracking.attempt === attempt && canObserve(tracking, issued)
            ? resolve(current, tracking) : current;
        }));
      };
      void art.queueTask(copyId).then(
        (copy) => {
          const settled = ++causalTime;
          reconcile((current, tracking) => copy === null ? null : copyOutcome(current, {
            ...tracking, seenAt: settled, observedAt: issued,
          }, copy, settled));
        },
        (error: unknown) => reconcile((current, tracking) => ({
          ...current, operation: { ...tracking, phase: "unknown" }, problem: { ...problemFrom(error), kind: "unreachable" },
        })),
      ).finally(() => {
        probing.delete(attempt);
        // A newer missing episode or Retry may have superseded the only in-flight read.
        probeMissingCopies();
      });
    }
  };
  const rowOf = (id: string): QueueRow | undefined => rowsOf(get().tasks, get().asked).find((row) => row.id === id);
  return {
    dispatches: new Map(), tasks: [], queue: null, loaded: false, problem: null, asked: {}, live: null, undo: [], today: null, paces: {}, panelOpen: false, selected: null,
    load: async () => {
      const mine = ask = ++causalTime;
      try {
        const { tasks, queue } = await art.queueTasks();
        const settled = ++causalTime;
        const snapshot = get().duplicateDrafts.size > 0 || retryOrders.size > 0
          ? { issued: mine, settled, tasks: new Map(tasks.map((task) => [task.id, task])) } : null;
        if (snapshot && mine === ask) {
          for (const [id, order] of retryOrders) {
            if (mine <= order.issued) continue;
            const copy = snapshot.tasks.get(id);
            if (!copy || (copy.status !== "failed" && copy.status !== "done" && copy.status !== "cancelled")) continue;
            const jobs = retryJobs(order, copy);
            if (!jobs) continue;
            order.terminal = { copy, jobs };
          }
        }
        if (mine !== ask) {
          if (snapshot) set((state) => observeDuplicates(state, snapshot, false));
          return;
        }
        const recovered = readProblem;
        const { tasks: previous, loaded } = get();
        readProblem = null;
        lastAcceptedRead = { issued: mine, settled };
        set((state) => {
          const asked = Object.fromEntries(Object.entries(state.asked).filter(([id]) => {
            const job = runningJobOf(tasks, id);
            return job && job === runningJobOf(previous, id);
          }));
          for (const [id, job] of finishing) {
            if (job === runningJobOf(tasks, id)) asked[id] ??= "after_current";
          }
          finishing.clear();
          return {
            tasks, queue, loaded: true, problem: state.problem === recovered ? null : state.problem, asked,
            ...(snapshot && observeDuplicates(state, snapshot, true)),
            selected: state.selected && tasks.some((task) => task.id === state.selected) ? state.selected : null,
            undo: livingUndo(state.undo, Date.now()),
          };
        });
        probeMissingCopies();
        follow(tasks, set);
        announce(tasks, previous);
        measure(tasks);
        const made = tasks.reduce((sum, task) => sum + task.units.filter((unit) => unit.status === "done").length, 0);
        if (loaded && made === madeSeen) return;
        madeSeen = made;
        const today = ++todayAsk;
        madeToday().then((count) => { if (today === todayAsk) set({ today: count }); }, (problem: unknown) => {
          madeSeen = -1;
          if (today === todayAsk) set({ today: null, problem: windowProblem("works_unreadable", i18n.t("queue.todayFailed", { text: errorText(problem) })) });
        });
      } catch (problem) {
        if (mine !== ask) return;
        const unread = problemFrom(problem);
        readProblem = unread;
        readFailedAt = mine;
        madeSeen = -1;
        set((state) => ({
          loaded: true, problem: unread,
          ...updateDuplicates(state, (_id, draft) => {
            const { operation } = draft;
            if (operation.kind !== "tracking" || operation.phase === "terminal" || !canObserve(operation, mine)) return draft;
            const absent = !state.tasks.some((task) => task.id === operation.copyId);
            return {
              ...draft, problem: unread,
              operation: { ...operation, phase: "unknown", lookup: absent && operation.lookup === "idle" ? "needed" : operation.lookup },
            };
          }),
        }));
        probeMissingCopies();
      }
    },
    setPanel: (panelOpen) => set({ panelOpen }),
    select: (selected) => set({ selected }),
    pause: () => done(art.queuePause),
    resume: () => done(art.queueResume),
    clearFinished: () => done(art.queueClearFinished),
    clearErrors: () => done(art.queueClearErrors),
    clearAll: () => done(art.queueClearAll),
    stop: async (id, when) => {
      const job = runningJobOf(get().tasks, id);
      set({ confirm: null });
      if (await attempt(() => art.taskStop(id, when)) && job && job === runningJobOf(get().tasks, id)) {
        set((state) => ({ asked: { ...state.asked, [id]: when } }));
      }
      await get().load();
    },
    cancel: async (id) => {
      set({ confirm: null });
      await done(async () => {
        const reply = await art.taskStop(id, "after_current");
        const job = reply.stopped?.running_finishing[0];
        if (job) finishing.set(id, job);
      });
    },
    move: (id, slot) => {
      const to = placeFor(get().tasks, id, slot, get().queue?.running != null);
      return to === null ? Promise.resolve() : done(() => art.taskMove(id, to));
    },
    top: (id) => done(() => art.taskMove(id, "top")),
    remove: async (id) => {
      if (await attempt(() => art.taskRemove(id))) set((state) => ({ undo: [...livingUndo(state.undo, Date.now()), { task: id, until: Date.now() + UNDO_MS }] }));
      await get().load();
    },
    restore: async (id) => {
      set((state) => ({ undo: state.undo.filter((one) => one.task !== id) }));
      await done(() => art.taskRestore(id));
    },
    repeat: (id) => submit(id, "repeat", () => art.taskRepeat(id)),
    retry: async (id) => {
      const { tasks, duplicateDrafts } = get();
      if (retryOrders.has(id) || get().dispatches.get(id)?.pending) return;
      const linked = [...duplicateDrafts.values()].find(({ operation }) => operation.kind === "tracking" && operation.copyId === id);
      const awaitingId = [...duplicateDrafts.values()].some(({ operation }) => operation.kind === "posting");
      if (!linked && !awaitingId) return submit(id, "retry", () => art.taskRetry(id));
      if (linked && duplicateBusy(linked)) return;
      const baseline = tasks.find((task) => task.id === id);
      const failedJobs = baseline
        ? new Map(baseline.units.filter((unit) => unit.status === "error").map((unit) => [unit.index, unit.job_id]))
        : new Map<number, string>();
      const order: RetryOrder = { issued: ++causalTime, failedJobs, terminal: null };
      retryOrders.set(id, order);
      if (linked?.operation.kind === "tracking") {
        const operation: Tracking = { ...linked.operation, phase: "retry", order };
        set((state) => updateDuplicates(state, (_sourceId, draft) => draft === linked ? { ...draft, operation } : draft));
      }
      await submit(id, "retry", async () => {
        finishRetry(id, order, await art.taskRetry(id));
      }, () => finishRetry(id, order, null));
    },
    resumeTask: (id) => submit(id, "continue", () => art.taskContinue(id)),
    discard: async (id) => {
      set({ confirm: null });
      await done(() => art.taskDiscard(id));
    },
    confirm: null,
    ask: (confirm) => set({ confirm }),
    stopAll: async () => {
      set({ confirm: null });
      await done(art.queueCancel);
    },
    info: null,
    save: async () => {
      try {
        const { dir } = await api.pickFolder();
        if (dir === null) return;
        const sep = dir.includes("\\") ? "\\" : "/";
        const saved = await art.queueSave(`${dir.endsWith(sep) ? dir : dir + sep}art-queue-${stampOf(new Date())}.json`);
        tell({ problem: null, info: i18n.t("queue.saved", { count: saved.tasks, path: saved.path }) });
      } catch (problem) {
        const said = problemFrom(problem);
        tell({ problem: said.code === "queue_file" ? windowProblem(said.code, i18n.t("queue.saveFailed", { text: said.text })) : said });
      }
    },
    dismiss: () => set({ problem: null, info: null }),
    again: async () => {
      if (get().problem?.code === "create_unreadable") {
        set({ problem: await readCreate(true) });
        return;
      }
      unmeasured.clear();
      set((state) => updateDuplicates(state, (_id, draft) => {
        const { operation } = draft;
        if (operation.kind !== "tracking" || operation.phase !== "unknown" || operation.lookup !== "used" || probing.has(operation.attempt)) return draft;
        return { ...draft, operation: { ...operation, lookup: "needed" } };
      }));
      await get().load();
      if (!readProblem) set({ problem: null });
    },
    duplicateDrafts: new Map(),
    editingDuplicate: null,
    editDuplicate: (id, values) => set((state) => {
      const draft = state.duplicateDrafts.get(id);
      if (state.editingDuplicate !== id || !draft || duplicateBusy(draft)) return state;
      return { duplicateDrafts: new Map(state.duplicateDrafts).set(id, { ...draft, values }) };
    }),
    cancelDuplicate: (id) => set((state) => {
      if (state.editingDuplicate !== id) return state;
      const draft = state.duplicateDrafts.get(id);
      // Hiding an editor does not cancel its queued or in-flight order.
      if (draft && duplicateBusy(draft)) return { editingDuplicate: null };
      const duplicateDrafts = new Map(state.duplicateDrafts);
      duplicateDrafts.delete(id);
      return { duplicateDrafts, editingDuplicate: null };
    }),
    duplicate: async (id, patch) => {
      const { tasks, duplicateDrafts, editingDuplicate } = get();
      if (!tasks.some((task) => task.id === id)) return false;
      const draft = duplicateDrafts.get(id);
      if (patch) {
        if (!draft || editingDuplicate !== id || duplicateBusy(draft)) return false;
        const operation: Posting = { kind: "posting", issued: ++causalTime, sightings: new Map(), retries: new Map(), evictedRetryAt: 0 };
        const posting = { ...draft, operation, problem: null };
        set({ duplicateDrafts: new Map(duplicateDrafts).set(id, posting) });
        let copy: Pick<QueueTask, "id">;
        try {
          copy = await art.taskDuplicate(id, patch);
        } catch (problem) {
          set((state) => updateDuplicates(state, (sourceId, current) =>
            sourceId === id && current.operation.kind === "posting" && current.operation.issued === operation.issued
              ? { ...current, operation: { kind: "idle" }, problem: problemFrom(problem) } : current));
          await get().load();
          return false;
        }
        set((state) => {
          const current = state.duplicateDrafts.get(id);
          if (!current || current.operation.kind !== "posting" || current.operation.issued !== operation.issued) return state;
          const posting = current.operation;
          const retry = retryOrders.get(copy.id);
          const tracking: Tracking = {
            kind: "tracking", attempt: posting.issued, copyId: copy.id, seenAt: posting.sightings.get(copy.id) ?? null,
            readAfter: Math.max(posting.issued, posting.evictedRetryAt), observedAt: 0, lookup: "idle", phase: "unknown",
          };
          let linked: DuplicateDraft | null = { ...current, operation: tracking };
          if (retry && retry.issued > posting.issued) {
            linked = { ...linked, operation: { ...tracking, phase: "retry", order: retry } };
          } else {
            const result = posting.retries.get(copy.id);
            if (result) linked = applyRetryResult(linked, tracking, result);
            if (linked?.operation.kind === "tracking" && lastAcceptedRead) {
              linked = observeCopy(linked, linked.operation, {
                ...lastAcceptedRead, tasks: new Map(state.tasks.map((task) => [task.id, task])),
              });
            }
            if (linked?.operation.kind === "tracking" && duplicateBusy(linked)) {
              const { operation } = linked;
              if (operation.phase === "unknown" && operation.lookup === "idle" && !state.tasks.some((task) => task.id === copy.id)) {
                linked = { ...linked, operation: { ...operation, lookup: "needed" } };
              }
              if (readProblem && canObserve(operation, readFailedAt)) linked = { ...linked, problem: readProblem };
            }
          }
          return updateDuplicates({ ...state, editingDuplicate: state.editingDuplicate === id ? null : state.editingDuplicate },
            (sourceId, saved) => sourceId === id ? linked : saved);
        });
        if (!get().dispatches.get(copy.id)?.pending) receiptFor(copy.id, "duplicate");
        probeMissingCopies();
        await get().load();
        return true;
      }
      const mine = ++recallRequest;
      if (draft) {
        tell({ editingDuplicate: id, selected: id });
        return true;
      }
      const row = rowOf(id);
      if (!row?.recipe) return false;
      const { recipe } = row;
      let fields: DuplicateFields | null = null;
      if (recipe.kind === "image_detail_zones") {
        const settings = recipe.settings;
        if (!settings || ![settings.expansion, settings.blend, settings.softness].every(Number.isInteger)) {
          tell({ problem: windowProblem("form_zone_recipe", i18n.t("queue.noForm")) });
          return false;
        }
        fields = { operation: "refine", settings };
      } else if ((row.state === "done" || row.state === "failed") && (recipe.operation === "fill" || recipe.operation === "edit")) {
        fields = { operation: recipe.operation, prompt: recipe.prompt ?? "" };
      }
      if (fields) {
        tell({
          duplicateDrafts: new Map(get().duplicateDrafts).set(id, {
            original: fields, values: fields, createdAt: ++causalTime, operation: { kind: "idle" }, problem: null,
          }),
          editingDuplicate: id, selected: id,
        });
        return true;
      }
      const advanced = isAdvancedUpscaleRecipe(recipe);
      const restore = advanced ? restoreUpscaleRecipe(recipe) : null;
      if (advanced && !restore) {
        tell({ problem: windowProblem("form_upscale_recipe", i18n.t("queue.noForm")) });
        return false;
      }
      const section = useStore.getState().section;
      const project = currentProjectId();
      const stillHere = () => mine === recallRequest && section === useStore.getState().section && project === currentProjectId();
      const unread = await readCreate();
      if (!stillHere()) return false;
      if (unread) {
        tell({ problem: unread });
        return false;
      }
      const form = useCreate.getState();
      let failure: RecallFailure | null = null;
      if (restore) {
        const hidden = () => useFeed.getState().hidden.includes(restore.workId);
        if (hidden()) failure = { why: "source" };
        else if (!form.recallUpscale(restore)) {
          const source = await art.work(restore.workId).catch(() => null);
          const current = useCreate.getState();
          if (!stillHere() || current.activeTask !== form.activeTask || current.activeUnit !== form.activeUnit) return false;
          if (hidden() || !source || !current.recallUpscale(restore, source)) failure = { why: "source" };
        }
      } else {
        failure = form.models.length === 0 && recipe.operation !== "upscale"
          ? { why: "operation", operation: recipe.operation ?? "create" } : form.recallRecipe(recipe);
      }
      if (failure) {
        tell({ problem: windowProblem(`form_${failure.why}`, i18n.t(FORM_FAILS[failure.why], { model: "model" in failure ? failure.model : "" })) });
        return false;
      }
      if (row.state === "failed" && row.operation === "create") useCreate.setState({ canvasPinned: true });
      set({ problem: null, panelOpen: false, editingDuplicate: null });
      askPromptFocus();
      useStore.getState().setSection("create");
      return true;
    },
    open: async (id, picture) => {
      const row = rowOf(id);
      const work = picture === undefined ? row?.firstWork :
        row?.units.some(unit => unit.work === picture || unit.works?.includes(picture)) ? picture : null;
      if (!work) return tell({ problem: windowProblem("result_missing", i18n.t("queue.noResult")) });
      const unread = await readCreate(true);
      if (unread) return tell({ problem: unread });
      const shown = withoutWorks(useCreate.getState().tasks, useFeed.getState().hidden);
      const task = shown.find((one) => one.units.some((unit) => unit.work === work));
      const unit = task?.units.find((one) => one.work === work);
      set({ problem: null, panelOpen: false });
      if (!task || !unit) return showInLibrary(work);
      useCreate.getState().select(task.id, unit.index);
      useStore.getState().setSection("create");
    },
  };
});
