import { mockPageBoundaries } from "./mockPageBoundaries";
import { createInstance } from "i18next";
import { act, createElement, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showInLibrary } from "../src/components/library/libraryNav";
import { storeGalleryPreferences } from "../src/components/library/galleryPreferences";
import LibraryScreen from "../src/components/library/LibraryScreen";
import { useLibrarySearch } from "../src/components/library/librarySearch";
import { SAVED_VIEWS_KEY, saveLibraryView } from "../src/components/library/savedViewsStorage";
import { createWorksSearch } from "../src/components/create/search/searchStore";
import { UNDO_MS } from "../src/components/create/feedLogic";
import { SearchMore } from "../src/components/create/search/SearchResults";
import { DEFAULTS } from "../src/components/create/search/worksQuery";
import { useProjects } from "../src/components/projects/projectStore";
import CommandPalette from "../src/components/shell/CommandPalette";
import type { LightboxProps } from "../src/components/viewer/Lightbox";
import { art, ArtError, type IndexedWork, type WorksPage } from "../src/lib/art";
import { WORKS_CHANGED } from "../src/lib/mcpBridge";
import en from "../src/locales/en.json";

vi.mock("../src/components/viewer/Lightbox", () => ({
  default: ({ currentId, items, onClose }: LightboxProps) => createElement("div", { "data-viewing": currentId },
    items.map(({ id }) => createElement("span", { key: id, "data-slide-id": id })),
    createElement("button", { type: "button", onClick: onClose }, "Close viewer")),
}));

let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useLibrarySearch.setState(useLibrarySearch.getInitialState());
  localStorage.removeItem(SAVED_VIEWS_KEY);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  localStorage.removeItem("art-studio:galleryPreferences");
  useProjects.setState({ current: null });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function work(id: string, n: number): IndexedWork {
  return {
    id, n, prompt: id, width: 512, height: 512, seed: n, model: "test", operation: "create",
    created_at: n, parent: null, task: null, favorite: false, disliked: false,
  };
}

function page(works: IndexedWork[], next: number | null = null): WorksPage {
  return { works, next, facets: {
    total: works.length, model: [{ value: "test", count: works.length }], operation: [], project: [], favorite: [], disliked: [],
  } };
}

function PaletteFixture() {
  const [open, setOpen] = useState(false);
  const [library, setLibrary] = useState(true);
  return createElement("div", null,
    createElement("button", { type: "button", onClick: () => setOpen(true) }, en.palette.title),
    createElement("button", { type: "button", onClick: () => setLibrary(false) }, "Unmount Library"),
    library ? createElement(LibraryScreen) : createElement(SearchMore, { store: useLibrarySearch }),
    open && createElement(CommandPalette, { onClose: () => setOpen(false) }));
}

async function mount(screen = LibraryScreen) {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { translation: en } }, lng: "en" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(StrictMode, null,
    createElement(I18nextProvider, { i18n }, createElement(screen)))));
}

const input = () => host.querySelector<HTMLInputElement>('[role="searchbox"]')!;
const tiles = () => [...host.querySelectorAll<HTMLButtonElement>(".lb-tile")];
const action = (name: string) => [...host.querySelectorAll("button")].find((button) => button.textContent === name);
const keys = (target: Element, key: string) =>
  act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const click = (element?: HTMLElement) => act(async () => { element!.click(); });
const viewer = () => host.querySelector<HTMLElement>("[data-viewing]");
const slides = () => [...(viewer()?.querySelectorAll<HTMLElement>("[data-slide-id]") ?? [])].map((entry) => entry.dataset.slideId);
const paletteInput = () => host.querySelector<HTMLInputElement>("[data-command-palette] input")!;
const paletteOption = () => host.querySelector<HTMLElement>('[data-command-palette] [role="option"]');

async function openPalette(label: string) {
  await click(action(en.palette.title));
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(paletteInput(), label);
    paletteInput().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function typeWords(words: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), words);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const midnight = (day: number) => new Date(2026, 6, day).getTime() / 1000;

