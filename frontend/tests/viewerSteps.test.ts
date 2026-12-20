import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, type ArtJobEvent, type ModelCard, type PreviewFrames, type Work } from "../src/lib/art";
import Stage from "../src/components/create/Stage";
import { modelCan, recalledOfWork } from "../src/components/create/createLogic";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { shownOf } from "../src/components/create/taskViews";
import Lightbox from "../src/components/viewer/Lightbox";
import { upscaleInCreate } from "../src/components/viewer/repeat";
import en from "../src/locales/en.json";

const card = (id: string, upscale: boolean): ModelCard => ({
  id, name: id, engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: true, preview: false, cancel: true, upscale },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
});
const plain = card("m1", false);
const sharp = card("m2", true);

const work = (patch: Partial<Work> = {}): Work => ({
  id: "w1", created_at: 1, file: "a.png", width: 1360, height: 768, prompt: "a lake", operation: "create", favorite: false, disliked: false,
  recipe: { model: "m1", prompt: "a lake", negative: "blur", steps: 32, count: 3, width: 1360, height: 768 },
  origin: { engine: "sdcpp", engine_version: "1.2", model: "m1", family: "f", place: "local", seed: 7, settings: {} },
  timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
  ...patch,
});

const unit = (workId: string | null, status: UnitView["status"] = "done"): UnitView => ({
  jobId: null, index: 0, seed: 7, status, position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0, work: workId, size: { width: 1024, height: 1024 }, error: null, refusal: {},
});
const task = (id: string, units: UnitView[]): TaskView => ({ id, prompt: `prompt of ${id}`, model: "m1", operation: "create", units });

describe("recalledOfWork", () => {
  const models = [plain];
  it("gives the whole form of a picture, as the recall of a task does, with the seed", () => {
    expect(recalledOfWork(work(), "all", models)).toEqual({
      prompt: "a lake", modelId: "m1", aspect: "16:9", count: 3, steps: "32", negative: "blur", seed: "7",
    });
  });
  it("leaves the steps blank when they are the model's own and clears the seed without it", () => {
    const own = work({ recipe: { model: "m1", prompt: "a lake", steps: 20 } });
    expect(recalledOfWork(own, "noSeed", models)).toMatchObject({ steps: "", seed: "", negative: "" });
  });
  it("keeps the exact size when no aspect of the model has it", () => {
    expect(recalledOfWork(work({ width: 1280, height: 720, recipe: { model: "m1", prompt: "x", width: 1280, height: 720 } }), "all", models)?.exactSize).toEqual({ width: 1280, height: 720 });
  });
  it("gives one part, or nothing", () => {
    expect(recalledOfWork(work(), "seed", models)).toEqual({ seed: "7" });
    expect(recalledOfWork(work(), "size", models)).toEqual({ exactSize: { width: 1360, height: 768 } });
    expect(recalledOfWork(work(), "prompt", models)).toEqual({ prompt: "a lake", negative: "blur" });
    expect(recalledOfWork(work({ operation: "upscale" }), "all", models)).toBeNull();
  });
  it("has no model when the model is not installed here", () => {
    expect(recalledOfWork(work(), "all", [])?.modelId).toBeUndefined();
  });
});

describe("modelCan", () => {
  it("follows the capabilities of the card", () => {
    expect(modelCan(plain, "upscale")).toBe(false);
    expect(modelCan(sharp, "upscale")).toBe(true);
    expect(modelCan(sharp, "extend")).toBe(false);
    expect(modelCan(undefined, "upscale")).toBe(false);
  });
});

