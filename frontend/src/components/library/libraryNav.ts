import { create } from "zustand";
import { useStore } from "../../store";
import { useLibrarySearch } from "./librarySearch";
import { DEFAULTS, type SearchFilters } from "../create/search/worksQuery";

type Nav = {
  filterRevision: number;
  /** The work another screen asked the Library to open; the Library takes it once. */
  request: string | null;
  ask: (work: string) => void;
  take: () => string | null;
};

export const useLibraryNav = create<Nav>((set, get) => ({
  filterRevision: 0,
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

type WorkFilter = Partial<Pick<SearchFilters, "models" | "metricTag" | "promptTag" | "detectorLevel" | "detectorCategory">>;

/** A fact is a destination, not another constraint on an unrelated previous search. */
export function showMatchingWorks(patch: WorkFilter): void {
  const search = useLibrarySearch.getState();
  search.applyState({ ...DEFAULTS, scope: search.state.scope, ...patch });
  useLibraryNav.setState(({ filterRevision }) => ({ request: null, filterRevision: filterRevision + 1 }));
  useStore.getState().setSection("library");
}
