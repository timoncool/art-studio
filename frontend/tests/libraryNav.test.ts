import { exportUrl } from "../src/lib/workExport";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as outputFolder from "../src/lib/outputFolder";
import LibraryScreen from "../src/components/library/LibraryScreen";
import { showInLibrary, useLibraryNav } from "../src/components/library/libraryNav";
import { useLibraryBatch, useLibrarySearch, useLibraryTrash } from "../src/components/library/librarySearch";
import { UNDO_MS } from "../src/components/create/feedLogic";
import type { LightboxProps } from "../src/components/viewer/Lightbox";
import { art, type IndexedWork, type WorksPage } from "../src/lib/art";
import { WORKS_CHANGED } from "../src/lib/mcpBridge";
import { storeGalleryPreferences, storedGalleryPreferences } from "../src/components/library/galleryPreferences";
import en from "../src/locales/en.json";
import { useStore } from "../src/store";

vi.mock("../src/components/viewer/Lightbox", () => ({
  default: ({ actions, currentId, feedback, items, onClose }: LightboxProps) => {
    const item = items.find((one) => one.id === currentId);
    return item ? createElement("div", { "data-viewing": currentId, "data-items": items.map((one) => one.id).join(",") },
      feedback, actions?.(item), createElement("button", { type: "button", onClick: onClose }, "Close")) : null;
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;

function work(id: string, n: number): IndexedWork {
  return { id, n, prompt: id, width: 512, height: 512, seed: n, model: "test", operation: "create",
    created_at: n, parent: null, task: null, favorite: false, disliked: false };
}

function searchPage(works: IndexedWork[], next: number | null = null): WorksPage {
  return { works, next, facets: { total: works.length, model: [], operation: [], project: [], favorite: [], disliked: [] } };
}

function pendingPage() {
  let resolve!: (value: WorksPage) => void;
  const promise = new Promise<WorksPage>((done) => { resolve = done; });
  return { promise, resolve };
}

async function mount() {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { translation: en } }, lng: "en", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(LibraryScreen))));
}

const viewing = () => host.querySelector("[data-viewing]")?.getAttribute("data-viewing");
const gallery = () => Array.from(host.querySelectorAll(".lb-tile"), (button) => button.getAttribute("aria-label"));
const click = (button: HTMLButtonElement | undefined | null) => act(async () => {
  expect(button).toBeTruthy();
  button!.click();
});
const tile = (id: string) => host.querySelector<HTMLButtonElement>(`.lb-tile[aria-label="${id}"]`);
const action = (name: string) => Array.from(host.querySelectorAll("button")).find((button) => button.textContent === name);

