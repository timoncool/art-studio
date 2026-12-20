import { create } from "zustand";
import { art, ArtError, nextWorkMarkGeneration, type WorkSummary, type WorksFacets, type WorksPage, type WorksQuery } from "../../../lib/art";
import { chipsOf, DEFAULTS, isFiltered, WORKS_PAGE_SIZE, worksQuery, type SearchFilters, type SearchState } from "./worksQuery";

export type SearchError = { kind: "badQuery" | "indexFailed" | "offline" | "moreFailed"; code: string | null; detail: string | null };
type SearchQueryIssue = (
  { reason: "date" | "range" | "seed" | "size" | "steps" | "sampler" | "cfg" }
  | { reason: "expression"; parserReason: string | null }
) & { span?: { start: number; end: number } };
type BuildQuery = (state: SearchState, projectId: string | null) => WorksQuery | { issue: SearchQueryIssue };
type QueryErrorHandler = (problem: unknown) => SearchQueryIssue | null;

type SearchStore = {
  open: boolean;
  literalOnly?: boolean;
  state: SearchState;
  projectId: string | null;
  found: WorkSummary[];
  facets: WorksFacets | null;
  next: number | string | null;
  phase: "idle" | "loading" | "ready" | "more" | "failed";
  error: SearchError | null;
  queryIssue: SearchQueryIssue | null;
  viewing: string | null;
  chipOrder: string[];
  openSearch: () => void;
  closeSearch: () => void;
  setProject: (id: string | null) => void;
  setWords: (words: string) => void;
  applyState: (state: SearchState) => void;
  setFilters: (patch: Partial<SearchFilters>) => void;
  resetFilters: () => void;
  search: () => Promise<void>;
  more: () => Promise<void>;
  patchMarks: (id: string, marks: Pick<WorkSummary, "favorite" | "disliked" | "kept">) => void;
  reread: () => void;
  forget: (ids: string[]) => void;
  view: (id: string | null) => void;
};

const MAX_PAGE_SIZE = 200;
const STALE_RANDOM_CURSOR = "works_cursor_mismatch";
const defaultFilters = (): SearchFilters => ({ rating: DEFAULTS.rating, models: [], operations: [], when: DEFAULTS.when, scope: DEFAULTS.scope });
const emptyResults = (): Pick<SearchStore, "found" | "facets" | "next" | "error" | "queryIssue" | "phase" | "viewing"> =>
  ({ found: [], facets: null, next: null, error: null, queryIssue: null, phase: "idle", viewing: null });
type ReadKind = "search" | "more" | "refresh";
type WorkMarks = Pick<WorkSummary, "favorite" | "disliked" | "kept">;
type MarkPatch = { marks: WorkMarks; generation: number };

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonnegativeInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function invalidPage(field: string): never {
  throw new ArtError("works_invalid_page", field, {});
}

function validateFacets(facets: unknown) {
  if (!isRecord(facets)) invalidPage("facets");
  if (!isNonnegativeInteger(facets.total)) invalidPage("facets.total");
  for (const key of ["model", "operation", "project", "favorite", "disliked"] as const) {
    const counts = facets[key];
    if (!Array.isArray(counts)) invalidPage(`facets.${key}`);
    for (const [index, entry] of counts.entries()) {
      const field = `facets.${key}.${index}`;
      if (!isRecord(entry)) invalidPage(field);
      if (!isNonnegativeInteger(entry.count)) invalidPage(`${field}.count`);
      const valueType = key === "favorite" || key === "disliked" ? "boolean" : "string";
      if (typeof entry.value !== valueType && !(key === "project" && entry.value === null)) invalidPage(`${field}.value`);
    }
  }
}

