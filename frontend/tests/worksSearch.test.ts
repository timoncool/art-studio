import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, nextWorkMarkGeneration, type IndexedWork, type WorksFacets, type WorksPage } from "../src/lib/art";
import i18n from "../src/lib/i18n";
import { useStore } from "../src/store";
import { useCreate } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import { createWorksSearch } from "../src/components/create/search/searchStore";
import { chipsOf, DEFAULTS, facetValues, filterCount, isFiltered, queueOperationKey, ratingCounts, worksQuery } from "../src/components/create/search/worksQuery";
import en from "../src/locales/en.json";
import es from "../src/locales/es.json";
import fr from "../src/locales/fr.json";
import pt from "../src/locales/pt.json";
import ru from "../src/locales/ru.json";
import zh from "../src/locales/zh.json";

const fetchMock = vi.fn<(input: string, init: RequestInit) => Promise<Response>>();
const work = (id: string, n = 1): IndexedWork => ({
  n, id, created_at: 1, width: 512, height: 512, prompt: id, operation: "replace", model: "m", seed: 1,
  parent: null, task: null, favorite: false, disliked: false,
});
const facets = (total: number): WorksFacets => ({ total, model: [], operation: [], project: [], favorite: [], disliked: [] });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const page = (works: IndexedWork[], next: number | null = null, counts?: WorksFacets) =>
  json({ works, next, facets: counts } satisfies WorksPage);
const request = (index: number) => {
  const [input, init] = fetchMock.mock.calls[index];
  return { url: new URL(input, "http://localhost"), headers: new Headers(init?.headers) };
};
// load() starts both catalogue reads before the page of works. Neither may
// consume the deferred response whose order the marks tests control.
const localCatalogue = () => fetchMock
  .mockResolvedValueOnce(json({ models: [] }))
  .mockResolvedValueOnce(json({ stages: { create: "local", edit: "local", upscale: "local" } }));
const pendingPage = () => {
  let finish!: (response: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  return (response: Response) => finish(response);
};

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset().mockRejectedValue(new Error("Unexpected fetch"));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("works queries and facets", () => {
  it("encodes lists once, keeps legacy selectors, and distinguishes false from absent", async () => {
    fetchMock.mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([]));
    await art.works({ limit: 60, before: 0, task: "t 1", project: "p/2", q: "猫 & dog", model: ["a+b", "m%2F"],
      operation: ["add", "replace"], favorite: false, disliked: true, since: 0, until: 100, facets: true });
    await art.works({ model: [], operation: [], disliked: false, favorite: undefined }, true);
    const first = request(0);
    expect(first.url.pathname).toBe("/works");
    expect(Object.fromEntries(first.url.searchParams)).toEqual({ limit: "60", before: "0", task: "t 1", project: "p/2", q: "猫 & dog",
      model: "a+b,m%2F", operation: "add,replace", favorite: "0", disliked: "1", since: "0", until: "100", facets: "1" });
    expect(first.url.search).toContain("model=a%2Bb%2Cm%252F");
    expect(first.headers.has("x-hub-skip")).toBe(false);
    expect(Object.fromEntries(request(1).url.searchParams)).toEqual({ disliked: "0" });
    expect(request(1).headers.get("x-hub-skip")).toBe("1");
  });

  it("sends query parameters on WebViews without URLSearchParams.size", async () => {
    class WebViewSearchParams extends URLSearchParams {}
    Object.defineProperty(WebViewSearchParams.prototype, "size", { value: undefined });
    vi.stubGlobal("URLSearchParams", WebViewSearchParams);
    fetchMock.mockResolvedValueOnce(page([], null, facets(0))).mockResolvedValueOnce(page([]));
    await art.works({ project: "p", before: 20, facets: true });
    await art.works({ model: [] });
    expect(Object.fromEntries(request(0).url.searchParams)).toEqual({ project: "p", before: "20", facets: "1" });
    expect(request(1).url.search).toBe("");
  });

  it("builds the default scope and local-calendar windows without changing the input date", () => {
    const now = new Date(2026, 2, 10, 18, 30);
    expect(worksQuery(DEFAULTS, null)).toEqual({ limit: 60 });
    expect(worksQuery({ ...DEFAULTS, words: "  " }, "p")).toEqual({ limit: 60, project: "p" });
    for (const [when, day] of [["today", 10], ["week", 4], ["month", -19]] as const) {
      expect(worksQuery({ ...DEFAULTS, when }, null, { now }).since).toBe(new Date(2026, 2, day).getTime() / 1000);
    }
    expect(now.getHours()).toBe(18);
    expect(worksQuery({ ...DEFAULTS, words: "  cat  ", scope: "all", rating: "liked", models: ["m", "n"], operations: ["remove"] }, "p",
      { before: 5, limit: 120, facets: true })).toEqual({ q: "cat", model: ["m", "n"], operation: ["remove"], favorite: true, before: 5, limit: 120, facets: true });
    expect(worksQuery({ ...DEFAULTS, rating: "disliked" }, null)).toEqual({ limit: 60, disliked: true });
  });

  it("sends semantic search and artifact filters and clears them as chips", () => {
    expect(worksQuery({ ...DEFAULTS, words: "cat", semantic: true, artifact: "blurry" }, null))
      .toEqual({ limit: 60, q: "cat", semantic: 1, artifact: "blurry" });
    expect(worksQuery({ ...DEFAULTS, semantic: true }, null)).toEqual({ limit: 60 });
    expect(chipsOf({ ...DEFAULTS, artifact: "overexposed" })).toEqual([
      { id: "artifact:overexposed", kind: "artifact", value: "overexposed", remove: { artifact: undefined } },
    ]);
    expect(isFiltered({ ...DEFAULTS, artifact: "noisy" })).toBe(true);
  });

  it("counts only active filters and keeps chip removals specific", () => {
    expect(isFiltered({ ...DEFAULTS, words: " \t " })).toBe(false);
    expect(isFiltered({ ...DEFAULTS, words: " cat " })).toBe(true);
    const state = { ...DEFAULTS, rating: "liked", when: "today", scope: "all", models: ["a", "b"], operations: ["edit"] } as const;
    const filters = { ...state, models: [...state.models], operations: [...state.operations] };
    expect(filterCount(filters)).toBe(6);
    expect(chipsOf(filters).map(({ kind, value, remove }) => [kind, value, remove])).toEqual([
      ["rating", "liked", { rating: "any" }], ["model", "a", { models: ["b"] }], ["model", "b", { models: ["a"] }],
      ["operation", "edit", { operations: [] }], ["when", "today", { when: "all" }], ["project", "all", { scope: "project" }],
    ]);
  });

  it("exposes zero counts after loading, without mistaking opposite-rating counts for zero", () => {
    const counts = { ...facets(5), favorite: [{ value: true, count: 2 }], disliked: [{ value: false, count: 5 }] };
    expect(ratingCounts("any", null)).toEqual({ any: null, liked: null, disliked: null });
    expect(ratingCounts("any", counts)).toEqual({ any: 5, liked: 2, disliked: 0 });
    expect(ratingCounts("liked", counts)).toEqual({ any: null, liked: 2, disliked: null });
    expect(ratingCounts("disliked", counts)).toEqual({ any: null, liked: null, disliked: 0 });
    expect(facetValues([{ value: "a", count: 1 }, { value: "b", count: 4 }], ["c", "a"])).toEqual([
      { value: "b", count: 4 }, { value: "a", count: 1 }, { value: "c", count: 0 },
    ]);
  });

  it("uses distinct translated operation labels, including region edits, grids and other operations", () => {
    const standard = ["create", "refine", "fill", "edit", "upscale", "extend"];
    for (const operation of standard) {
      expect(queueOperationKey(operation)).toBe(`queue.operation.${operation}`);
    }
    expect(queueOperationKey("grid")).toBe("grid.view.badge");
    const keys = [...standard, "add", "remove", "replace", "grid", "unrecognized"].map(queueOperationKey);
    for (const locale of [en, es, fr, pt, ru, zh]) {
      const labels = keys.map((key) => key.split(".").reduce<unknown>((value, part) => (value as Record<string, unknown>)?.[part], locale));
      for (const label of labels) expect(label).toEqual(expect.stringMatching(/\S/));
      expect(new Set(labels).size).toBe(labels.length);
    }
  });
});

