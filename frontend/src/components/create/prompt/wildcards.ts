import { create } from "zustand";
import { art, type ImportConflict, type WildcardImport } from "../../../lib/art";
import { faultOf, type Fault } from "./faults";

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
  draft: { name: string; text: string };
  /** The draft as it was loaded or last saved: what a changed draft is measured against. */
  saved: { name: string; text: string };
  saving: boolean;
  saveError: Fault | null;
  selected: string[];
  removed: Removed | null;
  report: WildcardImport | null;
  importError: Fault | null;
  load: () => Promise<void>;
  search: (text: string) => void;
  setOpen: (open: boolean) => void;
  edit: (name: string) => Promise<void>;
  create: () => void;
  setDraft: (draft: Partial<State["draft"]>) => void;
  save: () => Promise<void>;
  toggle: (name: string) => void;
  selectAll: (on: boolean) => void;
  removeSelected: () => Promise<void>;
  undoRemove: () => Promise<void>;
  dismiss: () => void;
  importFrom: (path: string, conflict: ImportConflict) => Promise<void>;
};

let reading = 0;
let removals = 0;
let restoring = false;
let searching: ReturnType<typeof setTimeout> | undefined;

export const useWildcards = create<State>((set, get) => ({
  names: [], known: [], exists: null, total: 0, text: "", phase: "idle", error: null, open: false, editing: null, draft: { name: "", text: "" }, saved: { name: "", text: "" }, saving: false, saveError: null,
  selected: [], removed: null, report: null, importError: null,
  load: async () => {
    const mine = (reading += 1);
    if (get().phase !== "ready") set({ phase: "loading", error: null });
    try {
      const text = get().text.trim();
      const everything = await art.wildcards({ limit: 2000 });
      const answer = text === "" ? everything : await art.wildcards({ text, limit: 2000 });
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
  setOpen: (open) => {
    const { editing, draft, saved } = get();
    const unsaved = editing !== null && (draft.name !== saved.name || draft.text !== saved.text);
    set({ open, ...(open || unsaved ? {} : { editing: null }) });
    if (open) void get().load();
  },
  edit: async (name) => {
    set({ editing: name, saveError: null, exists: null, draft: { name, text: "" }, saved: { name, text: "" } });
    try {
      const file = await art.wildcard(name);
      if (get().editing === name) {
        const loaded = { name: file.name, text: file.values.join("\n") };
        set({ draft: loaded, saved: loaded });
      }
    } catch (problem) {
      if (get().editing === name) set({ saveError: faultOf(problem) });
    }
  },
  create: () => set({ editing: "", saveError: null, exists: null, draft: { name: "", text: "" }, saved: { name: "", text: "" } }),
  setDraft: (draft) => set((state) => ({ draft: { ...state.draft, ...draft }, exists: null })),
  save: async () => {
    const { draft, editing } = get();
    const name = draft.name.trim();
    set({ saving: true, saveError: null, exists: null });
    try {
      if (editing === "") {
        const taken = await art.wildcard(name).then(() => true, (problem: unknown) => {
          const fault = faultOf(problem);
          if (fault.code === "wildcard_not_found") return false;
          throw problem;
        });
        if (taken) {
          set({ saving: false, exists: name });
          return;
        }
      }
      const saved = await art.putWildcard(name, valuesOf(draft.text));
      set({ saving: false, editing: saved.name, saved: draft });
      await get().load();
    } catch (problem) {
      set({ saving: false, saveError: faultOf(problem) });
    }
  },
  toggle: (name) => set((state) => ({ selected: toggledName(state.selected, name) })),
  selectAll: (on) => set((state) => ({ selected: on ? state.names.map((one) => one.name) : [] })),
  removeSelected: async () => {
    const names = get().selected;
    if (names.length === 0) return;
    try {
      const items = await Promise.all(names.map(async (name) => ({ name, values: (await art.wildcard(name)).values })));
      await art.deleteWildcards(names);
      set((state) => ({ removed: { id: (removals += 1), items }, selected: [], editing: state.editing !== null && names.includes(state.editing) ? null : state.editing }));
    } catch (problem) {
      set({ saveError: faultOf(problem) });
    }
    await get().load();
  },
  undoRemove: async () => {
    const removed = get().removed;
    if (!removed || restoring) return;
    restoring = true;
    try {
      for (const item of removed.items) {
        await art.putWildcard(item.name, item.values);
        const rest = (get().removed?.items ?? []).filter((one) => one.name !== item.name);
        set({ removed: rest.length > 0 ? { id: removed.id, items: rest } : null });
      }
      set({ removed: null });
    } catch (problem) {
      const rest = get().removed;
      set({ saveError: faultOf(problem), removed: rest ? { id: (removals += 1), items: rest.items } : null });
    } finally {
      restoring = false;
    }
    await get().load();
  },
  dismiss: () => set({ removed: null }),
  importFrom: async (path, conflict) => {
    set({ report: null, importError: null });
    try {
      set({ report: await art.importWildcards(path.trim(), conflict) });
      await get().load();
    } catch (problem) {
      set({ importError: faultOf(problem) });
    }
  },
}));
