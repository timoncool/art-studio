import { defaultWorkFormat, exportUrl } from "../../lib/workExport";
import { copyWorkImage } from "../../lib/workCopy";
import { create } from "zustand";
import { art, ArtError, nextWorkMarkGeneration, type Recipe, type Work, type WorkSummary } from "../../lib/art";
import { useCreate, type TaskView } from "./createStore";
import {
  activeAfter, extendTo, extensionOf, viewingAfter, marksToFlip, mergedTasks, NO_SELECTION, pendingOf, pick, pruned, repeatRecipe, selectAll, similarRecipe, sizeOfWork, stepsOf, summaryOf, toggle, UNDO_MS, withoutWorks,
  type Density, type Selection,
} from "./feedLogic";
import { branchedFrom, LIVE, stepHistory, type HistoryState } from "./promptHistory";
import { historyEntries } from "../projects/historyStore";
import { currentProjectVersion } from "../projects/current";
import { fromWorks } from "./taskViews";
import { useFeedSearch } from "./search/feedSearch";
import type { Words } from "./sections";

const referenceModules = import.meta.glob<{ addReference?: (work: string) => Promise<void> }>("./sections/references/actions.ts", { eager: true });
const addReference = Object.values(referenceModules)[0]?.addReference;
/** Whether the references section is part of the form: only then can a picture be taken as a reference. */
export const referencesReady = addReference !== undefined;

const DENSITY_KEY = "art-studio:create-feed-density";
const savedDensity = (): Density => {
  try {
    return localStorage.getItem(DENSITY_KEY) === "compact" ? "compact" : "comfortable";
  } catch (problem) {
    console.warn("[create] the density of the feed could not be read:", problem);
    return "comfortable";
  }
};

export type Notice = { words: Words; detail: string | null; ok?: boolean };
const detailOf = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));
const failed = (words: Words, problem: unknown): Notice => ({ words, detail: detailOf(problem) });

type GalleryOrigin = { summary: WorkSummary; opener?: HTMLButtonElement };

type FeedState = {
  density: Density;
  selection: Selection;
  /** Works taken off the feed while their deletion waits for "Undo". */
  hidden: string[];
  /** The part of `hidden` whose deletion is on its way: it can no longer be undone. */
  sent: string[];
  /** Parents the service no longer has: a lineage ends there. */
  gone: string[];
  /** The menu of a picture opened with a right click, at the pointer. */
  context: { work: string; x: number; y: number; gallery?: GalleryOrigin } | null;
  openContext: (work: string, x: number, y: number, gallery?: GalleryOrigin) => void;
  closeContext: () => void;
  notice: Notice | null;
  toggleDensity: () => void;
  pickCell: (order: string[], id: string, how: { ctrl: boolean; shift: boolean }, from?: string | null) => void;
  toggleCell: (order: string[], id: string) => void;
  extendCells: (order: string[], from: string, to: string) => void;
  selectEvery: (order: string[]) => void;
  clearSelection: () => void;
  prune: (order: string[]) => void;
  removeWorks: (works: string[]) => void;
  undoRemove: () => void;
  /** Sends the waiting deletions now. */
  flush: (keepalive?: boolean) => Promise<void>;
  markWorks: (works: string[], kind: "favorite" | "disliked") => Promise<void>;
  takeAsReference: (works: string[]) => void;
  saveWorks: (works: string[]) => Promise<void>;
  copyWork: (work: string) => Promise<void>;
  repeatStep: (work: string) => Promise<void>;
  similar: (work: string) => Promise<void>;
  /** Puts the picture on screen; a picture the feed has not loaded is read first. Null when it could not be read. */
  showWork: (work: string) => Promise<TaskView | null>;
  /** Shows the picture of a step and, for a picture made from words, gives the form its prompt and settings. */
  branchFrom: (work: string) => Promise<void>;
  /** Reads the parents of a work the feed does not know yet. */
  ensureLineage: (work: string) => Promise<void>;
  dismissNotice: () => void;
  /** Puts an older or newer prompt of the feed into the prompt field. */
  stepPrompt: (dir: "older" | "newer") => void;
  /** Puts the prompt the current one was branched from into the prompt field. */
  promptParent: () => void;
};

let timer: number | undefined;
let promptSteps: HistoryState = LIVE;
/** Counts every change of the picture on screen, so a read that comes back after the person moved on does not move the screen again. */
let selectAsk = 0;
const walking = new Set<string>();