describe("works search state", () => {
  it("keeps independent instances; mounting does not double-fetch and only the feed closes", async () => {
    const onPage = vi.fn();
    const feed = createWorksSearch({ alwaysOpen: false, onPage });
    const library = createWorksSearch({ alwaysOpen: true });
    feed.getState().setProject("feed-project");
    feed.getState().openSearch();
    await feed.getState().search();
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(page([work("library")], null, facets(1)));
    library.getState().setProject("library-project");
    await library.getState().search();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(request(0).url.searchParams.get("project")).toBe("library-project");
    library.getState().closeSearch();
    expect(library.getState().open).toBe(true);

    fetchMock.mockResolvedValueOnce(page([work("feed", 8)], 8, facets(2)));
    feed.getState().setWords("picture");
    await vi.advanceTimersByTimeAsync(249);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await feed.getState().search();
    expect(onPage).toHaveBeenCalledExactlyOnceWith([work("feed", 8)], expect.any(Number));
    expect(request(1).url.searchParams.get("project")).toBe("feed-project");
    feed.getState().view("feed");
    const stale = pendingPage();
    feed.getState().setFilters({ rating: "liked" });
    feed.getState().reread();
    feed.getState().closeSearch();
    stale(page([work("stale", 2)], 2, facets(12)));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(feed.getState()).toMatchObject({ open: false, state: DEFAULTS, found: [], facets: null, next: null, viewing: null, chipOrder: [], phase: "idle" });
    expect(library.getState().found).toEqual([work("library")]);
    feed.getState().openSearch();
    expect(feed.getState().state).toEqual(DEFAULTS);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("tracks chip insertion order and resets filters without erasing words or waiting for typing", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(page([], null, facets(0))));
    const store = createWorksSearch({ alwaysOpen: false });
    store.getState().openSearch();
    store.getState().setWords("cat");
    store.getState().setFilters({ operations: ["edit", "remove"] });
    store.getState().setFilters({ rating: "liked" });
    store.getState().setFilters({ operations: ["remove", "add"] });
    expect(store.getState().chipOrder).toEqual(["operation:remove", "rating:liked", "operation:add"]);
    store.getState().resetFilters();
    expect(store.getState().chipOrder).toEqual([]);
    expect(store.getState().state).toEqual({ ...DEFAULTS, words: "cat" });
    await vi.advanceTimersByTimeAsync(250);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(Object.fromEntries(request(3).url.searchParams)).toEqual({ limit: "60", q: "cat", facets: "1" });
  });

  it("clears every detector filter, including level zero, without losing search mode and order", () => {
    fetchMock.mockImplementation(() => Promise.resolve(page([], null, facets(0))));
    const store = createWorksSearch({ alwaysOpen: false });
    store.getState().openSearch();
    const keep = { ...DEFAULTS, words: "shore", semantic: true, sort: "random" as const, randomSeed: 10 };
    store.getState().applyState({ ...keep, detectorLevel: 0, detectorCategory: "blood", artifact: "noisy", minQuality: 20 });
    store.getState().resetFilters();
    expect(store.getState().chipOrder).toEqual([]);
    expect(store.getState().state).toEqual(keep);
  });

  it("invalidates requests in the typing gap and again on project changes", async () => {
    const onPage = vi.fn();
    const store = createWorksSearch({ alwaysOpen: true, onPage });
    fetchMock.mockResolvedValueOnce(page([work("baseline", 2)], 2, facets(2)));
    await store.getState().search();
    onPage.mockClear();
    const stale = pendingPage();
    const oldPage = store.getState().more();
    store.getState().setWords("  forest  ");
    stale(page([work("stale page")]));
    await oldPage;
    await store.getState().more();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(store.getState()).toMatchObject({ found: [work("baseline", 2)], next: null, phase: "loading" });

    const oldProject = pendingPage();
    await vi.advanceTimersByTimeAsync(250);
    fetchMock.mockResolvedValueOnce(page([work("new project", 5)], 5, facets(3)));
    store.getState().setProject("new");
    await store.getState().search();
    oldProject(page([work("stale project", 4)], 4, facets(4)));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(Object.fromEntries(request(3).url.searchParams)).toEqual({ limit: "60", q: "forest", project: "new", facets: "1" });
    expect(store.getState()).toMatchObject({ found: [work("new project", 5)], next: 5, facets: facets(3) });
    expect(onPage).toHaveBeenCalledExactlyOnceWith([work("new project", 5)], expect.any(Number));
  });

  it("reports missing facets, coded HTTP failures and rejected fetches distinctly", async () => {
    const onPage = vi.fn();
    const store = createWorksSearch({ alwaysOpen: true, onPage });
    fetchMock.mockResolvedValueOnce(page([{ ...work("missing-facets"), favorite: true }]))
      .mockResolvedValueOnce(json({ error: "bad_request", detail: "model: a list of nonempty values" }, 400))
      .mockResolvedValueOnce(json({ error: "library_index", detail: "index error" }, 500))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    for (const expected of [
      { kind: "indexFailed", code: "works_missing_facets", detail: null },
      { kind: "badQuery", code: "bad_request", detail: "model: a list of nonempty values" },
      { kind: "indexFailed", code: "library_index", detail: "index error" },
      { kind: "offline", code: null, detail: "Failed to fetch" },
    ]) {
      await store.getState().search();
      expect(store.getState()).toMatchObject({ phase: "failed", error: expected, facets: null });
    }
    expect(onPage).not.toHaveBeenCalled();
  });

  it("reports the exact malformed field without publishing partial search results", async () => {
    const onPage = vi.fn();
    const store = createWorksSearch({ alwaysOpen: true, onPage });
    const original = work("validated", 3);
    const counts = facets(2);
    fetchMock.mockResolvedValueOnce(page([original], 3, counts));
    await store.getState().search();

    const valid = { works: [original], next: null, facets: counts };
    const invalid: [unknown, string][] = [
      [null, "page"],
      [{ ...valid, works: null }, "works"],
      [{ ...valid, works: [null] }, "works.0"],
      [{ ...valid, works: [{ ...original, favorite: "true" }] }, "works.0.favorite"],
      [{ ...valid, facets: {} }, "facets.total"],
      [{ ...valid, facets: { ...counts, disliked: null } }, "facets.disliked"],
      [{ ...valid, facets: { ...counts, favorite: [{ value: "true", count: 1 }] } }, "facets.favorite.0.value"],
      [{ ...valid, facets: { ...counts, project: [{ value: null, count: -1 }] } }, "facets.project.0.count"],
    ];
    for (const [body, field] of invalid) {
      fetchMock.mockResolvedValueOnce(json(body));
      store.getState().reread();
      await vi.advanceTimersByTimeAsync(500);
      expect(store.getState()).toMatchObject({
        found: [original], next: 3, facets: counts, phase: "failed",
        error: { kind: "indexFailed", code: "works_invalid_page", detail: field },
      });
    }

    fetchMock.mockResolvedValueOnce(json({ works: null, next: null }));
    await store.getState().more();
    expect(store.getState()).toMatchObject({
      found: [original], next: 3, facets: counts, phase: "failed",
      error: { kind: "moreFailed", code: "works_invalid_page", detail: "works" },
    });
    expect(onPage).toHaveBeenCalledTimes(1);
  });

  it("clears the previous project's results and viewer even when the new search fails", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    const original = { ...work("original"), project: "a" };
    fetchMock.mockResolvedValueOnce(page([original], null, facets(1)));
    store.getState().setProject("a");
    await store.getState().search();
    store.getState().view(original.id);

    const finish = pendingPage();
    store.getState().setProject("b");
    expect(store.getState()).toMatchObject({ found: [], viewing: null, facets: null, next: null, phase: "loading" });
    finish(json({ error: "index_io" }, 500));
    await store.getState().search();
    expect(request(1).url.searchParams.get("project")).toBe("b");
    expect(store.getState()).toMatchObject({ found: [], viewing: null, phase: "failed" });
  });

  it("retains all-project results until the effective project filter changes", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    const original = { ...work("original", 20), project: "a" };
    const older = { ...work("older", 10), project: "z" };
    const counts = facets(3);
    fetchMock.mockResolvedValueOnce(page([original], 20, counts));
    store.getState().setFilters({ scope: "all" });
    await store.getState().search();
    store.getState().view(original.id);
    fetchMock.mockResolvedValueOnce(page([older], 10));
    await store.getState().more();

    const finish = pendingPage();
    const more = store.getState().more();
    store.getState().setProject("b");
    expect(store.getState()).toMatchObject({
      projectId: "b", found: [original, older], viewing: original.id, facets: counts, next: 10, phase: "more",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const last = work("last", 9);
    finish(page([last]));
    await more;
    expect(store.getState()).toMatchObject({ found: [original, older, last], facets: counts, next: null, viewing: original.id });
    expect(request(2).url.searchParams.has("project")).toBe(false);

    const scoped = pendingPage();
    store.getState().setFilters({ scope: "project" });
    expect(store.getState()).toMatchObject({ found: [], viewing: null });
    scoped(page([], null, facets(0)));
    await store.getState().search();
    expect(request(3).url.searchParams.get("project")).toBe("b");
  });

  it("uses the current cursor without facets, preserves the results on failure, and retries that cursor", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    fetchMock.mockResolvedValueOnce(page([work("a", 4)], 4, facets(2)))
      .mockResolvedValueOnce(json({ error: "index_io", detail: "index is locked" }, 500))
      .mockResolvedValueOnce(page([work("a", 3), work("b", 2), work("b", 1)]));
    await store.getState().search();
    await store.getState().more();
    expect(store.getState()).toMatchObject({ phase: "failed", error: { kind: "moreFailed", code: "index_io", detail: "index is locked" }, found: [work("a", 4)], next: 4 });
    await store.getState().more();
    const params = { limit: "60", before: "4" };
    expect(Object.fromEntries(request(1).url.searchParams)).toEqual(params);
    expect(Object.fromEntries(request(2).url.searchParams)).toEqual(params);
    expect(store.getState()).toMatchObject({ phase: "ready", error: null, found: [work("a", 4), work("b", 2)], facets: facets(2), next: null });
    await store.getState().more();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("trails works changes and refreshes the full loaded range after pagination settles", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    fetchMock.mockResolvedValueOnce(page([work("a", 11), work("b", 10)], 10, facets(4)));
    await store.getState().search();
    store.getState().view("b");
    const finishMore = pendingPage();
    const more = store.getState().more();
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(400);
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(499);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const finishRefresh = pendingPage();
    finishMore(page([work("c", 9), work("d", 8)], 8));
    await more;
    expect(Object.fromEntries(request(2).url.searchParams)).toEqual({ limit: "4", facets: "1" });
    expect(request(2).headers.get("x-hub-skip")).toBe("1");
    const afterRefresh = store.getState().more();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    fetchMock.mockResolvedValueOnce(page([work("d", 8)], 8)).mockResolvedValueOnce(page([work("e")]));
    finishRefresh(page([work("new", 12), work("a", 11), work("b", 10), work("c", 9)], 9, facets(6)));
    await afterRefresh;
    expect(request(3).url.searchParams.get("before")).toBe("9");
    expect(request(3).headers.get("x-hub-skip")).toBe("1");
    expect(request(4).url.searchParams.get("before")).toBe("8");
    expect(request(4).headers.has("x-hub-skip")).toBe(false);
    expect(store.getState()).toMatchObject({ viewing: "b", facets: facets(6), next: null, phase: "ready" });
    expect(store.getState().found.map(({ id }) => id)).toEqual(["new", "a", "b", "c", "d", "e"]);
  });

  it("keeps a load-more action queued across consecutive refreshes", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    fetchMock.mockResolvedValueOnce(page([work("a", 10)], 10, facets(4)));
    await store.getState().search();
    const finishFirst = pendingPage();
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    const more = store.getState().more();

    const finishSecond = pendingPage();
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    finishFirst(page([work("b", 10)], 10, facets(5)));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(request(2).headers.get("x-hub-skip")).toBe("1");

    fetchMock.mockResolvedValueOnce(page([work("c")]));
    finishSecond(page([work("latest", 10)], 10, facets(6)));
    await more;
    expect(request(3).url.searchParams.get("before")).toBe("10");
    expect(store.getState().found).toEqual([work("latest", 10), work("c")]);
  });

  it("keeps a failed refresh visible and does not consume its old cursor for queued pagination", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    const original = work("original", 10);
    fetchMock.mockResolvedValueOnce(page([original], 10, facets(4)));
    await store.getState().search();
    const finish = pendingPage();
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    const more = store.getState().more();
    fetchMock.mockResolvedValueOnce(page([work("older")]));
    finish(json({ error: "index_io", detail: "index is locked" }, 500));
    await more;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(store.getState()).toMatchObject({
      found: [original], next: 10, facets: facets(4), phase: "failed",
      error: { kind: "indexFailed", code: "index_io", detail: "index is locked" },
    });
  });

  it("keeps an already loaded match when a new work arrives in an exhausted range", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    fetchMock.mockResolvedValueOnce(page([work("old")], null, facets(1)));
    await store.getState().search();
    store.getState().view("old");
    fetchMock.mockResolvedValueOnce(page([work("new", 2)], 2, facets(2)))
      .mockResolvedValueOnce(page([work("old")]));
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    expect(Object.fromEntries(request(2).url.searchParams)).toEqual({ limit: "60", before: "2" });
    expect(store.getState()).toMatchObject({ found: [work("new", 2), work("old")], viewing: "old", next: null, facets: facets(2) });
  });

  it("retains newly arrived matches without pulling older rows past the loaded cursor", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    const loaded = Array.from({ length: 60 }, (_, i) => work(`loaded${i}`, 159 - i));
    const older = Array.from({ length: 59 }, (_, i) => work(`older${i}`, 99 - i));
    const newest = work("newest", 160);
    fetchMock.mockResolvedValueOnce(page(loaded, 100, facets(200)));
    await store.getState().search();
    fetchMock.mockResolvedValueOnce(page([newest, ...loaded.slice(0, -1)], 101, facets(201)))
      .mockResolvedValueOnce(page([loaded[59], ...older], 41));
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    expect(request(2).url.searchParams.get("before")).toBe("101");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(store.getState()).toMatchObject({ found: [newest, ...loaded], next: 100, facets: facets(201) });
    fetchMock.mockResolvedValueOnce(page(older));
    await store.getState().more();
    expect(request(3).url.searchParams.get("before")).toBe("100");
    expect(store.getState().found).toEqual([newest, ...loaded, ...older]);
  });

  it.each(["head-remains", "only-older", "exhausted"] as const)("refreshes across a removed boundary: %s", async (scenario) => {
    const store = createWorksSearch({ alwaysOpen: true });
    const head = work("head", 20);
    const boundary = work("removed-boundary", 15);
    const firstOlder = work("first-older", 12);
    const lastOlder = work("last-older", 8);
    fetchMock.mockResolvedValueOnce(page([head, boundary], 15, facets(4)));
    await store.getState().search();
    store.getState().view(boundary.id);

    const retained = scenario === "only-older" ? [] : [head];
    const older = scenario === "exhausted" ? [] : [firstOlder, lastOlder];
    const total = retained.length + older.length;
    const snapshot = [...retained, ...older].slice(0, 2);
    fetchMock.mockResolvedValueOnce(page(snapshot, total > 2 ? firstOlder.n : null, facets(total)));
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(store.getState()).toMatchObject({
      found: retained, phase: "ready", error: null, facets: facets(total),
      viewing: retained.length ? head.id : null, next: older.length ? 15 : null,
    });

    if (older.length) fetchMock.mockResolvedValueOnce(page(older));
    await store.getState().more();
    if (older.length) expect(request(2).url.searchParams.get("before")).toBe("15");
    expect(store.getState()).toMatchObject({ found: [...retained, ...older], next: null });
  });

  it("reports malformed row and continuation cursors without losing the previous range", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    const original = work("original", 15);
    fetchMock.mockResolvedValueOnce(page([original], 15, facets(2)));
    await store.getState().search();
    for (const invalid of [
      page([work("missing-cursor", NaN)], null, facets(1)),
      page([work("low", 3), work("high", 4)], null, facets(2)),
      page([work("mismatched-next", 10)], 9, facets(2)),
      page([], 10, facets(2)),
    ]) {
      fetchMock.mockResolvedValueOnce(invalid);
      store.getState().reread();
      await vi.advanceTimersByTimeAsync(500);
      expect(store.getState()).toMatchObject({
        found: [original], next: 15, phase: "failed", error: { kind: "indexFailed", code: "works_invalid_cursor" },
      });
    }
    fetchMock.mockResolvedValueOnce(page([work("out-of-bounds", 15)]));
    await store.getState().more();
    expect(store.getState()).toMatchObject({
      found: [original], next: 15, phase: "failed", error: { kind: "moreFailed", code: "works_invalid_cursor" },
    });
  });

  it("revalidates the exhausted tail beyond the server cap, even when the head is unchanged", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    const works = Array.from({ length: 240 }, (_, i) => ({ ...work(`w${i}`, 959 - i - (i >= 165 ? 1 : 0)), favorite: true }));
    fetchMock.mockResolvedValueOnce(page(works.slice(0, 60), 900, facets(240)))
      .mockResolvedValueOnce(page(works.slice(60, 120), 840)).mockResolvedValueOnce(page(works.slice(120, 180), works[179].n))
      .mockResolvedValueOnce(page(works.slice(180)));
    store.getState().setFilters({ rating: "liked" });
    await store.getState().search();
    for (let i = 0; i < 3; i++) await store.getState().more();
    expect(store.getState()).toMatchObject({ found: works, next: null, phase: "ready" });
    store.getState().view("w150");

    const added = { ...work("now-liked", 794), favorite: true };
    const updated = [...works.slice(0, 150), ...works.slice(151, 165), added, ...works.slice(165)];
    fetchMock.mockResolvedValueOnce(page(works.slice(0, 60), 900, facets(240)))
      .mockResolvedValueOnce(page(updated.slice(60)));
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    expect(Object.fromEntries(request(4).url.searchParams)).toEqual({ limit: "60", favorite: "1", facets: "1" });
    expect(Object.fromEntries(request(5).url.searchParams)).toEqual({ limit: "180", favorite: "1", before: "900" });
    expect(request(5).headers.get("x-hub-skip")).toBe("1");
    expect(store.getState()).toMatchObject({ found: updated, viewing: "w151", next: null, facets: facets(240) });
  });

  it("moves the viewer to the previous remaining work or closes it when none remain", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    const first = work("a", 2);
    fetchMock.mockResolvedValueOnce(page([first, work("b")], null, facets(2)))
      .mockResolvedValueOnce(page([first], null, facets(1)))
      .mockResolvedValueOnce(page([], null, facets(0)));
    await store.getState().search();
    store.getState().view("b");
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    expect(store.getState().viewing).toBe("a");
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    expect(store.getState().viewing).toBeNull();
  });

  it("rebuilds the loaded range with the new cutoff after local midnight", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    const old = Array.from({ length: 240 }, (_, i) => work(`old${i}`, 959 - i));
    const fresh = Array.from({ length: 240 }, (_, i) => work(`new${i}`, 1259 - i));
    const today = new Date(2026, 2, 10);
    const tomorrow = new Date(2026, 2, 11);
    vi.setSystemTime(today);
    fetchMock.mockResolvedValueOnce(page(old.slice(0, 60), 900, facets(300)))
      .mockResolvedValueOnce(page(old.slice(60, 120), 840)).mockResolvedValueOnce(page(old.slice(120, 180), 780))
      .mockResolvedValueOnce(page(old.slice(180), 720));
    store.getState().setFilters({ when: "today" });
    await store.getState().search();
    for (let i = 0; i < 3; i++) await store.getState().more();
    expect(request(3).url.searchParams.get("since")).toBe(String(today.getTime() / 1000));

    vi.setSystemTime(tomorrow);
    fetchMock.mockResolvedValueOnce(page(fresh.slice(0, 60), 1200, facets(260)))
      .mockResolvedValueOnce(page(fresh.slice(60), 1020));
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    const since = String(tomorrow.getTime() / 1000);
    expect(Object.fromEntries(request(4).url.searchParams)).toEqual({ limit: "60", since, facets: "1" });
    expect(Object.fromEntries(request(5).url.searchParams)).toEqual({ limit: "180", since, before: "1200" });
    expect(store.getState()).toMatchObject({ found: fresh, next: 1020, facets: facets(260) });
    fetchMock.mockResolvedValueOnce(page([work("later")]));
    await store.getState().more();
    expect(Object.fromEntries(request(6).url.searchParams)).toEqual({ limit: "60", since, before: "1020" });
  });

  it("rebuilds an expired date range before load more even without a works-change event", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    const today = new Date(2026, 2, 10);
    const tomorrow = new Date(2026, 2, 11);
    vi.setSystemTime(today);
    fetchMock.mockResolvedValueOnce(page([work("yesterday", 10)], 10, facets(2)));
    store.getState().setFilters({ when: "today" });
    await store.getState().search();

    vi.setSystemTime(tomorrow);
    fetchMock.mockResolvedValueOnce(page([work("today", 20)], 20, facets(2)))
      .mockResolvedValueOnce(page([work("more today")]));
    await store.getState().more();
    const since = String(tomorrow.getTime() / 1000);
    expect(Object.fromEntries(request(1).url.searchParams)).toEqual({ limit: "1", since, facets: "1" });
    expect(Object.fromEntries(request(2).url.searchParams)).toEqual({ limit: "60", since, before: "20" });
    expect(store.getState()).toMatchObject({ found: [work("today", 20), work("more today")], next: null });
  });

  it("patches cached marks without changing the total and forgets confirmed deletions before rereading", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    fetchMock.mockResolvedValueOnce(page([work("a", 11), work("b", 10)], 10, facets(3)));
    await store.getState().search();
    store.getState().patchMarks("b", { favorite: true, disliked: false });
    expect(store.getState().found[1]).toMatchObject({ id: "b", favorite: true });
    expect(store.getState().facets?.total).toBe(3);
    store.getState().view("a");
    const finishMore = pendingPage();
    const more = store.getState().more();
    store.getState().forget(["a"]);
    expect(store.getState().found.map(({ id }) => id)).toEqual(["b"]);
    expect(store.getState().viewing).toBe("b");
    finishMore(page([work("a"), work("stale", 2)]));
    await more;
    expect(store.getState().found.map(({ id }) => id)).toEqual(["b"]);
    fetchMock.mockResolvedValueOnce(page([work("b", 10)], 10, facets(2)));
    await vi.advanceTimersByTimeAsync(500);
    expect(store.getState()).toMatchObject({ found: [work("b", 10)], next: 10, facets: facets(2), viewing: "b" });
  });

  it("uses 60 when a refresh has no range for the current query", async () => {
    const store = createWorksSearch({ alwaysOpen: true });
    fetchMock.mockResolvedValueOnce(page([work("old", 2)], 2, facets(2)))
      .mockResolvedValueOnce(json({ error: "index_io" }, 500));
    await store.getState().search();
    store.getState().setProject("new");
    await store.getState().search();
    fetchMock.mockResolvedValueOnce(page([], null, facets(0)));
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    expect(Object.fromEntries(request(2).url.searchParams)).toEqual({ limit: "60", project: "new", facets: "1" });
    expect(store.getState().found).toEqual([]);
  });

  it("preserves marks patched during a refresh but accepts marks from later reads", async () => {
    const onPage = vi.fn();
    const store = createWorksSearch({ alwaysOpen: true, onPage });
    const original = work("a");
    fetchMock.mockResolvedValueOnce(page([original], null, facets(1)));
    await store.getState().search();

    const finishRefresh = pendingPage();
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    store.getState().patchMarks("a", { favorite: true, disliked: false });
    finishRefresh(page([original], null, facets(1)));
    await vi.advanceTimersByTimeAsync(0);
    const patched = { ...original, favorite: true };
    expect(store.getState().found).toEqual([patched]);
    expect(onPage).toHaveBeenLastCalledWith([patched], expect.any(Number));

    const updated = { ...original, disliked: true };
    fetchMock.mockResolvedValueOnce(page([updated], null, facets(1)));
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    expect(store.getState().found).toEqual([updated]);
  });

  it("overlays a mark write on the pending refresh head but not on a newer tail request", async () => {
    const onPage = vi.fn();
    const store = createWorksSearch({ alwaysOpen: true, onPage });
    const head = work("patch-head", 4);
    const tail = work("patch-tail", 3);
    const newest = work("patch-newest", 5);
    const local = { favorite: true, disliked: false };
    const patchedHead = { ...head, ...local };
    const remoteTail = { ...tail, disliked: true };
    fetchMock.mockResolvedValueOnce(page([head, tail], 3, facets(3)));
    await store.getState().search();
    onPage.mockClear();

    const finishHead = pendingPage();
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    store.getState().patchMarks(head.id, local);
    store.getState().patchMarks(tail.id, local);
    expect(store.getState().found).toEqual([patchedHead, { ...tail, ...local }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockResolvedValueOnce(page([remoteTail], 3));
    finishHead(page([newest, head], 4, facets(4)));
    await vi.advanceTimersByTimeAsync(0);

    expect(request(2).url.searchParams.get("before")).toBe("4");
    expect(store.getState()).toMatchObject({ found: [newest, patchedHead, remoteTail], next: 3, phase: "ready" });
    expect(onPage).toHaveBeenCalledTimes(2);
    expect(onPage).toHaveBeenNthCalledWith(1, [newest, patchedHead], expect.any(Number));
    expect(onPage).toHaveBeenNthCalledWith(2, [remoteTail], expect.any(Number));
  });
});

