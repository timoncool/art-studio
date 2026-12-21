import { exportUrl } from "../src/lib/workExport";
import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useProjects } from "../src/components/projects/projectStore";
import LibraryScreen from "../src/components/library/LibraryScreen";
import { useLibraryBatch, useLibrarySearch } from "../src/components/library/librarySearch";
import { art, type IndexedWork } from "../src/lib/art";
import en from "../src/locales/en.json";

const works: IndexedWork[] = ["A", "B", "C"].map((id, index) => ({
  id, n: 3 - index, prompt: id, width: 512, height: 512, seed: index,
  model: "test", operation: "create", created_at: index, parent: null, task: null,
  favorite: false, disliked: false,
}));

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
  vi.useRealTimers();
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount() {
  vi.spyOn(art, "works").mockImplementation(async ({ prompt_exact: promptExact } = {}) => {
    const matches = works.filter(({ prompt }) => promptExact === undefined || prompt === promptExact);
    return {
      works: matches,
      next: null,
      facets: { total: matches.length, model: [], operation: [], project: [], favorite: [], disliked: [] },
    };
  });
  const i18n = createInstance();
  await i18n.init({ resources: { en: { translation: en } }, lng: "en" });
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(LibraryScreen))));
}

function tile(id: string) {
  return host.querySelector<HTMLButtonElement>(`button[data-work-id="${id}"]`);
}

async function select(id: string) {
  const button = tile(id)!;
  await act(async () => {
    button.focus();
    button.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
  });
  expect(button.closest(".lb-cell")?.querySelector("input")?.checked).toBe(true);
}

function filter(promptExact: string) {
  return act(async () => {
    const search = useLibrarySearch.getState();
    search.applyState({ ...search.state, promptExact });
  });
}

function action(label: string) {
  return [...host.querySelectorAll("button")].find((button) => button.textContent === label)!;
}

function click(button: HTMLButtonElement) {
  expect(button.disabled).toBe(false);
  return act(async () => button.click());
}

function image() {
  return new Response("image bytes", { headers: { "Content-Type": "image/webp" } });
}

function captureDownloads() {
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:library-batch-fixture");
  const filenames: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    filenames.push(this.download);
  });
  return filenames;
}

const download = en.create.feed.batchAction.download;
const retry = en.create.search.retry;
const alert = () => host.querySelector('[role="alert"]');

it("downloads only the keyboard selection still visible after filtering", async () => {
  const fetchImage = vi.spyOn(globalThis, "fetch").mockImplementation(async () => image());
  const filenames = captureDownloads();
  await mount();
  await select("A");
  await select("B");

  await filter("A");
  expect(tile("B")).toBeNull();
  await click(action(download));

  expect(fetchImage.mock.calls).toEqual([[exportUrl(art.fileUrl("A"), "webp")]]);
  expect(filenames).toEqual(["A.webp"]);
  expect(alert()).toBeNull();
});

it("sends one ZIP rather than triggering browser multiple-download blocking", async () => {
  const filenames = captureDownloads();
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    new Response("webp bytes", { headers: { "Content-Type": "image/webp" } }));
  await mount();
  await select("A");
  await select("B");
  expect(action(download)).toBeUndefined();
  await act(async () => {
    action(en.media.zip).click();
    await vi.waitFor(() => expect(filenames).toEqual(["Art Studio.zip"]));
  });
  expect(host.querySelector("dialog")?.open).toBe(false);
});

it("retries only the failed work from the original download despite a new search and selection", async () => {
  let finishFirstImage!: (response: Response) => void;
  const firstImage = new Promise<Response>((resolve) => { finishFirstImage = resolve; });
  const fetchImage = vi.spyOn(globalThis, "fetch")
    .mockReturnValueOnce(firstImage)
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockImplementation(async () => image());
  const filenames = captureDownloads();
  await mount();
  await select("A");
  await select("B");

  // Programmatic callers can still retry individual downloads; the toolbar uses one ZIP.
  await act(async () => { void useLibraryBatch.getState().save(["A", "B"]); });
  expect(fetchImage.mock.calls).toEqual([[exportUrl(art.fileUrl("A"), "webp")]]);
  expect(host.querySelector(".lb-search-results")?.textContent).toContain(en.library.downloading);

  await filter("C");
  expect(tile("A")).toBeNull();
  expect(tile("B")).toBeNull();
  await select("C");
  expect(action(download).disabled).toBe(true);
  await act(async () => finishFirstImage(image()));

  expect(fetchImage.mock.calls).toEqual([[exportUrl(art.fileUrl("A"), "webp")], [exportUrl(art.fileUrl("B"), "webp")]]);
  expect(filenames).toEqual(["A.webp"]);
  expect(alert()?.textContent).toBe(en.create.feed.downloadFailed);
  await click(action(retry));

  expect(fetchImage.mock.calls).toEqual([[exportUrl(art.fileUrl("A"), "webp")], [exportUrl(art.fileUrl("B"), "webp")], [exportUrl(art.fileUrl("B"), "webp")]]);
  expect(filenames).toEqual(["A.webp", "B.webp"]);
  expect(alert()).toBeNull();
});

it("keeps the project and operation when choosing a similar prompt without generating", async () => {
  const previous = useProjects.getState().current;
  const project = { id: "project-one", name: "Project one", revision: 1, pinned: false, boards: [] };
  useProjects.setState({ current: project });
  const { state } = useLibrarySearch.getState();
  useLibrarySearch.setState({ state: { ...state, operations: ["create"], promptExact: "A" } });
  const create = vi.spyOn(art, "create").mockRejectedValue(new Error("Unexpected generation"));
  const queries: URL[] = [];
  const submissions: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request?.url ?? String(input), "http://localhost");
    if ((init?.method ?? request?.method ?? "GET").toUpperCase() === "POST") submissions.push(url.pathname);
    queries.push(url);
    if (url.pathname === "/works/prompts") return Response.json({ prompts: [{ prompt: "A", count: 1 }] });
    if (url.pathname === "/works/prompts/similar") return Response.json({ prompts: [{ prompt: "B", count: 1, score: 9500 }] });
    return new Response(null, { status: 404 });
  });
  try {
    await mount();
    expect(vi.mocked(art.works).mock.lastCall?.[0]).toMatchObject({ project: project.id, prompt_exact: "A" });
    await click(action(en.library.promptGroups.prompts));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await click(action(en.library.promptGroups.similarAction));
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    const query = queries.find((url) => url.pathname === "/works/prompts/similar")!.searchParams;
    expect(query.get("anchor")).toBe("A");
    expect(query.get("project")).toBe(project.id);
    expect(query.get("operation")).toBe("create");
    expect(query.has("prompt_exact")).toBe(false);
    await click(host.querySelector<HTMLButtonElement>(".lb-similar-prompts li > button")!);
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(vi.mocked(art.works).mock.lastCall?.[0]).toMatchObject({ project: project.id, operation: ["create"], prompt_exact: "B" });
    expect(tile("B")).toBeTruthy();
    expect(tile("A")).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(submissions).toEqual([]);
  } finally {
    await act(async () => { useProjects.setState({ current: previous }); });
  }
});
