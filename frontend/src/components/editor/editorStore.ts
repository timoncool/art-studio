import { create } from "zustand";

type EditorState = {
  /** The work opened in the full editor, or null while it is closed. */
  work: string | null;
  open: (work: string) => void;
  close: () => void;
};

export const useEditor = create<EditorState>((set) => ({
  work: null,
  open: (work) => set({ work }),
  close: () => set({ work: null }),
}));
