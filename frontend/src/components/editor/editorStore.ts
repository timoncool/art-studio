import { useLayoutEffect } from "react";
import { create } from "zustand";
import { useStore, type Section } from "../../store";

let selection: string | null = null;
export const libraryEditorWork = () => selection;
export function useLibraryEditorWork(work: string | null) {
  useLayoutEffect(() => {
    selection = work;
    return () => { selection = null; };
  }, [work]);
}

// Read the live miniPaint history at the point of replacement, not on a React
// render: native editor changes do not emit events into the studio store.
let protect: (() => boolean) | null = null;
export function protectEditor(read: () => boolean) {
  protect = read;
  return () => { if (protect === read) protect = null; };
}

type EditorState = {
  work: string | null;
  recovered: boolean;
  previous: Section;
  pending: string | null;
  open: (work: string | null) => void;
  replace: (confirmed: boolean) => void;
  close: () => void;
};

export const useEditor = create<EditorState>((set, get) => ({
  work: null, recovered: false, previous: "create", pending: null,
  open: (work) => {
    const { section, setSection } = useStore.getState();
    const current = get();
    const previous = section === "editor" ? current.previous : section;
    if (!work || current.work === work) set({ previous, pending: null });
    else if (current.work && protect?.()) set({ previous, pending: work });
    else set({ previous, work, pending: null, recovered: false });
    if (section !== "editor") setSection("editor");
  },
  replace: (confirmed) => {
    const pending = get().pending;
    if (confirmed && pending) set({ work: pending, pending: null, recovered: false });
    else set({ pending: null });
  },
  close: () => {
    const { section, setSection } = useStore.getState();
    const { previous } = get();
    set({ work: null, pending: null, recovered: false });
    if (section === "editor") setSection(previous);
  },
}));
