import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formRecipe, useCreate, type UnitView } from "../src/components/create/createStore";
import { useStyle } from "../src/components/create/sections/style/store";
import LibraryScreen from "../src/components/library/LibraryScreen";
import { useLibrarySearch, useLibraryTrash } from "../src/components/library/librarySearch";
import Lightbox from "../src/components/viewer/Lightbox";
import { itemOfWork } from "../src/components/viewer/lightboxLogic";
import { art, ArtError, type IndexedWork, type ModelCard, type Work } from "../src/lib/art";
import en from "../src/locales/en.json";
import { useStore } from "../src/store";

const language = "de-DE";
const captured = 1_735_689_600;
const date = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
const number = new Intl.NumberFormat(language);
const compare = { ...en.viewer.compare, currentFacts: "Current work facts", otherFacts: "Compared work facts" };
const labels = { ...compare, this: compare.currentFacts, other: compare.otherFacts };
const translation = { ...en, viewer: { ...en.viewer, compare } };
const [a, b, c] = ["a", "b", "c"].map((id, index): IndexedWork => ({
  id, n: index + 1, prompt: `Prompt ${id}`, model: `Model ${id}`, operation: "create",
  width: 1024 + index * 128, height: 1024 + index * 256, created_at: captured + index * 86_400,
  seed: index, parent: null, task: null, favorite: false, disliked: false,
}));
let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  useLibrarySearch.setState(useLibrarySearch.getInitialState());
  useCreate.setState(useCreate.getInitialState(), true);
  useStyle.setState(useStyle.getInitialState(), true);
  useStore.setState({ section: "library" });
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
  useStore.setState({ section: useStore.getInitialState().section });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function page(works: IndexedWork[]) {
  const ordered = works.map((work, index) => ({ ...work, n: works.length - index }));
  return { works: ordered, next: null, facets: { total: works.length, model: [], operation: [], project: [], favorite: [], disliked: [] } };
}

async function mount(narrow: boolean, parent?: Work["parent"], works = [a, b, c]) {
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
    media, matches: narrow && media === "(max-width: 1099px)", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(),
  }));
  const list = vi.spyOn(art, "works").mockResolvedValue(page(works));
  const read = vi.spyOn(art, "work").mockImplementation(async (id) => {
    const item = works.find((work) => work.id === id);
    if (!item) throw new Error(`Unexpected work read: ${id}`);
    return {
      ...item, parent: id === b.id ? parent : undefined, file: `${id}.png`, task: item.task ?? undefined, project: undefined,
      recipe: { model: item.model },
      origin: { engine: "test", engine_version: "", model: item.model, family: "", place: "", seed: item.seed, settings: {} },
      timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
    };
  });
  const deleted = vi.spyOn(art, "deleteWork").mockImplementation(async (id) => ({ deleted: id }));
  const i18n = createInstance();
  await i18n.init({ lng: language, resources: { [language]: { translation } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(LibraryScreen))));
  await click(host.querySelector<HTMLButtonElement>(`.lb-tile[data-work-id="${b.id}"]`));
  return { list, read, deleted, i18n };
}

const viewer = () => document.querySelector(".lx-overlay");
const panel = () => viewer()?.querySelector(".lx-panel");
const control = (label: string) => viewer()?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

async function click(button: HTMLButtonElement | null | undefined) {
  expect(button).toBeTruthy();
  await act(async () => button!.click());
}

it("links only the model fact and replaces unrelated library filters", async () => {
  // setFilters immediately starts a search; install the art.works fixture first.
  const { list } = await mount(false);
  await act(async () => useLibrarySearch.getState().setFilters({ scope: "all", metricTag: "dark" }));
  expect(list.mock.calls.at(-1)?.[0]).toMatchObject({ metric_tag: "dark" });
  const links = panel()!.querySelectorAll<HTMLButtonElement>(".lx-fact button");
  expect(links).toHaveLength(1);
  expect(links[0].textContent).toBe(b.model);
  await click(links[0]);
  expect(viewer()).toBeNull();
  const filters = useLibrarySearch.getState().state;
  expect(filters.models).toEqual([b.model]);
  expect(filters.scope).toBe("all");
  expect(filters.metricTag).toBeUndefined();
  const query = list.mock.calls.at(-1)?.[0];
  expect(query).toMatchObject({ model: [b.model] });
  expect(query).not.toHaveProperty("metric_tag");
});

