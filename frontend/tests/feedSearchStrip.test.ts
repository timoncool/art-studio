import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError, type WorksPage, type WorkSummary } from "../src/lib/art";
import { runHandler } from "../src/lib/keyStore";
import { orderOf } from "../src/components/create/feedLogic";
import { useCreate, type TaskView } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import { runKeyItem } from "../src/components/create/pictureActions";
import { useFeedSearch } from "../src/components/create/search/feedSearch";
import { isFiltered } from "../src/components/create/search/worksQuery";
import Strip from "../src/components/create/Strip";
import CommandPalette from "../src/components/shell/CommandPalette";
import en from "../src/locales/en.json";

vi.mock("../src/components/create/pictureActions", () => ({ runKeyItem: vi.fn() }));

const live: TaskView = {
  id: "live", prompt: "A running task", model: "m", operation: "create",
  units: [{
    jobId: "j", index: 0, seed: 1, status: "running", position: null, stage: null, step: 0, steps: 0,
    pct: 10, frame: 0, work: null, size: { width: 512, height: 512 }, error: null, refusal: {},
  }],
};
const work = (id: string, n: number, fields: Partial<WorkSummary> = {}): WorkSummary & { n: number } => ({
  id, n, created_at: n, width: 512, height: 512, prompt: id, operation: "create", model: "m", seed: n,
  parent: null, task: null, favorite: false, disliked: false, project: "same", ...fields,
});
const facets = { total: 2, model: [], operation: [], project: [], favorite: [], disliked: [] };
let host: HTMLDivElement;
let root: Root;
let originalCreate: ReturnType<typeof useCreate.getState>;
let originalFeed: ReturnType<typeof useFeed.getState>;
let originalSearch: ReturnType<typeof useFeedSearch.getState>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(runKeyItem).mockClear();
  originalCreate = useCreate.getState();
  originalFeed = useFeed.getState();
  originalSearch = useFeedSearch.getState();
  useFeedSearch.getState().closeSearch();
  useFeed.setState({
    selection: { cells: [], anchor: null }, density: "comfortable", removeWorks: vi.fn(), branchFrom: vi.fn().mockResolvedValue(undefined),
  });
  useCreate.setState({
    groupByTask: true, tasksOpen: false, toggleTasks: () => useCreate.setState(({ tasksOpen }) => ({ tasksOpen: !tasksOpen })),
    select: vi.fn(), recall: vi.fn().mockResolvedValue(undefined),
  });
  vi.spyOn(art, "works").mockResolvedValue({ works: [], next: null, facets: { ...facets, total: 0 } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useFeedSearch.getState().closeSearch();
  useFeedSearch.setState(originalSearch, true);
  useCreate.setState(originalCreate, true);
  useFeed.setState(originalFeed, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(tasks: TaskView[], onOpenFound?: (id: string) => void, hidden: string[] = []) {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  function Screen() {
    const [paletteOpen, setPaletteOpen] = useState(false);
    const searching = useFeedSearch(({ open, state }) => open && isFiltered(state));
    const found = useFeedSearch((state) => state.found);
    return createElement("div", { className: "cr-screen" },
      createElement(Strip, {
        tasks, active: null, projectId: "same", projectName: "Current project", onOpenFound,
        order: orderOf(tasks, found, hidden, searching), found: found.filter((one) => !hidden.includes(one.id)),
      }),
      createElement("div", { className: "cr-composer" }, createElement("textarea")),
      createElement("button", { type: "button", onClick: () => setPaletteOpen(true) }, en.palette.title),
      paletteOpen && createElement(CommandPalette, { onClose: () => setPaletteOpen(false) }),
    );
  }
  await act(async () => { root.render(createElement(I18nextProvider, { i18n }, createElement(Screen))); });
}

const input = () => host.querySelector<HTMLInputElement>('input[role="searchbox"]')!;
const row = (id: string) => host.querySelector<HTMLButtonElement>(`[data-cell="${id}"] .cr-cell-main`)!;
const headerSearch = () => host.querySelector<HTMLButtonElement>(".cr-sh [aria-expanded]")!;
const order = () => Array.from(host.querySelectorAll<HTMLElement>("[data-cell]"), (cell) => cell.dataset.cell);
const press = (target: HTMLElement, key: string) => act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const button = (label: string) => Array.from(host.querySelectorAll("button")).find((entry) => entry.textContent === label)!;
const paletteOption = () => host.querySelector<HTMLElement>('[data-command-palette] [role="option"]');

function typePaletteQuery(field: HTMLInputElement, label: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, label);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function openPalette(label: string) {
  act(() => button(en.palette.title).click());
  const field = host.querySelector<HTMLInputElement>("[data-command-palette] input")!;
  typePaletteQuery(field, label);
  return field;
}

describe("searching within the Create feed", () => {
  it("reveals the stage from a compact drawer on click or Enter, not multi-select", async () => {
    const desktopSidebars = { tasksOpen: true, panelOpen: true };
    useCreate.setState({ tasksOpen: true, panelOpen: false, desktopSidebars });
    await mount([live]);
    act(() => { row("live").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })); });
    expect(useCreate.getState().tasksOpen).toBe(true);
    expect(useCreate.getState().select).not.toHaveBeenCalled();
    act(() => row("live").click());
    expect(useCreate.getState().select).toHaveBeenCalledWith("live");
    expect(useCreate.getState()).toMatchObject({ tasksOpen: false, desktopSidebars });
    expect(document.activeElement).toBe(host.querySelector(".cr-rail-right button"));
    act(() => useCreate.setState({ tasksOpen: true }));
    press(row("live"), "Enter");
    expect(useCreate.getState().select).toHaveBeenCalledTimes(2);
    expect(useCreate.getState()).toMatchObject({ tasksOpen: false, desktopSidebars });
  });

  it.each([true, false])("opens search in an empty session and closes back to the prompt (feed open: %s)", async (tasksOpen) => {
    useCreate.setState({ tasksOpen });
    await mount([]);
    const feed = host.querySelector<HTMLElement>("[data-feed-host]")!;
    expect(feed.hasAttribute("inert")).toBe(!tasksOpen);
    expect(feed.getAttribute("aria-hidden")).toBe(String(!tasksOpen));
    if (!tasksOpen) act(() => host.querySelector<HTMLButtonElement>(".cr-rail-right button")!.click());
    const opener = headerSearch();
    expect(opener.closest('[inert], [aria-hidden="true"]')).toBeNull();
    expect(opener.getAttribute("aria-label")).toBe(en.create.search.open);
    act(() => { opener.focus(); });
    expect(document.activeElement).toBe(opener);
    act(() => opener.click());
    expect(useCreate.getState().tasksOpen).toBe(true);
    expect(feed.hasAttribute("inert")).toBe(false);
    expect(feed.getAttribute("aria-hidden")).toBe("false");
    expect(headerSearch().getAttribute("aria-label")).toBe(en.create.search.close);
    expect(document.activeElement).toBe(input());
    press(input(), "Escape");
    expect(input()).toBeNull();
    expect(document.activeElement).toBe(host.querySelector("textarea"));
  });

  it("walks between the field and first row and lets Escape clear words before closing search", async () => {
    await mount([live]);
    expect(order()).toEqual(["live"]);
    act(() => runHandler("feed-search"));
    expect(document.activeElement).toBe(input());
    press(input(), "ArrowDown");
    expect(document.activeElement).toBe(row("live"));
    press(row("live"), "ArrowUp");
    expect(document.activeElement).toBe(input());
    act(() => useFeedSearch.getState().setWords("forest"));
    press(input(), "Escape");
    expect(input().value).toBe("");
    expect(useFeedSearch.getState().open).toBe(true);
    await act(async () => {
      press(input(), "Escape");
      await nextPaint();
    });
    expect(useFeedSearch.getState().open).toBe(false);
    expect(document.activeElement).toBe(row("live"));
    expect(order()).toEqual(["live"]);
  });

  it("focuses Reset filters on an empty filtered result and keeps the filter active", async () => {
    await mount([]);
    act(() => runHandler("feed-search"));
    await act(async () => useFeedSearch.getState().setFilters({ rating: "liked" }));
    press(input(), "Escape");
    expect(useFeedSearch.getState().state.rating).toBe("liked");
    expect(useFeedSearch.getState().open).toBe(true);
    const reset = host.querySelector('[role="group"] button.gh');
    expect(reset?.textContent).toBe(en.create.search.reset);
    expect(document.activeElement).toBe(reset);
  });

  it("keeps the live task and routes Enter, actions and ordinary clicks to exact results", async () => {
    const onOpenFound = vi.fn();
    await mount([live], onOpenFound);
    act(() => runHandler("feed-search"));
    act(() => {
      useFeedSearch.setState(({ state }) => ({
        state: { ...state, words: "match" }, phase: "ready",
        found: [work("local-match", 5), work("elsewhere", 4, { project: "other" }), work("grid-work", 3, { operation: "grid" })],
      }));
    });
    expect(order()).toEqual(["live", "work:local-match", "work:elsewhere", "work:grid-work"]);
    expect(host.querySelector(".cr-search-heading")?.textContent).toBe(en.create.search.foundTitle);
    expect(row("work:local-match").querySelector("img")?.getAttribute("src")).toBe(art.thumbUrl("local-match", 384));
    expect(row("work:local-match").querySelector(".cr-n")).toBeNull();
    press(row("work:local-match"), "Enter");
    expect(onOpenFound).toHaveBeenCalledExactlyOnceWith("local-match");
    press(row("work:elsewhere"), "v");
    expect(runKeyItem).toHaveBeenCalledExactlyOnceWith("similar", "elsewhere");
    press(row("work:elsewhere"), "Delete");
    expect(useFeed.getState().removeWorks).toHaveBeenCalledExactlyOnceWith(["elsewhere"]);
    act(() => row("work:local-match").click());
    expect(useFeed.getState().branchFrom).toHaveBeenCalledExactlyOnceWith("local-match");
    act(() => row("work:elsewhere").click());
    act(() => row("work:grid-work").click());
    expect(onOpenFound.mock.calls).toEqual([["local-match"], ["elsewhere"], ["grid-work"]]);
    expect(useCreate.getState().select).not.toHaveBeenCalled();
  });

  it("focuses the first visible new result after loading the next page", async () => {
    vi.mocked(art.works)
      .mockResolvedValueOnce({ works: [work("first", 4)], next: 4, facets: { ...facets, total: 3 } })
      .mockResolvedValueOnce({ works: [work("hidden", 3), work("older", 2)], next: null });
    await mount([live], undefined, ["hidden"]);
    act(() => runHandler("feed-search"));
    act(() => useFeedSearch.getState().setWords("match"));
    await act(async () => { await useFeedSearch.getState().search(); });
    const more = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === en.create.search.showMore)!;
    expect(more).toBeTruthy();
    await act(async () => { more.click(); });
    await act(async () => { await nextPaint(); });
    expect(order()).toEqual(["live", "work:first", "work:older"]);
    expect(document.activeElement).toBe(row("work:older"));
  });

  it("loads and retries from the Create palette with the same cursor, then removes the command", async () => {
    let finishPage!: (page: WorksPage) => void;
    const pending = new Promise<WorksPage>((resolve) => { finishPage = resolve; });
    const read = vi.mocked(art.works)
      .mockResolvedValueOnce({ works: [work("first", 4)], next: 4, facets: { ...facets, total: 4 } })
      .mockReturnValueOnce(pending)
      .mockRejectedValueOnce(new ArtError("index_failed", "Index unavailable", {}, {}, 500))
      .mockResolvedValueOnce({ works: [work("last", 1)], next: null });
    const { showMore, loadingMore, retry, end } = en.create.search;
    await mount([live]);
    act(() => runHandler("feed-search"));
    act(() => useFeedSearch.getState().setWords("match"));
    await act(async () => { await useFeedSearch.getState().search(); });

    const field = openPalette(showMore);
    expect(paletteOption()?.firstElementChild?.textContent).toBe(showMore);
    expect(paletteOption()?.lastElementChild?.textContent).toBe(en.palette.groups.create);
    press(field, "Enter");
    expect(button(loadingMore)?.getAttribute("aria-disabled")).toBe("true");
    expect(order()).toEqual(["live", "work:first"]);
    expect(read).toHaveBeenNthCalledWith(2, { q: "match", limit: 60, before: 4 }, false);
    await act(async () => finishPage({ works: [work("older", 3), work("oldest", 2)], next: 2 }));
    await act(async () => { await nextPaint(); });
    expect(order()).toEqual(["live", "work:first", "work:older", "work:oldest"]);
    expect(document.activeElement).toBe(row("work:older"));

    const nextField = openPalette(showMore);
    await act(async () => { press(nextField, "Enter"); });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("index_failed");
    expect(document.activeElement).toBe(row("work:older"));

    const retryField = openPalette(retry);
    expect(paletteOption()?.firstElementChild?.textContent).toBe(retry);
    await act(async () => { press(retryField, "Enter"); });
    await act(async () => { await nextPaint(); });
    const continuation = { q: "match", limit: 60, before: 2 };
    expect(read.mock.calls.slice(2)).toEqual([[continuation, false], [continuation, false]]);
    expect(order()).toEqual(["live", "work:first", "work:older", "work:oldest", "work:last"]);
    expect(document.activeElement).toBe(row("work:last"));
    expect(Array.from(host.querySelectorAll('[role="status"]'), (status) => status.textContent)).toContain(end);

    const endField = openPalette(retry);
    expect(paletteOption()).toBeNull();
    typePaletteQuery(endField, showMore);
    expect(paletteOption()).toBeNull();
  });
});