describe("work search mounted in Library", () => {
  it.each(["unchanged", "cleared", "new selection", "new query", "new project", "no longer visible"])(
    "restores selection only for refused Library deletes (%s)", async (change) => {
      vi.useFakeTimers();
      const refused = work("refused", 3);
      const confirmed = work("confirmed", 2);
      const other = work("other", 1);
      let available = [refused, confirmed, other];
      const read = vi.spyOn(art, "works").mockImplementation(async () => page(available));
      const requests: string[] = [];
      let refuse!: (response: Response) => void;
      const refusal = new Promise<Response>((resolve) => { refuse = resolve; });
      vi.spyOn(globalThis, "fetch").mockImplementation(async (request, init) => {
        const { pathname } = new URL(String(request), "https://studio.test");
        if (init?.method !== "DELETE") throw new Error(`Unexpected request to ${pathname}`);
        requests.push(pathname);
        if (pathname === "/works/refused" && requests.length === 1) return refusal;
        const deleted = pathname.slice("/works/".length);
        available = available.filter(({ id }) => id !== deleted);
        return Response.json({ deleted });
      });
      await mount();
      const pick = (id: string) => tiles().find((tile) => tile.dataset.workId === id)!
        .closest(".lb-cell")!.querySelector<HTMLInputElement>("input")!;
      const checked = () => tiles().map(({ dataset }) => dataset.workId!).filter((id) => pick(id).checked);
      const remove = async () => {
        await click(pick(refused.id));
        await click(pick(confirmed.id));
        expect(checked()).toEqual([refused.id, confirmed.id]);
        await click(action(en.library.delete));
        expect(document.activeElement).toBe(input());
      };
      const advance = () => act(async () => vi.advanceTimersByTimeAsync(UNDO_MS));

      await remove();
      await click(action(en.create.feed.undo));
      await advance();
      expect(requests).toEqual([]);
      expect(checked()).toEqual([]);

      await remove();
      expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([other.id]);
      await advance();
      expect(requests).toEqual(["/works/refused", "/works/confirmed"]);
      if (change === "cleared") await keys(input(), "Escape");
      if (change === "new selection") await click(pick(other.id));
      if (change === "new query") {
        typeWords("another query");
        await keys(input(), "Enter");
      }
      if (change === "new project") {
        await act(async () => useProjects.setState({
          current: { id: "another", name: "Another", revision: 1, pinned: false, boards: [] },
        }));
      }
      if (change === "no longer visible") {
        await act(async () => useLibrarySearch.getState().forget([refused.id]));
      }

      const readsBeforeRefusal = read.mock.calls.length;
      await act(async () => refuse(Response.json({ error: "conflict", detail: "Work is busy" }, { status: 409 })));
      expect(read).toHaveBeenCalledTimes(readsBeforeRefusal);
      expect(tiles().some(({ dataset }) => dataset.workId === confirmed.id)).toBe(false);
      expect(checked()).toEqual(change === "unchanged" ? [refused.id] : change === "new selection" ? [other.id] : []);
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(document.activeElement).toBe(input());
      await keys(input(), "ArrowDown");
      expect(document.activeElement).toBe(tiles()[0]);

      await click(action(en.create.search.retry));
      expect(requests).toEqual(["/works/refused", "/works/confirmed", "/works/refused"]);
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(document.activeElement).toBe(input());
      expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([other.id]);
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(read).toHaveBeenCalledTimes(readsBeforeRefusal + 1);
      expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([other.id]);
    },
  );

  it("loads once under StrictMode, searches immediately with the same filters and restores viewer focus", async () => {
    useProjects.setState({ current: { id: "project-a", name: "Alpha", revision: 1, pinned: false, boards: [] } });
    const first = work("old landscape", 2);
    const match = work("blue fox", 1);
    const read = vi.spyOn(art, "works")
      .mockResolvedValueOnce(page([first]))
      .mockResolvedValueOnce(page([first]))
      .mockResolvedValueOnce(page([match]));
    await mount();
    expect(read).toHaveBeenCalledExactlyOnceWith({ facets: true, limit: 60, project: "project-a" }, false);
    expect(tiles().map((button) => button.dataset.workId)).toEqual([first.id]);
    await click(host.querySelector<HTMLInputElement>('input[type="checkbox"][value="test"]')!);
    expect(read).toHaveBeenLastCalledWith({ facets: true, limit: 60, model: ["test"], project: "project-a" }, false);
    typeWords("fox");
    await keys(input(), "Enter");
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith({ facets: true, limit: 60, q: "fox", model: ["test"], project: "project-a" }, false);
    const [tile] = tiles();
    expect(tile.dataset.workId).toBe(match.id);
    await click(tile);
    expect(viewer()?.dataset.viewing).toBe(match.id);
    await click(action("Close viewer"));
    expect(document.activeElement).toBe(tile);
  });

  it("shares the Library query with duplicate groups, restores the opened tile and aborts on return to Works", async () => {
    useProjects.setState({ current: { id: "project-a", name: "Alpha", revision: 1, pinned: false, boards: [] } });
    const gallery = work("gallery", 1);
    const selected = "duplicate-13";
    const ids = Array.from({ length: 13 }, (_, index) => `duplicate-${index + 1}`);
    const group = { project: "project-a", digest: "duplicate", work_ids: ids };
    const requests: { url: URL; signal?: AbortSignal | null }[] = [];
    let resolveMore!: (response: Response) => void;
    const more = new Promise<Response>((resolve) => { resolveMore = resolve; });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (request, init) => {
      const url = new URL(String(request), "https://studio.test");
      requests.push({ url, signal: init?.signal });
      if (url.pathname === "/works") return Response.json(page([gallery]));
      if (url.pathname === "/works/duplicates") {
        if (url.searchParams.has("cursor")) return more;
        return Response.json(url.searchParams.has("q")
          ? { groups: [group], next_cursor: "opaque group cursor" }
          : { groups: [], next_cursor: null });
      }
      if (url.pathname === `/works/${selected}`) {
        return Response.json({
          ...work(selected, 2),
          project: "project-a",
          recipe: { model: "test" },
          origin: { engine: "test", engine_version: "1", model: "test", family: "test", place: "local", seed: 2, settings: {} },
          timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
          file: `${selected}.png`,
        });
      }
      throw new Error(`Unexpected Library request to ${url.pathname}`);
    });

    await mount();
    await click(action(en.library.duplicates.heading));
    const duplicateReads = () => requests.filter(({ url }) => url.pathname === "/works/duplicates");
    const workReads = () => requests.filter(({ url }) => url.pathname === "/works");
    expect(duplicateReads()).toHaveLength(1);
    expect(action(en.library.duplicates.heading)?.getAttribute("aria-pressed")).toBe("true");

    await click(host.querySelector<HTMLInputElement>('input[type="checkbox"][value="test"]')!);
    expect(duplicateReads()).toHaveLength(2);
    expect(duplicateReads()[1].url.searchParams.get("model")).toBe("test");
    typeWords('"blue fox"|dog');
    await keys(input(), "Enter");
    const filters = { q: '"blue fox"|dog', syntax: "expression", limit: "60", model: "test", project: "project-a" };
    expect(duplicateReads()).toHaveLength(3);
    expect(Object.fromEntries(duplicateReads()[2].url.searchParams)).toEqual(filters);

    expect(tiles()).toHaveLength(12);
    await click(host.querySelector<HTMLButtonElement>('button.lb-act[aria-controls]')!);
    const tile = tiles().find((button) => button.dataset.workId === selected)!;
    tile.focus();
    const beforeViewer = requests.length;
    await click(tile);
    expect(requests.slice(beforeViewer).map(({ url }) => url.pathname)).toEqual([`/works/${selected}`]);
    expect(viewer()?.dataset.viewing).toBe(selected);
    expect(slides()).toEqual([selected]);
    await click(action("Close viewer"));
    expect(document.activeElement).toBe(tile);
    expect(tiles().at(-1)).toBe(tile);
    expect(requests).toHaveLength(beforeViewer + 1);

    await click(action(en.library.duplicates.more));
    const pending = duplicateReads().at(-1)!;
    expect(Object.fromEntries(pending.url.searchParams)).toEqual({ ...filters, cursor: "opaque group cursor" });
    expect(pending.signal?.aborted).toBe(false);
    await click(action(en.library.promptGroups.works));
    expect(pending.signal?.aborted).toBe(true);
    expect(viewer()).toBeNull();
    expect(action(en.library.promptGroups.works)?.getAttribute("aria-pressed")).toBe("true");
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([gallery.id]);
    expect(Object.fromEntries(workReads().at(-1)!.url.searchParams)).toEqual({ ...filters, facets: "1" });

    await act(async () => resolveMore(Response.json({
      groups: [{ ...group, digest: "late", work_ids: ["late-one", "late-two"] }], next_cursor: null,
    })));
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([gallery.id]);
  });

  it.each(["success", "refusal"] as const)("ignores duplicate tile opens after leaving their query (%s)", async (outcome) => {
    const project = { id: "project-a", name: "Alpha", revision: 1, pinned: false, boards: [] };
    useProjects.setState({ current: project });
    const gallery = work("gallery", 1);
    const selected = "duplicate";
    const found = {
      ...work(selected, 2), file: "duplicate.png", recipe: { model: "test" },
      origin: { engine: "test", engine_version: "", model: "test", family: "", place: "", seed: 2, settings: {} },
      timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 }, parent: undefined, task: undefined, project: undefined,
    };
    const refusal = new ArtError("not_found", "Work not found", {}, {}, 404);
    vi.spyOn(art, "works").mockResolvedValue(page([gallery]));
    vi.spyOn(art, "workDuplicates").mockImplementation(async (query) => ({
      groups: [{ project: query.project ?? null, digest: "same", work_ids: [selected, "other"] }], next_cursor: null,
    }));
    vi.spyOn(art, "duplicateReadiness").mockResolvedValue({ remaining: 0, has_more: false });
    const read = vi.spyOn(art, "work");
    const deferRead = () => {
      let resolve!: (value: typeof found) => void;
      let reject!: (error: ArtError) => void;
      read.mockReturnValueOnce(new Promise<typeof found>((finish, fail) => { resolve = finish; reject = fail; }));
      return { resolve, reject };
    };
    const alert = () => host.querySelector(".lb-feedback [role='alert']");
    const duplicates = () => action(en.library.duplicates.heading);
    const works = () => action(en.library.promptGroups.works);
    await mount(PaletteFixture);
    await click(duplicates());

    for (const leaveScope of [
      async () => { await click(works()); await click(duplicates()); },
      async () => { typeWords("different"); await keys(input(), "Enter"); },
      () => act(async () => useProjects.setState({ current: { ...project, id: "project-b" } })),
    ]) {
      const pending = deferRead();
      await click(tiles()[0]);
      expect(read).toHaveBeenLastCalledWith(selected);
      await leaveScope();
      await act(async () => {
        if (outcome === "success") pending.resolve(found);
        else pending.reject(refusal);
      });
      expect(viewer()).toBeNull();
      expect(alert()).toBeNull();
    }

    read.mockRejectedValueOnce(refusal).mockResolvedValueOnce(found);
    const [source] = tiles();
    await click(source);
    expect(alert()?.textContent).toContain(en.library.readFailed);
    await click(action(en.models.error.retry));
    expect(slides()).toEqual([selected]);
    expect(duplicates()?.getAttribute("aria-pressed")).toBe("true");
    await click(action("Close viewer"));
    expect(document.activeElement).toBe(source);
    expect(alert()).toBeNull();

    const direct = deferRead();
    await act(async () => showInLibrary(selected));
    await click(works());
    await act(async () => direct.resolve(found));
    expect(slides()).toEqual([selected, gallery.id]);
    await click(action("Close viewer"));

    await click(duplicates());
    const unmounted = deferRead();
    await click(tiles()[0]);
    await click(action("Unmount Library"));
    await act(async () => {
      if (outcome === "success") unmounted.resolve(found);
      else unmounted.reject(refusal);
    });
    expect(viewer()).toBeNull();
    expect(alert()).toBeNull();
  });

  it("opens prompt groups from the current search and keeps exact text on work pages", async () => {
    useProjects.setState({ current: { id: "project-a", name: "Alpha", revision: 1, pinned: false, boards: [] } });
    const first = work("gallery", 7);
    const exact = " Red cat +\n ";
    const matched = { ...work("matched", 6), prompt: exact };
    const older = { ...work("older", 5), prompt: exact };
    const requests: URL[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://test.invalid");
      requests.push(url);
      if (url.pathname === "/works/prompts") {
        return Response.json({ prompts: [{ prompt: exact, count: 2 }, { prompt: exact.trim(), count: 1 }] });
      }
      if (url.pathname !== "/works") throw new Error("Unexpected Library request");
      if (!url.searchParams.has("prompt_exact")) return Response.json(page([first]));
      return Response.json(url.searchParams.has("before")
        ? { works: [older], next: null }
        : page([matched], matched.n));
    });

    await mount();
    const groupRequests = () => requests.filter(({ pathname }) => pathname === "/works/prompts");
    const workRequests = () => requests.filter(({ pathname }) => pathname === "/works");
    const groupsButton = () => action(en.library.promptGroups.prompts)!;
    const worksButton = () => action(en.library.promptGroups.works)!;
    expect(groupRequests()).toHaveLength(0);
    expect(worksButton().getAttribute("aria-pressed")).toBe("true");
    expect(tiles().map((tile) => tile.dataset.workId)).toEqual([first.id]);

    await act(async () => useLibrarySearch.getState().setFilters({ rating: "liked" }));
    typeWords('"red cat"|dog seed:4');
    await keys(input(), "Enter");
    const expectedBase = { favorite: "1", limit: "60", project: "project-a", q: '"red cat"|dog', seed: "4", syntax: "expression" };
    expect(workRequests()).toHaveLength(3);
    await click(groupsButton());
    expect(groupsButton().getAttribute("aria-pressed")).toBe("true");
    expect(tiles()).toHaveLength(0);
    expect(workRequests()).toHaveLength(3);
    expect(groupRequests()).toHaveLength(1);
    expect(Object.fromEntries(groupRequests()[0].searchParams)).toEqual(expectedBase);

    const firstGroup = host.querySelector<HTMLButtonElement>(".lb-prompt-groups li button")!;
    await click(firstGroup);
    expect(worksButton().getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(worksButton());
    expect(workRequests()).toHaveLength(4);
    expect(Object.fromEntries(workRequests()[3].searchParams)).toEqual({ ...expectedBase, prompt_exact: exact, facets: "1" });
    expect(input().value).toBe('"red cat"|dog seed:4');
    expect(tiles().map((tile) => tile.dataset.workId)).toEqual([matched.id]);
    const clear = () => host.querySelector<HTMLButtonElement>(`[aria-label="${en.library.promptGroups.clearExact}"]`)!;
    expect(clear().querySelector("bdi")?.textContent).toBe(exact);

    await click(action(en.create.search.showMore));
    expect(Object.fromEntries(workRequests()[4].searchParams)).toEqual({ ...expectedBase, prompt_exact: exact, before: String(matched.n) });
    expect(tiles().map((tile) => tile.dataset.workId)).toEqual([matched.id, older.id]);

    await click(groupsButton());
    expect(groupRequests()).toHaveLength(2);
    expect(Object.fromEntries(groupRequests()[1].searchParams)).toEqual(expectedBase);
    await click(worksButton());
    expect(workRequests()).toHaveLength(5);
    expect(tiles().map((tile) => tile.dataset.workId)).toEqual([matched.id, older.id]);

    await click(clear());
    expect(document.activeElement).toBe(groupsButton());
    expect(workRequests()).toHaveLength(6);
    expect(Object.fromEntries(workRequests()[5].searchParams)).toEqual({ ...expectedBase, facets: "1" });
    expect(clear()).toBeNull();
    expect(input().value).toBe('"red cat"|dog seed:4');
    expect(tiles().map((tile) => tile.dataset.workId)).toEqual([first.id]);
  });

  const searchMode = () => host.querySelector<HTMLSelectElement>(".lb-match-mode")!;
  const chooseMode = (mode: string) => act(async () => {
    searchMode().value = mode;
    searchMode().dispatchEvent(new Event("change", { bubbles: true }));
  });
  const indexedMiss = () => ({ ...page([]), facets: { ...page([]).facets!, semantic_ready: true } });

  it("keeps both grouped views available, querying them literally and remembering the Works preference", async () => {
    const read = vi.spyOn(art, "works").mockResolvedValue(page([]));
    const duplicates = vi.spyOn(art, "workDuplicates").mockResolvedValue({ groups: [], next_cursor: null });
    const groups = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ prompts: [] }));
    await mount();
    expect(searchMode().value).toBe("auto");
    await chooseMode("meaning");
    expect(read).toHaveBeenCalledTimes(1);
    for (const label of [en.library.promptGroups.prompts, en.library.duplicates.heading]) {
      expect(action(label)?.disabled).toBe(false);
    }
    typeWords("winter");
    await keys(input(), "Enter");
    expect(read.mock.calls.at(-1)?.[0]).toMatchObject({ semantic: 1, q: "winter" });
    await click(action(en.library.promptGroups.prompts));
    expect(searchMode().value).toBe("literal");
    expect(groups).toHaveBeenCalled();
    expect(String(groups.mock.calls[0][0])).toContain("q=winter");
    expect(String(groups.mock.calls[0][0])).not.toContain("semantic");
    await click(action(en.library.duplicates.heading));
    expect(duplicates.mock.calls.at(-1)?.[0]).toMatchObject({ q: "winter" });
    expect(duplicates.mock.calls.at(-1)?.[0]).not.toHaveProperty("semantic");
    await click(action(en.library.promptGroups.works));
    expect(searchMode().value).toBe("meaning");
    expect(action(en.library.promptGroups.works)?.getAttribute("aria-pressed")).toBe("true");
  });

  it("tries indexed meaning only after a plain miss; counts ranked hits and honours literal opt-out", async () => {
    const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([])).mockResolvedValueOnce(indexedMiss())
      .mockResolvedValueOnce({ ...page([work("one", 1), work("two", 4)]), facets: { ...page([]).facets!, total: 490 } })
      .mockResolvedValue(indexedMiss());
    await mount();
    typeWords("winter");
    await keys(input(), "Enter");
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[1][0]).not.toHaveProperty("semantic");
    expect(read.mock.calls[2][0]).toMatchObject({ semantic: 1, q: "winter" });
    expect(tiles().map(tile => tile.dataset.workId)).toEqual(["one", "two"]);
    expect(host.textContent).toContain(en.library.semantic.matches.replace("{{formatted}}", "2"));
    await chooseMode("literal");
    expect(read).toHaveBeenCalledTimes(4);
    expect(read.mock.calls[3][0]).not.toHaveProperty("semantic");
    expect(tiles()).toHaveLength(0);
  });

  it("keeps text matches, expressions and explicit prompt filters out of automatic ranking", async () => {
    const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce(page([work("lexical", 5)])).mockResolvedValue(indexedMiss());
    await mount();
    for (const state of [{ words: "tree" }, { words: '"tree"' }, { words: "tree", promptExact: "winter tree" }]) {
      await act(async () => useLibrarySearch.getState().applyState({ ...DEFAULTS, ...state }));
    }
    expect(read).toHaveBeenCalledTimes(4);
    for (const [query] of read.mock.calls) expect(query).not.toHaveProperty("semantic");
  });

  it("retains an empty text result and its filters if local inference disappears", async () => {
    const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce({ ...indexedMiss(), next_cursor: null }).mockRejectedValueOnce(new Error("unavailable"));
    await mount();
    await act(async () => useLibrarySearch.getState().applyState({ ...DEFAULTS, words: "sun", sort: "quality", models: ["test"] }));
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[1][0]).toMatchObject({ sort: "quality" });
    expect(read.mock.calls[2][0]).not.toHaveProperty("sort");
    expect(read.mock.calls[2][0]).toMatchObject({ q: "sun", semantic: 1, model: ["test"] });
    expect(useLibrarySearch.getState()).toMatchObject({ state: { sort: "quality" }, found: [], facets: { total: 0 }, error: null });
  });

  it("does not fetch prompt groups for a known invalid Library query", async () => {
    const read = vi.spyOn(art, "works").mockResolvedValue(page([]));
    const fetchGroups = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ prompts: [] }));
    await mount();
    typeWords("fox from:2026-02-31");
    await keys(input(), "Enter");
    await click(action(en.library.promptGroups.prompts));
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(host.querySelector(".lb-prompt-groups")).toBeNull();
    expect(fetchGroups).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("restores a saved exact prompt unchanged and clears it with the other filters", async () => {
    const exact = " Saved fox ";
    const search = { ...DEFAULTS, words: "fox", rating: "liked" as const };
    const saved = saveLibraryView("Exact fox", { ...search, promptExact: exact });
    expect(saved).toHaveProperty("views");
    const oversized = saveLibraryView("Oversized", { ...search, promptExact: "+".repeat(22_000) });
    expect(oversized).toEqual({ error: "writeFailed" });
    const read = vi.spyOn(art, "works").mockResolvedValue(page([{ ...work("saved", 1), prompt: exact }]));
    const applySaved = async () => {
      const summary = [...host.querySelectorAll("summary")].find((item) => item.textContent === en.library.savedViews.label);
      if (!(summary?.parentElement as HTMLDetailsElement | null)?.open) await click(summary);
      await click(host.querySelector('[aria-label="Apply Exact fox"]')!);
    };
    const savedQuery = { limit: 60, q: "fox", prompt_exact: exact, favorite: true, facets: true };
    await mount();
    await applySaved();
    expect(read).toHaveBeenLastCalledWith(savedQuery, false);
    await act(async () => {
      root?.unmount();
      root = undefined;
      host.remove();
      useLibrarySearch.setState(useLibrarySearch.getInitialState());
    });
    await mount();
    expect(read).toHaveBeenLastCalledWith({ limit: 60, facets: true }, false);
    await applySaved();
    expect(read).toHaveBeenLastCalledWith(savedQuery, false);
    await click(host.querySelector(`[aria-label="${en.library.promptGroups.clearExact}"]`)!);
    expect(read).toHaveBeenLastCalledWith({ limit: 60, q: "fox", favorite: true, facets: true }, false);
    await applySaved();
    await click(action(en.create.search.reset));
    expect(read).toHaveBeenLastCalledWith({ limit: 60, q: "fox", facets: true }, false);
    expect(useLibrarySearch.getState().state.promptExact).toBeUndefined();
  });

  it("restores a saved search and every filter in one request", async () => {
    const saved = saveLibraryView("Fox favorites", {
      ...DEFAULTS,
      words: "fox from:2026-07-14", rating: "liked", models: ["test"], operations: ["upscale"], when: "all", scope: "all",
    });
    expect(saved).toHaveProperty("views");
    const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([work("previous", 2)]))
      .mockResolvedValueOnce(page([work("saved result", 1)]));
    await mount();
    const summary = [...host.querySelectorAll("summary")].find((item) => item.textContent === en.library.savedViews.label);
    expect(summary).toBeDefined();
    await click(summary);
    await click(host.querySelector<HTMLButtonElement>('[aria-label="Apply Fox favorites"]')!);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith({
      q: "fox", since: midnight(14), favorite: true, model: ["test"], operation: ["upscale"], facets: true, limit: 60,
    }, false);
    expect(input().value).toBe("fox from:2026-07-14");
    expect(tiles().map((tile) => tile.dataset.workId)).toEqual(["saved result"]);
  });

  it("restores a saved seed with one live head request and ignores an older continuation", async () => {
    storeGalleryPreferences({ size: 192, aspect: "square", blurMature: false, groupByPrompt: false });
    const saved = saveLibraryView("Random foxes", {
      ...DEFAULTS, words: "fox", scope: "all", rating: "liked", sort: "random", randomSeed: 0xffff_ffff,
    });
    expect(saved).toHaveProperty("views");
    const first = work("old first match", 2);
    const second = work("old second match", 5);
    const added = work("newly matching work", 7);
    let finishOld!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finishOld = resolve; });
    const read = vi.fn<(path: string) => Promise<Response>>()
      .mockResolvedValueOnce(Response.json(page([])))
      .mockResolvedValueOnce(Response.json({ ...page([first, second]), next_cursor: "older/+page" }))
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(Response.json({ ...page([added, first]), next_cursor: "live cursor" }));
    vi.stubGlobal("fetch", read);
    const seed = vi.spyOn(crypto, "getRandomValues");
    await mount();
    const summary = [...host.querySelectorAll("summary")].find((item) => item.textContent === en.library.savedViews.label);
    await click(summary);
    const apply = host.querySelector<HTMLButtonElement>('[aria-label="Apply Random foxes"]')!;
    await click(apply);
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([first.id, second.id]);
    await click(action(en.create.search.showMore));
    input().focus();
    await click(summary);
    await click(apply);
    expect(read).toHaveBeenCalledTimes(4);
    const sent = (index: number) => Object.fromEntries(new URL(read.mock.calls[index][0], "http://studio.test").searchParams);
    const tuple = { q: "fox", favorite: "1", sort: "random", random_seed: "4294967295", limit: "60" };
    expect(sent(1)).toEqual({ ...tuple, facets: "1" });
    expect(sent(2)).toEqual({ ...tuple, cursor: "older/+page" });
    expect(sent(3)).toEqual({ ...tuple, facets: "1" });
    await act(async () => finishOld(Response.json({ works: [second], next: null, next_cursor: null })));
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([added.id, first.id]);
    expect(useLibrarySearch.getState().next).toBe("live cursor");
    expect(document.activeElement).toBe(summary);
    expect(seed).not.toHaveBeenCalled();
  });

  it("keeps technical score and image tag filters independent of review status and resets all three flags", async () => {
    const read = vi.spyOn(art, "works").mockResolvedValue({ ...page([]), next_cursor: null });
    await mount();
    const choose = (value: string) => act(async () => {
      const select = host.querySelector<HTMLOptionElement>(`option[value="${value}"]`)!.closest("select")!;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await choose("score");
    const tag = host.querySelector<HTMLInputElement>("input[list=library-metric-tags]")!;
    await act(async () => {
      tag.focus();
      tag.value = "night city";
      tag.blur();
    });
    const base = { sort: "score", metric_tag: "night city", limit: 60, facets: true };
    for (const [value, flags] of [
      ["pending", { favorite: false, disliked: false, kept: false }],
      ["kept", { kept: true }], ["liked", { favorite: true }], ["disliked", { disliked: true }], ["any", {}],
    ] as const) {
      await act(async () => host.querySelector<HTMLInputElement>(`.lb-review-filter input[value="${value}"]`)!.click());
      expect(read).toHaveBeenLastCalledWith({ ...base, ...flags }, false);
    }
  });

  it("reviews a tile, restores it and never sends a file deletion", async () => {
    vi.useFakeTimers();
    const item = work("review", 7);
    vi.spyOn(art, "works").mockResolvedValue(page([item]));
    const remove = vi.spyOn(art, "deleteWork");
    const mark = vi.spyOn(art, "markWork")
      .mockResolvedValueOnce({ favorite: false, kept: true, disliked: false })
      .mockResolvedValueOnce({ favorite: true, kept: false, disliked: false })
      .mockResolvedValueOnce({ favorite: false, kept: false, disliked: true })
      .mockResolvedValueOnce({ favorite: false, kept: false, disliked: false });
    await mount();
    const buttons = () => Array.from(host.querySelectorAll<HTMLButtonElement>(".lb-cell .lb-review button"));
    const pressed = () => buttons().map(button => button.getAttribute("aria-pressed") === "true");
    await click(buttons()[1]);
    expect(pressed()).toEqual([false, true, false]);
    await click(buttons()[2]);
    expect(pressed()).toEqual([false, false, true]);
    await click(buttons()[0]);
    expect(pressed()).toEqual([true, false, false]);
    expect(buttons()[0].getAttribute("aria-label")).toBe(en.libraryReview.restore);
    await click(buttons()[0]);
    expect(pressed()).toEqual([false, false, false]);
    expect(mark.mock.calls).toEqual([[item.id, { kept: true }], [item.id, { favorite: true }], [item.id, { disliked: true }], [item.id, { disliked: false }]]);
    await act(async () => { await vi.advanceTimersByTimeAsync(UNDO_MS + 1); });
    expect(remove).not.toHaveBeenCalled();
  });

  it("uses the visual index and its cursor, not technical scores or a random seed", async () => {
    vi.useFakeTimers();
    const zero = { ...work("zero", 3), visual_score: 0, score: 85 };
    const pending = work("pending", 4);
    const read = vi.spyOn(art, "works")
      .mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce({ ...page([zero]), next_cursor: "visual tail" })
      .mockResolvedValueOnce({ works: [pending], next: null, next_cursor: null })
      .mockResolvedValueOnce({ ...page([{ ...pending, visual_score: 88 }, zero]), next_cursor: null });
    await mount();
    const sort = host.querySelector<HTMLOptionElement>('option[value="visual_score"]')!.closest("select")!;
    await act(async () => {
      sort.value = "visual_score";
      sort.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(read).toHaveBeenLastCalledWith({ sort: "visual_score", limit: 60, facets: true }, false);
    input().focus();
    await click(action(en.create.search.showMore));
    expect(read).toHaveBeenLastCalledWith({ sort: "visual_score", limit: 60, cursor: "visual tail" }, false);
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([zero.id, pending.id]);
    expect(tiles()[0].textContent).toContain(en.semanticReview.score + ": 0/100");
    expect(tiles()[1].textContent).toContain(en.semanticReview.score + ": —");
    await act(async () => {
      window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works", reviewed: true, work: pending.id } }));
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(read).toHaveBeenLastCalledWith({ sort: "visual_score", limit: 2, facets: true }, true);
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([pending.id, zero.id]);
    expect(tiles()[0].textContent).toContain(en.semanticReview.score + ": 88/100");
  });

  it("follows fresh random cursors on reread and retries a stale continuation at the same seed's head", async () => {
    storeGalleryPreferences({ size: 192, aspect: "square", blurMature: false, groupByPrompt: false });
    vi.useFakeTimers();
    const first = work("first random work", 2);
    const second = work("second random work", 5);
    const newer = work("refreshed first work", 7);
    const read = vi.spyOn(art, "works")
      .mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce({ ...page([first]), next_cursor: "original cursor" })
      .mockResolvedValueOnce({ works: [second], next: null, next_cursor: "original tail" })
      .mockResolvedValueOnce({ ...page([newer]), next_cursor: "fresh cursor" })
      .mockResolvedValueOnce({ works: [first], next: null, next_cursor: "fresh tail" })
      .mockRejectedValueOnce(new ArtError("works_cursor_mismatch", "Cursor mismatch", {}, {}, 409))
      .mockResolvedValueOnce({ ...page([second]), next_cursor: null })
      .mockResolvedValueOnce(page([newer]));
    const seed = vi.spyOn(crypto, "getRandomValues");
    await mount();
    const sort = host.querySelector<HTMLOptionElement>('option[value="random"]')!.closest("select")!;
    const selectSort = (value: string) => act(async () => {
      sort.value = value;
      sort.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await selectSort("random");
    const { randomSeed } = useLibrarySearch.getState().state;
    expect(seed).toHaveBeenCalledTimes(1);
    expect(randomSeed).toEqual(expect.any(Number));
    const tuple = { sort: "random", random_seed: randomSeed };
    const head = { ...tuple, limit: 60, facets: true };
    expect(read).toHaveBeenLastCalledWith(head, false);
    input().focus();
    await click(action(en.create.search.showMore));
    expect(read).toHaveBeenLastCalledWith({ ...tuple, limit: 60, cursor: "original cursor" }, false);
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([first.id, second.id]);
    expect(document.activeElement).toBe(input());

    await act(async () => {
      window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works" } }));
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(read.mock.calls.slice(3)).toEqual([
      [{ ...tuple, limit: 2, facets: true }, true],
      [{ ...tuple, limit: 1, cursor: "fresh cursor" }, true],
    ]);
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([newer.id, first.id]);
    await click(action(en.create.search.showMore));
    expect(read).toHaveBeenLastCalledWith({ ...tuple, limit: 60, cursor: "fresh tail" }, false);
    expect(useLibrarySearch.getState().next).toBeNull();
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([newer.id, first.id]);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("works_cursor_mismatch");
    expect(document.activeElement).toBe(input());
    await click(action(en.create.search.retry));
    expect(read).toHaveBeenLastCalledWith(head, false);
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([second.id]);
    expect(seed).toHaveBeenCalledTimes(1);

    await selectSort("recent");
    expect(read).toHaveBeenLastCalledWith({ limit: 60, facets: true }, false);
    expect(useLibrarySearch.getState().state.randomSeed).toBeUndefined();
  });

  it("appends a later page and focuses its first real tile even for a CSS-sensitive ID", async () => {
    storeGalleryPreferences({ size: 192, aspect: "square", blurMature: false, groupByPrompt: false });
    const first = work("first", 2);
    const later = work('work["later"]', 1);
    const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([first], 2))
      .mockResolvedValueOnce({ works: [later], next: null });
    await mount();
    const [original] = tiles();
    await click(action(en.create.search.showMore));
    expect(read).toHaveBeenLastCalledWith({ limit: 60, before: 2 }, false);
    expect(tiles()[0]).toBe(original);
    expect(tiles()[1].dataset.workId).toBe(later.id);
    expect(document.activeElement).toBe(tiles()[1]);
  });

  it("keeps the selected Library tile on page failure and focuses the first added tile after palette retry", async () => {
    storeGalleryPreferences({ size: 192, aspect: "square", blurMature: false, groupByPrompt: false });
    useProjects.setState({ current: { id: "project-a", name: "Alpha", revision: 1, pinned: false, boards: [] } });
    const first = work("first", 4);
    const older = work('work["older"]', 3);
    const oldest = work("oldest", 2);
    const last = work("last", 1);
    let finish!: (value: WorksPage) => void;
    const pending = new Promise<WorksPage>((resolve) => { finish = resolve; });
    const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce(page([first], first.n))
      .mockReturnValueOnce(pending)
      .mockRejectedValueOnce(new ArtError("index_failed", "Index unavailable", {}, {}, 500))
      .mockResolvedValueOnce({ works: [oldest, last], next: null });
    await mount(PaletteFixture);
    typeWords("fox from:2026-07-14 to:2026-07-18");
    await keys(input(), "Enter");
    input().focus();
    const label = en.create.search.showMore;

    await openPalette(label);
    expect(paletteOption()?.textContent).toContain(label);
    expect(paletteOption()?.querySelector("kbd")).toBeNull();
    await keys(paletteInput(), "Enter");
    const query = { q: "fox", since: midnight(14), until: midnight(19) - 1, project: "project-a", limit: 60 };
    expect(read.mock.calls.slice(2)).toEqual([[{ ...query, before: first.n }, false]]);
    const loadingButton = action(en.create.search.loadingMore);
    expect(loadingButton?.getAttribute("aria-disabled")).toBe("true");
    await click(loadingButton);
    expect(read).toHaveBeenCalledTimes(3);

    await openPalette(label);
    expect(paletteOption()).toBeNull();
    await keys(paletteInput(), "Enter");
    expect(read).toHaveBeenCalledTimes(3);
    await keys(paletteInput(), "Escape");
    await act(async () => finish({ works: [older], next: older.n }));
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([first.id, older.id]);
    const [original, selectedTile] = tiles();
    expect(document.activeElement).toBe(selectedTile);
    const selection = selectedTile.closest(".lb-cell")!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await click(selection);
    expect(selection.checked).toBe(true);

    const moreButton = action(label);
    expect(moreButton?.getAttribute("aria-disabled")).toBe("false");
    await click(moreButton);
    const continuation = { ...query, before: older.n };
    expect(read.mock.calls.slice(3)).toEqual([[continuation, false]]);
    expect(action(label)).toBeUndefined();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("index_failed");
    expect(tiles()).toEqual([original, selectedTile]);
    expect(selection.checked).toBe(true);
    expect(document.activeElement).toBe(selectedTile);

    await openPalette(en.create.search.retry);
    expect(paletteOption()?.textContent).toContain(en.create.search.retry);
    await keys(paletteInput(), "Enter");
    expect(read.mock.calls.slice(3)).toEqual([[continuation, false], [continuation, false]]);
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([first.id, older.id, oldest.id, last.id]);
    expect(document.activeElement).toBe(tiles()[2]);
    expect(action(en.create.search.retry)).toBeUndefined();

    await openPalette(label);
    expect(paletteOption()).toBeNull();
    await keys(paletteInput(), "Enter");
    expect(read).toHaveBeenCalledTimes(5);
  });

  it("retries from the palette without stealing focus after a project change and unregisters on unmount", async () => {
    storeGalleryPreferences({ size: 192, aspect: "square", blurMature: false, groupByPrompt: false });
    const project = { id: "project-a", name: "Alpha", revision: 1, pinned: false, boards: [] };
    useProjects.setState({ current: project });
    const first = work("project A first", 4);
    const secondProject = work("project B first", 3);
    let finishRetry!: (value: WorksPage) => void;
    const retry = new Promise<WorksPage>((resolve) => { finishRetry = resolve; });
    const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([first], first.n))
      .mockRejectedValueOnce(new ArtError("index_failed", "Index unavailable", {}, {}, 500))
      .mockReturnValueOnce(retry).mockResolvedValueOnce(page([secondProject], secondProject.n));
    await mount(PaletteFixture);

    await openPalette(en.create.search.showMore);
    expect(paletteOption()).not.toBeNull();
    await keys(paletteInput(), "Enter");
    expect(action(en.create.search.retry)).toBeDefined();
    await openPalette(en.create.search.retry);
    expect(paletteOption()?.textContent).toContain(en.create.search.retry);
    await keys(paletteInput(), "Enter");
    const continuation = { project: project.id, limit: 60, before: first.n };
    expect(read.mock.calls.slice(1)).toEqual([[continuation, false], [continuation, false]]);

    await act(async () => useProjects.setState({ current: { ...project, id: "project-b", name: "Beta" } }));
    expect(read).toHaveBeenLastCalledWith({ project: "project-b", facets: true, limit: 60 }, false);
    input().focus();
    await act(async () => finishRetry({ works: [secondProject, work("late result", 2)], next: null }));
    expect(tiles().map(({ dataset }) => dataset.workId)).toEqual([secondProject.id]);
    expect(document.activeElement).toBe(input());

    await openPalette(en.create.search.showMore);
    expect(paletteOption()).not.toBeNull();
    await keys(paletteInput(), "Escape");
    await click(action("Unmount Library"));
    expect(action(en.create.search.showMore)).toBeDefined();
    await openPalette(en.create.search.showMore);
    expect(paletteOption()).toBeNull();
    await keys(paletteInput(), "Enter");
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("opens a direct work only inside the viewer and keeps its snapshots through a refresh", async () => {
    const listed = work("in gallery", 2);
    const incoming = work("new result", 3);
    const direct = work("outside filters", 1);
    const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([listed]))
      .mockResolvedValueOnce(page([incoming]));
    vi.spyOn(art, "work").mockResolvedValue({
      ...direct, file: "outside.png", recipe: { model: direct.model },
      origin: { engine: "test", engine_version: "", model: direct.model, family: "", place: "", seed: 1, settings: {} },
      timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 }, parent: undefined, task: undefined, project: undefined,
    });
    await mount();
    await act(async () => showInLibrary(direct.id));
    expect(viewer()?.dataset.viewing).toBe(direct.id);
    expect(slides()).toEqual([direct.id, listed.id]);
    expect(tiles().map((button) => button.dataset.workId)).toEqual([listed.id]);
    vi.useFakeTimers();
    await act(async () => {
      window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works" } }));
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(read).toHaveBeenLastCalledWith({ facets: true, limit: 1 }, true);
    expect(slides()).toEqual([direct.id, listed.id]);
    expect(tiles().map((button) => button.dataset.workId)).toEqual([incoming.id]);
  });

  it("keeps the empty-library state for a blank query and shows filtered zero after a search", async () => {
    vi.spyOn(art, "works").mockResolvedValue(page([]));
    await mount();
    expect(host.querySelector(".lb-empty-title")?.textContent).toBe(en.library.empty.title);
    typeWords("unmatched");
    await keys(input(), "Enter");
    expect(host.querySelector(".lb-empty-title")).toBeNull();
    expect(host.textContent).toContain("unmatched");
  });

  it("ignores a previous project's response after changing projects", async () => {
    useProjects.setState({ current: { id: "old", name: "Old", revision: 1, pinned: false, boards: [] } });
    let finishOld!: (value: WorksPage) => void;
    const pending = new Promise<WorksPage>((resolve) => { finishOld = resolve; });
    const read = vi.spyOn(art, "works").mockReturnValueOnce(pending).mockResolvedValueOnce(page([work("new hit", 1)]));
    await mount();
    await act(async () => useProjects.setState({ current: { id: "new", name: "New", revision: 1, pinned: false, boards: [] } }));
    expect(read).toHaveBeenLastCalledWith({ facets: true, limit: 60, project: "new" }, false);
    await act(async () => finishOld(page([work("old hit", 2)])));
    expect(tiles().map((button) => button.dataset.workId)).toEqual(["new hit"]);
  });

  it("sends residual words and date bounds intersected with the current day filter", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 16, 12));
    const read = vi.spyOn(art, "works").mockResolvedValue(page([work("kept", 1)]));
    await mount();
    await act(async () => useLibrarySearch.getState().setFilters({ when: "today" }));
    typeWords("fox from:2026-07-10 to:2026-07-18");
    await keys(input(), "Enter");
    expect(read).toHaveBeenLastCalledWith({
      q: "fox", since: midnight(16), until: midnight(19) - 1, facets: true, limit: 60,
    }, false);
    expect(input().value).toBe("fox from:2026-07-10 to:2026-07-18");
    const callsBeforeConflict = read.mock.calls.length;
    typeWords("fox to:yesterday");
    await keys(input(), "Enter");
    expect(read).toHaveBeenCalledTimes(callsBeforeConflict);
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(input().getAttribute("aria-describedby")!)?.textContent)
      .toBe(en.library.searchDateRange);
    expect(tiles().map((button) => button.dataset.workId)).toEqual(["kept"]);
  });

  it("shows the offending token and retains tiles while an older answer arrives", async () => {
    vi.useFakeTimers();
    const previous = work("previous tile", 4);
    let finishOld!: (value: WorksPage) => void;
    const old = new Promise<WorksPage>((resolve) => { finishOld = resolve; });
    const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([previous], 4))
      .mockReturnValueOnce(old).mockResolvedValueOnce(page([work("correct tile", 2)]));
    await mount();
    typeWords("fox");
    await keys(input(), "Enter");
    typeWords("fox from:2026-02-31");
    await keys(input(), "Enter");
    await act(async () => {
      finishOld(page([work("obsolete tile", 3)]));
      window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works" } }));
      await vi.advanceTimersByTimeAsync(750);
    });

    expect(read).toHaveBeenCalledTimes(2);
    expect(tiles().map((button) => button.dataset.workId)).toEqual([previous.id]);
    expect(action(en.create.search.showMore)).toBeUndefined();
    expect(input().getAttribute("aria-invalid")).toBe("true");
    const description = document.getElementById(input().getAttribute("aria-describedby")!)!;
    expect(description.textContent).toContain(en.library.searchDateInvalid);
    expect(description.querySelector("mark")?.textContent).toBe("from:2026-02-31");

    typeWords("fox from:2026-07-14");
    await keys(input(), "Enter");
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith({ q: "fox", since: midnight(14), facets: true, limit: 60 }, false);
    expect(input().hasAttribute("aria-invalid")).toBe(false);
    expect(tiles().map((button) => button.dataset.workId)).toEqual(["correct tile"]);
  });

  it("preserves both bounds for more and refresh, and drops the old cursor when only until changes", async () => {
    storeGalleryPreferences({ size: 192, aspect: "square", blurMature: false, groupByPrompt: false });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 16, 12));
    const first = work("first dated work", 4);
    const second = work("second dated work", 3);
    const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce(page([first], 4))
      .mockResolvedValueOnce({ works: [second], next: 3 })
      .mockResolvedValueOnce(page([first, second], 3))
      .mockResolvedValueOnce(page([work("after midnight", 5)]));
    await mount();
    typeWords("fox from:2026-07-01 to:yesterday");
    await keys(input(), "Enter");
    await click(action(en.create.search.showMore));
    const bounds = { q: "fox", since: midnight(1), until: midnight(16) - 1 };
    expect(read).toHaveBeenLastCalledWith({ ...bounds, limit: 60, before: 4 }, false);
    await act(async () => {
      window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works" } }));
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(read).toHaveBeenLastCalledWith({ ...bounds, facets: true, limit: 2 }, true);
    vi.setSystemTime(new Date(2026, 6, 17, 1));
    await click(action(en.create.search.showMore));
    expect(read).toHaveBeenCalledTimes(5);
    expect(read).toHaveBeenLastCalledWith({ ...bounds, until: midnight(17) - 1, facets: true, limit: 2 }, true);
    expect(tiles().map((button) => button.dataset.workId)).toEqual(["after midnight"]);
  });

  it("uses the expression flag after removing dates and keeps ordinary text on the legacy path", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 16, 12));
    const read = vi.spyOn(art, "works").mockResolvedValue(page([]));
    await mount();
    await act(async () => useLibrarySearch.getState().setFilters({ when: "today" }));
    typeWords("from:2026-07-10 alpha|(beta,gamma) to:2026-07-18");
    await keys(input(), "Enter");
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith({
      q: "alpha|(beta,gamma)", syntax: "expression", since: midnight(16), until: midnight(19) - 1, facets: true, limit: 60,
    }, false);

    typeWords("an ordinary phrase");
    await keys(input(), "Enter");
    expect(read).toHaveBeenLastCalledWith({ q: "an ordinary phrase", since: midnight(16), facets: true, limit: 60 }, false);

    for (const q of ['"an exact phrase"', "fox,dog", "fox|dog", "(fox)"]) {
      typeWords(q);
      await keys(input(), "Enter");
      expect(read).toHaveBeenLastCalledWith({ q, syntax: "expression", since: midnight(16), facets: true, limit: 60 }, false);
    }
  });

  it("sends seed, size and recipe settings with dates, expressions, facets and paging", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 16, 12));
    const incoming = work("filtered tile", 3);
    const older = work("older filtered tile", 2);
    const fetchWorks = vi.fn<(path: string) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(JSON.stringify(page([]))))
      .mockResolvedValueOnce(new Response(JSON.stringify(page([incoming], 3))))
      .mockResolvedValueOnce(new Response(JSON.stringify({ works: [older], next: null })))
      .mockResolvedValueOnce(new Response(JSON.stringify(page([incoming]))));
    vi.stubGlobal("fetch", fetchWorks);
    await mount();

    const seed = "18446744073709551615";
    typeWords(`seed:${seed} size:16:9 steps:20-32 sampler:"dpm plus" cfg:75e-1 from:2026-07-10 comet | "night city"`);
    await keys(input(), "Enter");
    const sent = (index: number) => Object.fromEntries(new URL(fetchWorks.mock.calls[index][0], "http://studio.test").searchParams);
    const filters = {
      seed, size: "16:9", steps: "20-32", sampler: "dpm plus", cfg: "75e-1",
      since: String(midnight(10)), q: 'comet | "night city"', syntax: "expression",
    };
    expect(sent(1)).toEqual({ ...filters, facets: "1", limit: "60" });
    await click(action(en.create.search.showMore));
    expect(sent(2)).toEqual({ ...filters, before: "3", limit: "60" });
    expect(tiles().map((tile) => tile.dataset.workId)).toEqual([incoming.id, older.id]);

    typeWords("size:portrait seed:0 steps:4294967295 sampler:euler cfg:0");
    await keys(input(), "Enter");
    expect(sent(3)).toEqual({
      seed: "0", size: "portrait", steps: "4294967295", sampler: "euler", cfg: "0", facets: "1", limit: "60",
    });
  });

  it("reports invalid and duplicate metadata before any HTTP request and preserves the previous cards", async () => {
    const previous = work("previous result", 3);
    const read = vi.spyOn(art, "works").mockResolvedValue(page([previous]));
    await mount();

    for (const [reason, words, token, message] of [
      ["seed", "📷 comet seed:", "seed:", en.library.searchSeedInvalid],
      ["size", "📷 comet size:16:9 size:landscape", "size:landscape", en.library.searchSizeInvalid],
      ["steps", "📷 comet steps:4294967296", "steps:4294967296", en.library.searchStepsInvalid],
      ["sampler", '📷 comet sampler:euler sampler:"dpm plus"', 'sampler:"dpm plus"', en.library.searchSamplerInvalid],
      ["cfg", "📷 comet cfg:3.40282347e38", "cfg:3.40282347e38", en.library.searchCfgInvalid],
    ] as const) {
      typeWords(words);
      await keys(input(), "Enter");
      expect(read).toHaveBeenCalledTimes(1);
      expect(input().getAttribute("aria-invalid")).toBe("true");
      const description = document.getElementById(input().getAttribute("aria-describedby")!)!;
      expect(description.textContent).toContain(message);
      expect(description.querySelector("mark")?.textContent).toBe(token);
      expect(useLibrarySearch.getState().queryIssue?.reason).toBe(reason);
      expect(tiles().map((tile) => tile.dataset.workId)).toEqual([previous.id]);
    }

    typeWords('📷 comet size:landscape steps:20 sampler:"dpm plus" cfg:7.5');
    await keys(input(), "Enter");
    expect(read).toHaveBeenCalledTimes(2);
    expect(input().hasAttribute("aria-invalid")).toBe(false);
  });

  it("projects an HTTP expression error onto the original words and keeps the previous work until correction", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 16, 12));
    const previous = work("previous results", 4);
    const repaired = work("repaired results", 5);
    const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const fetchWorks = vi.fn<(path: string) => Promise<Response>>()
      .mockResolvedValueOnce(response(page([previous], 4)))
      .mockResolvedValueOnce(response({
        error: "works_expression_invalid", reason: "expected_term", start_utf16: 6, end_utf16: 7, detail: "A server detail",
      }, 400))
      .mockResolvedValueOnce(response(page([repaired])))
      .mockResolvedValueOnce(response({ error: "index_failed", detail: "Index unavailable" }, 500));
    vi.stubGlobal("fetch", fetchWorks);

    await mount();
    const words = '  from:2026-07-10 🦊cat to:2026-07-18  size:16x9 seed:0 steps:20 sampler:"dpm plus" cfg:7.5  |  ';
    typeWords(words);
    await keys(input(), "Enter");
    const params = new URL(fetchWorks.mock.calls[1][0], "http://studio.test").searchParams;
    expect(Object.fromEntries(params)).toEqual({
      q: "🦊cat |", syntax: "expression", since: String(midnight(10)), until: String(midnight(19) - 1),
      size: "16x9", seed: "0", steps: "20", sampler: "dpm plus", cfg: "7.5", facets: "1", limit: "60",
    });
    expect(tiles().map((button) => button.dataset.workId)).toEqual([previous.id]);
    expect(action(en.create.search.showMore)).toBeUndefined();
    expect(input().getAttribute("aria-invalid")).toBe("true");
    const description = document.getElementById(input().getAttribute("aria-describedby")!)!;
    expect(description.textContent).toContain(en.library.searchExpressionInvalid);
    expect(description.querySelector("mark")?.textContent).toBe("|");
    expect(useLibrarySearch.getState().queryIssue).toEqual({
      reason: "expression", parserReason: "expected_term", span: { start: words.indexOf("|"), end: words.indexOf("|") + 1 },
    });

    typeWords("🦊cat | fox");
    expect(input().hasAttribute("aria-invalid")).toBe(false);
    await keys(input(), "Enter");
    expect(tiles().map((button) => button.dataset.workId)).toEqual([repaired.id]);

    typeWords("(fox)");
    await keys(input(), "Enter");
    expect(useLibrarySearch.getState()).toMatchObject({ error: { kind: "indexFailed", code: "index_failed" }, queryIssue: null });
    expect(input().hasAttribute("aria-invalid")).toBe(false);
  });

  it("ignores an expression refusal returned after the search text has changed", async () => {
    let rejectLate!: (error: ArtError) => void;
    const late = new Promise<WorksPage>((_resolve, reject) => { rejectLate = reject; });
    const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([]))
      .mockReturnValueOnce(late)
      .mockResolvedValueOnce(page([work("current query", 4)]));
    await mount();
    typeWords("first|");
    await keys(input(), "Enter");
    typeWords("second query");
    await keys(input(), "Enter");
    await act(async () => rejectLate(
      new ArtError("works_expression_invalid", "", {}, { reason: "expected_term", start_utf16: 5, end_utf16: 6 }, 400),
    ));
    expect(read).toHaveBeenCalledTimes(3);
    expect(input().hasAttribute("aria-invalid")).toBe(false);
    expect(tiles().map((button) => button.dataset.workId)).toEqual(["current query"]);
  });

  it("still sends a numeric cursor and literal text for ordinary Create paging", async () => {
    const first = work("first Create work", 2);
    const older = work("older Create work", 1);
    const read = vi.spyOn(art, "works")
      .mockResolvedValueOnce(page([first], first.n))
      .mockResolvedValueOnce({ works: [older], next: null });
    const createSearch = createWorksSearch({ alwaysOpen: false });
    createSearch.getState().openSearch();
    const q = 'fox|(cat,dog) from:2026-07-14 seed:0 size:16:9 steps:20 sampler:"dpm plus" cfg:7.5';
    createSearch.getState().setWords(q);
    await createSearch.getState().search();
    expect(read).toHaveBeenCalledExactlyOnceWith({ q, facets: true, limit: 60 }, false);
    await createSearch.getState().more();
    expect(read).toHaveBeenLastCalledWith({ q, limit: 60, before: first.n }, false);
    expect(createSearch.getState().found.map(({ id }) => id)).toEqual([first.id, older.id]);
  });
});

