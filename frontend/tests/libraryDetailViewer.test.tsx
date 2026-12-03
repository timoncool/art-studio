import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LibraryScreen from "../src/components/library/LibraryScreen";
import { useLibrarySearch, useLibraryTrash } from "../src/components/library/librarySearch";
import { art, type IndexedWork, type Work } from "../src/lib/art";
import en from "../src/locales/en.json";

const language = "de-DE";
const captured = 1_735_689_600;
const date = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
const number = new Intl.NumberFormat(language);
const labels = en.viewer.compare;
const [a, b, c] = ["a", "b", "c"].map((id, index): IndexedWork => ({
  id, n: index + 1, prompt: `Prompt ${id}`, model: `Model ${id}`, operation: "create",
  width: 1024 + index * 128, height: 1024 + index * 256, created_at: captured + index * 86_400,
  seed: index, parent: null, task: null, favorite: false, disliked: false,
}));
let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  useLibrarySearch.setState(useLibrarySearch.getInitialState());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", () => new Promise(() => {}));
});

afterEach(async () => {
  await act(async () => {
    useLibraryTrash.getState().undo();
    root?.unmount();
  });
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function page(works: IndexedWork[]) {
  const ordered = works.map((work, index) => ({ ...work, n: works.length - index }));
  return { works: ordered, next: null, facets: { total: works.length, model: [], operation: [], project: [], favorite: [], disliked: [] } };
}

async function mount(narrow: boolean, parent?: Work["parent"]) {
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
    media, matches: narrow && media === "(max-width: 1099px)", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(),
  }));
  const list = vi.spyOn(art, "works").mockResolvedValue(page([a, b, c]));
  const read = vi.spyOn(art, "work").mockImplementation(async (id) => {
    const item = [a, b, c].find((work) => work.id === id);
    if (!item) throw new Error(`Unexpected work read: ${id}`);
    return {
      ...item, parent: id === b.id ? parent : undefined, file: `${id}.png`, task: undefined, project: undefined,
      recipe: { model: item.model },
      origin: { engine: "test", engine_version: "", model: item.model, family: "", place: "", seed: item.seed, settings: {} },
      timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
    };
  });
  const deleted = vi.spyOn(art, "deleteWork").mockImplementation(async (id) => ({ deleted: id }));
  const i18n = createInstance();
  await i18n.init({ lng: language, resources: { [language]: { translation: en } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(LibraryScreen))));
  await click(host.querySelector<HTMLButtonElement>(`.lb-tile[data-work-id="${b.id}"]`));
  return { list, read, deleted };
}

const viewer = () => document.querySelector(".lx-overlay");
const panel = () => viewer()?.querySelector(".lx-panel");
const control = (label: string) => viewer()?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

async function click(button: HTMLButtonElement | null | undefined) {
  expect(button).toBeTruthy();
  await act(async () => button!.click());
}

async function choose(id: string) {
  const picker = viewer()?.querySelector<HTMLSelectElement>(".lx-cmp-pick select");
  expect(picker).toBeTruthy();
  await act(async () => {
    picker!.value = id;
    picker!.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function facts(label: string) {
  const details = panel();
  if (!details) return;
  const section = Array.from(details.querySelectorAll(".lx-section"))
    .find((one) => one.querySelector(".lx-label")?.textContent === label);
  return section && Array.from(section.querySelectorAll("dt, dd"), (cell) => cell.textContent);
}

function expected(item: IndexedWork) {
  return [en.library.model, item.model, en.library.size, `${number.format(item.width)} × ${number.format(item.height)}`,
    en.library.made, date.format(new Date(item.created_at * 1000))];
}

async function trashCurrent() {
  const trash = Array.from(panel()!.querySelectorAll("button")).find((button) => button.textContent === en.library.delete);
  await click(trash);
  await act(async () => useLibraryTrash.getState().flush());
}

describe("Library Lightbox comparison facts", () => {
  it.each([false, true])("tracks the exact pair across panel and trash changes (narrow: %s)", async (narrow) => {
    const { list, read, deleted } = await mount(narrow);
    await click(control(labels.toggle));
    if (narrow) await click(control(en.viewer.parameters));
    expect(facts(labels.this)).toEqual(expected(b));
    expect(facts(labels.other)).toEqual(expected(a));

    await choose(c.id);
    expect(facts(labels.this)).toEqual(expected(b));
    expect(facts(labels.other)).toEqual(expected(c));

    await click(control(en.viewer.parameters));
    expect(panel()).toBeNull();
    list.mockResolvedValue(page([c, a, b]));
    await act(async () => useLibrarySearch.getState().search());
    expect(useLibrarySearch.getState().found.map(({ id }) => id)).toEqual([c.id, a.id, b.id]);
    expect(panel()).toBeNull();
    await click(control(en.viewer.parameters));
    expect(facts(labels.this)).toEqual(expected(b));
    expect(facts(labels.other)).toEqual(expected(c));
    expect(read.mock.calls).toEqual([[b.id]]);

    await trashCurrent();
    expect(deleted).toHaveBeenCalledWith(b.id, false);
    expect(facts(labels.this)).toEqual(expected(c));
    expect(facts(labels.other)).toEqual(expected(a));
    await act(async () => useLibraryTrash.getState().remove([a.id]));
    expect(facts(labels.other)).toBeUndefined();
    expect(panel()?.textContent).not.toContain(a.model);
    expect(read.mock.calls).toEqual([[b.id], [c.id]]);

    await trashCurrent();
    expect(viewer()).toBeNull();
  });

  it("does not read metadata for an unresolved source outside the visible list", async () => {
    const parent = { work: "unlisted-source", relation: "refine" };
    const { read } = await mount(false, parent);
    await click(control(labels.toggle));
    expect(viewer()?.querySelector<HTMLSelectElement>(".lx-cmp-pick select")?.value).toBe(parent.work);
    expect(facts(labels.other)).toBeUndefined();

    await choose(a.id);
    expect(facts(labels.other)).toEqual(expected(a));
    await click(control(labels.close));
    expect(facts(labels.other)).toBeUndefined();
    await click(control(labels.toggle));
    expect(facts(labels.other)).toEqual(expected(a));
    await click(control(en.viewer.parameters));
    await act(async () => useLibraryTrash.getState().remove([a.id]));
    expect(viewer()?.querySelector<HTMLSelectElement>(".lx-cmp-pick select")?.value).toBe(parent.work);
    await click(control(en.viewer.parameters));
    expect(facts(labels.other)).toBeUndefined();
    expect(read.mock.calls).toEqual([[b.id]]);
  });
});
