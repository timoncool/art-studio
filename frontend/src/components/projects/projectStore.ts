import { create } from "zustand";
import { api } from "../../lib/api";
import { ArtError } from "../../lib/art";
import i18n from "../../lib/i18n";
import { projectsApi, ProjectChangedError, type Board, type Project, type ProjectSort, type ProjectSummary } from "../../lib/projectsApi";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { applyRecipe, snapshot, type Snapshot } from "../create/form/actions";
import { stripComments } from "../create/prompt/syntax";
import { useSections, type Words } from "../create/sections";
import { createAutosave, type SaveOutcome, type SaveStatus } from "./autosave";
import { currentProjectId, setCurrentProjectId } from "./current";
import { usePromptHistory } from "./historyStore";
import { nameFromPrompt } from "./projectsLogic";

export const AUTOSAVE_MS = 500;
export const UNDO_MS = 8000;
const REMEMBERED_KEY = "art-studio:project";

export type Current = { id: string; name: string; revision: number; pinned: boolean; boards: Board[] };
export type Conflict = { revision: number; changedBy: string | null };
export type Undo = { words: Words; run: () => void };
/** How a project's form meets the form on screen when the project is entered. */
type Entry = "apply" | "keep" | "saved";

type State = {
  /** The project the window works in; null while it works outside any. */
  current: Current | null;
  status: SaveStatus;
  /** Why the last save failed, in the service's words. */
  failure: string | null;
  conflict: Conflict | null;
  projects: ProjectSummary[];
  total: number;
  /** The project "continue where you stopped" leads to. */
  resume: string | null;
  listed: boolean;
  listError: string | null;
  query: string;
  sort: ProjectSort;
  /** The project of the last session that did not open, said once on Home. */
  unopened: { id: string; detail: string } | null;
  /** What an action did, in the window's words. */
  notice: Words | null;
  /** Why an action was refused, in the service's words. */
  problem: string | null;
  undo: Undo | null;
  switcher: boolean;
  /** Home shows the page of all projects instead of its start. */
  page: boolean;
  /** The project whose name is being typed on the page. */
  renaming: string | null;
  boardsOpen: boolean;
  boot: () => Promise<void>;
  refresh: () => Promise<void>;
  setQuery: (query: string) => void;
  setSort: (sort: ProjectSort) => void;
  set: (patch: Partial<Pick<State, "switcher" | "page" | "renaming" | "notice" | "problem" | "unopened" | "boardsOpen">>) => void;
  /** Opens a project and gives the form its settings; false when it does not open, with the reason in `problem`. */
  open: (pid: string) => Promise<boolean>;
  /** Goes on outside any project. */
  leave: () => Promise<void>;
  /** A new project that takes the form as it stands; a name left out is numbered by the service. */
  createProject: (name?: string) => Promise<boolean>;
  /** A new project named after the prompt in the field. */
  startFromPrompt: () => Promise<boolean>;
  rename: (pid: string, name: string) => Promise<boolean>;
  pin: (pid: string, pinned: boolean) => Promise<void>;
  remove: (pid: string) => Promise<void>;
  duplicate: (pid: string) => Promise<void>;
  /** Asks for a folder and writes the project there as one file. */
  exportTo: (pid: string) => Promise<void>;
  importFrom: (path: string) => Promise<boolean>;
  /** The saved version changed elsewhere: taken at once when nothing here waits to be saved, else left to the person. */
  changedElsewhere: (revision: number, by: string | null) => void;
  takeSaved: () => Promise<void>;
  saveAsNew: () => Promise<void>;
  exportDraft: () => void;
  retrySave: () => void;
  takeBack: () => void;
  boardCreate: (name: string, works?: string[]) => Promise<void>;
  boardUpdate: (board: string, change: { name?: string; add?: string[]; remove?: string[]; order?: string[] }) => Promise<void>;
  boardDelete: (board: string) => Promise<void>;
};

const message = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));
const currentOf = (project: Project): Current => ({ id: project.id, name: project.name, revision: project.revision, pinned: project.pinned, boards: project.boards });

