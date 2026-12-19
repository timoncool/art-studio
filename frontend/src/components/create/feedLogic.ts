import { singlePicture } from "./batch";
import type { Recipe, Size, Work, WorkSummary } from "../../lib/art";
import { pickKey } from "../../lib/keyStore";
import type { KeyLike } from "../../lib/shortcuts";
import type { Lineage, Marks } from "./createLogic";
import type { TaskView, UnitView } from "./createStore";

/** The drag type of a work: the data is the work's id. A slot of the form takes it as a reference. */
export const WORK_DRAG = "application/x-art-work";

export type Density = "comfortable" | "compact";

/** How long a deletion waits for "Undo" before the files go to the trash. */
export const UNDO_MS = 6500;

/** The hidden works whose deletion has not been sent yet: only these can still be undone. */
export const pendingOf = (hidden: string[], sent: string[]): string[] => hidden.filter((work) => !sent.includes(work));

export type CellPhase = "running" | "waiting" | "failed" | "done";
export type Cell = {
  phase: CellPhase;
  running: UnitView | null;
  /** The place in the queue of the unit that is nearest to its turn; null when nothing waits. */
  place: number | null;
  failed: number;
  done: number;
  /** The finished works of the task, in the order of its pictures. */
  works: string[];
};

/** What a feed cell (a task) shows: its live step, its place in the queue, its failures. */
export function cellOf(task: TaskView): Cell {
  const running = task.units.find((unit) => unit.status === "running") ?? null;
  const waiting = task.units.filter((unit) => unit.status === "queued");
  const places = waiting.map((unit) => unit.position).filter((place): place is number => place != null && place > 0);
  const failed = task.units.filter((unit) => unit.status === "error" || unit.status === "cancelled").length;
  const works = task.units.flatMap((unit) => (unit.status === "done" && unit.work ? [unit.work] : []));
  const phase: CellPhase = running ? "running" : waiting.length ? "waiting" : works.length === 0 && failed > 0 ? "failed" : "done";
  return { phase, running, place: places.length ? Math.min(...places) : null, failed, done: works.length, works };
}

/** The picture a cell shows: the first finished one. */
export const shownWork = (task: TaskView): string | null => task.units.find((unit) => unit.work)?.work ?? null;

const workCellId = (work: string): string => `work:${work}`;

/** While searching, active tasks lead the matching works in the order returned by the search. */
export function orderOf(tasks: TaskView[], found: WorkSummary[], hidden: readonly string[], searching: boolean): string[] {
  if (!searching) return tasks.map((task) => task.id);

  const order: string[] = [];
  const seen = new Set(hidden);
  for (const task of tasks) {
    if (!task.units.some((unit) => unit.status === "running" || unit.status === "queued")) continue;
    order.push(task.id);
    const work = shownWork(task);
    if (work !== null) seen.add(work);
  }
  for (const { id } of found) {
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(workCellId(id));
  }
  return order;
}

export type Selection = { cells: string[]; anchor: string | null };
export const NO_SELECTION: Selection = { cells: [], anchor: null };

const rangeOf = (order: string[], from: string, to: string): string[] => {
  const a = order.indexOf(from);
  const b = order.indexOf(to);
  if (a < 0 || b < 0) return [to];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
};

const inOrder = (order: string[], cells: Iterable<string>): string[] => {
  const wanted = new Set(cells);
  return order.filter((id) => wanted.has(id));
};

/** Adds or takes away one cell. */
export function toggle(selection: Selection, order: string[], id: string): Selection {
  const has = selection.cells.includes(id);
  return { cells: inOrder(order, has ? selection.cells.filter((one) => one !== id) : [...selection.cells, id]), anchor: id };
}

/**
 * A click with modifiers: Shift takes the range from the anchor (with Ctrl it is added to what is selected),
 * Ctrl or Meta toggles one cell. Without the anchor the range starts at `from`
 * (the focused cell before the click), as Shift+arrows do; with neither, a Shift click takes the one cell.
 */