it.each(["load", "search"] as const)("rejects an older %s mark snapshot even when the newer read did not change the marks", async (older) => {
  const previous = useCreate.getState();
  const { knowMarks, load } = previous;
  const store = createWorksSearch({ alwaysOpen: true, onPage: knowMarks });
  const original = work("overlapping-snapshots");
  const stale = { ...original, n: 2, favorite: true };
  const unrelated = work("unrelated-older-snapshot");
  useCreate.setState({ marks: {} });
  knowMarks([original]);
  try {
    if (older === "load") localCatalogue();
    const finishOlder = pendingPage();
    const olderRead = older === "load" ? load() : store.getState().search();

    if (older === "search") localCatalogue();
    fetchMock.mockResolvedValueOnce(page([original], null, facets(1)));
    await (older === "search" ? load() : store.getState().search());
    finishOlder(page([stale, unrelated], null, facets(2)));
    await olderRead;

    expect(useCreate.getState().loadError).toBeNull();
    expect(request(older === "load" ? 1 : 2).url.pathname).toBe("/cloud/policy");
    expect(useCreate.getState().marks).toEqual({
      [original.id]: { favorite: false, disliked: false },
      [unrelated.id]: { favorite: false, disliked: false },
    });
  } finally {
    useCreate.setState(previous);
  }
});

