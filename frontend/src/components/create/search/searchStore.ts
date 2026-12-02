import { create } from "zustand";
import { art, ArtError, nextWorkMarkGeneration, type WorkSummary, type WorksFacets, type WorksPage, type WorksQuery } from "../../../lib/art";
import { chipsOf, DEFAULTS, isFiltered, WORKS_PAGE_SIZE, worksQuery, type SearchFilters, type SearchState } from "./worksQuery";

export type SearchError = { kind: "badQuery" | "indexFailed" | "offline" | "moreFailed"; code: string | null; detail: string | null };

type SearchStore = {
  open: boolean;
  state: SearchState;
  projectId: string | null;
  found: WorkSummary[];
  facets: WorksFacets | null;
  next: number | null;
  phase: "idle" | "loading" | "ready" | "more" | "failed";
  error: SearchError | null;
  viewing: string | null;
  chipOrder: string[];
  openSearch: () => void;
  closeSearch: () => void;
  setProject: (id: string | null) => void;
  setWords: (words: string) => void;
  setFilters: (patch: Partial<SearchFilters>) => void;
  resetFilters: () => void;
  search: () => Promise<void>;
  more: () => Promise<void>;
  patchMarks: (id: string, marks: Pick<WorkSummary, "favorite" | "disliked">) => void;
  reread: () => void;
  forget: (ids: string[]) => void;
  view: (id: string | null) => void;
};

const MAX_PAGE_SIZE = 200;
const defaultFilters = (): SearchFilters => ({ rating: DEFAULTS.rating, models: [], operations: [], when: DEFAULTS.when, scope: DEFAULTS.scope });
const emptyResults = (): Pick<SearchStore, "found" | "facets" | "next" | "error" | "phase" | "viewing"> =>
  ({ found: [], facets: null, next: null, error: null, phase: "idle", viewing: null });
type ReadKind = "search" | "more" | "refresh";
type WorkMarks = Pick<WorkSummary, "favorite" | "disliked">;

function searchError(problem: unknown, kind: ReadKind): SearchError {
  if (problem instanceof ArtError) {
    const code = problem.refusal.code ?? (problem.code === `http_${problem.status}` ? null : problem.code);
    return {
      kind: kind === "more" ? "moreFailed" : problem.status !== 500 && code === "bad_request" ? "badQuery" : "indexFailed",
      code,
      detail: problem.message,
    };
  }
  return {
    kind: kind === "more" ? "moreFailed" : problem instanceof SyntaxError ? "indexFailed" : "offline",
    code: null,
    detail: problem instanceof Error ? problem.message : null,
  };
}

async function readPage(query: WorksQuery, polled: boolean): Promise<WorksPage> {
  const page = await art.works(query, polled);
  let previous = query.before ?? Infinity;
  for (const { n } of page.works) {
    if (!Number.isSafeInteger(n) || n <= 0 || n >= previous) {
      throw new ArtError("works_invalid_cursor", `n=${n}, before=${previous}`, {});
    }
    previous = n;
  }
  if (page.next !== null && (!page.works.length || page.next !== previous)) {
    throw new ArtError("works_invalid_cursor", `next=${page.next}, last=${page.works.at(-1)?.n}`, {});
  }
  return page;
}