export function pick(selection: Selection, order: string[], id: string, how: { ctrl: boolean; shift: boolean }, from: string | null = null): Selection {
  const start = selection.anchor && order.includes(selection.anchor) ? selection.anchor : from && order.includes(from) ? from : null;
  if (how.shift && start) {
    const range = rangeOf(order, start, id);
    return { cells: inOrder(order, how.ctrl ? [...selection.cells, ...range] : range), anchor: start };
  }
  if (how.shift || how.ctrl) return toggle(selection, order, id);
  return { cells: [id], anchor: id };
}

/** The selection that moving the focus with Shift makes: the range from the anchor to the new place. */
export function extendTo(selection: Selection, order: string[], from: string, to: string): Selection {
  const anchor = selection.anchor && order.includes(selection.anchor) ? selection.anchor : from;
  return { cells: rangeOf(order, anchor, to), anchor };
}

export const selectAll = (order: string[]): Selection => ({ cells: [...order], anchor: order[0] ?? null });

/** The selection without the cells the feed no longer has. */
export function pruned(selection: Selection, order: string[]): Selection {
  const cells = inOrder(order, selection.cells);
  if (cells.length === selection.cells.length && (selection.anchor === null || order.includes(selection.anchor))) return selection;
  return { cells, anchor: selection.anchor && order.includes(selection.anchor) ? selection.anchor : cells[0] ?? null };
}

export type FeedKey =
  | { do: "focus"; id: string; extend: boolean }
  | { do: "toggle"; id: string }
  | { do: "open"; id: string }
  | { do: "remove" }
  | { do: "item"; item: KeyedItem; id: string }
  | { do: "all" }
  | { do: "clear" };

/** The keys of the feed that act on the picture of the focused cell. */
export type KeyedItem = "upscale" | "similar" | "edit";

/** What a key does in the feed, by the keys the table holds now: the cells are walked, marked and opened; Shift extends a walk. */
export function feedKey(order: string[], focus: string | null, event: KeyLike, hasSelection: boolean): FeedKey | null {
  if (order.length === 0) return null;
  const at = focus ? order.indexOf(focus) : -1;
  const current = at >= 0 ? order[at] : order[0];
  const hit = pickKey(event, FEED_KEYS, FEED_LOOSE);
  if (hit === null) return null;
  switch (hit.id) {
    case "create-upscale": return { do: "item", item: "upscale", id: current };
    case "create-vary": return { do: "item", item: "similar", id: current };
    case "feed-to-canvas": return { do: "item", item: "edit", id: current };
    case "feed-next": return { do: "focus", id: order[Math.min(order.length - 1, at + 1)], extend: hit.extend };
    case "feed-prev": return { do: "focus", id: order[Math.max(0, at - 1)], extend: hit.extend };
    case "feed-first": return { do: "focus", id: order[0], extend: hit.extend };
    case "feed-last": return { do: "focus", id: order[order.length - 1], extend: hit.extend };
    case "feed-mark": return { do: "toggle", id: current };
    case "feed-open": return { do: "open", id: current };
    case "feed-delete": return { do: "remove" };
    case "feed-clear-selection": return hasSelection ? { do: "clear" } : null;
    default: return { do: "all" };
  }
}

const FEED_KEYS: readonly string[] = ["create-upscale", "create-vary", "feed-to-canvas", "feed-next", "feed-prev", "feed-mark", "feed-open", "feed-delete", "feed-first", "feed-last", "feed-clear-selection", "feed-select-all"];
const FEED_LOOSE: readonly string[] = ["feed-next", "feed-prev", "feed-mark", "feed-open", "feed-delete", "feed-first", "feed-last"];

/** The finished works of the selected cells, in the feed's order. */
export function worksOf(tasks: TaskView[], cells: string[], found: WorkSummary[] = []): string[] {
  const wanted = new Set(cells);
  const works = new Set(tasks.filter((task) => wanted.has(task.id)).flatMap((task) => cellOf(task).works));
  for (const { id } of found) {
    if (wanted.has(workCellId(id))) works.add(id);
  }
  return [...works];
}