const remembered = (): string | null => {
  try { return localStorage.getItem(REMEMBERED_KEY); } catch { return null; }
};
function remember(pid: string | null): void {
  try {
    if (pid) localStorage.setItem(REMEMBERED_KEY, pid);
    else localStorage.removeItem(REMEMBERED_KEY);
  } catch (problem) {
    console.warn("[projects] the open project was not remembered:", problem);
  }
}

const isText = (value: unknown): value is string => typeof value === "string";

/** The form a project keeps under `settings.form`: null when it keeps none, "bad" when what it keeps is not a form. */
export function formOf(settings: Record<string, unknown>): Snapshot | null | "bad" {
  const form = settings.form;
  if (form === undefined || form === null) return null;
  if (typeof form !== "object") return "bad";
  const { recipe, seedMode, prompt, negative } = form as Record<string, unknown>;
  const model = recipe && typeof recipe === "object" ? (recipe as Record<string, unknown>).model : undefined;
  return isText(model) && isText(seedMode) && isText(prompt) && isText(negative) ? (form as Snapshot) : "bad";
}

/** The tasks the feed shows: those of the project the window works in, every task outside one. */
export function inProject<T extends { project?: string | null }>(tasks: T[], pid: string | null): T[] {
  return pid ? tasks.filter((task) => task.project === pid) : tasks;
}

let undoTimer: ReturnType<typeof setTimeout> | undefined;
let listAsk = 0;
let booting: Promise<void> | null = null;
// true while a project's own settings are being put into the form: that is no edit of the person
let applying = false;
// what the project keeps beside the form, sent back untouched with every save
let otherSettings: Record<string, unknown> = {};
// set by the store once its saver exists: saves the form as it stands after the delay
let touchForm: () => void = () => {};

