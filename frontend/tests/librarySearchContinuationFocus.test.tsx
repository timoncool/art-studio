import { createInstance } from "i18next";
import { act, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { storeGalleryPreferences } from "../src/components/library/galleryPreferences";
import LibraryScreen from "../src/components/library/LibraryScreen";
import { useLibrarySearch } from "../src/components/library/librarySearch";
import CommandPalette from "../src/components/shell/CommandPalette";
import { art, ArtError, type IndexedWork, type WorksPage } from "../src/lib/art";
import en from "../src/locales/en.json";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useLibrarySearch.setState(useLibrarySearch.getInitialState());
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem("art-studio:galleryPreferences");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Fixture() {
  const [palette, setPalette] = useState(false);
  return <>
    <button type="button" onClick={() => setPalette(true)}>{en.palette.title}</button>
    <LibraryScreen />
    {palette && <CommandPalette onClose={() => setPalette(false)} />}
  </>;
}

async function mount() {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  await act(async () => root.render(
    <StrictMode><I18nextProvider i18n={i18n}><Fixture /></I18nextProvider></StrictMode>,
  ));
}

function work(id: string, n: number): IndexedWork {
  return {
    id, n, prompt: id, width: 512, height: 512, seed: n, model: "test", operation: "create",
    created_at: n, parent: null, task: null, favorite: false, disliked: false,
  };
}

function page(works: IndexedWork[], next: number | null = null): WorksPage {
  return { works, next, facets: {
    total: works.length, model: [], operation: [], project: [], favorite: [], disliked: [],
  } };
}

const searchbox = () => host.querySelector<HTMLInputElement>('[role="searchbox"]')!;
const paletteInput = () => host.querySelector<HTMLInputElement>("[data-command-palette] input")!;
const paletteOption = () => host.querySelector('[data-command-palette] [role="option"]');
const tiles = () => [...host.querySelectorAll<HTMLButtonElement>(".lb-tile")];
const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === label);

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function key(target: Element, key: string, repeat = false) {
  return act(async () => {
    const unhandled = target.dispatchEvent(new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }));
    if (unhandled && key === "Enter" && target instanceof HTMLButtonElement) target.click();
  });
}

async function openPalette(query: string) {
  await act(async () => button(en.palette.title)!.click());
  type(paletteInput(), query);
}

it("keeps a selected result and the More control keyboard-recoverable through a refused page", async () => {
  storeGalleryPreferences({ size: 192, aspect: "square", blurMature: false, groupByPrompt: false });
  const first = work("original result", 4);
  const next = work('work["new"]', 3);
  const last = work("another new result", 2);
  let refuse!: (error: ArtError) => void;
  const refused = new Promise<WorksPage>((_resolve, reject) => { refuse = reject; });
  let accept!: (value: WorksPage) => void;
  const accepted = new Promise<WorksPage>((resolve) => { accept = resolve; });
  const read = vi.spyOn(art, "works").mockResolvedValueOnce(page([first], first.n))
    .mockReturnValueOnce(refused).mockReturnValueOnce(accepted);
  await mount();

  const input = searchbox();
  input.focus();
  await key(input, "ArrowDown");
  const [original] = tiles();
  expect(document.activeElement).toBe(original);
  await key(original, " ");
  const selection = original.closest(".lb-cell")!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(selection.checked).toBe(true);

  const more = button(en.create.search.showMore)!;
  await openPalette(en.create.search.showMore);
  expect(paletteOption()?.textContent).toContain(en.rail.library);
  await key(paletteInput(), "Enter");
  expect(document.activeElement).toBe(original);
  expect(more.getAttribute("aria-disabled")).toBe("true");
  expect(more.textContent).toBe(en.create.search.loadingMore);

  more.focus();
  expect(document.activeElement).toBe(more);
  await key(more, "Enter", true);
  await openPalette(en.create.search.showMore);
  expect(paletteOption()).toBeNull();
  await key(paletteInput(), "Enter", true);
  await key(paletteInput(), "Escape");
  expect(document.activeElement).toBe(more);
  expect(read).toHaveBeenCalledTimes(2);

  await act(async () => refuse(new ArtError("index_failed", "Internal server detail", {}, {}, 500)));
  expect(button(en.create.search.retry)).toBe(more);
  expect(document.activeElement).toBe(more);
  expect(more.getAttribute("aria-disabled")).toBe("false");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(`${en.create.search.moreFailed} (index_failed)`);
  expect(host.textContent).not.toContain("Internal server detail");
  expect(tiles()).toEqual([original]);
  expect(original.tabIndex).toBe(0);
  expect(selection.checked).toBe(true);

  await key(more, "Enter");
  const continuation = { limit: 60, before: first.n };
  expect(read.mock.calls.slice(1)).toEqual([[continuation, false], [continuation, false]]);
  input.focus();
  await openPalette(en.create.search.showMore);
  expect(paletteOption()).toBeNull();
  await act(async () => accept({ works: [next, last], next: null }));

  expect(tiles().map((tile) => tile.dataset.workId)).toEqual([first.id, next.id, last.id]);
  expect(tiles()[0]).toBe(original);
  expect(selection.checked).toBe(true);
  expect(document.activeElement).toBe(tiles()[1]);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain(en.create.search.end);
  await key(tiles()[1], "Escape");
  expect(host.querySelector("[data-command-palette]")).toBeNull();
  expect(document.activeElement).toBe(input);
  expect(read).toHaveBeenCalledTimes(3);
});

it("distinguishes a blank Library, an empty search, and invalid input without losing keyboard access", async () => {
  const read = vi.spyOn(art, "works").mockResolvedValue(page([]));
  await mount();
  const input = searchbox();
  expect(host.querySelector(".lb-empty-title")?.textContent).toBe(en.library.empty.title);
  input.focus();
  type(input, "unmatched");
  await key(input, "Enter");
  expect(host.querySelector(".lb-empty-title")).toBeNull();
  expect(host.querySelector('.cr-note[role="status"]')?.textContent).toBe(en.create.search.none.replace("{{words}}", "unmatched"));

  const token = "from:2026-02-31";
  type(input, `fox ${token}`);
  await key(input, "Enter");
  expect(read).toHaveBeenCalledTimes(2);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  const description = document.getElementById(input.getAttribute("aria-describedby")!)!;
  expect(description.textContent).toContain(en.library.searchDateInvalid);
  expect(description.querySelector("mark")?.textContent).toBe(token);
  expect(document.activeElement).toBe(input);
  await key(input, "Escape");
  expect(input.value).toBe("");
  expect(input.hasAttribute("aria-invalid")).toBe(false);
  expect(document.activeElement).toBe(input);
  await key(input, "Enter");
  expect(host.querySelector(".lb-empty-title")?.textContent).toBe(en.library.empty.title);
});