it.each([
  ["blue sky", "promptTag", "blue sky"],
  ["snow", "metricTag", "snow"],
  [en.media.dark, "metricTag", "dark"],
  ["Color · Golden", "metricTag", "gold"],
])("navigates from %s and keeps tag origins distinct", async (text, key, value) => {
  const tagged = {
    ...b,
    metrics: {
      version: 1, brightness: 1, saturation: 1, detail: 1, tags: ["dark"], prompt_tags: ["blue sky"],
      semantic: { score: 90, model: "clip", tags: ["snow"] },
    },
    detectors: {
      one: { preset_title: "Metals", tags: [{ facet: "material", tag: "gold", score: 1 }] },
      two: { preset_title: "Colors", tags: [{ facet: "color", tag: "gold", facet_title: "Color", tag_title: "Golden", score: 1 }] },
    },
  };
  const { list } = await mount(false, undefined, [a, tagged, c]);
  expect(panel()?.querySelector('[aria-label="Metals"] button')?.textContent).toBe("material · gold");
  expect(panel()?.querySelector('[aria-label="Colors"] button')?.textContent).toBe("Color · Golden");
  await click(Array.from(panel()!.querySelectorAll<HTMLButtonElement>(".lb-meta-chip")).find(btn => btn.textContent === text));
  expect(viewer()).toBeNull();
  expect(useLibrarySearch.getState().state).toMatchObject({ [key]: value });
  expect(list.mock.calls.at(-1)?.[0]).toMatchObject({ [key === "promptTag" ? "prompt_tag" : "metric_tag"]: value });
});

it("opens the viewed work on the Create canvas without submitting a generation", async () => {
  await mount(false);
  await click(control(en.queue.showCanvas));
  expect(useStore.getState().section).toBe("create");
  const { tasks, activeTask, activeUnit } = useCreate.getState();
  const selected = tasks.find((task) => task.id === activeTask);
  expect(selected?.units.find((unit) => unit.index === activeUnit)?.work).toBe(b.id);
  expect(viewer()).toBeNull();
});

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

