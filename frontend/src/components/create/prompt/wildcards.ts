import { create } from "zustand";
import { art, type ImportConflict, type WildcardImport } from "../../../lib/art";
import { faultOf, type Fault } from "./faults";
import { useVariants } from "./variantsStore";

/** The most names one read asks for: the service's own ceiling. */
export const NAMES_LIMIT = 2000;

/** The values of a wildcard as the person writes them: one per line, blank lines left out. */
export const valuesOf = (text: string): string[] => text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");

/** The names that are on the list now, for the bulk action; a name that is not listed is dropped. */
export const selectionOf = (selected: string[], listed: string[]): string[] => selected.filter((name) => listed.includes(name));

export const toggledName = (selected: string[], name: string): string[] => (selected.includes(name) ? selected.filter((one) => one !== name) : [...selected, name]);

/** What an import did, as numbers the window words. */
export function importCounts(report: WildcardImport): { created: number; replaced: number; skipped: number; renamed: number; failed: number; ignored: number } {
  return {
    created: report.created.length, replaced: report.replaced.length, skipped: report.skipped.length,
    renamed: report.renamed.length, failed: report.failed.length, ignored: report.ignored.length,
  };
}

/** The key of the sentence that says what to do about a refusal of the wildcards routes. */
export function wildcardHint(code: string): "name" | "empty" | "value" | "syntax" | "import" | "failed" {
  switch (code) {
    case "wildcard_bad_name": return "name";
    case "wildcard_empty": return "empty";
    case "wildcard_bad_value": return "value";
    case "wildcard_syntax": return "syntax";
    case "import_not_found":
    case "import_nothing":
    case "import_bad_file": return "import";
    default: return "failed";
  }
}

export type Removed = { id: number; items: { name: string; values: string[] }[] };

export type Draft = { name: string; text: string };

/** An unsaved draft another list or a new one pushed out of the editor; Undo puts it back. */
export type Dropped = { id: number; editing: string; draft: Draft; saved: Draft };

type State = {
  /** The lists the search shows. */
  names: { name: string; count: number }[];
  /** Every list there is, whatever the search says: what the prompt field offers after `__`. */
  known: { name: string; count: number }[];
  /** The name of an existing list a new one was about to replace. */
  exists: string | null;
  total: number;
  text: string;
  phase: "idle" | "loading" | "ready" | "error";
  error: Fault | null;
  open: boolean;
  /** The list being edited: null for none, "" for a new one. */
  editing: string | null;
  /** True while the values of the list being edited are read: the editor takes no typing until they land. */
  fetching: boolean;
  draft: Draft;
  /** The draft as it was loaded or last saved: what a changed draft is measured against. */
  saved: Draft;
  dropped: Dropped | null;
  saving: boolean;
  saveError: Fault | null;
  /** Does again what `saveError` stopped. */
  retry: (() => void) | null;
  selected: string[];
  removed: Removed | null;
  report: WildcardImport | null;
  importError: Fault | null;
  /** True while an import runs: a second one is not started. */
  importing: boolean;
  /** True while a bulk delete runs: a second one is not started. */
  removing: boolean;
  load: () => Promise<void>;
  search: (text: string) => void;
  /** Drops the search and reads the whole list at once. */
  resetSearch: () => void;
  setOpen: (open: boolean) => void;
  edit: (name: string) => Promise<void>;
  create: () => void;
  /** Puts the dropped draft back in the editor; a changed draft there now is put aside in its place. */
  restoreDraft: () => void;
  forgetDropped: () => void;
  cancel: () => void;
  setDraft: (draft: Partial<Draft>) => void;
  save: () => Promise<void>;
  toggle: (name: string) => void;
  selectAll: (on: boolean) => void;
  removeSelected: () => Promise<void>;
  undoRemove: () => Promise<void>;
  dismiss: () => void;
  importFrom: (path: string, conflict: ImportConflict) => Promise<void>;
  importUrl: (url: string, conflict: ImportConflict) => Promise<void>;
};

/** Whether the editor holds typing that is not saved. */
export const draftChanged = (state: Pick<State, "editing" | "fetching" | "draft" | "saved">): boolean =>
  state.editing !== null && !state.fetching && (state.draft.name !== state.saved.name || state.draft.text !== state.saved.text);

let reading = 0;
let opening = 0;
let drops = 0;

const putAside = (state: State): { dropped: Dropped } | Record<string, never> =>
  draftChanged(state) && state.editing !== null ? { dropped: { id: (drops += 1), editing: state.editing, draft: state.draft, saved: state.saved } } : {};
let removals = 0;
let restoring = false;
let searching: ReturnType<typeof setTimeout> | undefined;

