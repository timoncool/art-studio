import { create } from "zustand";
import { api } from "../../lib/api";
import { ArtError } from "../../lib/art";
import { codedText } from "../../lib/errorText";
import i18n from "../../lib/i18n";
import { JOBS_CHANGED, QUEUE_CHANGED, WORKS_CHANGED, type ChangeNotice } from "../../lib/mcpBridge";
import { projectsApi, ProjectChangedError, type Board, type Project, type ProjectSort, type ProjectSummary } from "../../lib/projectsApi";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { applyRecipe, snapshot, type Snapshot } from "../create/form/actions";
import { stripComments } from "../create/prompt/syntax";
import { useSections, type Words } from "../create/sections";
import { createAutosave, type SaveOutcome, type SaveStatus } from "./autosave";
import { currentProjectId, setCurrentProjectId } from "./current";
import { usePromptHistory } from "./historyStore";
import { lowered, nameFromPrompt, runningOf, settledByProject } from "./projectsLogic";

export const AUTOSAVE_MS = 500;
export const UNDO_MS = 8000;
const REMEMBERED_KEY = "art-studio:project";

export type Current = { id: string; name: string; revision: number; pinned: boolean; boards: Board[] };
export type Conflict = { revision: number; changedBy: string | null };
export type Undo = { words: Words; run: () => void };
export type Lost = { name: string; revision: number; detail: string; draft: ProjectForm | null };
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
  /** Asks again what `problem` refused; null when there is nothing to ask again. */
  again: (() => void) | null;
  undo: Undo | null;
  /** The project the window had to leave because it is gone or cannot be written, with the draft it did not keep. */
  lost: Lost | null;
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
  set: (patch: Partial<Pick<State, "switcher" | "page" | "renaming" | "notice" | "problem" | "again" | "unopened" | "boardsOpen" | "lost">>) => void;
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
  /** Hands the draft a save of the open project left behind to a download. */
  exportDraft: () => void;
  /** Hands the draft of the project the window had to leave to a download. */
  exportLost: () => void;
  /** Goes on outside a project whose save failed, keeping its draft in `lost`; false while its pictures are being made. */
  leaveUnsaved: () => Promise<boolean>;
  retrySave: () => void;
  takeBack: () => void;
  /** False when the service refused it, with the reason in `problem`. */
  boardCreate: (name: string, works?: string[]) => Promise<boolean>;
  boardUpdate: (board: string, change: { name?: string; add?: string[]; remove?: string[]; order?: string[] }) => Promise<boolean>;
  boardDelete: (board: string) => Promise<void>;
  /** Opens a project, then its boards. */
  openBoards: (pid: string) => Promise<void>;
};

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
/** The service no longer holds the project: deleted elsewhere, or its folder removed. */
const gone = (problem: unknown): boolean => problem instanceof ArtError && problem.code === "project_not_found";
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
// a newer saved version of the open project that arrived while Home held the saves
let heldElsewhere: { pid: string; revision: number } | null = null;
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
      // awaited, so a switch that flushed this save starts only once the window is out of the gone project
      if (gone(problem)) await lose(codedText(problem));
      return { kind: "failed", reason: codedText(problem) };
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
  /** Leaves a project that cannot keep the form any more; its draft stays in `lost` until the person lets it go. */
  const lose = async (detail: string) => {
    const current = get().current;
    if (!current) return;
    set({ lost: { name: current.name, revision: current.revision, detail, draft: saver.draft() ?? formNow() } });
    await exit();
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
  const handDraft = (from: { name: string; revision: number; draft: ProjectForm }) => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ project: from.name, revision: from.revision, form: from.draft }, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${from.name}.draft.json`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    // the window cannot see whether the download was written: the person is asked to look before the draft is let go
    set({ notice: { key: "projects.draftHanded", values: { name: link.download } } });
  };
  const offerUndo = (undo: Undo) => {
    clearTimeout(undoTimer);
    set({ undo });
    undoTimer = setTimeout(() => set({ undo: null }), UNDO_MS);
  };
  /** Runs one ask of the service; a refusal is said in `problem` with its code, and `again` asks it once more. */
  const attempt = async <T,>(work: () => Promise<T>, again: (() => void) | null): Promise<T | null> => {
    set({ problem: null, again: null, notice: null });
    try {
      return await work();
    } catch (problem) {
      set({ problem: codedText(problem), again });
      return null;
    }
  };
  const board = async (work: (pid: string) => Promise<Project>, again: () => void): Promise<boolean> => {
    const pid = get().current?.id;
    if (!pid) return false;
    const project = await attempt(() => work(pid), again);
    if (project) adopt(project);
    return !!project;
  };
  return {
    current: null, status: "saved", failure: null, conflict: null, projects: [], total: 0, resume: null, listed: false, listError: null,
    query: "", sort: "opened", unopened: null, notice: null, problem: null, again: null, undo: null, lost: null, switcher: false, page: false, renaming: null, boardsOpen: false,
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
            set({ problem: codedText(problem), again: () => void get().open(pid) });
            return;
          }
          // the service refused it: the next start does not try it again, and Home says why once
          remember(null);
          set({ unopened: { id: pid, detail: codedText(problem) }, page: false });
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
        if (mine === listAsk) set({ listed: true, listError: codedText(problem) });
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
      const project = await attempt(() => projectsApi.open(pid), () => void get().open(pid));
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
      if (get().current) await exit();
      return true;
    },
    holdSaves: (on) => {
      held = on;
      if (on) return;
      const waiting = heldElsewhere;
      heldElsewhere = null;
      // what stays in the field when Home closes without a new project is the open project's form: saved where it shows
      touchForm();
      const current = get().current;
      if (!waiting || current?.id !== waiting.pid || waiting.revision <= current.revision) return;
      // nothing typed on Home differs from what was saved: the newer saved version is simply taken; a difference is
      // sent on the old revision and the service's refusal raises the conflict bar
      if (saver.status() === "saved") void get().takeSaved();
    },
    createProject: async (name) => {
      if (!(await settled())) return false;
      const project = await attempt(() => projectsApi.create(name?.trim() || undefined), () => void get().createProject(name));
      if (!project) return false;
      await enter(project, "keep");
      return true;
    },
    startFromPrompt: () => get().createProject(nameFromPrompt(stripComments(useCreate.getState().prompt))),
    rename: async (pid, name) => {
      const project = await attempt(() => projectsApi.patch(pid, { name }), () => void get().rename(pid, name));
      if (!project) return false;
      adopt(project);
      set({ renaming: null });
      await get().refresh();
      return true;
    },
    pin: async (pid, pinned) => {
      const project = await attempt(() => projectsApi.patch(pid, { pinned }), () => void get().pin(pid, pinned));
      if (!project) return;
      adopt(project);
      await get().refresh();
    },
    remove: async (pid) => {
      const name = get().projects.find((one) => one.id === pid)?.name ?? get().current?.name ?? pid;
      if (get().current?.id === pid) await saver.flush();
      if (!(await attempt(() => projectsApi.remove(pid), () => void get().remove(pid)))) return;
      if (get().current?.id === pid) await exit();
      await get().refresh();
      offerUndo({
        words: { key: "projects.deleted", values: { name } },
        run: function restore() { void attempt(() => projectsApi.restore(pid), restore).then(() => get().refresh()); },
      });
    },
    duplicate: async (pid) => {
      const brought = await attempt(() => projectsApi.duplicate(pid), () => void get().duplicate(pid));
      if (!brought) return;
      set({ notice: { key: "projects.duplicated", values: { name: brought.project.name, count: brought.works } } });
      await get().refresh();
    },
    exportTo: async (pid) => {
      const again = () => void get().exportTo(pid);
      const picked = await attempt(() => api.pickFolder(), again);
      if (!picked?.dir) return;
      const written = await attempt(() => projectsApi.exportTo(pid, picked.dir as string), again);
      if (written) set({ notice: { key: "projects.exported", values: { path: written.path } } });
    },
    importFrom: async (path) => {
      const brought = await attempt(() => projectsApi.importFrom(path.trim()), () => void get().importFrom(path));
      if (!brought) return false;
      set({ notice: { key: "projects.imported", values: { name: brought.project.name, count: brought.works } } });
      await get().refresh();
      return true;
    },
    changedElsewhere: (revision, by) => {
      const current = get().current;
      if (!current || revision <= current.revision || get().conflict) return;
      if (saver.status() !== "saved") set({ conflict: { revision, changedBy: by } });
      // while Home's field is shown the form holds text for a new project: the saved version is taken when Home lets go
      else if (held) heldElsewhere = { pid: current.id, revision: Math.max(revision, heldElsewhere?.pid === current.id ? heldElsewhere.revision : 0) };
      else void get().takeSaved();
    },
    takeSaved: async () => {
      const pid = get().current?.id;
      if (!pid) return;
      set({ problem: null, again: null, notice: null });
      let project: Project;
      try {
        project = await projectsApi.get(pid);
      } catch (problem) {
        if (gone(problem)) await lose(codedText(problem));
        else set({ problem: codedText(problem), again: () => void get().takeSaved() });
        return;
      }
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
      }, () => void get().saveAsNew());
      if (made) await enter(made, "saved");
    },
    exportDraft: () => {
      const current = get().current;
      const draft = saver.draft() ?? formNow();
      if (!current || !draft) return;
      handDraft({ name: current.name, revision: current.revision, draft });
    },
    exportLost: () => {
      const lost = get().lost;
      if (lost?.draft) handDraft({ ...lost, draft: lost.draft });
    },
    leaveUnsaved: async () => {
      const current = get().current;
      const failure = get().failure;
      if (!current || get().status !== "failed" || failure === null) return false;
      const running = runningHere();
      if (running > 0) {
        set({ notice: { key: "projects.leaveRunning", values: { name: current.name, count: running } } });
        return false;
      }
      await lose(failure);
      return true;
    },
    retrySave: () => void saver.flush(),
    takeBack: () => {
      const undo = get().undo;
      clearTimeout(undoTimer);
      set({ undo: null });
      undo?.run();
    },
    boardCreate: (name, works = []) => board(async (pid) => (await projectsApi.boardCreate(pid, name, works)).project, () => void get().boardCreate(name, works)),
    boardUpdate: (id, change) => board((pid) => projectsApi.boardUpdate(pid, id, change), () => void get().boardUpdate(id, change)),
    boardDelete: async (id) => {
      const dropped = get().current?.boards.find((one) => one.id === id);
      const done = await board((pid) => projectsApi.boardDelete(pid, id), () => void get().boardDelete(id));
      if (dropped && done) offerUndo({ words: { key: "projects.boards.deleted", values: { name: dropped.name } }, run: () => void get().boardCreate(dropped.name, dropped.works) });
    },
    openBoards: async (pid) => {
      if (await get().open(pid)) set({ boardsOpen: true });
    },
  };
});

const FORM_FIELDS = ["modelId", "prompt", "negative", "aspect", "count", "steps", "seed", "exactSize", "budget", "guidance", "sampler", "scheduler", "raw", "seedMode"] as const;

useCreate.subscribe((state, before) => {
  // a task just queued put its prompt into the history
  if (state.tasks[0]?.id !== before.tasks[0]?.id && state.tasks[0]?.recipe) void usePromptHistory.getState().refresh();
  if (FORM_FIELDS.some((field) => state[field] !== before[field])) touchForm();
  if (state.tasks !== before.tasks) {
    const settled = settledByProject(before.tasks, state.tasks);
    if (settled.size > 0) {
      useProjects.setState((projects) => ({ projects: lowered(projects.projects, settled, state.tasks) }));
      void useProjects.getState().refresh();
    }
  }
});
useSections.subscribe(() => touchForm());
// the counts of pictures being made move with the queue (a task added, a job started or ended, a task discarded) and with each picture a task makes
window.addEventListener(WORKS_CHANGED, (event) => {
  if ((event as CustomEvent<ChangeNotice>).detail.task) void useProjects.getState().refresh();
});
window.addEventListener(JOBS_CHANGED, () => void useProjects.getState().refresh());
window.addEventListener(QUEUE_CHANGED, () => void useProjects.getState().refresh());