it("learns refresh head and tail marks with the generation of each page request", async () => {
  const previous = useCreate.getState();
  const { knowMarks, load, mark } = previous;
  const onPage = vi.fn(knowMarks);
  const store = createWorksSearch({ alwaysOpen: true, onPage });
  const head = work("refresh-head", 4);
  const tail = work("refresh-tail", 3);
  const older = work("refresh-older", 2);
  const newest = work("refresh-newest", 5);
  const liked = { favorite: true, disliked: false };
  useCreate.setState({ marks: {} });
  try {
    fetchMock.mockResolvedValueOnce(page([head, tail], 3, facets(3)));
    await store.getState().search();
    onPage.mockClear();

    const finishHead = pendingPage();
    store.getState().reread();
    await vi.advanceTimersByTimeAsync(500);
    localCatalogue().mockResolvedValueOnce(page([{ ...head, ...liked }, tail]));
    await load();
    expect(useCreate.getState().loadError).toBeNull();
    expect(request(3).url.pathname).toBe("/cloud/policy");

    const finishTail = pendingPage();
    finishHead(page([newest, head], 4, facets(4)));
    await vi.advanceTimersByTimeAsync(0);
    expect(request(5).url.searchParams.get("before")).toBe("4");
    expect(onPage).not.toHaveBeenCalled();
    expect(useCreate.getState().marks[tail.id]).toEqual({ favorite: false, disliked: false });

    const likedTail = { ...tail, ...liked };
    finishTail(page([likedTail, older]));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState()).toMatchObject({ found: [newest, head, likedTail], next: 3, phase: "ready" });
    expect(onPage).toHaveBeenNthCalledWith(1, [newest, head], expect.any(Number));
    expect(onPage).toHaveBeenNthCalledWith(2, [likedTail], expect.any(Number));
    expect(useCreate.getState().marks).toMatchObject({ [head.id]: liked, [tail.id]: liked });
    expect(useCreate.getState().marks[older.id]).toBeUndefined();

    fetchMock.mockResolvedValueOnce(json({ favorite: false, disliked: false }));
    await mark(tail.id, "favorite");
    expect(fetchMock.mock.calls[6][1].body).toBe('{"favorite":false}');
  } finally {
    useCreate.setState(previous);
  }
});

