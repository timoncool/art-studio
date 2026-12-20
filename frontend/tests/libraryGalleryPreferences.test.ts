import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LibraryScreen from "../src/components/library/LibraryScreen";
import { OPEN_SETTINGS_EVENT } from "../src/lib/settingsNav";
import { galleryThumbWidth, storeGalleryPreferences } from "../src/components/library/galleryPreferences";
import { useLibrarySearch } from "../src/components/library/librarySearch";
import { art, type IndexedWork, type WorksPage } from "../src/lib/art";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STORAGE_KEY = "art-studio:galleryPreferences";

function work(id: string, n: number, width: number, height: number): IndexedWork {
  return {
    id, n, prompt: id, width, height, seed: n, model: "test", operation: "create",
    created_at: n, parent: null, task: null, favorite: false, disliked: false,
  };
}

const portrait = work("portrait", 2, 600, 1200);
const panorama = work("panorama", 1, 1600, 400);

function searchPage(works: IndexedWork[], next: number | null = null): WorksPage {
  return { works, next, facets: { total: works.length, model: [], operation: [], project: [], favorite: [], disliked: [] } };
}

describe("Library gallery preferences", () => {
  let host: HTMLDivElement;
  let root: Root | undefined;

  beforeEach(() => {
    useLibrarySearch.setState(useLibrarySearch.getInitialState());
    localStorage.clear();
    vi.stubGlobal("devicePixelRatio", 2);
    host = document.createElement("div");
    document.body.append(host);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  async function mount() {
    const i18n = createInstance();
    const library = {
      ...en.library,
      gallery: {
        ...en.library.gallery,
        settings: "Gallery settings", size: "Thumbnail size", aspect: "Thumbnail shape",
        square: "Square", natural: "Original proportions",
      },
    };
    await i18n.init({ resources: { en: { translation: { ...en, library } } }, lng: "en" });
    root = createRoot(host);
    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(LibraryScreen))));
    settings = [...host.querySelectorAll("details")]
      .find((item) => item.querySelector("summary")?.textContent === "Gallery settings")!;
    expect(settings).toBeDefined();
    settings.open = true;
  }

  let settings: HTMLDetailsElement;
  const tiles = () => Array.from(host.querySelectorAll<HTMLButtonElement>(".lb-tile"));
  const grid = () => host.querySelector<HTMLDivElement>(".lb-grid")!;
  const sizeSelect = () => settings.querySelectorAll("select")[0];
  const aspectSelect = () => settings.querySelectorAll("select")[1];

  async function setOption(select: HTMLSelectElement, value: string) {
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  it("links to dedicated panels and applies external thumbnail preferences without reloading the gallery", async () => {
    const list = vi.spyOn(art, "works").mockResolvedValue(searchPage([portrait, panorama]));
    await mount();
    const opened: string[] = [];
    const listener = (e: Event) => opened.push((e as CustomEvent<string>).detail);
    window.addEventListener(OPEN_SETTINGS_EVENT, listener);
    try {
      for (const section of ["library", "detectors"] as const) {
        settings.open = true;
        const button = [...settings.querySelectorAll("button")].find(b => b.textContent?.includes(en.prefs.sections[section]));
        act(() => button!.click());
        expect(settings.open).toBe(false);
        expect(document.activeElement).toBe(settings.querySelector("summary"));
      }
      expect(opened).toEqual(["library", "detectors"]);
      act(() => storeGalleryPreferences({ size: 128, aspect: "natural", blurMature: true }));
      expect(grid().dataset.aspect).toBe("natural");
      expect(sizeSelect().value).toBe("128");
      expect(host.querySelector('.lb-viewbar [role="switch"]')?.getAttribute("aria-checked")).toBe("true");
      expect(list).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(OPEN_SETTINGS_EVENT, listener);
    }
  });

  it("offers a persistent blur switch outside settings for 18+ only and omits safe badges", async () => {
    const items = [0, 1, 2, 3, undefined].map((level, n) => ({
      ...work("item-" + n, 10 - n, 512, 512), detector_level: level,
    }));
    const list = vi.spyOn(art, "works").mockResolvedValue(searchPage(items));
    await mount();
    settings.open = false;
    const toggle = host.querySelector<HTMLButtonElement>('.lb-viewbar [role="switch"]')!;
    expect(toggle.textContent).toContain(en.library.gallery.blurMature);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(tiles()[0].querySelector(".lb-detector-badge")).toBeNull();
    expect(tiles()[2].querySelector(".lb-detector-mature")).not.toBeNull();
    expect(tiles().some(tile => tile.dataset.blurred)).toBe(false);
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(tiles().filter(tile => tile.dataset.blurred).map(tile => tile.dataset.workId)).toEqual(["item-2", "item-3"]);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ blurMature: true, size: 192 });
    act(() => toggle.click());
    expect(tiles().some(tile => tile.dataset.blurred)).toBe(false);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("changes the existing tiles, keeps source dimensions and focus, and restores the selection on reentry", async () => {
    const list = vi.spyOn(art, "works").mockResolvedValue(searchPage([portrait, panorama]));
    await mount();

    const [first, second] = tiles();
    const images = [first.querySelector("img")!, second.querySelector("img")!];
    expect(grid().dataset.aspect).toBe("square");
    expect(grid().style.getPropertyValue("--lb-tile-size")).toBe("192px");
    expect(Array.from(sizeSelect().options, (option) => Number(option.value))).toEqual([64, 96, 128, 192, 256, 512, 1024]);
    expect(images.map((image) => [image.getAttribute("width"), image.getAttribute("height")])).toEqual([["600", "1200"], ["1600", "400"]]);
    expect(tiles().map((tile) => tile.textContent)).toEqual(["600 × 1,200", "1,600 × 400"]);
    expect(images[0].src).toBe(art.thumbUrl("portrait", 384));

    first.focus();
    await setOption(aspectSelect(), "natural");
    await setOption(sizeSelect(), "256");
    expect(tiles()[0]).toBe(first);
    expect(tiles()[1]).toBe(second);
    expect(document.activeElement).toBe(first);
    expect(grid().dataset.aspect).toBe("natural");
    expect(grid().style.getPropertyValue("--lb-tile-size")).toBe("256px");
    expect(images.map((image) => image.src)).toEqual([art.thumbUrl("portrait", 768), art.thumbUrl("panorama", 768)]);
    expect(list.mock.calls).toEqual([[{ limit: 60, facets: true }, false]]);

    act(() => root?.unmount());
    await mount();
    expect([sizeSelect().value, aspectSelect().value]).toEqual(["256", "natural"]);
  });

  it("keeps the work open through a view change and returns focus to its tile on Escape", async () => {
    const list = vi.spyOn(art, "works").mockResolvedValue(searchPage([portrait, panorama]));
    vi.spyOn(art, "work").mockResolvedValue({
      ...panorama, file: "panorama.png", recipe: { model: panorama.model },
      origin: { engine: "test", engine_version: "", model: panorama.model, family: "", place: "", seed: 1, settings: {} },
      timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 }, parent: undefined, task: undefined, project: undefined,
    });
    await mount();
    const tile = tiles()[1];
    tile.focus();
    await act(async () => tile.click());
    const viewer = document.querySelector('[role="dialog"]');
    expect(viewer?.getAttribute("aria-label")).toBe("panorama");

    await setOption(aspectSelect(), "natural");
    expect(document.querySelector('[role="dialog"]')).toBe(viewer);
    expect(list).toHaveBeenCalledTimes(1);

    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(tile);
  });

  it.each(["{", '{"size":"512","aspect":"natural"}', '{"size":512,"aspect":"cropped"}'])(
    "uses the default when stored preferences are invalid (%s)",
    async (bad) => {
      localStorage.setItem(STORAGE_KEY, bad);
      const report = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(art, "works").mockResolvedValue(searchPage([portrait]));
      await mount();
      expect([sizeSelect().value, aspectSelect().value]).toEqual(["192", "square"]);
      expect(report).toHaveBeenCalled();
    },
  );

  it("supports gallery changes when storage cannot be read or written", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("localStorage", {
      getItem() { throw new Error("reading disabled"); },
      setItem() { throw new Error("writing disabled"); },
    });
    vi.spyOn(art, "works").mockResolvedValue(searchPage([portrait]));
    await mount();
    expect([sizeSelect().value, aspectSelect().value]).toEqual(["192", "square"]);
    await setOption(sizeSelect(), "512");
    expect(grid().style.getPropertyValue("--lb-tile-size")).toBe("512px");
    expect(report).toHaveBeenCalledTimes(2);
  });

  it("replays the failed cursor after a preferences change", async () => {
    storeGalleryPreferences({ size: 192, aspect: "square", blurMature: false, groupByPrompt: false });
    const list = vi.spyOn(art, "works")
      .mockResolvedValueOnce(searchPage([portrait], 2))
      .mockRejectedValueOnce(new Error("page failed"))
      .mockResolvedValueOnce({ works: [panorama], next: null });
    await mount();
    const action = (text: string) => Array.from(host.querySelectorAll("button")).find((button) => button.textContent === text);
    const more = action(en.create.search.showMore)!;
    await act(async () => more.click());
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    expect(action(en.create.search.retry)).toBe(more);

    await setOption(sizeSelect(), "96");
    await act(async () => more.click());
    expect(list.mock.calls).toEqual([
      [{ limit: 60, facets: true }, false], [{ limit: 60, before: 2 }, false], [{ limit: 60, before: 2 }, false],
    ]);
    expect(tiles().map((tile) => tile.getAttribute("aria-label"))).toEqual(["portrait", "panorama"]);
  });

  it("chooses the smallest available width at or above size times DPR, capped at the server maximum", () => {
    expect(galleryThumbWidth(64, 1)).toBe(192);
    expect(galleryThumbWidth(96, 2)).toBe(192);
    expect(galleryThumbWidth(192, 1.25)).toBe(384);
    expect(galleryThumbWidth(512, 1)).toBe(768);
    expect(galleryThumbWidth(512, 2)).toBe(1536);
    expect(galleryThumbWidth(1024, 2)).toBe(1536);
  });
});