export const useProjects = create<State>((set, get) => {
  const adopt = (project: Project) => {
    if (get().current?.id === project.id) set({ current: currentOf(project) });
  };
  const save = async (form: Snapshot): Promise<SaveOutcome> => {
    const current = get().current;
    if (!current) return { kind: "saved" };
    try {
      adopt(await projectsApi.save(current.id, { settings: { ...otherSettings, form } }, current.revision));
      return { kind: "saved" };
    } catch (problem) {
      if (problem instanceof ProjectChangedError) {
        set({ conflict: { revision: problem.revision, changedBy: problem.changedBy } });
        return { kind: "conflict" };
      }
      return { kind: "failed", reason: message(problem) };
    }
  };
  const saver = createAutosave<Snapshot>({ delay: AUTOSAVE_MS, save, onStatus: (status, failure) => set({ status, failure }) });
  touchForm = () => {
    if (!currentProjectId() || applying) return;
    const now = snapshot();
    if (now) saver.touch(now);
  };
  const showFirst = (pid: string | null) => {
    const first = inProject(useCreate.getState().tasks, pid)[0];
    useCreate.setState({ activeTask: first?.id ?? null, activeUnit: 0, mode: null, modePrompt: "", start: null });
  };
  /** Gives the form the project's own form; what could not be given is said and the project's settings stay as saved. */
  const giveForm = (project: Project): boolean => {
    const form = formOf(project.settings);
    if (form === null) return false;
    if (form === "bad") {
      set({ notice: { key: "projects.settingsUnreadable", values: { name: project.name } } });
      return true;
    }
    if (!applyRecipe(form.recipe, form.seedMode, { prompt: form.prompt, negative: form.negative })) {
      set({ notice: { key: "projects.modelGone", values: { name: project.name, model: form.recipe.model } } });
    }
    return true;
  };
  const enter = async (project: Project, entry: Entry) => {
    applying = true;
    try {
      setCurrentProjectId(project.id);
      remember(project.id);
      otherSettings = Object.fromEntries(Object.entries(project.settings).filter(([key]) => key !== "form"));
      set({ current: currentOf(project), conflict: null, failure: null, problem: null, unopened: null });
      saver.reset(null);
      await useCreate.getState().load();
      const kept = entry === "apply" && giveForm(project);
      showFirst(project.id);
      const now = snapshot();
      // a form the project already keeps is the saved state; a form it does not keep yet is saved after the delay
      if (kept || entry === "saved") saver.reset(now);
      else if (now) saver.touch(now);
    } finally {
      applying = false;
    }
    void usePromptHistory.getState().refresh();
    void get().refresh();
  };
  const offerUndo = (undo: Undo) => {
    clearTimeout(undoTimer);
    set({ undo });
    undoTimer = setTimeout(() => set({ undo: null }), UNDO_MS);
  };
  const attempt = async <T,>(work: () => Promise<T>): Promise<T | null> => {
    set({ problem: null, notice: null });
    try {
      return await work();
    } catch (problem) {
      set({ problem: message(problem) });
      return null;
    }
  };
  const board = async (work: (pid: string) => Promise<Project>) => {
    const pid = get().current?.id;
    if (!pid) return;
    const project = await attempt(() => work(pid));
    if (project) adopt(project);
  };
  return {
    current: null, status: "saved", failure: null, conflict: null, projects: [], total: 0, resume: null, listed: false, listError: null,
    query: "", sort: "opened", unopened: null, notice: null, problem: null, undo: null, switcher: false, page: false, renaming: null, boardsOpen: false,
    set: (patch) => set(patch),
    boot: () => {
      // asked twice at once (a development render runs effects twice), the project is opened once
      booting ??= (async () => {
        void get().refresh();
        const pid = remembered();
        if (!pid) {
          void usePromptHistory.getState().refresh();
          return;
        }
        try {
          await enter(await projectsApi.open(pid), "apply");
        } catch (problem) {
          void usePromptHistory.getState().refresh();
          if (!(problem instanceof ArtError)) {
            set({ problem: message(problem) });
            return;
          }
          // the service refused it: the next start does not try it again, and Home says why once
          remember(null);
          set({ unopened: { id: pid, detail: problem.message }, page: false });
          useStore.getState().setSection("home");
        }
      })().finally(() => { booting = null; });
      return booting;
    },
    refresh: async () => {
      const mine = ++listAsk;
      const { query, sort } = get();
      try {
        const listing = await projectsApi.list({ q: query.trim() || undefined, sort });
        if (mine === listAsk) set({ projects: listing.projects, total: listing.total, resume: listing.continue, listed: true, listError: null });
      } catch (problem) {
        if (mine === listAsk) set({ listed: true, listError: message(problem) });
      }
    },
    setQuery: (query) => {
      set({ query });
      void get().refresh();
    },
    setSort: (sort) => {
      set({ sort });
      void get().refresh();
    },
    open: async (pid) => {
      if (get().current?.id === pid) return true;
      await saver.flush();
      const project = await attempt(() => projectsApi.open(pid));
      if (!project) return false;
      await enter(project, "apply");
      return true;
    },
    leave: async () => {
      if (!get().current) return;
      await saver.flush();
      setCurrentProjectId(null);
      remember(null);
      saver.reset(null);
      set({ current: null, conflict: null, failure: null });
      await useCreate.getState().load();
      showFirst(null);
      void usePromptHistory.getState().refresh();
    },
    createProject: async (name) => {
      await saver.flush();
      const project = await attempt(() => projectsApi.create(name?.trim() || undefined));
      if (!project) return false;
      await enter(project, "keep");
      return true;
    },
    startFromPrompt: () => get().createProject(nameFromPrompt(stripComments(useCreate.getState().prompt))),
    rename: async (pid, name) => {
      const project = await attempt(() => projectsApi.patch(pid, { name }));
      if (!project) return false;
      adopt(project);
      set({ renaming: null });
      await get().refresh();
      return true;
    },
    pin: async (pid, pinned) => {
      const project = await attempt(() => projectsApi.patch(pid, { pinned }));
      if (!project) return;
      adopt(project);
      await get().refresh();
    },
    remove: async (pid) => {
      const name = get().projects.find((one) => one.id === pid)?.name ?? get().current?.name ?? pid;
      if (get().current?.id === pid) await saver.flush();
      if (!(await attempt(() => projectsApi.remove(pid)))) return;
      if (get().current?.id === pid) {
        saver.reset(null);
        await get().leave();
      }
      await get().refresh();
      offerUndo({
        words: { key: "projects.deleted", values: { name } },
        run: () => void attempt(() => projectsApi.restore(pid)).then(() => get().refresh()),
      });
    },
    duplicate: async (pid) => {
      const brought = await attempt(() => projectsApi.duplicate(pid));
      if (!brought) return;
      set({ notice: { key: "projects.duplicated", values: { name: brought.project.name, count: brought.works } } });
      await get().refresh();
    },
    exportTo: async (pid) => {
      const picked = await attempt(() => api.pickFolder());
      if (!picked?.dir) return;
      const written = await attempt(() => projectsApi.exportTo(pid, picked.dir as string));
      if (written) set({ notice: { key: "projects.exported", values: { path: written.path } } });
    },
    importFrom: async (path) => {
      const brought = await attempt(() => projectsApi.importFrom(path.trim()));
      if (!brought) return false;
      set({ notice: { key: "projects.imported", values: { name: brought.project.name, count: brought.works } } });
      await get().refresh();
      return true;
    },
    changedElsewhere: (revision, by) => {
      const current = get().current;
      if (!current || revision <= current.revision || get().conflict) return;
      if (saver.status() === "saved") void get().takeSaved();
      else set({ conflict: { revision, changedBy: by } });
    },
    takeSaved: async () => {
      const pid = get().current?.id;
      if (!pid) return;
      const project = await attempt(() => projectsApi.get(pid));
      if (!project) return;
      applying = true;
      try {
        otherSettings = Object.fromEntries(Object.entries(project.settings).filter(([key]) => key !== "form"));
        set({ current: currentOf(project), conflict: null, failure: null });
        giveForm(project);
        saver.reset(snapshot());
      } finally {
        applying = false;
      }
    },
    saveAsNew: async () => {
      const current = get().current;
      const draft = saver.draft() ?? snapshot();
      if (!current) return;
      const made = await attempt(async () => {
        const fresh = await projectsApi.create(i18n.t("projects.copyName", { name: current.name }));
        return draft ? projectsApi.save(fresh.id, { settings: { ...otherSettings, form: draft } }, fresh.revision) : fresh;
      });
      if (made) await enter(made, "saved");
    },
    exportDraft: () => {
      const current = get().current;
      const draft = saver.draft() ?? snapshot();
      if (!current || !draft) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify({ project: current.name, revision: current.revision, form: draft }, null, 2)], { type: "application/json" }));
      link.download = `${current.name}.draft.json`;
      link.click();
      URL.revokeObjectURL(link.href);
      set({ notice: { key: "projects.draftExported", values: { name: link.download } } });
    },
    retrySave: () => void saver.flush(),
    takeBack: () => {
      const undo = get().undo;
      clearTimeout(undoTimer);
      set({ undo: null });
      undo?.run();
    },
    boardCreate: (name, works = []) => board(async (pid) => (await projectsApi.boardCreate(pid, name, works)).project),
    boardUpdate: (id, change) => board((pid) => projectsApi.boardUpdate(pid, id, change)),
    boardDelete: async (id) => {
      const gone = get().current?.boards.find((one) => one.id === id);
      await board((pid) => projectsApi.boardDelete(pid, id));
      if (gone && !get().problem) offerUndo({ words: { key: "projects.boards.deleted", values: { name: gone.name } }, run: () => void get().boardCreate(gone.name, gone.works) });
    },
  };
});

const FORM_FIELDS = ["modelId", "prompt", "negative", "aspect", "count", "steps", "seed", "exactSize", "budget", "guidance", "sampler", "scheduler", "raw", "seedMode"] as const;

useCreate.subscribe((state, before) => {
  // a task just queued put its prompt into the history
  if (state.tasks[0]?.id !== before.tasks[0]?.id && state.tasks[0]?.recipe) void usePromptHistory.getState().refresh();
  if (FORM_FIELDS.some((field) => state[field] !== before[field])) touchForm();
});
useSections.subscribe(() => touchForm());