it("prefetches once at the gallery boundary, retries errors and keeps keyboard focus and scroll position", async () => {
  storeGalleryPreferences({ size: 192, aspect: "square", blurMature: false, groupByPrompt: false });
  const latest = mockPageBoundaries();
  const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([work("start", 5)], 5))
    .mockResolvedValueOnce({ works: [work("older", 4)], next: 4 })
    .mockRejectedValueOnce(new ArtError("index_failed", "", {}, {}, 500))
    .mockResolvedValueOnce({ works: [work("last", 3)], next: null });
  await mount();
  const screen = host.querySelector<HTMLDivElement>(".lb-screen")!;
  expect(action(en.create.search.showMore)?.dataset.autoPage).toBe("true");
  input().focus();
  screen.scrollTop = 182;
  const first = latest();
  expect(first.root).toBe(screen);
  await act(async () => first.notify(false));
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => { first.notify(); first.notify(); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[1][0]).toMatchObject({ before: 5 });
  expect(screen.scrollTop).toBe(182);
  expect(document.activeElement).toBe(input());
  const second = latest();
  await act(async () => { first.notify(); second.notify(); });
  expect(read).toHaveBeenCalledTimes(3);
  expect(host.querySelector("[data-page-boundary]")).toBeNull();
  await click(action(en.create.search.retry));
  expect(read).toHaveBeenCalledTimes(4);
  expect(read.mock.calls[3][0]).toMatchObject({ before: 4 });
  expect(tiles().map(t => t.dataset.workId)).toEqual(["start", "older", "last"]);
});