function deferredWork() {
  let resolve!: (work: Work) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Work>((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
}

const savedModel: ModelCard = {
  id: "saved", name: "Saved model", engine: "mock", engine_name: "Mock", family: "f", place: "local",
  unavailable: null, components: [], params: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false,
    negative_prompt: true, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: 4, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 },
};
const otherModel = { ...savedModel, id: "other", name: "Other model" };
const draft = { modelId: otherModel.id, prompt: "Current draft", aspect: "1:1", steps: "12", seed: "4242" };
const savedSize = { width: 1280, height: 736 };
const legacyRecipe = { model: savedModel.id, prompt: "Saved prompt", steps: 31, guidance: 6, seed: 7 };
const savedRecipe = { ...legacyRecipe, ...savedSize };
const oldUnit: UnitView = {
  work: a.id, index: 0, jobId: null, seed: 2, status: "done", position: null, stage: null, step: 0,
  steps: 12, pct: 100, frame: 0, size: { width: a.width, height: a.height }, error: null, refusal: {},
};
const again = () => Array.from(panel()!.querySelectorAll("button")).find((button) => button.textContent === en.library.again);
const recallAlert = () => panel()?.querySelector(".pf-fault[role='alert']");

describe("Create a version from the Library", () => {
  it.each([
    { record: "outside the feed", inFeed: false, loaded: true, recipe: savedRecipe },
    { record: "in a loaded batch", inFeed: true, loaded: true, recipe: savedRecipe },
    { record: "without recipe dimensions", inFeed: false, loaded: false, recipe: legacyRecipe },
    { record: "with only one recipe dimension", inFeed: false, loaded: true, recipe: { ...legacyRecipe, width: 1024 } },
  ])("restores the selected work $record", async ({ inFeed, loaded, recipe }) => {
    if (!loaded) vi.spyOn(art, "models").mockResolvedValue([otherModel, savedModel]);
    useCreate.setState(loaded ? { ...draft, loaded, models: [otherModel, savedModel] } : draft);
    if (inFeed) {
      useCreate.setState({
        tasks: [{ id: "batch", model: otherModel.id, prompt: a.prompt, operation: "create",
          units: [oldUnit, { ...oldUnit, index: 1, work: b.id }],
          recipe: { model: otherModel.id, prompt: a.prompt, width: a.width, height: a.height, steps: 12 } }],
      });
    }
    const { read } = await mount(false, undefined, [a, { ...b, task: inFeed ? "batch" : null }, c]);
    const original = await read.mock.results[0].value;
    read.mockClear().mockResolvedValueOnce({ ...original, ...savedSize, recipe });
    await click(again());

    expect(read.mock.calls).toEqual([[b.id]]);
    const form = useCreate.getState();
    expect(form).toMatchObject({ modelId: savedModel.id, prompt: recipe.prompt, steps: "31", guidance: "6", seed: "" });
    expect(formRecipe(form, savedModel)).toMatchObject({ ...savedSize, seed: undefined });
    expect(useStore.getState().section).toBe("create");
    expect(viewer()).toBeNull();
  });

  it("caches a late task recipe without overwriting the Library version of the same model", async () => {
    const oldTask = { id: "old-task", model: savedModel.id, prompt: a.prompt, operation: "create", units: [oldUnit] };
    useCreate.setState({ ...draft, modelId: savedModel.id, loaded: true, models: [savedModel], tasks: [oldTask] });
    const { read } = await mount(false);
    const original = await read.mock.results[0].value;
    const older = deferredWork();
    read.mockClear().mockReturnValueOnce(older.promise).mockResolvedValueOnce({ ...original, ...savedSize, recipe: savedRecipe });
    let pending!: Promise<void>;
    await act(async () => {
      const form = useCreate.getState();
      form.select(oldTask.id);
      pending = form.recall(oldTask.id);
    });
    expect(useCreate.getState().prompt).toBe(oldTask.prompt);
    await click(again());
    expect(read.mock.calls).toEqual([[a.id], [b.id]]);
    expect(useStore.getState().section).toBe("create");

    const oldRecipe = { model: savedModel.id, prompt: a.prompt, width: a.width, height: a.height, steps: 12, guidance: 2 };
    await act(async () => {
      older.resolve({ ...original, id: a.id, recipe: oldRecipe });
      await pending;
    });
    const form = useCreate.getState();
    expect(form.activeTask).toBe(oldTask.id);
    expect(form.tasks.find((task) => task.id === oldTask.id)?.recipe).toEqual(oldRecipe);
    expect(formRecipe(form, savedModel)).toMatchObject({ ...savedSize, prompt: savedRecipe.prompt, steps: 31, guidance: 6, seed: undefined });
  });

  it("takes the typed prompt and sections from a refinement outside the feed", async () => {
    useCreate.setState({ ...draft, loaded: true, models: [otherModel, savedModel] });
    const { read } = await mount(false, undefined, [a, { ...b, operation: "refine", task: "archived-refinement" }, c]);
    const original = await read.mock.results[0].value;
    const recipe = { ...savedRecipe, template: "Refinement template", styles: ["saved-style"] };
    read.mockClear().mockResolvedValueOnce({ ...original, recipe });
    await click(again());

    expect(read.mock.calls).toEqual([[b.id]]);
    expect(useCreate.getState()).toMatchObject({ ...draft, prompt: recipe.template });
    expect(useStyle.getState().chosen).toEqual(recipe.styles);
    expect(useStore.getState().section).toBe("create");
    expect(viewer()).toBeNull();
  });

  it.each([
    { reason: "modelAmbiguous", identity: {} },
    { reason: "modelIdentityUnverified", identity: { model_hash: "legacy-hash" } },
  ] as const)("shows the reason $reason and leaves the draft and viewer intact", async ({ reason, identity }) => {
    useCreate.setState({ ...draft, loaded: true, models: [savedModel, { ...otherModel, name: savedModel.name }] });
    const { read } = await mount(false);
    const original = await read.mock.results[0].value;
    read.mockResolvedValueOnce({
      ...original,
      recipe: { ...savedRecipe, model: "legacy-id" },
      origin: {
        ...original.origin,
        settings: { ...identity, resolved: { models: { diffusion: savedModel.name } } },
      },
    });
    await click(again());

    expect(recallAlert()?.textContent).toContain(en.viewer.steps[reason]);
    expect(recallAlert()?.textContent).not.toContain(en.viewer.steps.cannotRepeat);
    expect(useCreate.getState()).toMatchObject(draft);
    expect(useStore.getState().section).toBe("library");
  });

  it("ignores a late record after moving to another work and reports the current 404", async () => {
    useCreate.setState({ ...draft, loaded: true, models: [otherModel, savedModel] });
    const { read } = await mount(false);
    const original = await read.mock.results[0].value;
    const older = deferredWork();
    read.mockReturnValueOnce(older.promise);
    await click(again());
    await click(control(en.viewer.previous));
    await act(async () => older.resolve({ ...original, ...savedSize, recipe: savedRecipe }));
    expect(useCreate.getState()).toMatchObject(draft);
    expect(useStore.getState().section).toBe("library");
    expect(recallAlert()).toBeNull();

    read.mockClear().mockRejectedValueOnce(new ArtError("work_not_found", "The current work is gone", {}, {}, 404));
    await click(again());

    expect(read.mock.calls).toEqual([[a.id]]);
    expect(recallAlert()?.textContent).toContain("The current work is gone");
    expect(recallAlert()?.textContent).toContain("[work_not_found]");
    expect(useCreate.getState()).toMatchObject(draft);
    expect(useStore.getState().section).toBe("library");
  });

  it("does not apply settings if the viewer closes while the model list is loading", async () => {
    useCreate.setState(draft);
    const { read } = await mount(false);
    const original = await read.mock.results[0].value;
    read.mockResolvedValueOnce({ ...original, ...savedSize, recipe: savedRecipe });
    let showModels!: (models: ModelCard[]) => void;
    const models = vi.spyOn(art, "models").mockReturnValue(new Promise((resolve) => { showModels = resolve; }));
    await click(again());
    expect(models).toHaveBeenCalledTimes(1);
    await click(control(en.a11y.close));
    await act(async () => showModels([otherModel, savedModel]));

    expect(viewer()).toBeNull();
    expect(useCreate.getState()).toMatchObject({ ...draft, loaded: false });
    expect(useStore.getState().section).toBe("library");
  });
});

it("deduplicates a deferred details retry for the current frame", async () => {
  const { read, i18n } = await mount(false);
  const original = await read.mock.results[0].value;
  const current = { ...original, recipe: { ...original.recipe, prompt: "Updated metadata prompt" } };
  const privatePath = "/dummy-private/record.json";
  const privateBody = '{"diagnostic":"dummy-private-body"}';
  const refusal = new ArtError("forbidden", `Metadata permission denied: ${privatePath} ${privateBody}`, {}, { reason: privateBody }, 403);
  const unknown = new Error("Unexpected metadata read diagnostic");
  const retry = () => Array.from(panel()!.querySelectorAll("button"))
    .find((button) => button.textContent === en.viewer.info.retry);
  const failure = en.viewer.info.failed.replace("{{reason}}", en.viewer.error.unexpected);

  await click(control(en.viewer.previous));
  read.mockClear();
  read.mockRejectedValueOnce(refusal);
  await click(control(en.viewer.next));
  await click(control(labels.toggle));
  await choose(c.id);
  const alert = panel()?.querySelector('[role="alert"]');
  expect(alert?.querySelector("p")?.textContent).toBe(failure);
  expect(alert?.contains(retry()!)).toBe(true);
  expect(viewer()?.textContent).not.toContain(privatePath);
  expect(viewer()?.textContent).not.toContain("dummy-private-body");
  expect(viewer()?.textContent).not.toContain(refusal.code);
  expect(read.mock.calls).toEqual([[b.id]]);

  const image = viewer()?.querySelector(".lx-area img");
  expect(image).toBeTruthy();
  const refused = deferredWork();
  read.mockReturnValueOnce(refused.promise);
  const button = retry()!;
  await act(async () => { button.click(); button.click(); });
  expect(read.mock.calls).toEqual([[b.id], [b.id]]);
  expect(retry()).toBeUndefined();
  expect(panel()?.querySelector('[role="alert"]')).toBeNull();
  expect(Array.from(panel()!.querySelectorAll('[role="status"]'))
    .filter((status) => status.textContent === en.viewer.info.loading)).toHaveLength(1);
  expect(viewer()?.querySelector(".lx-area img")).toBe(image);
  expect(viewer()?.querySelector<HTMLSelectElement>(".lx-cmp-pick select")?.value).toBe(c.id);
  expect(panel()?.textContent).toContain(b.prompt);
  expect(facts(labels.this)).toEqual(expected(b));
  expect(facts(labels.other)).toEqual(expected(c));

  await act(async () => refused.reject(unknown));
  expect(panel()?.querySelector('[role="alert"]')?.textContent).toContain(failure);
  expect(viewer()?.textContent).not.toContain(unknown.message);
  expect(read.mock.calls).toEqual([[b.id], [b.id]]);
  const succeeded = deferredWork();
  read.mockReturnValueOnce(succeeded.promise);
  await click(retry());
  await act(async () => succeeded.resolve(current));
  expect(panel()?.textContent).toContain(current.recipe.prompt);
  expect(panel()?.querySelector('[role="alert"]')).toBeNull();
  expect(viewer()?.querySelector(".lx-area img")).toBe(image);
  expect(retry()).toBeUndefined();

  await click(control(en.viewer.previous));
  read.mockRejectedValueOnce(refusal);
  await click(control(en.viewer.next));
  const older = deferredWork();
  read.mockReturnValueOnce(older.promise);
  await click(retry());
  await click(control(en.viewer.previous));
  await act(async () => older.resolve(current));
  expect(panel()?.textContent).toContain(a.prompt);
  expect(panel()?.textContent).not.toContain(current.recipe.prompt);
  expect(facts(labels.this)).toEqual(expected(a));
  expect(facts(labels.other)).toEqual(expected(c));
  expect(read.mock.calls).toEqual([[b.id], [b.id], [b.id], [a.id], [b.id], [b.id], [a.id]]);

  read.mockClear();
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(Lightbox, {
    items: [{ ...b, remote: { file: "/remote.png", thumb: "/remote-thumb.png" } }],
    currentId: b.id, onChange: vi.fn(), onClose: vi.fn(),
  }))));
  expect(panel()?.textContent).toContain(b.model);
  expect(panel()?.textContent).not.toContain(en.viewer.info.loading);
  expect(read).not.toHaveBeenCalled();
});