describe("the Create form from the viewer", () => {
  beforeEach(() => {
    useCreate.setState(useCreate.getInitialState(), true);
    useCreate.setState({
      models: [plain, sharp], modelId: "m1", prompt: "typed", aspect: "4:3", count: 5, steps: "9", seed: "1234",
      tasks: [task("a", [unit("w-a")]), task("failed", [unit(null, "error")])], activeTask: "failed", viewing: "w-a", viewingCompare: true,
    });
  });

  it("repeats through the same mechanism as the task recall: count, aspect and no stale exact size", () => {
    useCreate.setState({ exactSize: { width: 640, height: 640 } });
    expect(useCreate.getState().recallWork(work(), "all")).toBe(true);
    const { prompt, aspect, count, steps, seed, exactSize, modelId } = useCreate.getState();
    expect({ prompt, aspect, count, steps, seed, exactSize, modelId }).toEqual({ prompt: "a lake", aspect: "16:9", count: 3, steps: "32", seed: "7", exactSize: null, modelId: "m1" });
  });
  it("refuses a part the picture does not have and leaves the form alone", () => {
    expect(useCreate.getState().recallWork(work({ operation: "upscale" }), "all")).toBe(false);
    expect(useCreate.getState().prompt).toBe("typed");
  });

  it("opens on the exact finished picture with a model that cannot upscale by itself", () => {
    expect(upscaleInCreate("w-a")).toBeNull();
    const state = useCreate.getState();
    expect({ viewing: state.viewing, active: state.activeTask, mode: state.mode }).toEqual({ viewing: null, active: "a", mode: "upscale" });
    expect(state.modelId).toBe("m1");
  });
  it("refuses a picture the screen does not know", () => {
    expect(upscaleInCreate("elsewhere")).toBe("viewer.steps.cannotUpscale");
    expect(useCreate.getState().viewing).toBe("w-a");
  });
  it("opens the upscale step and closes the viewer with no models", () => {
    useCreate.setState({ modelId: null, models: [] });
    expect(upscaleInCreate("w-a")).toBeNull();
    const state = useCreate.getState();
    expect({ viewing: state.viewing, active: state.activeTask, mode: state.mode }).toEqual({ viewing: null, active: "a", mode: "upscale" });
  });
  it("requires a finished work but keeps the model gate for extension", () => {
    useCreate.getState().setMode("upscale");
    expect(useCreate.getState().mode).toBeNull();
    useCreate.getState().select("a");
    useCreate.getState().setMode("extend");
    expect(useCreate.getState().mode).toBeNull();
    useCreate.getState().setMode("upscale");
    expect(useCreate.getState().mode).toBe("upscale");
  });

  it("switches to a model that can extend when the chosen one cannot", () => {
    const extender = { ...sharp, caps: { ...sharp.caps, mask: "native" as const } };
    useCreate.setState({ models: [plain, extender], modelId: "m1" });
    useCreate.getState().select("a");
    useCreate.getState().setMode("extend");
    expect({ modelId: useCreate.getState().modelId, mode: useCreate.getState().mode }).toEqual({ modelId: "m2", mode: "extend" });
  });
});

describe("a run that fails as a whole", () => {
  beforeEach(() => {
    useCreate.setState(useCreate.getInitialState(), true);
    useCreate.setState({ models: [plain], modelId: "m1", prompt: "a lake", tasks: [task("a", [unit("w-a")])], activeTask: "a" });
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({ error: "out_of_memory", detail: "not enough memory" }), { status: 400 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the earlier result on screen and says why", async () => {
    await useCreate.getState().submit();
    const state = useCreate.getState();
    expect(state.tasks.map((one) => one.id)).toEqual(["a"]);
    expect(state.tasks[0].units[0].work).toBe("w-a");
    expect(state.activeTask).toBe("a");
    expect(state.submitError).toBe("not enough memory");
  });

  it("keeps the earlier result when every unit of the new run fails, and each unit has its own error", async () => {
    class Source {
      onmessage: ((message: { data: string }) => void) | null = null;
      constructor(url: string) {
        setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: "error", error: `failed ${url.includes("j0") ? "first" : "second"}` }) }), 0);
      }
      close() {}
    }
    vi.stubGlobal("EventSource", Source);
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({
      id: "n", recipe: { model: "m1", prompt: "a lake", count: 2 }, units: [{ index: 0, job_id: "j0", seed: 1 }, { index: 1, job_id: "j1", seed: 2 }],
    }), { status: 200 })));
    await useCreate.getState().submit();
    await vi.waitFor(() => expect(useCreate.getState().tasks[0].units.every((one) => one.status === "error")).toBe(true));
    const { tasks, activeTask, held } = useCreate.getState();
    expect(tasks.map((one) => one.id)).toEqual(["n", "a"]);
    expect(tasks[0].units.map((one) => one.error)).toEqual(["failed first", "failed second"]);
    expect(tasks[1].units[0]).toMatchObject({ status: "done", work: "w-a" });
    expect(activeTask).toBe("a");
    expect(held).toMatchObject({ task: "n", work: "w-a" });
  });
});

