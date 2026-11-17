import type { ParseKeys } from "i18next";
import type { QueuePlace, QueueState, QueueTask, QueueTaskStatus, QueueUnit, Recipe } from "../../lib/art";
import { remaining } from "../create/launch";
import type { Words } from "../create/sections";

export type RowState = "running" | "waiting" | "removed" | "interrupted" | "broken" | "done" | "failed" | "cancelled";

export type QueueRow = {
  id: string;
  state: RowState;
  /** What a stop asked for is on its way: the service says so for a stop "now", the window remembers a stop "after the current picture". */
  stopping: "now" | "after_current" | null;
  /** 1-based place among the waiting tasks that can be moved; null for the others. */
  place: number | null;
  count: number;
  made: number;
  failed: number;
  waiting: number;
  interrupted: number;
  operation: string;
  prompt: string;
  model: string;
  units: QueueUnit[];
  current: QueueUnit | null;
  /** Seconds left of the picture in hand as the service counted them when it said so. */
  eta: number | null;
  createdAt: number;
  /** The stable code and the service's words of what went wrong: the first failed picture, or the record that cannot be read. */
  problem: { code: string; text: string } | null;
  recipe: Recipe | null;
  /** A picture of the task the library holds: the one "open the result" shows. */
  firstWork: string | null;
};

const STATES: Record<QueueTaskStatus, RowState> = {
  running: "running", queued: "waiting", removed: "removed", interrupted: "interrupted", failed: "failed", cancelled: "cancelled", done: "done", broken: "broken",
};

const waits = (unit: QueueUnit) => unit.status === "queued" && typeof unit.position === "number";
const firstPlace = (task: QueueTask): number => Math.min(Number.POSITIVE_INFINITY, ...task.units.filter(waits).map((unit) => unit.position as number));

/** The waiting tasks that can be moved, in the order the queue runs them. */
export function movable(tasks: QueueTask[]): QueueTask[] {
  return tasks.filter((task) => task.status === "queued").sort((a, b) => firstPlace(a) - firstPlace(b));
}

function problemOf(task: QueueTask): QueueRow["problem"] {
  if (task.status === "broken") return { code: task.code ?? "task_broken", text: task.error_text ?? "" };
  const failed = task.units.find((unit) => unit.status === "error");
  return failed ? { code: failed.error ?? "error", text: failed.error_text ?? "" } : null;
}

/** A running task whose waiting pictures were all cancelled has been told to stop after the picture in hand, by whoever told it. */
const stoppedAfter = (task: QueueTask): boolean =>
  task.status === "running" && task.units.some((unit) => unit.status === "cancelled") && !task.units.some((unit) => waits(unit) || unit.status === "removed");

const GROUP: Record<RowState, number> = { running: 0, waiting: 1, interrupted: 2, broken: 2, removed: 3, done: 4, failed: 4, cancelled: 4 };

/** The rows of the screen: what is made now, what waits in the order of the queue, what needs a decision, what was taken out, then what is over, newest first. */
export function rowsOf(tasks: QueueTask[], asked: Record<string, "now" | "after_current"> = {}): QueueRow[] {
  const order = movable(tasks).map((task) => task.id);
  const rows = tasks.map((task): QueueRow => {
    const state = STATES[task.status];
    const count = (n: QueueUnit["status"]) => task.units.filter((unit) => unit.status === n).length;
    const current = task.units.find((unit) => unit.status === "running") ?? null;
    const recipe = task.recipe ?? null;
    return {
      id: task.id, state,
      stopping: state === "running" || state === "waiting" ? (task.stopping ? "now" : asked[task.id] ?? (stoppedAfter(task) ? "after_current" : null)) : null,
      place: state === "waiting" ? order.indexOf(task.id) + 1 : null,
      count: Math.max(task.count, task.units.length), made: count("done"), failed: count("error"), waiting: task.units.filter(waits).length, interrupted: count("interrupted"),
      operation: recipe?.operation ?? "create", prompt: recipe?.prompt ?? "", model: recipe?.model ?? "",
      units: task.units, current, eta: current?.eta_s ?? task.eta_s ?? null, createdAt: task.created_at ?? 0,
      problem: problemOf(task), recipe, firstWork: task.units.find((unit) => unit.work)?.work ?? null,
    };
  });
  return rows
    .map((row, at) => ({ row, at }))
    .sort((a, b) => GROUP[a.row.state] - GROUP[b.row.state] || (a.row.place ?? 0) - (b.row.place ?? 0) || b.row.createdAt - a.row.createdAt || a.at - b.at)
    .map(({ row }) => row);
}