beforeEach(() => {
  useLibrarySearch.setState(useLibrarySearch.getInitialState());
  useLibraryTrash.setState(useLibraryTrash.getInitialState());
  useLibraryBatch.setState(useLibraryBatch.getInitialState());
  vi.useFakeTimers();
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  localStorage.removeItem("art-studio:galleryPreferences");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("showing a work in the Library", () => {
  it("asks for the work, switches to the Library, and hands the work over once", () => {
    useStore.getState().setSection("create");
    showInLibrary("w1");
    expect(useStore.getState().section).toBe("library");
    expect(useLibraryNav.getState().request).toBe("w1");
    expect(useLibraryNav.getState().take()).toBe("w1");
    expect(useLibraryNav.getState().take()).toBeNull();
    expect(useLibraryNav.getState().request).toBeNull();
  });
});

describe("viewing work through gallery updates", () => {
  it("keeps the grouping action in the results row and counts prompt matches beyond the first page", async () => {
    const pages = vi.spyOn(art, "works")
      .mockResolvedValueOnce(searchPage([work("alpha", 2)], 2))
      .mockResolvedValueOnce(searchPage([{ ...work("beta", 1), prompt: "alpha" }]));
    await mount();
    expect(host.querySelectorAll(".lb-head .lb-toolbar .lb-tab")).toHaveLength(4);
    expect(host.querySelectorAll(".lb-head .lb-results-toolbar .lb-quick-chip")).toHaveLength(5);
    const toggles = host.querySelectorAll<HTMLButtonElement>(".lb-stack-toggle");
    expect(toggles).toHaveLength(1);
    expect(toggles[0].closest(".lb-results-toolbar")).not.toBeNull();
    expect(toggles[0].getAttribute("aria-pressed")).toBe("true");
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(pages).toHaveBeenCalledTimes(2);
    expect(host.querySelector("[data-stack-representative]")?.getAttribute("aria-label")).toBe("Show stack (2)");
    await click(toggles[0]);
    expect(host.querySelectorAll(".lb-tile[data-work-id]")).toHaveLength(2);
    expect(toggles[0].getAttribute("aria-pressed")).toBe("false");
    expect(storedGalleryPreferences().groupByPrompt).toBe(false);
    await click(toggles[0]);
    expect(host.querySelector("[data-stack-representative]")).not.toBeNull();
  });

  it("opens each review filter without disturbing the current model", async () => {
    vi.spyOn(art, "works").mockResolvedValue(searchPage([work("one", 1)]));
    await mount();
    await act(async () => useLibrarySearch.getState().setFilters({ models: ["test"] }));
    for (const value of ["kept", "liked", "disliked", "pending", "any"]) {
      const radio = host.querySelector<HTMLInputElement>('.lb-review-filter input[value="' + value + '"]')!;
      await act(async () => radio.click());
      const { rating, review, models } = useLibrarySearch.getState().state;
      expect(radio.checked).toBe(true);
      expect(rating).toBe(value === "liked" || value === "disliked" ? value : "any");
      expect(review).toBe(value === "pending" || value === "kept" ? value : undefined);
      expect(models).toEqual(["test"]);
    }
  });

  it("builds folders from the same filtered library and continues the same result pages", async () => {
    const pages = vi.spyOn(art, "works")
      .mockResolvedValueOnce(searchPage([work("alpha", 2)], 2))
      .mockResolvedValueOnce(searchPage([work("beta", 1)]));
    await mount();
    await click(action(en.library.folders.tab));
    expect(host.querySelectorAll(".lb-folder-card")).toHaveLength(1);
    expect(pages).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain(en.library.folders.partial.replace("{{n}}", "1"));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(host.querySelectorAll(".lb-folder-card")).toHaveLength(2);
    await click(host.querySelectorAll<HTMLButtonElement>(".lb-folder-card")[1]);
    expect(document.activeElement).toBe(host.querySelector(".lb-folders-head button"));
    await click(host.querySelector<HTMLButtonElement>(".lb-folders-head button"));
    expect(document.activeElement).toBe(host.querySelectorAll(".lb-folder-card")[1]);
    expect(pages).toHaveBeenCalledTimes(2);
  });

  it("opens named disk folders by default, loads remaining pages inside them, and preserves Works", async () => {
    vi.spyOn(outputFolder, "getOutputFolder").mockReturnValue("Orbits");
    const listing = vi.spyOn(art, "workFolders").mockResolvedValue({ folders: ["Orbits", "Empty"] });
    const read = vi.spyOn(art, "works")
      .mockResolvedValueOnce(searchPage([{ ...work("alpha", 4), folder: "Orbits" }], 4))
      .mockResolvedValueOnce(searchPage([{ ...work("beta", 3), folder: "Other" }], 3))
      .mockResolvedValueOnce(searchPage([{ ...work("gamma", 2), folder: "Orbits" }]));
    await mount();
    await click(action(en.library.folders.tab));
    expect(action(en.library.folders.disk)?.getAttribute("aria-pressed")).toBe("true");
    expect(listing).toHaveBeenCalledTimes(1);
    await click(host.querySelector<HTMLButtonElement>('[data-folder="disk:Orbits"]'));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledTimes(3);
    const buttons = host.querySelectorAll<HTMLButtonElement>(".lb-folder-work");
    expect(Array.from(buttons, button => button.getAttribute("aria-label"))).toEqual(["alpha", "gamma"]);
    await click(buttons[1]);
    expect(viewing()).toBe("gamma");
    expect(host.querySelector("[data-items]")?.getAttribute("data-items")).toBe("alpha,gamma");
    await click(action("Close"));
    await click(action(en.library.folders.back));
    await click(host.querySelector<HTMLButtonElement>('[data-folder="disk:Empty"]'));
    expect(host.textContent).toContain(en.library.folders.emptyFolder);
    await click(action(en.library.folders.back));
    await click(action(en.library.folders.topics));
    expect(host.querySelector('[data-folder^="disk:"]')).toBeNull();
    await click(action(en.library.promptGroups.works));
    expect(gallery()).toEqual(["alpha", "beta", "gamma"]);
  });

  it("does not expose disk inventory to a filtered search or keep fetching after leaving Folders", async () => {
    storeGalleryPreferences({ size: 192, aspect: "square", blurMature: false, groupByPrompt: false });
    const listing = vi.spyOn(art, "workFolders").mockResolvedValue({ folders: ["Private"] });
    const read = vi.spyOn(art, "works").mockResolvedValue(searchPage([{ ...work("lake", 2), folder: "Lake" }], 2));
    await mount();
    await act(async () => useLibrarySearch.getState().setFilters({ models: ["test"] }));
    await click(action(en.library.folders.tab));
    await click(action(en.library.folders.disk));
    expect(listing).not.toHaveBeenCalled();
    expect(host.querySelector('[data-folder="disk:Lake"]')).not.toBeNull();
    await click(action(en.library.promptGroups.works));
    await act(async () => vi.advanceTimersByTimeAsync(5));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("stops draining on errors and resumes the same cursor on explicit retry", async () => {
    const read = vi.spyOn(art, "works")
      .mockResolvedValueOnce(searchPage([work("alpha", 2)], 2))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(searchPage([work("beta", 1)]));
    await mount();
    await click(action(en.library.folders.tab));
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(read).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll(".lb-folder-card")).toHaveLength(1);
    await click(action(en.create.search.retry));
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[2][0]).toEqual(read.mock.calls[1][0]);
    expect(host.querySelectorAll(".lb-folder-card")).toHaveLength(2);
  });

  it("keeps a picture from a later page open and loaded tiles available during a failed refresh", async () => {
    const a = work("a", 2);
    const b = work("b", 1);
    vi.spyOn(art, "works")
      .mockResolvedValueOnce(searchPage([a], 2))
      .mockResolvedValueOnce({ works: [b], next: null })
      .mockRejectedValueOnce(new Error("list failure"))
      .mockResolvedValueOnce(searchPage([a], 2));
    await mount();
    await click(action(en.create.search.showMore));
    await click(tile("b"));

    await act(async () => {
      window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works" } }));
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(viewing()).toBe("b");
    expect(gallery()).toEqual(["a", "b"]);
    expect(host.querySelector('[role="alert"]')).toBeTruthy();

    await click(action(en.create.search.retry));
    expect(viewing()).toBe("b");
    expect(gallery()).toEqual(["a"]);
    await click(action("Close"));
    expect(document.activeElement).toBe(tile("a"));
  });

  it("adds available neighbours when a directly opened work arrives before the first page", async () => {
    const a = work("a", 2);
    const b = work("b", 1);
    const page = pendingPage();
    vi.spyOn(art, "works").mockReturnValueOnce(page.promise);
    vi.spyOn(art, "work").mockResolvedValueOnce({
      ...b, file: "b.png", recipe: { model: b.model },
      origin: { engine: "test", engine_version: "", model: b.model, family: "", place: "", seed: b.seed, settings: {} },
      timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 }, parent: undefined, task: undefined, project: undefined,
    });
    showInLibrary("b");
    await mount();
    expect(viewing()).toBe("b");
    await act(async () => page.resolve(searchPage([a, b])));
    expect(host.querySelector("[data-viewing]")?.getAttribute("data-items")).toBe("a,b");
  });

  it("retries the same cursor after failing to load more", async () => {
    const a = work("a", 2);
    const b = work("b", 1);
    const list = vi.spyOn(art, "works")
      .mockResolvedValueOnce(searchPage([a], 2))
      .mockRejectedValueOnce(new Error("page failure"))
      .mockResolvedValueOnce({ works: [b], next: null });
    await mount();
    const more = action(en.create.search.showMore);
    more?.focus();
    await click(more);
    expect(gallery()).toEqual(["a"]);
    expect(action(en.create.search.retry)).toBe(more);
    expect(document.activeElement).toBe(more);
    await click(more);
    expect(list).toHaveBeenLastCalledWith({ limit: 60, before: 2 }, false);
    expect(gallery()).toEqual(["a", "b"]);
  });

  it("lets work open during a refresh and keeps a deleted tile out of the older response", async () => {
    const a = work("a", 2);
    const b = work("b", 1);
    const refresh = pendingPage();
    vi.spyOn(art, "works")
      .mockResolvedValueOnce(searchPage([a, b]))
      .mockReturnValueOnce(refresh.promise);
    const deleteWork = vi.spyOn(art, "deleteWork").mockResolvedValueOnce({ deleted: "a" });
    await mount();
    await act(async () => {
      window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works" } }));
      await vi.advanceTimersByTimeAsync(500);
    });
    await click(tile("a"));
    expect(viewing()).toBe("a");
    await click(action("Move to the trash"));
    expect(viewing()).toBe("b");
    expect(deleteWork).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(UNDO_MS); });
    expect(deleteWork).toHaveBeenCalledExactlyOnceWith("a", false);
    await act(async () => refresh.resolve(searchPage([a, b])));
    expect(viewing()).toBe("b");
    expect(gallery()).toEqual(["b"]);
    expect(host.textContent).toContain("Found 1");
  });

  it("restores only refused work and retries it without interrupting the next picture", async () => {
    const a = work("a", 3);
    const b = work("b", 2);
    const c = work("c", 1);
    vi.spyOn(art, "works").mockResolvedValueOnce(searchPage([a, b, c])).mockResolvedValue(searchPage([a, c]));
    const deleteWork = vi.spyOn(art, "deleteWork")
      .mockRejectedValueOnce(new Error("delete failure"))
      .mockResolvedValueOnce({ deleted: "b" });
    await mount();
    await click(tile("b"));
    await click(action("Move to the trash"));
    expect(viewing()).toBe("c");
    expect(gallery()).toEqual(["a", "c"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(UNDO_MS); });
    expect(gallery()).toEqual(["a", "b", "c"]);
    await click(action("Try again"));
    expect(deleteWork.mock.calls).toEqual([["b", false], ["b", false]]);
    expect(viewing()).toBe("c");
    expect(gallery()).toEqual(["a", "c"]);
  });

  it("returns the sole tile when undo is pressed after the viewer closed", async () => {
    const a = work("a", 1);
    vi.spyOn(art, "works").mockResolvedValue(searchPage([a]));
    const deleteWork = vi.spyOn(art, "deleteWork");
    await mount();
    await click(tile("a"));
    await click(action("Move to the trash"));
    expect(viewing()).toBeUndefined();
    expect(gallery()).toEqual([]);
    expect(host.textContent).not.toContain("The library is empty");
    await click(action("Undo"));
    await act(async () => { await vi.advanceTimersByTimeAsync(UNDO_MS); });
    expect(deleteWork).not.toHaveBeenCalled();
    expect(gallery()).toEqual(["a"]);
    expect(viewing()).toBeUndefined();
  });

  it("flushes a pending deletion with keepalive only once on pagehide", async () => {
    const a = work("a", 1);
    vi.spyOn(art, "works").mockResolvedValueOnce(searchPage([a])).mockResolvedValue(searchPage([]));
    const deleteWork = vi.spyOn(art, "deleteWork").mockResolvedValue({ deleted: "a" });
    await mount();
    await click(tile("a"));
    await click(action("Move to the trash"));
    expect(deleteWork).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(UNDO_MS);
    });
    expect(deleteWork).toHaveBeenCalledExactlyOnceWith("a", true);
  });

  it("selects the loaded tiles and undoes their batch move to the trash", async () => {
    const a = work("a", 2);
    const b = work("b", 1);
    vi.spyOn(art, "works").mockResolvedValue(searchPage([a, b]));
    const deleteWork = vi.spyOn(art, "deleteWork");
    await mount();
    await act(async () => {
      tile("a")!.focus();
      tile("a")!.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(host.textContent).toContain("Selected: 2 pictures");
    expect(viewing()).toBeUndefined();
    await click(action("Move to the trash"));
    expect(gallery()).toEqual([]);
    await click(action("Undo"));
    expect(gallery()).toEqual(["a", "b"]);
    expect(deleteWork).not.toHaveBeenCalled();
  });

  it("only applies Delete to a tile or a selection in the gallery", async () => {
    const a = work("a", 2);
    const b = work("b", 1);
    vi.spyOn(art, "works").mockResolvedValue(searchPage([a, b]));
    await mount();
    const field = host.querySelector('[role="searchbox"]')!;
    const triggerDelete = (target: Element) => act(async () => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", code: "Delete", bubbles: true, cancelable: true }));
    });
    await triggerDelete(field);
    expect(gallery()).toEqual(["a", "b"]);
    await triggerDelete(tile("a")!);
    expect(gallery()).toEqual(["b"]);
    await click(action("Undo"));
  });

  it("applies a selected batch rating and retries only the refused work", async () => {
    const a = work("a", 2);
    const b = work("b", 1);
    vi.spyOn(art, "works").mockResolvedValue(searchPage([a, b]));
    const markWork = vi.spyOn(art, "markWork")
      .mockResolvedValueOnce({ favorite: true, disliked: false })
      .mockRejectedValueOnce(new Error("not saved"))
      .mockResolvedValueOnce({ favorite: true, disliked: false });
    await mount();
    await act(async () => {
      tile("a")!.focus();
      tile("a")!.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await click(action(en.libraryReview.favorite));
    expect(action(en.libraryReview.favorite)?.getAttribute("aria-pressed")).toBe("mixed");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("save the rating");
    await click(action("Try again"));
    expect(markWork.mock.calls).toEqual([["a", { favorite: true }], ["b", { favorite: true }], ["b", { favorite: true }]]);
    expect(action(en.libraryReview.favorite)?.getAttribute("aria-pressed")).toBe("true");
  });

  it("offers downloaded images by MIME type and retries only the refused file", async () => {
    const a = work("a", 2);
    const b = work("b", 1);
    vi.spyOn(art, "works").mockResolvedValue(searchPage([a, b]));
    const webp = () => new Response("fixture bytes", { headers: { "Content-Type": "image/webp" } });
    const fetch = vi.spyOn(window, "fetch").mockResolvedValueOnce(webp())
      .mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(webp());
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:library-fixture");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const offered: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.isConnected).toBe(true);
      offered.push(this.download);
    });
    await mount();
    await act(async () => {
      tile("a")!.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await act(async () => useLibraryBatch.getState().save(["a", "b"]));
    expect(offered).toEqual(["a.webp"]);
    await click(action("Try again"));
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([exportUrl(art.fileUrl("a"), "webp"), exportUrl(art.fileUrl("b"), "webp"), exportUrl(art.fileUrl("b"), "webp")]);
    expect(offered).toEqual(["a.webp", "b.webp"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(revoke).toHaveBeenCalledTimes(2);
  });
});