it("drops a queued end-of-list callback after the library filter changes", async () => {
  storeGalleryPreferences({ size: 192, aspect: "square", blurMature: false, groupByPrompt: false });
  const latest = mockPageBoundaries();
  const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([work("original", 5)], 5))
    .mockResolvedValueOnce(page([work("new", 5)], 5))
    .mockResolvedValueOnce({ works: [work("new2", 2)], next: null });
  await mount();
  const first = latest();
  typeWords("new");
  await keys(input(), "Enter");
  await act(async () => first.notify());
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => latest().notify());
  expect(read.mock.calls[2][0]).toMatchObject({ q: "new", before: 5 });
  expect(tiles().map(t => t.dataset.workId)).toEqual(["new", "new2"]);
});

it("returns to the top of the library without motion when reduced motion is requested", async () => {
  vi.spyOn(art, "works").mockResolvedValue(page([work("start", 5)]));
  await mount();
  const screen = host.querySelector<HTMLDivElement>(".lb-screen")!;
  const button = () => screen.querySelector<HTMLButtonElement>(`button[aria-label="${en.library.backToTop}"]`);
  expect(button()).toBeNull();
  const scroll = vi.fn();
  screen.scrollTo = scroll;
  vi.stubGlobal("matchMedia", (media: string) => ({ matches: media.includes("reduced-motion") }));
  act(() => { screen.scrollTop = 1600; screen.dispatchEvent(new Event("scroll")); });
  await click(button()!);
  expect(scroll).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
  expect(document.activeElement).toBe(screen);
  act(() => { screen.scrollTop = 0; screen.dispatchEvent(new Event("scroll")); });
  expect(button()).toBeNull();
});