export type Counts = { running: number; waiting: number; interrupted: number; removed: number; finished: number };

export function countsOf(rows: QueueRow[]): Counts {
  const of = (...states: RowState[]) => rows.filter((row) => states.includes(row.state)).length;
  return { running: of("running"), waiting: of("waiting"), interrupted: of("interrupted", "broken"), removed: of("removed"), finished: of("done", "failed", "cancelled") };
}

export type StopAllLosses = { pictures: number; tasks: number; jobs: number; running: "none" | "picture" | "other" };

/** A picture that stands in the queue by the service's word: waiting with a place, or taken out and parked. */
export const queued = (unit: QueueUnit): boolean => waits(unit) || unit.status === "removed";

/**
 * What `/queue/cancel` stops, from the service's own state. The service counts jobs: every picture of a task is one, and
 * training, downloads and captions wait in the same queue. So the pictures of the listed tasks are counted apart, the tasks
 * that lose them apart (a running batch's remaining pictures included), and what is left of the queue's jobs is other work.
 */
export function stopAllLosses(queue: QueueState | null, rows: QueueRow[]): StopAllLosses {
  if (!queue) return { pictures: 0, tasks: 0, jobs: 0, running: "none" };
  const running = queue.running === null ? "none" : rows.some((row) => row.units.some((unit) => unit.job_id === queue.running)) ? "picture" : "other";
  const losing = rows.filter((row) => row.units.some(queued));
  const pictures = losing.reduce((sum, row) => sum + row.units.filter(queued).length, 0);
  // `/tasks` reads the tasks before the queue's counts, so a picture that starts in between is counted on the tasks' side only
  return { pictures, tasks: losing.length, jobs: Math.max(0, queue.waiting + queue.removed - pictures), running };
}

/** The number on the rail and in the status line: the tasks that are made or wait. */
export const activeCount = (counts: Counts): number => counts.running + counts.waiting;

/** The place a task is moved to, counted among the other waiting tasks: 0 is the first of them. */
export type Slot = number;

/**
 * What the service must be told to put a task at `slot` among the other waiting tasks. The service counts waiting pictures, not tasks:
 * the number is how many other pictures stand before the task. The pictures of the task in hand stay in front of every slot, so a
 * task is never put inside the picture run that is already going. Null when the task already stands there.
 */
export function placeFor(tasks: QueueTask[], id: string, slot: Slot, inHand = false): QueuePlace | null {
  const order = movable(tasks);
  const at = order.findIndex((task) => task.id === id);
  if (at < 0) return null;
  const others = order.filter((task) => task.id !== id);
  const wanted = Math.min(Math.max(slot, 0), others.length);
  if (wanted === at) return null;
  const mine = tasks.find((task) => task.id === id)?.units.filter(waits).map((unit) => unit.position as number) ?? [];
  const entries = tasks.flatMap((task) => task.units.filter(waits).map((unit) => ({ task: task.id, running: task.status === "running", position: unit.position as number })));
  // the service counts the waiting jobs that stay when the moved ones are lifted out; a snapshot's `position` also counts the job in hand
  const after = (match: (entry: (typeof entries)[number]) => boolean): number => {
    const last = entries.filter((entry) => entry.task !== id && match(entry)).reduce((most, entry) => Math.max(most, entry.position), -1);
    if (last < 0) return 0;
    return last - (inHand ? 1 : 0) + 1 - mine.filter((position) => position < last).length;
  };
  return wanted === 0 ? after((entry) => entry.running) : after((entry) => entry.task === others[wanted - 1].id);
}

