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
import { nameFromPrompt, runningOf } from "./projectsLogic";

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
  /** Goes on outside any project; false, with the reason in `notice`, while its pictures are being made or a save of it is not settled. */
  leave: () => Promise<boolean>;
  /** Holds the autosave while Home's field is shown; let go, the form as it stands is saved into the open project. */
  holdSaves: (on: boolean) => void;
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
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

type CreateState = ReturnType<typeof useCreate.getState>;
const TYPED = ["steps", "guidance", "sampler", "scheduler", "raw", "aspect", "budget", "exactSize"] as const;
/** The settings and the size as the form types them: a field left empty stays empty, so it goes on following the person's defaults. */
export type Typed = Pick<CreateState, (typeof TYPED)[number]>;
/** What a project keeps of the form: the recipe for the model, the seed and the sections, and the fields as typed. */
export type ProjectForm = Snapshot & { typed?: Typed };

function typedOk(typed: unknown): boolean {
  if (!isObject(typed)) return false;
  const { steps, guidance, sampler, scheduler, raw, aspect, budget, exactSize } = typed;
  const budgetOk = budget === null || typeof budget === "number" || isText(budget);
  const sizeOk = exactSize === null || (isObject(exactSize) && typeof exactSize.width === "number" && typeof exactSize.height === "number");
  return [steps, guidance, sampler, scheduler, aspect].every(isText) && isObject(raw) && budgetOk && sizeOk;
}

/** The form a project keeps under `settings.form`: null when it keeps none, "bad" when what it keeps is not a form. */
export function formOf(settings: Record<string, unknown>): ProjectForm | null | "bad" {
  const form = settings.form;
  if (form === undefined || form === null) return null;
  if (!isObject(form)) return "bad";
  const { recipe, seedMode, prompt, negative, typed } = form;
  const model = isObject(recipe) ? recipe.model : undefined;
  // a form without `typed` is still a form: its settings come from the recipe
  if (typed !== undefined && !typedOk(typed)) return "bad";
  return isText(model) && isText(seedMode) && isText(prompt) && isText(negative) ? (form as ProjectForm) : "bad";
}

/** The form as a project keeps it; null while no model is chosen. */
export function formNow(): ProjectForm | null {
  const now = snapshot();
  if (!now) return null;
  const state = useCreate.getState();
  return { ...now, typed: Object.fromEntries(TYPED.map((field) => [field, state[field]])) as Typed };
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
// true while Home's field is shown: what is typed there is meant for a new project, not for the open one
let held = false;
// set by the store once its saver exists: saves the form as it stands after the delay
let touchForm: () => void = () => {};

export const useProjects = create<State>((set, get) => {
  const adopt = (project: Project) => {
    if (get().current?.id === project.id) set({ current: currentOf(project) });
  };
  const save = async (form: ProjectForm): Promise<SaveOutcome> => {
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
  const saver = createAutosave<ProjectForm>({ delay: AUTOSAVE_MS, save, onStatus: (status, failure) => set({ status, failure }) });
  touchForm = () => {
    if (!currentProjectId() || applying || held) return;
    const now = formNow();
    if (now) saver.touch(now);
  };
  /** True when the open project holds no change that a save left behind; else says so, and the bar under the header offers the ways out. */
  const settled = async (): Promise<boolean> => {
    const current = get().current;
    if (!current) return true;
    await saver.flush();
    const status = saver.status();
    if (status !== "conflict" && status !== "failed") return true;
    set({ notice: { key: "projects.unsavedFirst", values: { name: current.name } } });
    return false;
  };
  /** The pictures of the open project being made now: those the service counts and those this window follows. */
  const runningHere = (): number => {
    const current = get().current;
    return current ? runningOf(current.id, get().projects, useCreate.getState().tasks) : 0;
  };
  /** Goes on outside any project at once: what the project held is settled or gone. */
  const exit = async () => {
    setCurrentProjectId(null);
    remember(null);
    saver.reset(null);
    set({ current: null, conflict: null, failure: null });
    await useCreate.getState().load();
    showFirst(null);
    void usePromptHistory.getState().refresh();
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
    } else if (form.typed) {
      // the recipe gives every setting a value; the fields as typed leave what the project does not override empty
      useCreate.getState().setForm(form.typed);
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
      const now = formNow();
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
      if (!(await settled())) return false;
      const project = await attempt(() => projectsApi.open(pid));
      if (!project) return false;
      await enter(project, "apply");
      return true;
    },
    leave: async () => {
      const current = get().current;
      if (!current) return true;
      const running = runningHere();
      if (running > 0) {
        set({ notice: { key: "projects.leaveRunning", values: { name: current.name, count: running } } });
        return false;
      }
      if (!(await settled())) return false;
      await exit();
      return true;
    },
    holdSaves: (on) => {
      held = on;
      // what stays in the field when Home closes without a new project is the open project's form: saved where it shows
      if (!on) touchForm();
    },
    createProject: async (name) => {
      if (!(await settled())) return false;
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
      if (get().current?.id === pid) await exit();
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
      // while Home's field is shown the form holds text for a new project: taking the saved version would replace it
      if (saver.status() === "saved" && !held) void get().takeSaved();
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
        const kept = giveForm(project);
        const now = formNow();
        // a project that keeps no form has nothing to take: the form on screen is its first one, saved after the delay
        saver.reset(kept ? now : null);
        if (!kept && now) saver.touch(now);
      } finally {
        applying = false;
      }
    },
    saveAsNew: async () => {
      const current = get().current;
      const draft = saver.draft() ?? formNow();
      if (!current) return;
      const made = await attempt(async () => {
        const fresh = await projectsApi.create(i18n.t("projects.copyName", { name: current.name }));
        return draft ? projectsApi.save(fresh.id, { settings: { ...otherSettings, form: draft } }, fresh.revision) : fresh;
      });
      if (made) await enter(made, "saved");
    },
    exportDraft: () => {
      const current = get().current;
      const draft = saver.draft() ?? formNow();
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