describe("comparing intermediate frames on Stage", () => {
  const i18n = createInstance();
  let host: HTMLDivElement;
  let root: Root;
  let list: PreviewFrames;
  let job: string;
  let size: { width: number; height: number };
  let readList: () => Response | Promise<Response>;
  let failedFrame: number | null;
  const sources = new Map<string, (event: ArtJobEvent) => void>();
  const present = (...frames: number[]): PreviewFrames => ({
    frames: frames.map((number) => ({ number, ...size })),
  });
  const identity = (frame: number) => JSON.stringify([job, frame, size.width, size.height]);
  const fetchFixture = vi.fn(async (url: string) => {
    if (url.endsWith("/tasks")) {
      return Response.json({ id: job, recipe: { model: plain.id, ...size }, units: [{ index: 0, job_id: job, seed: 7 }] });
    }
    if (url.endsWith("/preview?frames=true")) return readList();
    if (url.endsWith("/works/final")) return Response.json(work({ id: "final", width: 2, height: 1 }));
    if (url.endsWith("/mcp/status")) return Response.json({ document_tools: [] });
    const frame = new URL(url).searchParams.get("frame");
    if (frame !== null) return Number(frame) === failedFrame
      ? Response.json({ error: "no_preview", detail: job }, { status: 404 })
      : new Response(frame, { headers: { "Content-Type": "image/jpeg" } });
    throw new Error(`Unexpected request: ${url}`);
  });
  function ActiveStage() {
    const tasks = useCreate((state) => state.tasks);
    const activeTask = useCreate((state) => state.activeTask);
    const activeUnit = useCreate((state) => state.activeUnit);
    return createElement(Stage, shownOf({ tasks, activeTask, activeUnit }));
  }
  const emit = (event: ArtJobEvent, jobId = job) => {
    const source = sources.get(jobId);
    if (!source) throw new Error(`No mock job events for ${jobId}`);
    source(event);
  };
  const progress = (frame: number, frames: number[]) => act(async () => {
    list = present(...frames);
    emit({ type: "progress", stage: "sampling", step: frame, steps: 8, preview: frame });
  });
  const trigger = () => host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!;
  const picks = () => [...host.querySelectorAll<HTMLSelectElement>(".lx-cmp select")];
  const mode = (name: string) => host.querySelector<HTMLButtonElement>(`[role="radio"][aria-label="${name}"]`)!;
  const choose = (select: HTMLSelectElement, frame: number) => act(() => {
    select.value = identity(frame);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const images = () => [...host.querySelectorAll(".lx-cmp-frame img")].map((image) => image.getAttribute("src"));
  const previewReads = () => fetchFixture.mock.calls.map(([url]) => url)
    .filter((url) => new URL(url).pathname.endsWith("/preview") && new URL(url).searchParams.has("frame"));

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await i18n.init({ lng: "en", resources: { en: { translation: en } } });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    job = "live-job";
    size = { width: 2, height: 1 };
    failedFrame = null;
    list = present();
    sources.clear();
    readList = () => Response.json(list);
    fetchFixture.mockClear();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.stubGlobal("fetch", fetchFixture);
    vi.stubGlobal("EventSource", class {
      onmessage: ((message: { data: string }) => void) | null = null;
      constructor(url: string) {
        const jobId = new URL(url).pathname.split("/").at(-2)!;
        sources.set(jobId, (event) => this.onmessage?.({ data: JSON.stringify(event) }));
      }
      close() {}
    });
    useCreate.setState(useCreate.getInitialState(), true);
    useCreate.setState({ models: [{ ...plain, caps: { ...plain.caps, preview: true } }], modelId: plain.id });
    await act(async () => {
      root.render(createElement(I18nextProvider, { i18n }, createElement(ActiveStage)));
      await useCreate.getState().enqueue({ model: plain.id });
      emit({ type: "running" });
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("REG-26: shows live comparison of exact frames after the user selects the 50-step run in the feed", async () => {
    act(() => emit({ type: "done", result: { work: "final", seed: 7, width: 2, height: 1 } }));
    job = "release-1024";
    size = { width: 1024, height: 1024 };
    await act(async () => {
      expect(await useCreate.getState().enqueue({ model: plain.id, steps: 50, ...size })).toBe(true);
      emit({ type: "running" });
      emit({ type: "progress", stage: "sampling", step: 2, steps: 50, pct: 4, preview: 1, eta_s: 9 });
      emit({ type: "progress", stage: "sampling", step: 3, steps: 50, pct: 6, preview: 2, eta_s: 9 });
      list = present(...Array.from({ length: 14 }, (_, index) => index + 1));
    });
    expect(useCreate.getState().held).toMatchObject({ task: job, work: "final" });
    expect(host.querySelector(".cr-preview-backdrop")?.getAttribute("src")).toBe(art.fileUrl("final"));
    expect(trigger()).not.toBeNull();

    act(() => useCreate.getState().select(job));
    expect(host.querySelector(".cr-frame")?.getAttribute("data-frame")).toBe("2");
    expect(trigger()?.textContent).toBe("Compare preview frames");
    await act(async () => trigger().click());
    const selectors = picks();
    expect(selectors).toHaveLength(2);
    for (const [index, select] of selectors.entries()) {
      const number = index + 1;
      expect([...select.options].find((option) => option.value === identity(number))?.textContent).toBe(`Frame ${number}`);
      choose(select, number);
    }
    expect(images()).toEqual([art.previewUrl(job, 1), art.previewUrl(job, 2)]);
  });

  it("keeps the exact pair and difference as new frames arrive, then returns to the final work with normal viewer zoom", async () => {
    const pixels = [
      [10, 20, 30, 255, 1, 2, 3, 255],
      [11, 24, 28, 255, 1, 2, 3, 255],
      [100, 200, 123, 255, 4, 5, 6, 255],
    ];
    const putImageData = vi.fn();
    vi.stubGlobal("ImageData", class {
      readonly data: Uint8ClampedArray;

      constructor(data: Uint8ClampedArray) {
        this.data = data;
      }
    });
    vi.stubGlobal("createImageBitmap", async (blob: Blob) => ({
      width: 2, height: 1, data: new Uint8ClampedArray(pixels[Number(await blob.text()) - 1]), close() {},
    }));
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement) {
      if (this.classList.contains("cr-grain")) return null;
      let data: Uint8ClampedArray;
      return {
        drawImage: (bitmap: { data: Uint8ClampedArray }) => { data = bitmap.data; },
        getImageData: () => ({ data }),
        putImageData,
      } as unknown as CanvasRenderingContext2D;
    });
    expect(trigger()).toBeNull();
    await progress(1, [1]);
    await progress(2, [1, 2]);
    await act(async () => trigger().click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close the comparison");
    choose(picks()[0], 1);
    choose(picks()[1], 2);
    const urls = [art.previewUrl(job, 1), art.previewUrl(job, 2)];
    expect(images()).toEqual(urls);
    await act(async () => mode("Difference").click());
    expect([...putImageData.mock.calls[0][0].data]).toEqual([4, 16, 8, 255, 0, 0, 0, 255]);
    expect(host.textContent).toContain("50.0% of the pixels differ.");
    const canvas = host.querySelector(".lx-diff");

    await progress(3, [1, 2, 3]);
    expect(picks().map((select) => select.value)).toEqual([identity(1), identity(2)]);
    expect([...picks()[0].options].map((option) => option.value)).toContain(identity(3));
    expect(host.querySelector(".lx-diff")).toBe(canvas);
    expect(putImageData).toHaveBeenCalledTimes(1);
    expect(previewReads()).toEqual(urls);
    act(() => mode("Flicker").click());
    expect(images()).toEqual(urls);
    act(() => emit({ type: "done", result: { work: "final", seed: 7, width: 2, height: 1 } }));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector(".cr-picture-open img")?.getAttribute("src")).toBe(art.fileUrl("final"));
    act(() => host.querySelector<HTMLButtonElement>(".cr-picture-open")!.click());
    expect(useCreate.getState().viewing).toBe("final");

    const base = { id: "final", prompt: "", width: 2, height: 1 };
    const other = { ...base, id: "saved-other" };
    let resizePicture: () => void = () => { throw new Error("Viewer picture was not observed"); };
    vi.stubGlobal("ResizeObserver", class {
      private readonly callback: () => void;

      constructor(callback: () => void) {
        this.callback = callback;
      }
      observe(target: Element) {
        if (target.classList.contains("lx-area")) resizePicture = this.callback;
      }
      unobserve() {}
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(Lightbox, {
      items: [base, other], currentId: base.id, onClose: vi.fn(), onChange: vi.fn(),
    }))));
    act(resizePicture);
    const viewer = document.querySelector(".lx-overlay")!;
    const clickViewer = (label: string) => act(() => viewer.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click());
    clickViewer("Zoom in");
    expect(viewer.querySelector(".lx-pct")?.textContent).toBe("120%");
    clickViewer("Compare two pictures");
    expect(viewer.querySelectorAll(".lx-pair-trigger")).toHaveLength(1);
    expect(viewer.querySelector(".lx-cmp select")).toBeNull();
    expect([...viewer.querySelectorAll(".lx-cmp-frame img")].map((image) => image.getAttribute("src")))
      .toEqual([art.fileUrl(base.id), art.fileUrl(other.id)]);
    clickViewer("Close the comparison");
    expect(viewer.querySelector(".lx-cmp")).toBeNull();
    expect(viewer.querySelector(".lx-pct")?.textContent).toBe("120%");
    expect(viewer.querySelector(".lx-full")?.getAttribute("src")).toBe(art.fileUrl(base.id));
  });

  it("does not substitute for an evicted frame or a failed exact fetch and restores focus on Escape", async () => {
    await progress(2, [1, 2]);
    await act(async () => trigger().click());
    choose(picks()[0], 1);
    choose(picks()[1], 2);
    await progress(3, [2, 3]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Frame 1 is unavailable");
    expect(picks()[0].value).toBe(identity(1));
    expect(images()).toEqual([]);
    expect(mode("Difference").disabled).toBe(true);

    choose(picks()[0], 3);
    failedFrame = 2;
    vi.stubGlobal("createImageBitmap", async () => ({ width: 2, height: 1, close() {} }));
    await act(async () => mode("Difference").click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Frame 2 is unavailable");
    expect(host.querySelector(".lx-diff")).toBeNull();
    expect(mode("Curtain").disabled).toBe(true);
    expect(previewReads()).toEqual([art.previewUrl(job, 3), art.previewUrl(job, 2)]);
    act(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it.each([
    { description: "duplicate frame numbers", invalidList: present(1, 1) },
    { description: "an unsafe frame number", invalidList: present(1, Number.MAX_SAFE_INTEGER + 1) },
    { description: "an invalid dimension", invalidList: { frames: [{ number: 1, width: 0, height: 1 }] } },
  ])("refuses a list with $description without offering any frames", async ({ invalidList }) => {
    await progress(2, [1, 2]);
    list = invalidList;
    await act(async () => trigger().click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(en.viewer.error.unexpected);
    expect(picks()).toHaveLength(2);
    for (const select of picks()) {
      expect(select.disabled).toBe(true);
      expect([...select.options].map((option) => option.value)).toEqual([""]);
    }
    expect(images()).toEqual([]);
    expect(previewReads()).toEqual([]);
  });

  it("discards a late response after switching jobs and reports an expired list", async () => {
    await progress(1, [1]);
    expect(trigger()).toBeNull();
    await progress(2, [1, 2]);
    const oldList = present(1, 2);
    let release!: (response: Response) => void;
    readList = () => new Promise((resolve) => { release = resolve; });
    act(() => trigger().click());
    job = "next-job";
    readList = () => Response.json({ error: "no_preview", detail: job }, { status: 404 });
    await act(async () => { await useCreate.getState().enqueue({ model: plain.id }); });
    // Enqueuing alone must leave the running comparison in place. Only
    // explicitly following the new job should drop the outstanding request.
    expect(useCreate.getState().activeTask).toBe("live-job");
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    act(() => useCreate.getState().select(job));
    await progress(1, [1]);
    expect(trigger()).toBeNull();
    await progress(2, [1, 2]);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => {
      trigger().click();
      release(Response.json(oldList));
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(job);
    expect(picks().every((select) => select.disabled)).toBe(true);
    expect(images()).toEqual([]);
    expect(previewReads()).toEqual([]);
  });
});