function uniqueWorks(first: WorkSummary[], rest: WorkSummary[]): WorkSummary[] {
  const seen = new Set<string>();
  return [...first, ...rest].filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function viewingAfter(viewing: string | null, before: WorkSummary[], after: WorkSummary[]): string | null {
  if (viewing === null || after.some(({ id }) => id === viewing)) return viewing;
  const visible = new Set(after.map(({ id }) => id));
  const index = before.findIndex(({ id }) => id === viewing);
  const next = before.slice(index + 1).find(({ id }) => visible.has(id));
  const previous = before.slice(0, Math.max(index, 0)).findLast(({ id }) => visible.has(id));
  return (next ?? previous)?.id ?? null;
}

export function createWorksSearch({ alwaysOpen, onPage }: { alwaysOpen: boolean; onPage?: (works: WorkSummary[], readGeneration: number) => void }) {
  return create<SearchStore>((set, get) => {
    let typing: ReturnType<typeof setTimeout> | undefined;
    let rereading: ReturnType<typeof setTimeout> | undefined;
    let refreshDue = false;
    let requestId = 0;
    let queryVersion = 0;
    let active: { kind: ReadKind; done: Promise<boolean>; marks: Map<string, WorkMarks> } | null = null;
    let query: WorksQuery | null = null;
    let hasRange = false;

    const enabled = ({ open, state }: SearchStore) => open && (alwaysOpen || isFiltered(state));
    const cancelTyping = () => { clearTimeout(typing); typing = undefined; };
    const cancelRefresh = () => { clearTimeout(rereading); rereading = undefined; refreshDue = false; };
    const invalidateRequest = () => { requestId += 1; active = null; };

    const changeQuery = (patch: Partial<SearchStore>) => {
      const current = get();
      const changed = { ...current, ...patch };
      const projectBefore = current.state.scope === "project" ? current.projectId : null;
      const projectAfter = changed.state.scope === "project" ? changed.projectId : null;
      queryVersion += 1;
      invalidateRequest();
      cancelTyping();
      cancelRefresh();
      query = null;
      hasRange = false;
      if (!enabled(changed)) set({ ...patch, ...emptyResults() });
      else if (projectBefore !== projectAfter) set({ ...patch, ...emptyResults(), phase: "loading" });
      else set({ ...patch, facets: null, next: null, error: null, phase: "loading" });
    };

    const read = (kind: ReadKind, base: WorksQuery): Promise<boolean> => {
      const mine = ++requestId;
      const readGeneration = nextWorkMarkGeneration();
      const marks = new Map<string, WorkMarks>();
      const current = get();
      const polled = kind === "refresh";
      const loaded = polled && hasRange ? current.found.length : 0;
      const cutoffChanged = polled && base.since !== query?.since;
      const revalidate = polled && hasRange && !cutoffChanged && (loaded > 0 || current.next !== null);
      const boundary = revalidate ? current.next : null;
      const limit = loaded > MAX_PAGE_SIZE || loaded === 0 ? WORKS_PAGE_SIZE : loaded;
      const asked = kind === "more" ? base : { ...base, limit, facets: true as const };
      const fail = (error: SearchError) => {
        set({ phase: "failed", error });
        return false;
      };
      const readRange = async () => {
        const first = await readPage(asked, polled);
        if (asked.facets && !first.facets) {
          return { error: { kind: "indexFailed", code: "works_missing_facets", detail: null } } as const;
        }
        const works = [...first.works];
        let next = first.next;
        while (mine === requestId && next !== null) {
          if (revalidate ? boundary !== null && next <= boundary : works.length >= loaded) break;
          const remaining = loaded - works.length;
          const page = await readPage({ ...base, limit: remaining > 0 ? Math.min(MAX_PAGE_SIZE, remaining) : WORKS_PAGE_SIZE, before: next }, polled);
          works.push(...page.works);
          next = page.next;
        }
        if (boundary !== null) {
          // A missing boundary row still divides the refreshed range from older results.
          const end = works.findLastIndex(({ n }) => n >= boundary) + 1;
          const older = end < works.length || next !== null;
          return { works: works.slice(0, end), facets: first.facets, next: older ? boundary : null };
        }
        return { works, facets: first.facets, next };
      };
      const done = readRange().then((page) => {
        if (mine !== requestId) return false;
        if (page.error) return fail(page.error);
        const { found, facets, viewing } = get();
        const receivedWorks = page.works.map((work) => {
          const patched = marks.get(work.id);
          return patched ? { ...work, ...patched } : work;
        });
        const works = uniqueWorks(kind === "more" ? found : [], receivedWorks);
        if (kind !== "more") query = base;
        hasRange = true;
        set({
          found: works, next: page.next, facets: page.facets ?? facets, phase: "ready", error: null,
          viewing: kind === "more" ? viewing : viewingAfter(viewing, found, works),
        });
        if (mine === requestId) onPage?.(receivedWorks, readGeneration);
        return true;
      }, (problem: unknown) => {
        return mine === requestId && fail(searchError(problem, kind));
      }).finally(() => {
        if (mine !== requestId) return;
        active = null;
        if (refreshDue) void refresh();
      });
      active = { kind, done, marks };
      const phase = kind === "more" ? "more" : "loading";
      set(kind === "search" || cutoffChanged ? { phase, error: null, next: null, facets: null } : { phase, error: null });
      return done;
    };

    const refresh = async () => {
      const current = get();
      if (!enabled(current) || typing !== undefined) return;
      if (active) { refreshDue = true; return; }
      refreshDue = false;
      await read("refresh", worksQuery(current.state, current.projectId));
    };

    const search = async () => {
      const current = get();
      if (!enabled(current)) return;
      cancelTyping();
      if (active?.kind === "search") {
        await active.done;
        return;
      }
      cancelRefresh();
      queryVersion += 1;
      query = null;
      hasRange = false;
      await read("search", worksQuery(current.state, current.projectId));
    };

    const setFilters = (patch: Partial<SearchFilters>) => {
      const state = { ...get().state, ...patch };
      const ids = new Set(chipsOf(state).map(({ id }) => id));
      const chipOrder = get().chipOrder.filter((id) => ids.delete(id));
      changeQuery({ state, chipOrder: [...chipOrder, ...ids] });
      void search();
    };

    const reread = () => {
      if (!enabled(get())) return;
      cancelRefresh();
      rereading = setTimeout(() => { rereading = undefined; void refresh(); }, 500);
    };

    return {
      ...emptyResults(),
      open: alwaysOpen,
      state: { words: DEFAULTS.words, ...defaultFilters() },
      projectId: null,
      chipOrder: [],
      openSearch: () => {
        if (get().open) return;
        set({ open: true });
        void search();
      },
      closeSearch: () => {
        if (!alwaysOpen) changeQuery({ open: false, state: { words: DEFAULTS.words, ...defaultFilters() }, chipOrder: [] });
      },
      setProject: (projectId) => {
        const current = get();
        if (projectId === current.projectId) return;
        if (current.state.scope === "all") {
          set({ projectId });
          return;
        }
        changeQuery({ projectId });
        void search();
      },
      setWords: (words) => {
        if (words === get().state.words) return;
        changeQuery({ state: { ...get().state, words } });
        if (!enabled(get())) return;
        typing = setTimeout(() => { typing = undefined; void search(); }, 250);
      },
      setFilters,
      resetFilters: () => setFilters(defaultFilters()),
      search,
      more: async () => {
        const version = queryVersion;
        while (version === queryVersion) {
          if (active?.kind === "refresh") {
            const refreshed = await active.done;
            if (!refreshed) return;
            continue;
          }
          if (active || !query) return;
          const { next, state, projectId } = get();
          const current = worksQuery(state, projectId);
          if (current.since !== query.since) {
            const refreshed = await read("refresh", current);
            if (!refreshed) return;
            continue;
          }
          if (next !== null) await read("more", { ...query, before: next });
          return;
        }
      },
      patchMarks: (id, marks) => {
        active?.marks.set(id, marks);
        set((state) => {
          if (!state.found.some((work) => work.id === id)) return state;
          return { found: state.found.map((work) => work.id === id ? { ...work, ...marks } : work) };
        });
      },
      reread,
      forget: (ids) => {
        if (!ids.length) return;
        const gone = new Set(ids);
        const { found, viewing, phase } = get();
        invalidateRequest();
        const kept = found.filter(({ id }) => !gone.has(id));
        const remaining = viewing !== null && gone.has(viewing) ? viewingAfter(viewing, found, kept) : viewing;
        set({ found: kept, viewing: remaining, phase: phase === "more" ? "ready" : phase });
        reread();
      },
      view: (viewing) => set({ viewing }),
    };
  });
}

export type WorksSearch = ReturnType<typeof createWorksSearch>;
