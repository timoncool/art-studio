import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { libraryQuery } from "../src/components/library/librarySearch";
import { chipsOf, DEFAULTS, type SearchState } from "../src/components/create/search/worksQuery";
import LibrarySavedViews from "../src/components/library/LibrarySavedViews";
import {
  readLibrarySavedViews, removeLibraryView, saveLibraryView, SAVED_VIEWS_KEY, SAVED_VIEW_LIMIT, SAVED_VIEW_NAME_LIMIT,
} from "../src/components/library/savedViewsStorage";
import en from "../src/locales/en.json";

const search: SearchState = {
  words: 'night  "city lights" date:today', rating: "liked", models: ["test-model"],
  operations: ["create", "upscale"], when: "month", scope: "all", sort: "recent",
};
const randomSearch: SearchState = { ...search, sort: "random", randomSeed: 0 };
const wordsOnly = { ...DEFAULTS, words: "Other search" };

it("keeps punctuation literal and the exact prompt filter when ranking by meaning", () => {
  const query = libraryQuery({ ...DEFAULTS, semantic: true, words: "red, blue", promptExact: "a fox" }, null);
  expect(query).toMatchObject({ semantic: 1, q: "red, blue", prompt_exact: "a fox" });
  expect(query).not.toHaveProperty("syntax");
});

it("distinguishes pending works from explicit keeps and passes both tag sources to the index", () => {
  expect(libraryQuery({ ...DEFAULTS, review: "pending", metricTag: "dark", promptTag: "blue sky" }, null))
    .toMatchObject({ favorite: false, disliked: false, kept: false, metric_tag: "dark", prompt_tag: "blue sky" });
  expect(libraryQuery({ ...DEFAULTS, review: "kept" }, null)).toMatchObject({ kept: true });
});

it("can remove the last filter even when only review and tag filters remain", () => {
  const state: SearchState = { ...DEFAULTS, review: "pending", metricTag: "forest", promptTag: "forest", sort: "visual_score" };
  const chips = chipsOf(state);
  expect(chips.map(chip => chip.kind)).toEqual(["review", "metricTag", "promptTag"]);
  const remaining = { ...state, ...chips[1].remove };
  expect(chipsOf(remaining).map(chip => chip.kind)).toEqual(["review", "promptTag"]);
  expect(remaining.sort).toBe("visual_score");
  expect(libraryQuery(remaining, null)).toMatchObject({ prompt_tag: "forest", kept: false });
  expect(libraryQuery(remaining, null)).not.toHaveProperty("metric_tag");
});

function put(views: unknown[]) {
  localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify({ version: 1, views }));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.removeItem(SAVED_VIEWS_KEY);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem(SAVED_VIEWS_KEY);
});

