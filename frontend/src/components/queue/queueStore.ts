import { create } from "zustand";
import { art, ArtError, followJob, type QueueState, type QueueTask, type QueueTaskStatus } from "../../lib/art";
import { errorText } from "../../lib/errorText";
import i18n from "../../lib/i18n";
import { playSfx } from "../../lib/sfx";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { askPromptFocus } from "../create/promptFocus";
import { endedBetween, livingUndo, placeFor, ranLong, rowsOf, startOfDay, statusesOf, UNDO_MS, type Live, type QueueRow, type Slot, type Undo } from "./queueLogic";

type State = {
  tasks: QueueTask[];
  queue: QueueState | null;
  loaded: boolean;
  /** Why the queue could not be read or an order was refused: the service's words, shown on the screen until the next success. */
  problem: string | null;
  /** The service answered and said no (the words are its own), as against not being reached at all. */
  refused: boolean;
  asked: Record<string, "now" | "after_current">;
  live: Live | null;
  undo: Undo[];
  today: number;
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
  /** Fills the Create form with the task's recipe and shows it; false (with the reason in `problem`) when it cannot. */
  duplicate: (id: string) => Promise<boolean>;
  dismiss: () => void;
  open: (id: string) => Promise<void>;
};

let ask = 0;
let readFailed = false;
let madeSeen = -1;
let followed: { job: string; stop: () => void } | null = null;
let seen: Map<string, QueueTaskStatus> | null = null;
let todayAsk = 0;

async function madeToday(): Promise<number> {
  const since = startOfDay(Date.now());
  let count = 0;
  let before: number | undefined;
  for (;;) {
    const page = await art.works({ limit: 200, before });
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
  if (!running) return set({ live: null });
  const job = running.job_id;
  const stop = followJob(job, (event) => {
    if (event.type === "progress") {
      useQueue.setState((state) => {
        const before = state.live?.jobId === job ? state.live : null;
        const stage = event.stage ?? before?.stage ?? null;
        const now = Date.now();
        return { live: { jobId: job, stage, step: event.step ?? before?.step ?? 0, steps: event.steps ?? before?.steps ?? 0, eta: event.eta_s ?? null, etaAt: now, stageAt: stage === before?.stage ? before.stageAt : now } };
      });
    }
  });
  followed = { job, stop };
}

/** The sound and the notice of a task that ran for more than a minute; the person's own stop gives neither. */
async function announce(tasks: QueueTask[]): Promise<void> {
  const ended = endedBetween(seen, tasks);
  seen = statusesOf(tasks);
  if (ended.length === 0) return;
  let jobs;
  try {
    jobs = await art.queueJobs();
  } catch (problem) {
    console.error("[ERROR] the queue's jobs were not read, so the end of a long task is not announced:", problem);
    return;
  }
  for (const { id, outcome } of ended) {
    if (!ranLong(jobs, id)) continue;
    playSfx(outcome === "done" ? "success" : "error");
    if (document.hasFocus() || typeof Notification === "undefined" || Notification.permission !== "granted") continue;
    const task = tasks.find((one) => one.id === id);
    const made = task?.units.filter((unit) => unit.status === "done").length ?? 0;
    new Notification(outcome === "done" ? i18n.t("create.launch.doneTitle", { count: made }) : i18n.t("create.launch.failedTitle"), { body: task?.recipe?.prompt ?? "", tag: id });
  }
}

export const useQueue = create<State>((set, get) => {
  const attempt = async (order: () => Promise<unknown>): Promise<boolean> => {
    try {
      await order();
      set({ problem: null });
      return true;
    } catch (problem) {
      set({ problem: errorText(problem), refused: problem instanceof ArtError });
      return false;
    }
  };
  const done = async (order: () => Promise<unknown>) => {
    await attempt(order);
    await get().load();
  };
  const rowOf = (id: string): QueueRow | undefined => rowsOf(get().tasks, get().asked).find((row) => row.id === id);
  return {
    tasks: [], queue: null, loaded: false, problem: null, refused: false, asked: {}, live: null, undo: [], today: 0, panelOpen: false, selected: null,
    load: async () => {
      const mine = ++ask;
      try {
        const { tasks, queue } = await art.queueTasks();
        if (mine !== ask) return;
        const wasFailed = readFailed;
        const firstLook = !get().loaded;
        readFailed = false;
        const settled = new Set(tasks.filter((task) => task.status !== "running" && task.status !== "queued").map((task) => task.id));
        set((state) => ({
          tasks, queue, loaded: true, problem: wasFailed ? null : state.problem,
          asked: Object.fromEntries(Object.entries(state.asked).filter(([id]) => !settled.has(id))),
          selected: state.selected && tasks.some((task) => task.id === state.selected) ? state.selected : null,
          undo: livingUndo(state.undo, Date.now()),
        }));
        follow(tasks, set);
        void announce(tasks);
        const made = tasks.reduce((sum, task) => sum + task.units.filter((unit) => unit.status === "done").length, 0);
        if (!firstLook && made === madeSeen) return;
        madeSeen = made;
        const today = ++todayAsk;
        madeToday().then((count) => { if (today === todayAsk) set({ today: count }); }, (problem: unknown) => {
          madeSeen = -1;
          console.error("[ERROR] the pictures of today were not counted:", problem);
        });
      } catch (problem) {
        if (mine !== ask) return;
        readFailed = true;
        madeSeen = -1;
        set({ loaded: true, problem: errorText(problem), refused: problem instanceof ArtError });
      }
    },
    setPanel: (panelOpen) => set({ panelOpen }),
    select: (selected) => set({ selected }),
    pause: () => done(art.queuePause),
    resume: () => done(art.queueResume),
    clearFinished: () => done(art.queueClearFinished),
    stop: async (id, when) => {
      if (await attempt(() => art.taskStop(id, when))) set((state) => ({ asked: { ...state.asked, [id]: when } }));
      await get().load();
    },
    cancel: (id) => done(() => art.taskStop(id, "after_current")),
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
    discard: (id) => done(() => art.taskDiscard(id)),
    dismiss: () => set({ problem: null }),
    duplicate: async (id) => {
      const recipe = rowOf(id)?.recipe;
      if (!recipe) return false;
      if (!useCreate.getState().loaded) await useCreate.getState().load();
      const form = useCreate.getState();
      if (form.models.length === 0 || !form.recallRecipe(recipe)) {
        set({ problem: i18n.t("queue.noForm"), refused: true });
        return false;
      }
      askPromptFocus();
      useStore.getState().setSection("create");
      return true;
    },
    open: async (id) => {
      const work = rowOf(id)?.firstWork;
      if (!work) return;
      await useCreate.getState().load();
      useCreate.getState().select(id, 0);
      useStore.getState().setSection("create");
    },
  };
});
