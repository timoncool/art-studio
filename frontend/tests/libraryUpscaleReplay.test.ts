import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCanvas } from "../src/components/canvas/canvasStore";
import { useCreate } from "../src/components/create/createStore";
import { fromWorks } from "../src/components/create/taskViews";
import LibraryScreen from "../src/components/library/LibraryScreen";
import { useLibrarySearch } from "../src/components/library/librarySearch";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";
import { useProjects } from "../src/components/projects/projectStore";
import type { ArtJobEvent, IndexedWork } from "../src/lib/art";
import en from "../src/locales/en.json";
import { useStore } from "../src/store";

const project = "test-project";
const sourceId = "0123456789abcdef0123456789abcdef";
const firstId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const nextId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const resultId = "cccccccccccccccccccccccccccccccc";
const runId = "recorded-upscale-run";
const jobId = "recorded-upscale-job";
const size = { width: 1024, height: 768 };
const recipe = {
  kind: "image_upscale", operation: "upscale", source_work: sourceId, source: { work: sourceId },
  mode: "detail", scale: { kind: "factor", factor: 2 }, options: { model: "recorded-refiner", strength: 0.4, seed: 12 },
};

function row(id: string, n: number, operation = "upscale"): IndexedWork {
  return {
    id, n, prompt: `Picture ${n}`, ...size, created_at: n, seed: 12, model: "test", operation,
    parent: operation === "upscale" ? sourceId : null, task: null, project, favorite: false, disliked: false,
  };
}

function savedWork(summary: IndexedWork) {
  return {
    ...summary, file: "saved.png", recipe, parent: { work: sourceId, relation: "upscale" },
    origin: { engine: "test", engine_version: "1", model: "test", family: "test", place: "local", seed: 12, settings: {} },
    timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
  };
}

const { getState: appState } = useStore;
let root: Root | undefined;
let host: HTMLDivElement;
let restoreStores: () => void;

beforeEach(() => {
  const previous = {
    app: appState(), project: useProjects.getState(), id: currentProjectId(),
    create: useCreate.getState(), library: useLibrarySearch.getState(), canvas: useCanvas.getState(),
  };
  restoreStores = () => {
    setCurrentProjectId(previous.id);
    useProjects.setState(previous.project, true);
    useCreate.setState(previous.create, true);
    useLibrarySearch.setState(previous.library, true);
    useCanvas.setState(previous.canvas, true);
    useStore.setState(previous.app, true);
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setCurrentProjectId(project);
  useProjects.setState({ current: { id: project, name: "Test project", revision: 1, pinned: false, boards: [] } });
  useCreate.setState({ ...useCreate.getInitialState(), prompt: "Draft prompt" }, true);
  useLibrarySearch.setState(useLibrarySearch.getInitialState(), true);
  useCanvas.setState({ tools: new Set() });
  useStore.setState({ section: "library" });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  restoreStores();
  vi.unstubAllGlobals();
});

async function mount() {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const App = () => useStore((state) => state.section) === "library" ? createElement(LibraryScreen) : null;
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(App))));
}

