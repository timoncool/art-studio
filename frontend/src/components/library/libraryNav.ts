import { create } from "zustand";
import { useStore } from "../../store";

type Nav = {
  /** The work another screen asked the Library to open; the Library takes it once. */
  request: string | null;
  ask: (work: string) => void;
  take: () => string | null;
};

export const useLibraryNav = create<Nav>((set, get) => ({
  request: null,
  ask: (work) => set({ request: work }),
  take: () => {
    const work = get().request;
    if (work !== null) set({ request: null });
    return work;
  },
}));

/** Switches to the Library and opens the work there. */
export function showInLibrary(work: string): void {
  useLibraryNav.getState().ask(work);
  useStore.getState().setSection("library");
}