async function readPage(query: WorksQuery, polled: boolean): Promise<Pick<WorksPage, "works" | "facets"> & {
  next: SearchStore["next"]; generation: number;
}> {
  const generation = nextWorkMarkGeneration();
  const page = await art.works(query, polled);
  if (!isRecord(page)) invalidPage("page");
  if (!Array.isArray(page.works)) invalidPage("works");
  const random = query.sort !== undefined;
  let previous = query.before ?? Infinity;
  for (const [index, work] of page.works.entries()) {
    const field = `works.${index}`;
    if (!isRecord(work)) invalidPage(field);
    const { n } = work;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0 || (!random && !query.semantic && n >= previous)) {
      throw new ArtError("works_invalid_cursor", `${field}.n`, {});
    }
    for (const key of ["id", "prompt", "operation", "model"] as const) {
      if (typeof work[key] !== "string") invalidPage(`${field}.${key}`);
    }
    for (const key of ["created_at", "width", "height", "seed"] as const) {
      if (!isNonnegativeInteger(work[key])) invalidPage(`${field}.${key}`);
    }
    for (const key of ["parent", "task", "project"] as const) {
      const value = work[key];
      if (typeof value !== "string" && value !== null && !(key === "project" && value === undefined)) invalidPage(`${field}.${key}`);
    }
    for (const key of ["favorite", "disliked"] as const) {
      if (typeof work[key] !== "boolean") invalidPage(`${field}.${key}`);
    }
    if (work.kept !== undefined && typeof work.kept !== "boolean") invalidPage(`${field}.kept`);
    previous = n;
  }
  let next: SearchStore["next"];
  if (random) {
    const cursor = page.next_cursor;
    if (cursor !== null && (typeof cursor !== "string" || !cursor || !page.works.length || cursor === query.cursor)) {
      throw new ArtError("works_invalid_cursor", "next_cursor", {});
    }
    next = cursor;
  } else {
    next = page.next;
    if (next !== null && (!page.works.length || next !== previous)) {
      throw new ArtError("works_invalid_cursor", "next", {});
    }
  }
  if (page.facets !== undefined) validateFacets(page.facets);
  const facets = query.semantic && page.facets
    ? { ...page.facets, total: page.works.length, semantic_results: true }
    : page.facets;
  return { works: page.works, facets, next, generation };
}