const tileIds = () => [...host.querySelectorAll<HTMLButtonElement>(".lb-tile")].map((tile) => tile.dataset.workId);
const viewer = () => document.querySelector<HTMLElement>(".lx-overlay");
const button = (label: string) => [...(viewer()?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
  .find((item) => item.getAttribute("aria-label") === label);
const exact = () => button(en.create.launch.repeatExactly);
const status = () => viewer()?.querySelector(".lx-stage > [role=status]")?.textContent;

async function click(element: HTMLElement | undefined | null, focus = false) {
  expect(element).toBeTruthy();
  await act(async () => {
    if (focus) element!.focus();
    element!.click();
  });
}

it("replays the saved Upscale once from the filtered Library and follows its job after changing pictures", async () => {
  const first = row(firstId, 3);
  const next = row(nextId, 2);
  const source = row(sourceId, 1, "create");
  const reads: URL[] = [];
  const posts: { path: string; body: unknown }[] = [];
  let receive!: (response: Response) => void;
  const receipt = new Promise<Response>((resolve) => { receive = resolve; });
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://test.invalid");
    if (init?.method === "POST") {
      posts.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
      if (url.pathname === "/tasks") return receipt;
    } else {
      reads.push(url);
      if (url.pathname === "/works") {
        const works = url.searchParams.get("operation") === "upscale" ? [first, next] : [first, next, source];
        return Response.json({ works, next: null, facets: {
          total: works.length, model: [], operation: [{ value: "upscale", count: 2 }], project: [], favorite: [], disliked: [],
        } });
      }
      if (url.pathname === `/works/${first.id}`) return Response.json(savedWork(first));
      if (url.pathname === `/works/${next.id}`) return Response.json(savedWork(next));
    }
    throw new Error(`Unexpected request to ${url.pathname}`);
  });

  const streams: TestStream[] = [];
  class TestStream {
    readonly uri: string;
    onmessage: ((message: { data: string }) => void) | null = null;
    close = vi.fn();
    constructor(uri: string) {
      this.uri = uri;
      streams.push(this);
    }
    receive(event: ArtJobEvent) { this.onmessage?.({ data: JSON.stringify(event) }); }
  }
  vi.stubGlobal("EventSource", TestStream);

  await mount();
  expect(tileIds()).toEqual([firstId, nextId, sourceId]);
  await click(host.querySelector<HTMLInputElement>('input[type="checkbox"][value="upscale"]'));
  expect(tileIds()).toEqual([firstId, nextId]);
  expect(reads.at(-1)?.searchParams.get("project")).toBe(project);
  expect(reads.at(-1)?.searchParams.getAll("operation")).toEqual(["upscale"]);

  const opener = host.querySelector<HTMLButtonElement>(`[data-work-id="${firstId}"]`);
  await click(opener, true);
  expect(viewer()?.getAttribute("aria-label")).toBe(first.prompt);
  await click(exact(), true);
  expect(status()).toBe(en.viewer.steps.replayUpscalePending);
  expect(streams).toHaveLength(0);

  await click(button(en.viewer.next));
  expect(viewer()?.getAttribute("aria-label")).toBe(next.prompt);
  expect(status()).toBe("");
  expect(exact()?.getAttribute("aria-disabled")).toBe("true");
  await click(exact(), true);

  await act(async () => receive(Response.json({
    id: runId, recipe, units: [{ index: 0, job_id: jobId, seed: 12 }],
  })));
  expect(posts).toEqual([{ path: "/tasks", body: { kind: "image_upscale_replay", work_id: firstId, project } }]);
  expect(reads.filter(({ pathname }) => pathname.startsWith("/works/")).map(({ pathname }) => pathname))
    .toEqual([`/works/${firstId}`, `/works/${nextId}`]);
  expect(streams.map((stream) => new URL(stream.uri, "http://test.invalid").pathname)).toEqual([`/jobs/${jobId}/events`]);
  expect(useCreate.getState().tasks).toMatchObject([{ id: runId, project, units: [{ jobId, status: "queued", size }] }]);
  expect(status()).toBe("");
  expect(exact()?.getAttribute("aria-disabled")).toBe("false");
  expect(document.activeElement).toBe(exact());
  expect(appState().section).toBe("library");

  await act(async () => streams[0].receive({ type: "done", result: { work: resultId, seed: 12, ...size } }));
  expect(streams[0].close).toHaveBeenCalledOnce();
  expect(useCreate.getState()).toMatchObject({
    prompt: "Draft prompt",
    tasks: [{ id: runId, units: [{ work: resultId, status: "done" }] }],
    lineage: { [resultId]: { parent: sourceId, operation: "upscale" } },
  });
  expect(viewer()?.getAttribute("aria-label")).toBe(next.prompt);
  expect(document.activeElement).toBe(exact());
  expect(posts).toHaveLength(1);

  await click(button(en.a11y.close));
  expect(viewer()).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("does not substitute another saved Upscale when the open Library work is missing at replay", async () => {
  const stale = row(firstId, 3);
  const other = row(nextId, 2);
  const otherWork = {
    ...savedWork(other),
    recipe: { ...recipe, source_work: resultId, source: { work: resultId } },
  };
  const tasks = fromWorks([other]);
  useCreate.setState({ tasks, activeTask: other.id, activeUnit: 0 });

  const missingDetail = "The requested work was not found.";
  const posts: { path: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://test.invalid");
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push({ path: url.pathname, body });
      if (url.pathname === "/tasks" && body.work_id === stale.id) {
        return Response.json({ error: "work_not_found", detail: missingDetail }, { status: 404 });
      }
    } else {
      if (url.pathname === "/works") {
        return Response.json({ works: [stale, other], next: null, facets: {
          total: 2, model: [], operation: [{ value: "upscale", count: 2 }], project: [], favorite: [], disliked: [],
        } });
      }
      if (url.pathname === `/works/${stale.id}`) return Response.json(savedWork(stale));
      if (url.pathname === `/works/${other.id}`) return Response.json(otherWork);
    }
    throw new Error(`Unexpected request to ${url.pathname}`);
  });
  const openEvents = vi.fn();
  vi.stubGlobal("EventSource", openEvents);

  await mount();
  await click(host.querySelector(`[data-work-id="${other.id}"]`));
  expect(exact()).toBeTruthy();
  await click(button(en.viewer.previous));
  expect(viewer()?.getAttribute("aria-label")).toBe(stale.prompt);
  await click(exact(), true);

  expect(posts).toEqual([{ path: "/tasks", body: { kind: "image_upscale_replay", work_id: stale.id, project } }]);
  expect(openEvents).not.toHaveBeenCalled();
  expect(useCreate.getState()).toMatchObject({ activeTask: other.id, activeUnit: 0, submitError: missingDetail });
  expect(useCreate.getState().tasks).toEqual(tasks);
  expect(appState().section).toBe("library");
  expect(viewer()?.getAttribute("aria-label")).toBe(stale.prompt);
  expect(status()).toBe(en.viewer.steps.replayUpscaleFailed);
});
