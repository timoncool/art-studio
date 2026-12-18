import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LibraryScreen from "../src/components/library/LibraryScreen";
import { useLibrarySearch } from "../src/components/library/librarySearch";
import Details from "../src/components/viewer/Details";
import Lightbox, { type LightboxProps } from "../src/components/viewer/Lightbox";
import { itemOfWork } from "../src/components/viewer/lightboxLogic";
import { useWork } from "../src/components/viewer/useWork";
import { art, type IndexedWork, type Work } from "../src/lib/art";
import { WORKS_CHANGED } from "../src/lib/mcpBridge";
import { catalog } from "../src/lib/catalogClient";
import en from "../src/locales/en.json";

vi.mock("../src/components/viewer/Lightbox", () => ({
  default: function TestLightbox({ currentId, items, onClose, feedback }: LightboxProps) {
    const info = useWork(currentId, false);
    const item = items.find(({ id }) => id === currentId);
    return item && createElement("div", { "data-viewing": currentId },
      feedback,
      createElement(Details, { item, info, variant: null }),
      createElement("button", { type: "button", onClick: onClose }, "Close"));
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sourceId = "0123456789abcdef0123456789abcdef";
const childId = "fedcba9876543210fedcba9876543210";
const parent = { work: sourceId, relation: "refine" };
const parentLocale = { title: "Source work", open: "Open source work", unknown: "Unknown relationship" };
let root: Root | undefined;
let host: HTMLDivElement;

function indexed(id: string, n: number): IndexedWork {
  return {
    id, n, prompt: id, width: 512, height: 512, seed: n, model: "test", operation: "create",
    created_at: n, parent: null, task: null, favorite: false, disliked: false,
  };
}

function whole(id: string, link?: Work["parent"]): Work {
  return {
    ...indexed(id, 1), file: "C:/private/source.png", recipe: { model: "test" }, parent: link,
    task: undefined, project: undefined,
    origin: { engine: "test", engine_version: "", model: "test", family: "", place: "", seed: 1, settings: {} },
    timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
  };
}

async function mount() {
  const i18n = createInstance();
  await i18n.init({
    resources: { en: { translation: { ...en, viewer: { ...en.viewer, parent: parentLocale } } } },
    lng: "en",
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  return (next: ReactElement) => act(async () => {
    root!.render(createElement(I18nextProvider, { i18n }, next));
  });
}

const button = (label: string) => Array.from(host.querySelectorAll("button"))
  .find((element) => element.textContent?.trim() === label);

async function click(target?: HTMLButtonElement | null) {
  expect(target).toBeTruthy();
  await act(async () => target!.click());
}

const facets = { total: 1, model: [], operation: [], project: [], favorite: [], disliked: [] };

beforeEach(() => useLibrarySearch.setState(useLibrarySearch.getInitialState()));

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("picks up a late local review of the open work without refreshing unrelated pictures", async () => {
  const render = await mount();
  const read = vi.spyOn(art, "work").mockResolvedValueOnce(whole(childId))
    .mockResolvedValueOnce({ ...whole(childId), metrics: {
      version: 1, brightness: 1, saturation: 2, detail: 3, tags: [],
      semantic: { model: "local", score: 0, tags: ["forest"] },
    } });
  function Picture() {
    const info = useWork(childId, false);
    return createElement("span", null, info.work?.metrics?.semantic?.tags.join(","));
  }
  await render(createElement(Picture));
  const review = (work: string) => act(async () => {
    window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works", reviewed: true, work } }));
  });
  await review(sourceId);
  expect(read).toHaveBeenCalledTimes(1);
  await review(childId);
  expect(host.textContent).toBe("forest");
  await review(childId);
  expect(read).toHaveBeenCalledTimes(2);
});

it("uses the supplied remote file route without offering a download", async () => {
  const { default: Lightbox } = await vi.importActual<typeof import("../src/components/viewer/Lightbox")>(
    "../src/components/viewer/Lightbox",
  );
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  const localFileUrl = vi.spyOn(art, "fileUrl");
  const file = catalog.exampleUrl("asset", 1, true);
  const item = {
    ...itemOfWork(indexed(childId, 1)),
    remote: { file, thumb: catalog.exampleUrl("asset", 1) },
  };
  const render = await mount();
  await render(createElement(Lightbox, { items: [item], currentId: item.id, onChange: vi.fn(), onClose: vi.fn() }));

  const viewer = document.querySelector('[role="dialog"].lx-overlay');
  expect(viewer?.querySelector(".lx-area img")?.getAttribute("src")).toBe(file);
  expect(viewer?.querySelector(`a[download], [aria-label="${en.viewer.download}"]`)).toBeNull();
  expect(localFileUrl).not.toHaveBeenCalled();
});

describe("source work in the Details panel", () => {
  it("opens the exact source outside the gallery page and returns focus to the opening tile", async () => {
    vi.spyOn(art, "works").mockResolvedValue({ works: [indexed(childId, 1)], next: 1, facets });
    const read = vi.spyOn(art, "work").mockImplementation(async (id) => id === childId ? whole(id, parent) : whole(id));
    const gallery = createElement(LibraryScreen);
    const render = await mount();
    await render(gallery);
    const tile = host.querySelector<HTMLButtonElement>(".lb-tile");
    await click(tile);

    expect(read.mock.calls).toEqual([[childId]]);
    expect(host.textContent).toContain("refinement · 0123456789…");
    expect(host.textContent).not.toContain(sourceId);
    expect(host.textContent).not.toContain("C:/private");
    await click(button("Open source work"));
    expect(read).toHaveBeenCalledWith(sourceId);
    expect(host.querySelector("[data-viewing]")?.getAttribute("data-viewing")).toBe(sourceId);
    await click(button("Close"));
    expect(document.activeElement).toBe(tile);
  });

  it("does not offer missing, malformed, self-referential, stale or remote source links", async () => {
    const item = itemOfWork(indexed(childId, 1));
    const details = (work: Work | null, remote?: typeof item.remote) =>
      createElement(Details, { item: { ...item, remote }, info: { work, error: null, reload: vi.fn() }, variant: null });
    const render = await mount();
    await render(details(whole(childId, parent)));
    expect(button("Open source work")).toBeTruthy();
    for (const state of [
      details(null),
      details(whole(childId)),
      details(whole(childId, { work: childId, relation: "refine" })),
      details(whole(childId, { work: "C:/private/source.png", relation: "refine" })),
      details(whole(sourceId, { work: childId, relation: "refine" })),
      details(whole(childId, parent), { file: "remote.png", thumb: "remote-thumb.png" }),
    ]) {
      await render(state);
      expect(button("Open source work")).toBeUndefined();
    }
  });

  it("routes a removed source to the Library's existing read error", async () => {
    vi.spyOn(art, "works").mockResolvedValue({ works: [indexed(childId, 1)], next: null, facets });
    vi.spyOn(art, "work").mockResolvedValueOnce(whole(childId, parent)).mockRejectedValueOnce(new Error("removed"));
    const gallery = createElement(LibraryScreen);
    const render = await mount();
    await render(gallery);
    await click(host.querySelector<HTMLButtonElement>(".lb-tile"));
    await click(button("Open source work"));
    expect(host.querySelector("[data-viewing] [role=alert]")?.textContent).toContain(en.library.readFailed);
    expect(host.querySelector("[data-viewing]")?.getAttribute("data-viewing")).toBe(childId);
  });

  it("discards a late parent detail response after switching to another completed work", async () => {
    const nextId = "abcdef0123456789abcdef0123456789";
    const oldPrompt = "Old work recipe prompt";
    const parentPrompt = "Late parent recipe prompt";
    const nextPrompt = "New work recipe prompt";
    let resolveParent!: (work: Work) => void;
    const parentResponse = new Promise<Work>((resolve) => { resolveParent = resolve; });
    let resolveNext!: (work: Work) => void;
    const nextResponse = new Promise<Work>((resolve) => { resolveNext = resolve; });
    const read = vi.spyOn(art, "work")
      .mockResolvedValueOnce({ ...whole(childId, parent), recipe: { model: "test", prompt: oldPrompt } })
      .mockReturnValueOnce(parentResponse)
      .mockReturnValueOnce(nextResponse);
    const items = [indexed(childId, 1), indexed(sourceId, 2), indexed(nextId, 3)].map(itemOfWork);
    const viewer = (currentId: string) =>
      createElement(Lightbox, { currentId, items, onChange: vi.fn(), onClose: vi.fn() });
    const render = await mount();
    await render(viewer(childId));
    expect(button("Open source work")).toBeTruthy();
    expect(host.textContent).toContain(oldPrompt);

    await render(viewer(sourceId));
    expect(read).toHaveBeenLastCalledWith(sourceId);
    await render(viewer(nextId));
    expect(read.mock.calls).toEqual([[childId], [sourceId], [nextId]]);
    expect(host.querySelector("[data-viewing]")?.getAttribute("data-viewing")).toBe(nextId);
    expect(button("Open source work")).toBeUndefined();
    expect(host.textContent).not.toContain(oldPrompt);

    await act(async () => {
      resolveParent({ ...whole(sourceId, { work: childId, relation: "refine" }), recipe: { model: "test", prompt: parentPrompt } });
    });
    expect(button("Open source work")).toBeUndefined();
    expect(host.innerHTML).not.toContain(`/works/${sourceId}`);
    expect(host.innerHTML).not.toContain(`/works/${childId}`);
    expect(host.innerHTML).not.toContain("C:/private/source.png");
    expect(host.textContent).not.toContain(parentPrompt);
    expect(host.querySelector(".lx-prompt")?.textContent).toBe(nextId);

    await act(async () => {
      resolveNext({ ...whole(nextId), recipe: { model: "test", prompt: nextPrompt } });
    });
    expect(host.querySelector(".lx-prompt")?.textContent).toBe(nextPrompt);
    expect(button("Open source work")).toBeUndefined();
  });
});