export const useWildcards = create<State>((set, get) => ({
  names: [], known: [], exists: null, total: 0, text: "", phase: "idle", error: null, open: false, editing: null, fetching: false, draft: { name: "", text: "" }, saved: { name: "", text: "" },
  dropped: null, saving: false, saveError: null, retry: null, selected: [], removed: null, report: null, importError: null, importing: false, removing: false,
  load: async () => {
    const mine = (reading += 1);
    if (get().phase !== "ready") set({ phase: "loading", error: null });
    try {
      const text = get().text.trim();
      const everything = await art.wildcards({ limit: NAMES_LIMIT });
      const answer = text === "" ? everything : await art.wildcards({ text, limit: NAMES_LIMIT });
      if (mine !== reading) return;
      set((state) => ({ names: answer.wildcards, known: everything.wildcards, total: answer.total, phase: "ready", error: null, selected: selectionOf(state.selected, answer.wildcards.map((one) => one.name)) }));
    } catch (problem) {
      if (mine !== reading) return;
      set({ phase: "error", error: faultOf(problem) });
    }
  },
  search: (text) => {
    set({ text });
    clearTimeout(searching);
    searching = setTimeout(() => void get().load(), 250);
  },
  resetSearch: () => {
    clearTimeout(searching);
    set({ text: "" });
    void get().load();
  },
  setOpen: (open) => {
    set((state) => ({ open, ...(open || draftChanged(state) ? {} : { editing: null, fetching: false }) }));
    if (open) void get().load();
  },
  edit: async (name) => {
    const now = get();
    if (now.editing === name && (now.fetching || draftChanged(now))) return;
    const mine = (opening += 1);
    set((state) => ({ ...putAside(state), editing: name, fetching: true, saveError: null, retry: null, exists: null, draft: { name, text: "" }, saved: { name, text: "" } }));
    try {
      const file = await art.wildcard(name);
      if (mine !== opening) return;
      const loaded = { name: file.name, text: file.values.join("\n") };
      set({ fetching: false, draft: loaded, saved: loaded });
    } catch (problem) {
      if (mine !== opening) return;
      set({ editing: null, fetching: false, saveError: faultOf(problem), retry: () => void get().edit(name) });
    }
  },
  create: () => {
    opening += 1;
    set((state) => ({ ...putAside(state), editing: "", fetching: false, saveError: null, retry: null, exists: null, draft: { name: "", text: "" }, saved: { name: "", text: "" } }));
  },
  restoreDraft: () => {
    const dropped = get().dropped;
    if (!dropped) return;
    opening += 1;
    set((state) => ({ dropped: null, ...putAside(state), editing: dropped.editing, fetching: false, draft: dropped.draft, saved: dropped.saved, saveError: null, retry: null, exists: null }));
  },
  forgetDropped: () => set({ dropped: null }),
  cancel: () => {
    opening += 1;
    set((state) => ({ ...putAside(state), editing: null, fetching: false, saveError: null, retry: null, exists: null }));
  },
  setDraft: (draft) => set((state) => ({ draft: { ...state.draft, ...draft }, exists: null })),
  save: async () => {
    const { draft, editing } = get();
    const name = draft.name.trim();
    const mine = opening;
    set({ saving: true, saveError: null, retry: null, exists: null });
    try {
      if (editing === "") {
        const taken = await art.wildcard(name).then(() => true, (problem: unknown) => {
          const fault = faultOf(problem);
          if (fault.code === "wildcard_not_found") return false;
          throw problem;
        });
        if (taken) {
          set(mine === opening ? { saving: false, exists: name } : { saving: false });
          return;
        }
      }
      const saved = await art.putWildcard(name, valuesOf(draft.text));
      set(mine === opening ? { saving: false, editing: saved.name, saved: draft } : { saving: false });
      useVariants.getState().retry();
      await get().load();
    } catch (problem) {
      set({ saving: false, saveError: faultOf(problem), retry: mine === opening ? () => void get().save() : null });
    }
  },
  toggle: (name) => set((state) => ({ selected: toggledName(state.selected, name) })),
  selectAll: (on) => set((state) => ({ selected: on ? state.names.map((one) => one.name) : [] })),
  removeSelected: async () => {
    const names = get().selected;
    if (names.length === 0 || get().removing) return;
    set({ removing: true, saveError: null, retry: null });
    try {
      const items = await Promise.all(names.map(async (name) => ({ name, values: (await art.wildcard(name)).values })));
      await art.deleteWildcards(names);
      useVariants.getState().retry();
      set((state) => {
        const open = state.editing !== null && names.includes(state.editing);
        return { ...(open ? putAside(state) : {}), removed: { id: (removals += 1), items }, selected: [], ...(open ? { editing: null, fetching: false } : {}) };
      });
    } catch (problem) {
      set({ saveError: faultOf(problem), retry: () => void get().removeSelected() });
    } finally {
      set({ removing: false });
    }
    await get().load();
  },
  undoRemove: async () => {
    const removed = get().removed;
    if (!removed || restoring) return;
    restoring = true;
    set({ saveError: null, retry: null });
    try {
      for (const item of removed.items) {
        await art.putWildcard(item.name, item.values);
        const rest = (get().removed?.items ?? []).filter((one) => one.name !== item.name);
        set({ removed: rest.length > 0 ? { id: removed.id, items: rest } : null });
      }
      set({ removed: null });
    } catch (problem) {
      const rest = get().removed;
      set({ saveError: faultOf(problem), retry: () => void get().undoRemove(), removed: rest ? { id: (removals += 1), items: rest.items } : null });
    } finally {
      restoring = false;
      useVariants.getState().retry();
    }
    await get().load();
  },
  dismiss: () => set({ removed: null }),
  importFrom: async (path, conflict) => {
    if (get().importing) return;
    set({ importing: true, report: null, importError: null });
    try {
      set({ report: await art.importWildcards(path.trim(), conflict) });
      useVariants.getState().retry();
      await get().load();
    } catch (problem) {
      set({ importError: faultOf(problem) });
    } finally {
      set({ importing: false });
    }
  },
  importUrl: async (url, conflict) => {
    if (get().importing) return;
    set({ importing: true, report: null, importError: null });
    try {
      set({ report: await art.importWildcards({ url: url.trim() }, conflict) });
      useVariants.getState().retry();
      await get().load();
    } catch (problem) {
      set({ importError: faultOf(problem) });
    } finally {
      set({ importing: false });
    }
  },
}));