describe("Library Lightbox comparison facts", () => {
  it("uses replacement item facts when the panel reopens", async () => {
    const { read, i18n } = await mount(false);
    const onChange = vi.fn();
    const onClose = vi.fn();
    const render = (works: IndexedWork[]) => act(async () => root!.render(
      createElement(I18nextProvider, { i18n }, createElement(Lightbox, {
        items: works.map(itemOfWork), currentId: b.id, onChange, onClose,
      })),
    ));

    await render([a, b, c]);
    await click(control(labels.toggle));
    await choose(c.id);
    await click(control(en.viewer.parameters));
    expect(panel()).toBeNull();
    read.mockClear();
    const current = { ...b, model: "Refreshed current model" };
    const compared = { ...c, width: 2048, created_at: c.created_at + 3600 };
    await render([compared, a, current]);
    expect(panel()).toBeNull();
    await click(control(en.viewer.parameters));
    expect(facts(labels.this)).toEqual(expected(current));
    expect(facts(labels.other)).toEqual(expected(compared));
    expect(read).not.toHaveBeenCalled();
  });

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
    expect(facts(labels.this)).toBeUndefined();
    expect(facts(labels.other)).toBeUndefined();
    expect(read.mock.calls).toEqual([[b.id]]);

    await choose(a.id);
    expect(facts(labels.this)).toEqual(expected(b));
    expect(facts(labels.other)).toEqual(expected(a));
    await choose(parent.work);
    expect(facts(labels.this)).toBeUndefined();
    expect(facts(labels.other)).toBeUndefined();
    expect(read.mock.calls).toEqual([[b.id]]);
    await choose(a.id);
    await click(control(labels.close));
    expect(viewer()?.querySelector(".lx-cmp-pick select")).toBeNull();
    expect(facts(labels.this)).toBeUndefined();
    expect(facts(labels.other)).toBeUndefined();
    expect(read.mock.calls).toEqual([[b.id]]);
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
