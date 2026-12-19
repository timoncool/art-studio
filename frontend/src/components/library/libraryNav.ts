import { create } from "zustand";
import { useStore } from "../../store";
import { useLibrarySearch } from "./librarySearch";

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

/** Applies a detector filter to the Library and closes the open viewer. */
export function filterByDetector(patch: { detectorLevel?: 0 | 1 | 2 | 3; detectorCategory?: string; metricTag?: string }): void {
  useLibrarySearch.getState().setFilters(patch);
  useStore.getState().setSection("library");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
}