describe("saved Library search storage", () => {
  it("persists an explicit literal preference separately from Auto and Meaning", () => {
    const state = { ...DEFAULTS, words: "night", semantic: false };
    put([{ id: "literal", name: "Literal", state }]);
    expect(readLibrarySavedViews()).toEqual({ views: [{ id: "literal", name: "Literal", state }] });
  });

  it("restores visual ranking with its own tags, rejecting stray random cursors", () => {
    const state = { ...DEFAULTS, sort: "visual_score", metricTag: "blue sky", promptTag: "night" };
    put([{ id: "visual", name: "Visual", state },
      { id: "stale", name: "Stale", state: { ...state, randomSeed: 42 } }]);
    expect(readLibrarySavedViews()).toEqual({ views: [{ id: "visual", name: "Visual", state }] });
  });

  it("restores exact semantic tags and checks the UTF-8 byte limit rather than the letter count", () => {
    const state = { ...DEFAULTS, metricTag: "Синий лес_2" };
    put([{ id: "forest", name: "Forest", state },
      { id: "long", name: "Long", state: { ...state, metricTag: "я".repeat(41) } },
      { id: "bad", name: "Invalid", state: { ...state, metricTag: "foo/bar" } }]);
    expect(readLibrarySavedViews()).toEqual({ views: [{ id: "forest", name: "Forest", state }] });
    expect(libraryQuery(state, null)).toMatchObject({ metric_tag: "Синий лес_2" });
  });

  it("restores detector filters and quality order, rejecting invalid bounds", () => {
    const state: SearchState = {
      ...DEFAULTS, maxQuality: 35, minDetectorLevel: 2, detectorLevel: 3, detectorCategory: "blood", sort: "quality",
    };
    put([
      { id: "detector", name: "Detector", state },
      { id: "bad-bound", name: "Bad bound", state: { ...state, maxQuality: 101 } },
      { id: "bad-range", name: "Bad range", state: { ...state, minQuality: 36 } },
      { id: "bad-visual", name: "Bad AI range", state: { ...state, minVisualScore: 61, maxVisualScore: 60 } },
      { id: "bad-technical", name: "Bad technical range", state: { ...state, minScore: -1 } },
      { id: "bad-level", name: "Bad level", state: { ...state, minDetectorLevel: 4 } },
      { id: "bad-category", name: "Bad category", state: { ...state, detectorCategory: "Blood!" } },
    ]);
    expect(readLibrarySavedViews()).toEqual({ views: [{ id: "detector", name: "Detector", state }] });
    expect(libraryQuery(state, null)).toMatchObject({
      max_quality: 35, min_detector_level: 2, detector_level: 3, detector_category: "blood",
    });
  });

  it("restores multiple colors with a shared distance and rejects malformed extra swatches", () => {
    const color = { hex: "#ff0000", extra: ["#0000ff", "#ffff00"], distance: 12 };
    const state = { ...DEFAULTS, color };
    put([{ id: "combo", name: "Combo", state },
      { id: "bad", name: "Invalid", state: { ...state, color: { ...color, extra: ["#fff"] } } },
      { id: "too-many", name: "Invalid", state: { ...state, color: { ...color, extra: Array(16).fill("#ffffff") } } }]);
    expect(readLibrarySavedViews()).toEqual({ views: [{ id: "combo", name: "Combo", state }] });
    expect(libraryQuery(state, null)).toMatchObject({ color: "#ff0000,#0000ff,#ffff00", color_distance: 12 });
  });

  it("restores the color filter without a project and rejects invalid tolerances", () => {
    const color = { hex: "#88AAcc", distance: 0 };
    const state = { ...DEFAULTS, color };
    put([{ id: "blue", name: "Blue", state },
      { id: "invalid", name: "Invalid", state: { ...state, color: { ...color, distance: 101 } } }]);
    expect(readLibrarySavedViews()).toEqual({ views: [{ id: "blue", name: "Blue", state }] });
    expect(libraryQuery(state, null)).toMatchObject({ color: color.hex, color_distance: 0 });
  });

  it("keeps the exact supported fields, normalizes identifiers and validates old entries", () => {
    put([
      { id: "missing-terms", name: "Broken", state: { words: "old" } },
      { id: "bad-rating", name: "Unknown", state: { ...search, rating: "all" } },
      { id: "bad-array", name: "Partial", state: { ...search, models: [5] } },
      { id: "bad-name", name: " ", state: search },
      { id: "", name: "No ID", state: search },
      {
        id: "first", name: "  My  search  ", sort: "popular",
        state: { ...search, sort: undefined, words: ` ${search.words} `, models: [" test-model ", "test-model", ""], boardId: "old-board" },
      },
      { id: "first", name: "Duplicate ID", state: wordsOnly },
      { id: "second", name: "My search", state: wordsOnly },
    ]);

    expect(readLibrarySavedViews()).toEqual({
      views: [
        { id: "first", name: "My search", state: search }, { id: "second", name: "My search", state: wordsOnly },
      ],
    });
    expect(removeLibraryView("second")).toMatchObject({ changed: { id: "second" } });
    expect(readLibrarySavedViews()).toEqual({ views: [{ id: "first", name: "My search", state: search }] });
  });

  it("round-trips random seeds and rejects invalid sort and seed pairs", () => {
    const invalid = [
      { sort: "random" }, { sort: "random", randomSeed: -1 }, { sort: "random", randomSeed: 1.5 },
      { sort: "random", randomSeed: 0x1_0000_0000 }, { sort: "random", randomSeed: "9" },
      { sort: "recent", randomSeed: 0 }, { sort: "popular" },
    ];
    put(invalid.map((ordering, i) => ({ id: String(i), name: "Invalid", state: { ...search, ...ordering } })));
    expect(readLibrarySavedViews()).toEqual({ views: [] });
    expect(saveLibraryView("Random zero", randomSearch)).toMatchObject({ changed: { state: randomSearch } });
    const maximum = { ...randomSearch, randomSeed: 0xffff_ffff };
    expect(saveLibraryView("Random maximum", maximum)).toMatchObject({ changed: { state: maximum } });
    expect(readLibrarySavedViews()).toMatchObject({ views: [
      { name: "Random zero", state: randomSearch }, { name: "Random maximum", state: maximum },
    ] });
  });

  it("keeps its bounded index intact at capacity, with no implicit replacement", () => {
    const entries = Array.from({ length: SAVED_VIEW_LIMIT }, (_, i) => ({ id: String(i), name: `View ${i}`, state: search }));
    put(entries);
    const before = localStorage.getItem(SAVED_VIEWS_KEY);
    expect(saveLibraryView("Spare", search)).toEqual({ error: "limit" });
    expect(removeLibraryView("unlisted")).toEqual({ views: entries, changed: undefined });
    expect(localStorage.getItem(SAVED_VIEWS_KEY)).toBe(before);
    removeLibraryView("0");
    expect(saveLibraryView("x".repeat(SAVED_VIEW_NAME_LIMIT + 1), search)).toEqual({ error: "writeFailed" });
    expect(saveLibraryView("Spare", search)).toMatchObject({ changed: { name: "Spare" } });
  });

  it.each(["{", '{"version":2,"views":[]}'])("preserves unreadable storage (%s)", (raw) => {
    localStorage.setItem(SAVED_VIEWS_KEY, raw);
    expect(readLibrarySavedViews()).toEqual({ error: "readFailed" });
    expect(saveLibraryView("New", search)).toEqual({ error: "readFailed" });
    expect(removeLibraryView("a")).toEqual({ error: "readFailed" });
    expect(localStorage.getItem(SAVED_VIEWS_KEY)).toBe(raw);
  });
});

