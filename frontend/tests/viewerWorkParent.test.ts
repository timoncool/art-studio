import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LibraryScreen from "../src/components/library/LibraryScreen";
import { useLibrarySearch } from "../src/components/library/librarySearch";
import Details from "../src/components/viewer/Details";
import type { LightboxProps } from "../src/components/viewer/Lightbox";
import { itemOfWork } from "../src/components/viewer/lightboxLogic";
import { useWork } from "../src/components/viewer/useWork";
import { art, type IndexedWork, type Work } from "../src/lib/art";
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
});