export type Action = "stopAfter" | "stopNow" | "cancel" | "up" | "down" | "top" | "remove" | "restore" | "repeat" | "duplicate" | "open" | "retry" | "continue" | "discard";

/** The operations whose recipe the Create form can take back: fill and edit have no mode there. */
const DUPLICABLE = new Set(["create", "refine", "upscale", "extend"]);

/** What can be done with a row now; an action that cannot be done is not offered. */
export function actionsOf(row: QueueRow, waiting: number): Action[] {
  const made = row.made > 0 && row.firstWork !== null;
  const again: Action[] = row.recipe ? (DUPLICABLE.has(row.operation) ? ["repeat", "duplicate"] : ["repeat"]) : [];
  switch (row.state) {
    case "running": return row.stopping === "now" ? [] : row.stopping === "after_current" ? ["stopNow"] : ["stopAfter", "stopNow"];
    case "waiting": {
      const place = row.place ?? 1;
      return [
        "cancel",
        ...(place > 1 ? (["up", "top"] as const) : []),
        ...(place < waiting ? (["down"] as const) : []),
        "remove",
      ];
    }
    case "removed": return ["restore", "cancel"];
    case "interrupted": return ["continue", "discard"];
    case "broken": return ["discard"];
    case "failed": return [...(row.failed > 0 ? ["retry" as const] : []), ...again, ...(made ? ["open" as const] : [])];
    case "done":
    case "cancelled": return [...again, ...(made ? ["open" as const] : [])];
  }
}

/** The line of a task being made: "picture 2 of 4 · step 6 of 9 · ~12 s left", or the phase it is in. */
export type Live = { jobId: string; stage: string | null; step: number; steps: number; eta: number | null; etaAt: number; stageAt: number };

const PHASES = {
  preparing: "queue.phase.preparing", waiting_card: "queue.phase.waiting_card", starting_engine: "queue.phase.starting_engine", loading: "queue.phase.loading",
  encoding: "queue.phase.encoding", sampling: "queue.phase.sampling", decoding: "queue.phase.decoding", upscaling: "queue.phase.upscaling", saving: "queue.phase.saving",
} as const satisfies Record<string, ParseKeys>;

/** The words of a phase: a picture that runs and has named no phase yet is starting; a phase the window does not know is "working", not hidden. */
export function phaseKey(stage: string | null | undefined): ParseKeys {
  if (!stage) return "queue.phase.starting";
  return stage in PHASES ? PHASES[stage as keyof typeof PHASES] : "queue.phase.working";
}

/** Seconds left of the picture in hand, counted down from when the service said so; null once the estimate is outlived or while nothing measures it. */
export function secondsLeft(row: QueueRow, live: Live | null, now: number): number | null {
  const own = live && row.current && live.jobId === row.current.job_id ? { eta: live.eta, at: live.etaAt } : null;
  const eta = own ? own.eta : row.eta;
  if (eta == null) return null;
  const left = eta - (own ? Math.max(0, now - own.at) / 1000 : 0);
  return left > 0 ? left : null;
}

/** Seconds one picture took on this machine, by made work id: the sampling and decoding the library recorded, without the model load. */
export type Paces = Record<string, number>;

const sameRun = (a: Recipe | null, b: Recipe | null): boolean =>
  a !== null && b !== null && a.model === b.model && (a.operation ?? "create") === (b.operation ?? "create")
  && a.width === b.width && a.height === b.height && a.steps === b.steps;

const madeWorks = (row: QueueRow): string[] => row.units.filter((unit) => unit.status === "done" && unit.work).map((unit) => unit.work as string);

/** The made pictures whose measured time stands for a waiting task's pictures, best first: its own, then those listed tasks made with the same model, operation, size and steps. */
export function paceWorks(row: QueueRow, rows: QueueRow[]): string[] {
  return [...madeWorks(row), ...rows.filter((other) => other.id !== row.id && sameRun(other.recipe, row.recipe)).flatMap(madeWorks)];
}