describe("the Library saved searches controls", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onApply = vi.fn<(state: SearchState) => void>();
  let i18n: ReturnType<typeof createInstance>;

  beforeEach(async () => {
    onApply.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const mount = async (state: SearchState = search) => {
    await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(LibrarySavedViews, { state, onApply }))));
    host.querySelector("details")!.open = true;
  };
  const nameField = () => host.querySelector("input")!;
  const label = (input: string) => [...host.querySelectorAll("button")]
    .find((button) => (button.getAttribute("aria-label") ?? button.textContent) === input)!;
  const setName = (name: string) => act(() => {
    const input = nameField();
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("saves only on submit, restores later, applies independent copies, and removes the named row", async () => {
    await mount(randomSearch);
    expect(nameField().labels?.[0].textContent).toBe(en.library.savedViews.name);
    expect(nameField().maxLength).toBe(SAVED_VIEW_NAME_LIMIT);
    const form = host.querySelector("form")!;
    expect(form.querySelector("button")?.disabled).toBe(true);
    setName("  City lights  ");
    expect(localStorage.getItem(SAVED_VIEWS_KEY)).toBeNull();
    act(() => form.requestSubmit());
    expect(nameField().value).toBe("");
    expect(document.activeElement).toBe(nameField());

    act(() => root.unmount());
    root = createRoot(host);
    await mount(wordsOnly);
    const apply = label("Apply City lights");
    act(() => apply.click());
    expect(onApply).toHaveBeenCalledExactlyOnceWith(randomSearch);
    onApply.mock.calls[0][0].models.push("modified-by-caller");
    act(() => apply.click());
    expect(onApply.mock.calls[1][0]).toEqual(randomSearch);
    const remove = label("Remove City lights");
    remove.focus();
    act(() => remove.click());
    expect(document.activeElement).toBe(nameField());
    expect(host.textContent).toContain(en.library.savedViews.empty);
    expect(readLibrarySavedViews()).toEqual({ views: [] });
  });

  it("preserves the name draft and existing list after a failed write and permits retry", async () => {
    const old = { id: "kept", name: "Existing", state: search };
    put([old]);
    await mount(wordsOnly);
    const storage = localStorage;
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.getItem(key),
      setItem() { throw new Error("quota exceeded"); },
    });

    setName("New search");
    act(() => host.querySelector("form")!.requestSubmit());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(en.library.savedViews.writeFailed);
    expect(nameField().value).toBe("New search");
    act(() => label("Remove Existing").click());
    expect(label("Apply Existing")).toBeDefined();
    expect(readLibrarySavedViews()).toEqual({ views: [old] });

    vi.stubGlobal("localStorage", storage);
    act(() => host.querySelector("form")!.requestSubmit());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(label("Apply Existing")).toBeDefined();
    expect(label("Apply New search")).toBeDefined();
  });
});