it.each(["before", "after"] as const)("reconciles a search that finishes %s the delayed local write response", async (timing) => {
  const { marks: previousMarks, knowMarks, mark } = useCreate.getState();
  const store = createWorksSearch({ alwaysOpen: true, onPage: knowMarks });
  const original = work(`changed-during-search-${timing}`);
  const local = { favorite: true, disliked: false };
  const remote = { favorite: false, disliked: true };
  useCreate.setState({ marks: {} });
  try {
    const finishWrite = pendingPage();
    const marking = mark(original.id, "favorite");
    const finishSearch = pendingPage();
    const searching = store.getState().search();
    // The search sees the other client’s committed write while the local PATCH response is still in flight.
    const searchSnapshot = page([{ ...original, ...remote }], null, facets(1));
    if (timing === "before") {
      finishSearch(searchSnapshot);
      await searching;
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
    const finishReconciliation = pendingPage();
    finishWrite(json(local));
    if (timing === "after") {
      await marking;
      finishSearch(searchSnapshot);
      await searching;
    } else {
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(useCreate.getState().marks[original.id]).toEqual(local);
    expect(request(2).url.pathname).toBe(`/works/${original.id}`);
    expect(request(2).headers.get("x-hub-skip")).toBe("1");
    expect(fetchMock).toHaveBeenCalledTimes(3);

    finishReconciliation(json(remote));
    await marking;
    await vi.advanceTimersByTimeAsync(0);
    expect(useCreate.getState().marks[original.id]).toEqual(remote);

    fetchMock.mockResolvedValueOnce(json({ favorite: false, disliked: false }));
    await mark(original.id, "disliked");
    expect(fetchMock.mock.calls[3][1].body).toBe('{"disliked":false}');
  } finally {
    useCreate.setState({ marks: previousMarks });
  }
});

it("coalesces suppressed reads and ignores reconciliation superseded by a later local operation", async () => {
  const previous = useCreate.getState();
  const { knowMarks, mark } = previous;
  const original = work("superseded-reconciliation");
  const local = { favorite: true, disliked: false };
  const remote = { favorite: false, disliked: true };
  const firstRead = nextWorkMarkGeneration();
  const secondRead = nextWorkMarkGeneration();
  useCreate.setState({ marks: {}, submitError: null });
  try {
    fetchMock.mockResolvedValueOnce(json(local));
    await mark(original.id, "favorite");
    const finishOldRead = pendingPage();
    knowMarks([original], firstRead);
    knowMarks([original], secondRead);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const finishWrite = pendingPage();
    const later = mark(original.id, "favorite");
    const finishNewRead = pendingPage();
    finishWrite(json({ error: "library_index", detail: "mark write failed" }, 500));
    await vi.advanceTimersByTimeAsync(0);
    expect(useCreate.getState()).toMatchObject({ marks: { [original.id]: local }, submitError: "mark write failed" });

    finishOldRead(json(remote));
    await vi.advanceTimersByTimeAsync(0);
    expect(useCreate.getState().marks[original.id]).toEqual(local);
    finishNewRead(json(remote));
    await later;
    await vi.advanceTimersByTimeAsync(0);
    expect(useCreate.getState()).toMatchObject({ marks: { [original.id]: remote }, submitError: "mark write failed" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  } finally {
    useCreate.setState(previous);
  }
});

it("continues marking the batch while the first work's authoritative read is pending", async () => {
  const previous = useCreate.getState();
  const first = work("batch-first");
  const second = work("batch-second");
  const liked = { favorite: true, disliked: false };
  const reconciled = { favorite: false, disliked: true };
  useCreate.setState({ marks: {} });
  const finishFirstWrite = pendingPage();
  const marking = useFeed.getState().markWorks([first.id, second.id], "favorite");
  previous.knowMarks([first], nextWorkMarkGeneration());
  const finishRead = pendingPage();
  fetchMock.mockResolvedValueOnce(json(liked));
  finishFirstWrite(json(liked));
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock.mock.calls.map(([url, init]) => [new URL(url, "http://localhost").pathname, init.method ?? "GET"])).toEqual([
      [`/works/${first.id}`, "PATCH"], [`/works/${first.id}`, "GET"], [`/works/${second.id}`, "PATCH"],
    ]);
    await marking;
    expect(useCreate.getState().marks).toEqual({ [first.id]: liked, [second.id]: liked });
  } finally {
    finishRead(json(reconciled));
    await marking;
    await vi.advanceTimersByTimeAsync(0);
    useCreate.setState(previous);
  }
});

it("reports a failed authoritative mark read without replacing a creation refusal or confirmed mark", async () => {
  const previous = useCreate.getState();
  const activities = useStore.getState().activities;
  const { enqueue, knowMarks, mark } = previous;
  const original = work("reconciliation-failed");
  const local = { favorite: true, disliked: false };
  const reading = nextWorkMarkGeneration();
  const requested = { width: 128, height: 128 };
  const alternative = { width: 256, height: 256 };
  useCreate.setState({ marks: {}, submitting: false, modelId: "m" });
  useStore.setState({ activities: [] });
  try {
    fetchMock.mockResolvedValueOnce(json(local));
    await mark(original.id, "favorite");
    const finishRead = pendingPage();
    knowMarks([original], reading);
    fetchMock.mockResolvedValueOnce(json({ error: "geometry_refused", detail: "size refused", requested, alternative }, 422));
    expect(await enqueue({ model: "m", prompt: "test" })).toBe(false);
    fetchMock.mockResolvedValueOnce(json({}));
    finishRead(json({ error: "library_index", detail: "mark read failed" }, 500));
    await vi.advanceTimersByTimeAsync(0);
    expect(useCreate.getState()).toMatchObject({
      marks: { [original.id]: local },
      submitError: "size refused",
      submitRefusal: { code: "geometry_refused", requested, alternative },
      submitRefusalModel: "m",
    });
    const like = i18n.t("create.feed.batchAction.like");
    const dislike = i18n.t("create.feed.batchAction.dislike");
    const detail = i18n.t("create.feed.readFailed");
    expect(useStore.getState().activities).toEqual([
      { t: expect.any(Number), kind: "error", text: `${like} / ${dislike}: ${detail} (mark read failed)` },
    ]);
    expect(request(3).url.pathname).toBe("/journal");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  } finally {
    useCreate.setState(previous);
    useStore.setState({ activities });
  }
});

it("batch-seeds unknown marks and keeps known ones when no read generation is supplied", async () => {
  const { marks: previousMarks, knowMarks } = useCreate.getState();
  useCreate.setState({ marks: {} });
  knowMarks([work("known")]);
  const listener = vi.fn();
  const stop = useCreate.subscribe(listener);
  try {
    const fetched = [{ ...work("known"), favorite: true }, { ...work("new"), disliked: true }];
    knowMarks(fetched);
    knowMarks(fetched);
    expect(useCreate.getState().marks).toEqual({
      known: { favorite: false, disliked: false }, new: { favorite: false, disliked: true },
    });
    expect(listener).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    useCreate.setState({ marks: previousMarks });
  }
});