/** The tasks without the given works; a task left without pictures goes too. Pictures keep their indexes. */
export function withoutWorks(tasks: TaskView[], works: Iterable<string>): TaskView[] {
  const gone = new Set(works);
  if (gone.size === 0) return tasks;
  return tasks
    .map((task) => (task.units.some((unit) => unit.work && gone.has(unit.work)) ? { ...task, units: task.units.filter((unit) => !(unit.work && gone.has(unit.work))) } : task))
    .filter((task) => task.units.length > 0);
}

export type BatchId = "like" | "dislike" | "reference" | "download" | "remove";
export type Availability = { enabled: boolean; reason: string | null };
export type BatchItem = { id: BatchId } & Availability;

/** The buttons of the bar over the feed for `count` finished pictures selected. */
export function batchFor(count: number, referencesReady: boolean): BatchItem[] {
  const empty = count === 0 ? "create.feed.nothingFinished" : null;
  const on = (id: BatchId, reason: string | null = null): BatchItem => ({ id, enabled: !(empty ?? reason), reason: empty ?? reason });
  return [on("like"), on("dislike"), on("reference", referencesReady ? null : "create.feed.referencesMissing"), on("download"), on("remove")];
}

/** The works a batch like or dislike has to flip: all of them when none has the mark, else the ones that lack it; all off when all have it. */
export function marksToFlip(works: string[], marks: Record<string, Marks>, kind: keyof Marks): string[] {
  const has = (work: string) => !!marks[work]?.[kind];
  return works.every(has) ? works : works.filter((work) => !has(work));
}

export type MenuGroupId = "continue" | "use" | "repeat" | "other";
export type MenuItemId =
  | "edit" | "newProject" | "upscale" | "extend" | "reference" | "zones" | "control" | "template" | "similar" | "prompt" | "promptOnly" | "seed" | "size"
  | "compare" | "gallery" | "open" | "download" | "remove";
export type MenuItem = { id: MenuItemId } & Availability;
export type MenuGroup = { id: MenuGroupId; items: MenuItem[] };

/** The menu of a picture in groups. What cannot be done stays in its place, dimmed with the reason. */
export function menuFor(facts: { canUpscale: boolean; canExtend: boolean; referencesReady: boolean; fromWords: boolean; sizeKnown: boolean; canEdit?: boolean; canZones?: boolean }): MenuGroup[] {
  const item = (id: MenuItemId, reason: string | null = null): MenuItem => ({ id, enabled: reason === null, reason });
  const zones = facts.canZones === undefined ? "create.soon" : facts.canZones ? null : "zones.modelMissing";
  return [
    {
      id: "continue",
      items: [
        item("edit", facts.canEdit === undefined ? "create.feed.stage5" : facts.canEdit ? null : "canvas.unavailable"),
        item("zones", zones),
        item("newProject", "create.feed.stage5"),
        item("upscale", facts.canUpscale ? null : "create.modelCant"), item("extend", facts.canExtend ? null : "create.modelCant"),
      ],
    },
    { id: "use", items: [item("reference", facts.referencesReady ? null : "create.feed.referencesMissing"), item("control", "create.feed.stage6"), item("template", "create.soon")] },
    {
      id: "repeat",
      items: [
        item("similar"), item("prompt", facts.fromWords ? null : "create.feed.notFromWords"),
        item("promptOnly", facts.fromWords ? null : "create.feed.notFromWords"), item("seed"), item("size", facts.sizeKnown ? null : "create.feed.sizeUnknown"),
      ],
    },
    { id: "other", items: [item("compare", "create.soon"), item("gallery"), item("open"), item("download"), item("remove")] },
  ];
}