/** Seconds the waiting pictures of a task take, by the measured pace of a picture like them; null while none was measured. */
export function waitingLeft(row: QueueRow, rows: QueueRow[], paces: Paces): number | null {
  if (row.waiting === 0) return null;
  const work = paceWorks(row, rows).find((one) => paces[one] !== undefined);
  return work === undefined ? null : paces[work] * row.waiting;
}

export function runningLine(row: QueueRow, live: Live | null, now: number): Words[] {
  const mine = live && row.current && live.jobId === row.current.job_id ? live : null;
  const parts: Words[] = [];
  if (row.count > 1 && row.current) parts.push({ key: "create.launch.pictureOf", values: { index: row.current.index + 1, total: row.count } });
  const stage = mine ? mine.stage : row.current?.stage ?? null;
  if (stage === "sampling" && mine && mine.steps > 0) parts.push({ key: "create.launch.stepOfLong", values: { step: mine.step, steps: mine.steps } });
  else parts.push({ key: phaseKey(stage) });
  const left = secondsLeft(row, mine, now);
  if (left !== null) parts.push(remaining(left));
  return parts;
}

export const UNDO_MS = 8000;

export type Undo = { task: string; until: number };

/** The removals that can still be taken back. */
export const livingUndo = (list: Undo[], now: number): Undo[] => list.filter((one) => one.until > now);

export const LONG_RUN_MS = 60_000;

/** When the window first saw each task being made, in ms: the service forgets finished jobs, the window's own record is not pruned. */
export type Starts = Map<string, number>;

const OVER_OR_STOPPED = new Set<QueueTaskStatus>(["done", "failed", "cancelled", "interrupted", "broken"]);

/**
 * The starts after a look at the tasks. The first time a task is seen running it starts now (a batch that waits for another task and
 * runs again keeps its first start); one first seen already running starts at its creation, the only start the service still names.
 * A task that is over or stopped loses its start, so a retry or a continue is timed from its own start. Read `ranLong` with the
 * starts from before the look that shows the end.
 */
export function startsOf(before: Starts, was: Map<string, QueueTaskStatus> | null, tasks: QueueTask[], now: number): Starts {
  const next: Starts = new Map(before);
  for (const task of tasks) {
    if (OVER_OR_STOPPED.has(task.status)) next.delete(task.id);
    else if (task.status === "running" && !next.has(task.id)) {
      next.set(task.id, was?.get(task.id) === undefined && typeof task.created_at === "number" ? task.created_at * 1000 : now);
    }
  }
  return new Map([...next].filter(([id]) => tasks.some((task) => task.id === id)));
}

/** Whether the task has been made for longer than a minute; false when nothing says when it began. */
export function ranLong(starts: Starts, task: QueueTask, now: number): boolean {
  const from = starts.get(task.id) ?? (typeof task.created_at === "number" ? task.created_at * 1000 : null);
  return from !== null && now - from >= LONG_RUN_MS;
}

export type Ended = { id: string; outcome: "done" | "failed" };

const OVER = new Set<QueueTaskStatus>(["done", "failed"]);
const ACTIVE = new Set<QueueTaskStatus>(["running", "queued", "removed"]);

/** The tasks that ended well or badly since the last look; a stop by the person is neither, and the first look names none. */
export function endedBetween(before: Map<string, QueueTaskStatus> | null, tasks: QueueTask[]): Ended[] {
  if (!before) return [];
  return tasks
    .filter((task) => OVER.has(task.status) && (before.get(task.id) === undefined || ACTIVE.has(before.get(task.id) as QueueTaskStatus)))
    .map((task) => ({ id: task.id, outcome: task.status === "done" ? "done" : "failed" }));
}

export const statusesOf = (tasks: QueueTask[]): Map<string, QueueTaskStatus> => new Map(tasks.map((task) => [task.id, task.status]));

/** Why the queue could not be read or an order did not go through: the service said no, the service was not reached, or the window itself could not do it. */
export type QueueProblem = { kind: "refused" | "unreachable" | "window"; code: string; text: string };

/** The first second of the local day. */
export function startOfDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return Math.floor(day.getTime() / 1000);
}