function uniqueWorks(first: WorkSummary[], rest: WorkSummary[]): WorkSummary[] {
  const seen = new Set<string>();
  return [...first, ...rest].filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export function viewingAfter(viewing: string | null, before: WorkSummary[], after: WorkSummary[]): string | null {
  if (viewing === null || after.some(({ id }) => id === viewing)) return viewing;
  const visible = new Set(after.map(({ id }) => id));
  const index = before.findIndex(({ id }) => id === viewing);
  const next = before.slice(index + 1).find(({ id }) => visible.has(id));
  const previous = before.slice(0, Math.max(index, 0)).findLast(({ id }) => visible.has(id));
  return (next ?? previous)?.id ?? null;
}

function boundsChanged(before: WorksQuery | null, after: WorksQuery): boolean {
  return before?.since !== after.since || before?.until !== after.until;
}

export function createWorksSearch({ alwaysOpen, onPage, buildQuery: build = worksQuery, explainQueryError, semanticFallback = false }: {
  semanticFallback?: boolean;
  alwaysOpen: boolean;
  onPage?: (works: WorkSummary[], readGeneration: number) => void;
  buildQuery?: BuildQuery;
  explainQueryError?: (state: SearchState, query: WorksQuery) => QueryErrorHandler | undefined;
}) {
  return create<SearchStore>((set, get) => {
    const buildQuery: BuildQuery = (state, projectId) => build(get().literalOnly ? { ...state, semantic: false } : state, projectId);
    let typing: ReturnType<typeof setTimeout> | undefined;
    let rereading: ReturnType<typeof setTimeout> | undefined;
    let refreshDue = false;
    let requestId = 0;
    let queryVersion = 0;
    let active: { kind: ReadKind; done: Promise<boolean>; marks: Map<string, MarkPatch> } | null = null;
    let query: WorksQuery | null = null;
    let hasRange = false;

    const enabled = ({ open, state }: SearchStore) => open && (alwaysOpen || isFiltered(state));
    const cancelTyping = () => { clearTimeout(typing); typing = undefined; };
    const cancelRefresh = () => { clearTimeout(rereading); rereading = undefined; refreshDue = false; };
    const invalidateRequest = () => { requestId += 1; active = null; };
    const invalidateQuery = () => {
      queryVersion += 1;
      invalidateRequest();
      cancelTyping();
      cancelRefresh();
      query = null;
      hasRange = false;
    };

    const changeQuery = (patch: Partial<SearchStore>) => {
      const current = get();
      const changed = { ...current, ...patch };
      const projectBefore = current.state.scope === "project" ? current.projectId : null;
      const projectAfter = changed.state.scope === "project" ? changed.projectId : null;
      invalidateQuery();
      if (!enabled(changed)) {
        set({ ...patch, ...emptyResults() });
        return false;
      }
      const built = buildQuery(changed.state, changed.projectId);
      const queryIssue = "issue" in built ? built.issue : null;
      const reset = projectBefore !== projectAfter ? emptyResults() : {};
      set({ ...patch, ...reset, ...(!queryIssue && { facets: null }), next: null, error: null, queryIssue,
        phase: queryIssue ? "idle" : "loading" });
      return queryIssue === null;
    };

    const checkedQuery = (current: SearchStore): WorksQuery | null => {
      const built = buildQuery(current.state, current.projectId);
      if (!("issue" in built)) return built;
      invalidateQuery();
      set({ next: null, error: null, queryIssue: built.issue, phase: "idle" });
      return null;
    };

    const read = (kind: ReadKind, base: WorksQuery): Promise<boolean> => {
      const mine = ++requestId;
      const marks = new Map<string, MarkPatch>();
      const current = get();
      const polled = kind === "refresh";
      const random = base.sort !== undefined;
      const cutoffChanged = polled && boundsChanged(query, base);
      const loaded = polled && hasRange && !current.facets?.semantic_results && !(random && cutoffChanged) ? current.found.length : 0;
      const revalidate = !random && polled && hasRange && !cutoffChanged && (loaded > 0 || current.next !== null);
      const boundary = revalidate && typeof current.next === "number" ? current.next : null;
      const pageLimit = random ? WORKS_PAGE_SIZE : MAX_PAGE_SIZE;
      const limit = loaded === 0 || loaded > pageLimit ? WORKS_PAGE_SIZE : loaded;
      const asked = kind === "more" ? base : { ...base, limit, facets: true as const };
      const explain = explainQueryError?.(current.state, asked);
      const fail = (error: SearchError) => {
        set({ phase: "failed", error });
        return false;
      };
      const readRange = async () => {
        let first = await readPage(asked, polled);
        // Auto is lexical-first, never a mixed ranking. Preserve the user's sort
        // and filters in state, and only rerank a plain, empty text search.
        if (semanticFallback && !get().literalOnly && mine === requestId && kind !== "more" && current.state.semantic === undefined &&
            asked.q && !asked.syntax && asked.prompt_exact === undefined &&
            first.works.length === 0 && first.next === null && first.facets?.semantic_ready === true) {
          const alternative = buildQuery({ ...current.state, semantic: true }, current.projectId);
          if (!("issue" in alternative) && alternative.semantic) {
            try {
              const ranked = await readPage({ ...alternative, limit, facets: true }, polled);
              if (ranked.works.length > 0 && ranked.facets) first = ranked;
            } catch {
              // Optional inference can disappear after the readiness check.
              // The successful lexical response remains valid.
            }
          }
        }
        if (asked.facets && !first.facets) {
          return { error: { kind: "indexFailed", code: "works_missing_facets", detail: null } } as const;
        }
        const works = [...first.works];
        const batches = [{ start: 0, end: works.length, generation: first.generation }];
        let next = first.next;
        while (mine === requestId && next !== null) {
          if (revalidate ? typeof next === "number" && boundary !== null && next <= boundary : works.length >= loaded) break;
          const remaining = loaded - works.length;
          const continuation = typeof next === "string" ? { cursor: next } : { before: next };
          const page = await readPage({ ...base, ...continuation,
            limit: remaining > 0 ? Math.min(pageLimit, remaining) : WORKS_PAGE_SIZE }, polled);
          const start = works.length;
          works.push(...page.works);
          batches.push({ start, end: works.length, generation: page.generation });
          next = page.next;
        }
        if (boundary !== null && !first.facets?.semantic_results) {
          // A missing boundary row still divides the refreshed range from older results.
          const end = works.findLastIndex(({ n }) => n >= boundary) + 1;
          const older = end < works.length || next !== null;
          return { works: works.slice(0, end), facets: first.facets, next: older ? boundary : null, batches };
        }
        return { works, facets: first.facets, next, batches };
      };
      const done = readRange().then((page) => {
        if (mine !== requestId) return false;
        if (page.error) return fail(page.error);
        const { found, facets, viewing } = get();
        const receivedWorks = page.batches.flatMap(({ start, end, generation }) =>
          page.works.slice(start, end).map((work) => {
            const patch = marks.get(work.id);
            return patch && generation < patch.generation ? { ...work, ...patch.marks } : work;
          }),
        );
        const works = uniqueWorks(kind === "more" ? found : [], receivedWorks);
        if (kind !== "more") query = base;
        hasRange = true;
        set({
          found: works, next: page.next, facets: page.facets ?? facets, phase: "ready", error: null,
          viewing: kind === "more" ? viewing : viewingAfter(viewing, found, works),
        });
        for (const { start, end, generation } of page.batches) {
          if (mine !== requestId) break;
          onPage?.(receivedWorks.slice(start, end), generation);
          if (end >= receivedWorks.length) break;
        }
        return true;
      }, (problem: unknown) => {
        if (mine !== requestId) return false;
        if (random && problem instanceof ArtError && problem.status === 409 && problem.code === STALE_RANDOM_CURSOR) {
          cancelRefresh();
          query = null;
          hasRange = false;
          set({ next: null, phase: "failed", error: searchError(problem, "search") });
          return false;
        }
        const issue = explain?.(problem);
        if (!issue) return fail(searchError(problem, kind));
        set({ queryIssue: issue, next: null, error: null, phase: "idle" });
        return false;
      }).finally(() => {
        if (mine !== requestId) return;
        active = null;
        if (refreshDue) void refresh();
      });
      active = { kind, done, marks };
      const phase = kind === "more" ? "more" : "loading";
      set(kind === "search" || cutoffChanged
        ? { phase, error: null, queryIssue: null, next: null, facets: null }
        : { phase, error: null, queryIssue: null });
      return done;
    };

    const refresh = async () => {
      const current = get();
      if (!enabled(current) || typing !== undefined || current.queryIssue?.reason === "expression"
        || current.error?.code === STALE_RANDOM_CURSOR) return;
      if (active) { refreshDue = true; return; }
      refreshDue = false;
      const built = checkedQuery(current);
      if (built) await read("refresh", built);
    };

    const search = async () => {
      const current = get();
      if (!enabled(current)) return;
      cancelTyping();
      if (active?.kind === "search") {
        await active.done;
        return;
      }
      const built = checkedQuery(current);
      if (!built) return;
      cancelRefresh();
      queryVersion += 1;
      query = null;
      hasRange = false;
      await read("search", built);
    };

    const applyState = (state: SearchState) => {
      const ids = new Set(chipsOf(state).map(({ id }) => id));
      const chipOrder = get().chipOrder.filter((id) => ids.delete(id));
      if (changeQuery({ state, chipOrder: [...chipOrder, ...ids] })) void search();
    };

    const setFilters = (patch: Partial<SearchFilters>) => applyState({ ...get().state, ...(patch.rating && { review: undefined }), ...patch });

    const reread = () => {
      if (!enabled(get())) return;
      cancelRefresh();
      rereading = setTimeout(() => { rereading = undefined; void refresh(); }, 500);
    };

    return {
      ...emptyResults(),
      open: alwaysOpen,
      state: { words: DEFAULTS.words, sort: DEFAULTS.sort, ...defaultFilters() },
      projectId: null,
      chipOrder: [],
      openSearch: () => {
        if (get().open) return;
        set({ open: true });
        void search();
      },
      closeSearch: () => {
        if (!alwaysOpen) changeQuery({ open: false, state: { words: DEFAULTS.words, sort: DEFAULTS.sort, ...defaultFilters() }, chipOrder: [] });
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
        if (!changeQuery({ state: { ...get().state, words } })) return;
        typing = setTimeout(() => { typing = undefined; void search(); }, 250);
      },
      applyState,
      setFilters,
      resetFilters: () => {
        const { words, semantic, sort, randomSeed } = get().state;
        const ordering = sort === "random" ? { sort, randomSeed } : { sort };
        applyState({ ...defaultFilters(), words, ...(semantic !== undefined && { semantic }), ...ordering });
      },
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
          const state = get();
          const current = checkedQuery(state);
          if (!current || !query) return;
          if (boundsChanged(query, current)) {
            const refreshed = await read("refresh", current);
            if (!refreshed || current.sort !== undefined) return;
            continue;
          }
          if (typeof state.next === "string") await read("more", { ...query, cursor: state.next });
          else if (state.next !== null) await read("more", { ...query, before: state.next });
          return;
        }
      },
      patchMarks: (id, marks) => {
        active?.marks.set(id, { marks, generation: nextWorkMarkGeneration() });
        set((state) => {
          if (!state.found.some((work) => work.id === id)) return state;
          return { found: state.found.map((work) => work.id === id ? { ...work, ...marks } : work) };
        });
      },
      reread,
      forget: (ids) => {
        if (!ids.length) return;
        const gone = new Set(ids);
        const { found, viewing, phase, facets } = get();
        invalidateRequest();
        const kept = found.filter(({ id }) => !gone.has(id));
        const remaining = viewing !== null && gone.has(viewing) ? viewingAfter(viewing, found, kept) : viewing;
        const awaitingKnownRange = phase === "more" || (phase === "loading" && facets !== null);
        set({ found: kept, viewing: remaining, phase: awaitingKnownRange ? "ready" : phase,
          facets: facets ? { ...facets, total: Math.max(0, facets.total - (found.length - kept.length)) } : null });
        reread();
      },
      view: (viewing) => set({ viewing }),
    };
  });
}

export type WorksSearch = ReturnType<typeof createWorksSearch>;
