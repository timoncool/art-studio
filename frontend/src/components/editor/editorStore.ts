import { create } from "zustand";

type EditorState = {
  /** The work opened in the full editor, or null while it is closed. */
  work: string | null;
  recovered: boolean;
  open: (work: string) => void;
  close: () => void;
};

export const useEditor = create<EditorState>((set) => ({
  work: null, recovered: false,
  open: (work) => set({ work, recovered: false }),
  close: () => set({ work: null, recovered: false }),
}));
