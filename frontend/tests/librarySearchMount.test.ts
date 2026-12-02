import { createInstance } from "i18next";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showInLibrary } from "../src/components/library/libraryNav";
import LibraryScreen from "../src/components/library/LibraryScreen";
import { useLibrarySearch } from "../src/components/library/librarySearch";
import { useProjects } from "../src/components/projects/projectStore";
import type { LightboxProps } from "../src/components/viewer/Lightbox";
import { art, type IndexedWork, type WorksPage } from "../src/lib/art";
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
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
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

async function mount() {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { translation: en } }, lng: "en" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(StrictMode, null,
    createElement(I18nextProvider, { i18n }, createElement(LibraryScreen)))));
}

const input = () => host.querySelector<HTMLInputElement>('[role="searchbox"]')!;
const tiles = () => [...host.querySelectorAll<HTMLButtonElement>(".lb-tile")];
const action = (name: string) => [...host.querySelectorAll("button")].find((button) => button.textContent === name);
const keys = (target: Element, key: string) =>
  act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const click = (element?: HTMLElement) => act(async () => { element!.click(); });
const viewer = () => host.querySelector<HTMLElement>("[data-viewing]");
const slides = () => [...(viewer()?.querySelectorAll<HTMLElement>("[data-slide-id]") ?? [])].map((entry) => entry.dataset.slideId);

function typeWords(words: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), words);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("work search mounted in Library", () => {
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

  it("appends a later page and focuses its first real tile even for a CSS-sensitive ID", async () => {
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
});