/** The picture and the batch on screen once some works are gone: the same ones when they are untouched, else the first that is left. */
export function activeAfter(tasks: TaskView[], active: { task: string | null; unit: number }, gone: Iterable<string>): { task: string | null; unit: number; moved: boolean } {
  const wanted = new Set(gone);
  const shown = tasks.find((one) => one.id === active.task);
  const unit = shown?.units.find((one) => one.index === active.unit) ?? shown?.units[0];
  if (!unit?.work || !wanted.has(unit.work)) return { ...active, moved: false };
  const left = withoutWorks(tasks, wanted);
  const same = left.find((one) => one.id === active.task) ?? left[0];
  return { task: same?.id ?? null, unit: same?.units[0].index ?? 0, moved: true };
}

/** The picture the viewer shows once some works are gone: the same one when it stays, else the next of its task, else the previous, else none. */
export function viewingAfter(tasks: TaskView[], viewing: string | null, gone: Iterable<string>): string | null {
  const wanted = new Set(gone);
  if (!viewing || !wanted.has(viewing)) return viewing;
  const task = tasks.find((one) => one.units.some((unit) => unit.work === viewing));
  if (!task) return null;
  const works = task.units.flatMap((unit) => (unit.work ? [unit.work] : []));
  const at = works.indexOf(viewing);
  return works.slice(at + 1).find((work) => !wanted.has(work)) ?? works.slice(0, at).reverse().find((work) => !wanted.has(work)) ?? null;
}

const FORMATS: Record<string, string> = { "image/jph": "jph", "image/jxl": "jxl", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif" };

/** The file extension of a picture from the type the service sent it with; null for a type that is not a known picture. */
export const extensionOf = (type: string): string | null => FORMATS[type.split(";")[0].trim().toLowerCase()] ?? null;

export type Step = { work: string; operation: string };

/** The steps that led to a work, oldest first, from the parent links known; `missing` is the parent that is not known yet. */
export function stepsOf(work: string, lineage: Record<string, Lineage>): { steps: Step[]; missing: string | null } {
  const steps: Step[] = [];
  const seen = new Set<string>();
  let at: string | null = work;
  while (at) {
    const known: Lineage | undefined = lineage[at];
    if (!known) return { steps, missing: at };
    if (seen.has(at)) break;
    seen.add(at);
    steps.unshift({ work: at, operation: known.operation });
    at = known.parent;
  }
  return { steps, missing: null };
}

/** The recipe that makes the step again: its own seed, one picture. */
export function repeatRecipe(work: Work): Recipe {
  const recipe = singlePicture(work.recipe);
  if ("kind" in recipe && recipe.kind === "region_edit") delete recipe.seed;
  else recipe.seed = work.origin.seed;
  return recipe;
}

/** The recipe of a similar picture: the same prompt and settings, a new seed. */
export const similarRecipe = (work: Work): Recipe => ({ ...singlePicture(work.recipe), seed: undefined });

export const sizeOfWork = (work: Work): Size => ({ width: work.width, height: work.height });

/** The line of the feed for a work read whole, for a work the feed has not loaded. */
export const summaryOf = (work: Work): WorkSummary => ({
  id: work.id, created_at: work.created_at, width: work.width, height: work.height, prompt: work.prompt, operation: work.operation as WorkSummary["operation"],
  model: work.recipe.model, seed: work.origin.seed, parent: work.parent?.work ?? null, task: work.task ?? null, favorite: work.favorite, disliked: work.disliked, kept: work.kept,
});

/** Puts the units of tasks read from works into the tasks the feed has: a known task takes the pictures it lacks, an unknown one is added behind. */
export function mergedTasks(have: TaskView[], extra: TaskView[]): TaskView[] {
  const next = have.map((task) => ({ ...task, units: [...task.units] }));
  for (const task of extra) {
    const same = next.find((one) => one.id === task.id);
    if (!same) { next.push(task); continue; }
    for (const unit of task.units) {
      if (unit.work && !same.units.some((one) => one.work === unit.work)) same.units.push({ ...unit, index: Math.max(-1, ...same.units.map((one) => one.index)) + 1 });
    }
  }
  return next;
}