export const useFeed = create<FeedState>((set, get) => {
  const fail = (words: Words, problem: unknown) => set({ notice: failed(words, problem) });

  const fetchWork = async (id: string, current = () => true): Promise<Work | null> => {
    try {
      return await art.work(id);
    } catch (problem) {
      if (current()) fail({ key: "create.feed.readFailed" }, problem);
      return null;
    }
  };

  /** The task that holds the work; one the feed did not load is read and added behind the others. */
  const taskOf = async (work: string, current: () => boolean) => {
    const find = () => useCreate.getState().tasks.find((task) => task.units.some((unit) => unit.work === work));
    const known = find();
    if (known) return known;
    const readGeneration = nextWorkMarkGeneration();
    const read = await fetchWork(work, current);
    if (!read || !current()) return null;
    useCreate.getState().knowMarks([read], readGeneration);
    useCreate.setState((state) => ({
      tasks: mergedTasks(state.tasks, fromWorks([summaryOf(read)])),
      lineage: { ...state.lineage, [read.id]: { parent: read.parent?.work ?? null, operation: read.operation } },
    }));
    return find() ?? null;
  };

  const queueFrom = async (work: string, recipeOf: (made: Work) => Recipe) => {
    const read = await fetchWork(work);
    if (read) await useCreate.getState().enqueue(recipeOf(read), sizeOfWork(read));
  };

  const commit = async (keepalive: boolean) => {
    window.clearTimeout(timer);
    timer = undefined;
    const works = pendingOf(get().hidden, get().sent);
    if (works.length === 0) return;
    set((state) => ({ sent: [...state.sent, ...works] }));
    const results = await Promise.allSettled(works.map((work) => art.deleteWork(work, keepalive)));
    const gone = works.filter((_, at) => results[at].status === "fulfilled");
    const refused = results.flatMap((result) => (result.status === "rejected" ? [result.reason as unknown] : []));
    useFeedSearch.getState().forget(gone);
    useCreate.setState((state) => ({
      tasks: withoutWorks(state.tasks, gone),
      lineage: Object.fromEntries(Object.entries(state.lineage).filter(([work]) => !gone.includes(work))),
      marks: Object.fromEntries(Object.entries(state.marks).filter(([work]) => !gone.includes(work))),
    }));
    set((state) => ({
      hidden: state.hidden.filter((work) => !works.includes(work)),
      sent: state.sent.filter((work) => !works.includes(work)),
      notice: refused.length ? { words: { key: "create.feed.deleteFailed", values: { count: refused.length } }, detail: detailOf(refused[0]) } : state.notice,
    }));
  };

  return {
    density: savedDensity(),
    selection: NO_SELECTION,
    hidden: [],
    sent: [],
    gone: [],
    context: null,
    openContext: (work, x, y, gallery) => set({ context: { work, x, y, gallery } }),
    closeContext: () => set({ context: null }),
    notice: null,
    toggleDensity: () => {
      const density: Density = get().density === "compact" ? "comfortable" : "compact";
      set({ density });
      try { localStorage.setItem(DENSITY_KEY, density); } catch (problem) { console.warn("[create] the density of the feed was not kept:", problem); }
    },
    pickCell: (order, id, how, from) => set((state) => ({ selection: pick(state.selection, order, id, how, from) })),
    toggleCell: (order, id) => set((state) => ({ selection: toggle(state.selection, order, id) })),
    extendCells: (order, from, to) => set((state) => ({ selection: extendTo(state.selection, order, from, to) })),
    selectEvery: (order) => set({ selection: selectAll(order) }),
    clearSelection: () => set({ selection: NO_SELECTION }),
    prune: (order) => {
      const next = pruned(get().selection, order);
      if (next !== get().selection) set({ selection: next });
    },
    removeWorks: (works) => {
      if (works.length === 0) return;
      window.clearTimeout(timer);
      const create = useCreate.getState();
      const next = activeAfter(create.tasks, { task: create.activeTask, unit: create.activeUnit }, [...get().hidden, ...works]);
      const everyGone = [...get().hidden, ...works];
      const viewing = viewingAfter(create.tasks, create.viewing, everyGone);
      if (viewing !== create.viewing) useCreate.setState({ viewing });
      if (next.moved) useCreate.setState({ activeTask: next.task, activeUnit: next.unit, followBatch: null, mode: null, modePrompt: "", held: null });
      set((state) => ({ hidden: [...new Set([...state.hidden, ...works])], notice: null }));
      timer = window.setTimeout(() => { void commit(false); }, UNDO_MS);
    },
    undoRemove: () => {
      window.clearTimeout(timer);
      timer = undefined;
      const late = get().sent.length;
      set((state) => ({
        hidden: state.sent,
        notice: late ? { words: { key: "create.feed.undoTooLate", values: { count: late } }, detail: null } : state.notice,
      }));
    },
    flush: (keepalive = false) => commit(keepalive),
    markWorks: async (works, kind) => {
      const create = useCreate.getState();
      for (const work of marksToFlip(works, create.marks, kind)) {
        await create.mark(work, kind);
        const marks = useCreate.getState().marks[work];
        if (marks && useFeedSearch.getState().open) useFeedSearch.getState().patchMarks(work, marks);
      }
      useFeedSearch.getState().reread();
    },
    takeAsReference: (works) => {
      if (!addReference) return set({ notice: { words: { key: "create.feed.referencesMissing" }, detail: null } });
      for (const work of works) void addReference(work);
    },
    saveWorks: async (works) => {
      const format = defaultWorkFormat();
      for (const work of works) {
        try {
          const answer = await fetch(exportUrl(art.fileUrl(work), format));
          if (!answer.ok) throw new Error(`${answer.status} ${answer.statusText}`);
          const blob = await answer.blob();
          const extension = extensionOf(blob.type);
          if (!blob.size || !extension || (format !== "original" && format !== extension)) {
            throw new Error(`${blob.type || "?"} · ${blob.size} B`);
          }
          const link = document.createElement("a");
          const url = URL.createObjectURL(blob);
          try {
            link.href = url;
            link.download = `${work}.${extension}`;
            document.body.append(link);
            link.click();
          } finally {
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
          }
        } catch (problem) {
          fail({ key: "create.feed.downloadFailed" }, problem);
          return;
        }
      }
    },
    copyWork: async (work) => {
      try {
        await copyWorkImage(work);
        set({ notice: { words: { key: "create.feed.copied" }, detail: null, ok: true } });
      } catch (problem) {
        fail({ key: "create.feed.copyFailed" }, problem);
      }
    },
    repeatStep: (work) => queueFrom(work, repeatRecipe),
    similar: (work) => queueFrom(work, similarRecipe),
    showWork: async (work) => {
      if (get().hidden.includes(work)) return null;
      const mine = ++selectAsk;
      const project = currentProjectVersion();
      const current = () => mine === selectAsk && currentProjectVersion() === project && !get().hidden.includes(work);
      const task = await taskOf(work, current);
      if (!task || !current()) return null;
      useCreate.getState().select(task.id, task.units.find((one) => one.work === work)?.index ?? 0);
      return task;
    },
    branchFrom: async (work) => {
      const task = await get().showWork(work);
      if (task) await useCreate.getState().recall(task.id);
    },
    ensureLineage: async (work) => {
      if (walking.has(work)) return;
      walking.add(work);
      try {
        for (let guard = 0; guard < 24; guard++) {
          const { missing } = stepsOf(work, useCreate.getState().lineage);
          if (!missing) return;
          let read: Work;
          try {
            read = await art.work(missing);
          } catch (problem) {
            if (problem instanceof ArtError && problem.code === "work_not_found") set((state) => ({ gone: [...new Set([...state.gone, missing])] }));
            else fail({ key: "create.feed.readFailed" }, problem);
            return;
          }
          useCreate.setState((state) => ({
            lineage: { ...state.lineage, [read.id]: { parent: read.parent?.work ?? null, operation: read.operation } },
            marks: { ...state.marks, [read.id]: state.marks[read.id] ?? { favorite: read.favorite, disliked: read.disliked, kept: read.kept } },
          }));
        }
      } finally {
        walking.delete(work);
      }
    },
    dismissNotice: () => set({ notice: null }),
    stepPrompt: (dir) => {
      const create = useCreate.getState();
      if (create.mode) return;
      const step = stepHistory(historyEntries(), promptSteps, create.prompt, dir);
      if (!step) return;
      promptSteps = step.state;
      create.set({ prompt: step.text });
    },
    promptParent: () => {
      const create = useCreate.getState();
      const from = branchedFrom(create.tasks, create.prompt);
      if (from) create.set({ prompt: from });
    },
  };
});

useCreate.subscribe((state, before) => {
  if (state.activeTask !== before.activeTask || state.activeUnit !== before.activeUnit) selectAsk++;
});

window.addEventListener("pagehide", () => { void useFeed.getState().flush(true); });
