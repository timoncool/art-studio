import { create } from "zustand";
import { api } from "../../lib/api";
import { art, ArtError, followJob, type QueueState, type QueueTask, type QueueTaskStatus } from "../../lib/art";
import { errorText } from "../../lib/errorText";
import i18n from "../../lib/i18n";
import { playSfx } from "../../lib/sfx";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { askPromptFocus } from "../create/promptFocus";
import { useFeed } from "../create/feedStore";
import { withoutWorks } from "../create/feedLogic";
import type { RecallFailure } from "../create/createLogic";
import { showInLibrary } from "../library/libraryNav";
import { currentProjectId } from "../projects/current";
import { isAdvancedUpscaleRecipe, restoreUpscaleRecipe } from "../upscale/upscaleState";
import { endedBetween, livingUndo, paceWorks, placeFor, ranLong, rowsOf, startOfDay, startsOf, statusesOf, UNDO_MS, type Live, type Paces, type QueueProblem, type QueueRow, type Slot, type Starts, type Undo } from "./queueLogic";

/** What waits for the person's yes; a stop is asked about only when it cancels pictures that wait, since a cancelled task cannot be put back. */
export type Confirm = { kind: "discard"; id: string } | { kind: "stopAll" } | { kind: "stop"; id: string; when: "now" | "after_current" };

const FORM_FAILS = { model: "queue.noModel", source: "queue.noSource", mode: "queue.noMode", operation: "queue.noForm" } as const;

export type LiveProgress = Live & { loadingBps?: number };

type State = {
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
  /** Fills the Create form with the task's recipe and shows it; false (with the reason in `problem`) when it cannot. */
  duplicate: (id: string) => Promise<boolean>;
  dismiss: () => void;
  /** Runs again the read that failed: Create's when that was the problem, the queue's otherwise; the problem goes when it succeeds. */
  again: () => Promise<void>;
  open: (id: string) => Promise<void>;
};

let ask = 0;
let readProblem: QueueProblem | null = null;
let madeSeen = -1;
let followed: { job: string; stop: () => void } | null = null;
let seen: Map<string, QueueTaskStatus> | null = null;
let starts: Starts = new Map();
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

/** The sound and the notice of a task that was made for more than a minute; the person's own stop gives neither. */
/** The words under a notice: the task's prompt, or its operation and model when it has none. */
const noticeBody = (task: QueueTask): string =>
  task.recipe?.prompt || (task.recipe ? `${i18n.t(`queue.operation.${task.recipe.operation ?? "create"}`)} · ${task.recipe.model}` : "");

function announce(tasks: QueueTask[], previous: QueueTask[]): void {
  const now = Date.now();
  const ended = endedBetween(seen, tasks).filter(({ id }) => {
    const task = tasks.find((one) => one.id === id);
    if (!task || !ranLong(starts, task, now)) return false;
    if (!task.units.some((unit) => unit.status === "cancelled")) return true;
    const before = previous.find((one) => one.id === id);
    if (!before) return true;
    const changed = task.units.filter((unit) => !before.units.some((old) => old.job_id === unit.job_id && old.status === unit.status));
    return !changed.some((unit) => unit.status === "cancelled")
      || changed.some((unit) => unit.status === "done" || unit.status === "error");
  });
  starts = startsOf(starts, seen, tasks, now);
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

const runningJobOf = (tasks: QueueTask[], id: string): string | undefined =>
  tasks.find((task) => task.id === id)?.units.find((unit) => unit.status === "running")?.job_id;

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
  const rowOf = (id: string): QueueRow | undefined => rowsOf(get().tasks, get().asked).find((row) => row.id === id);
  return {
    tasks: [], queue: null, loaded: false, problem: null, asked: {}, live: null, undo: [], today: null, paces: {}, panelOpen: false, selected: null,
    load: async () => {
      const mine = ++ask;
      try {
        const { tasks, queue } = await art.queueTasks();
        if (mine !== ask) return;
        const recovered = readProblem;
        const { tasks: previous, loaded } = get();
        readProblem = null;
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
            selected: state.selected && tasks.some((task) => task.id === state.selected) ? state.selected : null,
            undo: livingUndo(state.undo, Date.now()),
          };
        });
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
        readProblem = problemFrom(problem);
        madeSeen = -1;
        set({ loaded: true, problem: readProblem });
      }
    },
    setPanel: (panelOpen) => set({ panelOpen }),
    select: (selected) => set({ selected }),
    pause: () => done(art.queuePause),
    resume: () => done(art.queueResume),
    clearFinished: () => done(art.queueClearFinished),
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
    repeat: (id) => done(() => art.taskRepeat(id)),
    retry: (id) => done(() => art.taskRetry(id)),
    resumeTask: (id) => done(() => art.taskContinue(id)),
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
      await get().load();
      if (!readProblem) set({ problem: null });
    },
    duplicate: async (id) => {
      const mine = ++recallRequest;
      const recipe = rowOf(id)?.recipe;
      if (!recipe) return false;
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
      if (advanced && !stillHere()) return false;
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
      set({ problem: null, panelOpen: false });
      askPromptFocus();
      useStore.getState().setSection("create");
      return true;
    },
    open: async (id) => {
      const work = rowOf(id)?.firstWork;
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
