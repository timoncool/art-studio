import { afterEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { art, type ModelCard } from "../src/lib/art";
import i18n from "../src/lib/i18n";
import RegionTools from "../src/components/canvas/region/RegionTools";
import { regionApi, vision, type AddonProps, type Bounds, type RegionRun } from "../src/components/canvas/region/regionApi";
import {
  DEFAULT_AREA, frameForAspect, fullBounds, insertResult, prepareRun, rememberRun, stageJob, useRegion, type RegionHost,
} from "../src/components/canvas/region/regionState";
import { useCreate } from "../src/components/create/createStore";
import { UNDO_MS, useKept } from "../src/components/create/form/kept";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useRegion.setState({ documents: {} });
});

const existingSquareFrame = { x: -8, y: 0, width: 528, height: 512 };
const squareFrame = { x: -8, y: -8, width: 528, height: 528 };

it.each([
  {
    scenario: "Cinema uses the exact grid-aligned geometry",
    size: { width: 511, height: 509 }, maxPixels: 700_000, initialFrame: null,
    applied: {
      ratio: "21:9", frame: { x: -360, y: -9, width: 1232, height: 528 },
      insets: { left: 360, right: 361, top: 9, bottom: 10 },
    },
    rejected: ["5:1", "11:4"],
  },
  {
    scenario: "2:2 waits for the model, extends to 528 × 528, and clears the manual warning",
    size: { width: 512, height: 512 }, maxPixels: 528 * 528, initialFrame: existingSquareFrame,
    applied: { ratio: "2:2", frame: squareFrame, insets: { left: 8, right: 8, top: 8, bottom: 8 } },
    rejected: [],
  },
  {
    scenario: "2:2 clears the refusal after selection, removal, or a model change without writing the frame",
    size: { width: 512, height: 512 }, maxPixels: 528 * 512, initialFrame: existingSquareFrame,
    applied: null,
    rejected: ["2:2"],
  },
])("applies shared frame proportions: $scenario", async ({ size, maxPixels, initialFrame, applied, rejected }) => {
  const model: ModelCard = {
    id: "mock", name: "Mock", engine: "mock", engine_name: "Mock", family: "mock", place: "local",
    unavailable: null, components: [], params: [],
    caps: { create: true, refine: false, mask: "native", edit_by_words: false, references: 0, lora: false,
      negative_prompt: false, preview: false, cancel: true, upscale: false },
    defaults: { width: 512, height: 512, steps: 1, guidance: null, sampler: null, scheduler: null },
    size: { min_side: 64, max_side: 2048, multiple: 16, max_pixels: maxPixels },
  };
  const largerModel: ModelCard = {
    ...model, id: "mock-larger", name: "Mock larger", size: { ...model.size, max_pixels: 528 * 528 },
  };
  const slots: AddonProps["slots"] = {
    rail: document.createElement("div"), options: document.createElement("div"), viewport: document.createElement("div"),
    properties: document.createElement("div"), results: document.createElement("div"),
  };
  const root = createRoot(document.createElement("div"));
  const setFrame = vi.fn((frame: Bounds | null) => {
    host.doc = { ...host.doc, frame };
    render();
  });
  const png = new Blob(["image"], { type: "image/png" });
  const host: RegionHost = {
    doc: { ...size, pid: "project", id: "doc", name: "Source", sourceWork: "source", frame: initialFrame, layers: [] },
    viewport: slots.viewport, selection: null, tool: "frame", activeLayerId: null, temporaryPan: false,
    captureComposite: async () => ({ png, stamp: { ...size, incarnation: "original", generation: 0 } }),
    addLayer: vi.fn(), layerPixels: vi.fn(), setTool: vi.fn(), setSelection: vi.fn(), toDocument: vi.fn(),
    toViewport: (point) => point, undoLastEdit: vi.fn(), setBusy: vi.fn(), setFrame,
  };
  const render = () => root.render(createElement(RegionTools, { host: { ...host }, slots }));
  const label = i18n.t("create.form.aspects");
  const findSelect = () => slots.options.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
  const findApply = () => findSelect()!.nextElementSibling as HTMLButtonElement;
  const findAlert = () => slots.options.querySelector('.region-options > [role="alert"]');
  const findManualAlert = () => slots.options.querySelector('form [role="alert"]');
  const selectValue = (select: HTMLSelectElement, value: string) => act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const confirm = () => act(() => findApply().click());
  const { modelId } = useCreate.getState();
  const { aspects, undo, addAspect, removeAspect } = useKept.getState();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let resolveModels!: (models: ModelCard[]) => void;
  const pendingModels = new Promise<ModelCard[]>((resolve) => { resolveModels = resolve; });
  const models = vi.spyOn(art, "models").mockReturnValue(pendingModels);
  vi.spyOn(vision, "status").mockResolvedValue({ backend: "unavailable", points: false, text: false, background: false, depth: false });
  vi.spyOn(regionApi, "work").mockResolvedValue({ ...size, id: "source" } as Awaited<ReturnType<typeof regionApi.work>>);
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ ...size, close: vi.fn() })));
  try {
    useCreate.setState({ modelId: model.id });
    useKept.setState({ aspects: [] });
    await act(async () => render());
    expect(models).toHaveBeenCalled();
    expect(findSelect()).toBeNull();
    act(() => {
      expect(addAspect("Cinema", "21:9")).toBeNull();
      expect(addAspect("Panorama", "5:1")).toBeNull();
      expect(addAspect("Wide print", "11:4")).toBeNull();
      expect(addAspect("Square", "2:2")).toBeNull();
    });
    expect(Array.from(findSelect()!.options).slice(1).map((option) => option.textContent))
      .toEqual(["Cinema", "Panorama", "Wide print", "Square"]);
    expect(findSelect()!.disabled).toBe(true);
    expect(findApply().disabled).toBe(true);
    selectValue(findSelect()!, "2:2");
    confirm();
    expect(setFrame).not.toHaveBeenCalled();
    expect(host.doc.frame).toBe(initialFrame);

    await act(async () => { resolveModels([model, largerModel]); });
    expect(findSelect()!.disabled).toBe(false);

    for (const ratio of ["21:9", "5:1"]) {
      selectValue(findSelect()!, ratio);
      expect(findSelect()!.value).toBe(ratio);
      expect(setFrame).not.toHaveBeenCalled();
      expect(host.doc.frame).toBe(initialFrame);
    }

    if (initialFrame) {
      selectValue(slots.options.querySelector<HTMLSelectElement>("label select")!, "aspect");
      act(() => {
        slots.options.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(findManualAlert()).not.toBeNull();
      expect(setFrame).not.toHaveBeenCalled();
    }
    if (applied) {
      const { ratio, frame, insets } = applied;
      selectValue(findSelect()!, ratio);
      expect(setFrame).not.toHaveBeenCalled();
      if (initialFrame) expect(findManualAlert()).not.toBeNull();
      confirm();
      expect(setFrame).toHaveBeenCalledExactlyOnceWith(frame);
      expect(host.doc.frame).toEqual(frame);
      expect(findAlert()).toBeNull();
      if (initialFrame) {
        expect(slots.options.querySelector("form")).not.toBeNull();
        expect(findManualAlert()).toBeNull();
      }
      const run = await prepareRun(host, "extend", { model: model.id, prompt: "", strength: 1 },
        DEFAULT_AREA, host.doc.frame, false, new AbortController().signal);
      expect(run).toMatchObject({
        kind: "extend", bounds: frame,
        resize: { width: frame.width, height: frame.height, offsetX: insets.left, offsetY: insets.top },
        recipe: { extend: insets },
      });
    }

    const expectedFrame = host.doc.frame;
    const refusal = i18n.t("canvasRegion.error.frame_invalid");
    setFrame.mockClear();
    for (const ratio of rejected) {
      selectValue(findSelect()!, ratio);
      confirm();
      expect(findAlert()?.textContent).toBe(refusal);
      expect(setFrame).not.toHaveBeenCalled();
      expect(host.doc.frame).toBe(expectedFrame);
    }
    expect(() => frameForAspect(size, "32:1", model)).toThrow(expect.objectContaining({ code: "frame_invalid" }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    if (!applied) {
      expect(findManualAlert()).not.toBeNull();
      selectValue(findSelect()!, "21:9");
      expect(findSelect()!.value).toBe("21:9");
      expect(findAlert()).toBeNull();
      expect(findManualAlert()).not.toBeNull();
      expect(setFrame).not.toHaveBeenCalled();
      expect(host.doc.frame).toBe(expectedFrame);
      selectValue(findSelect()!, "2:2");
      expect(findAlert()).toBeNull();
      confirm();
      expect(findAlert()?.textContent).toBe(refusal);
      act(() => removeAspect("2:2"));
      expect(findSelect()!.value).toBe("");
      expect(findApply().disabled).toBe(true);
      expect(findAlert()).toBeNull();
      expect(findManualAlert()).not.toBeNull();
      expect(setFrame).not.toHaveBeenCalled();
      expect(host.doc.frame).toBe(expectedFrame);

      act(() => {
        removeAspect("21:9");
        removeAspect("5:1");
        removeAspect("11:4");
        expect(addAspect("Square", "2:2")).toBeNull();
      });
      expect(findSelect()!.options).toHaveLength(2);
      selectValue(findSelect()!, "2:2");
      expect(findAlert()).toBeNull();
      confirm();
      expect(findAlert()?.textContent).toBe(refusal);
      act(() => removeAspect("2:2"));
      expect(findSelect()).toBeNull();
      expect(findAlert()).toBeNull();
      expect(findManualAlert()).not.toBeNull();
      expect(setFrame).not.toHaveBeenCalled();
      expect(host.doc.frame).toBe(expectedFrame);

      act(() => { expect(addAspect("Square", "2:2")).toBeNull(); });
      selectValue(findSelect()!, "2:2");
      expect(findAlert()).toBeNull();
      confirm();
      expect(findAlert()?.textContent).toBe(refusal);
      const modelLabel = i18n.t("canvasRegion.model");
      const modelSelect = slots.viewport.querySelector<HTMLSelectElement>(`select[aria-label="${modelLabel}"]`)!;
      selectValue(modelSelect, largerModel.id);
      expect(findAlert()).toBeNull();
      selectValue(modelSelect, model.id);
      expect(findAlert()).toBeNull();
      selectValue(modelSelect, largerModel.id);
      expect(findSelect()!.value).toBe("2:2");
      expect(findManualAlert()).not.toBeNull();
      expect(setFrame).not.toHaveBeenCalled();
      expect(host.doc.frame).toBe(expectedFrame);
      confirm();
      expect(setFrame).toHaveBeenCalledExactlyOnceWith(squareFrame);
      expect(host.doc.frame).toEqual(squareFrame);
      expect(findAlert()).toBeNull();
      expect(slots.options.querySelector("form")).not.toBeNull();
      expect(findManualAlert()).toBeNull();
    } else {
      selectValue(findSelect()!, "21:9");
      act(() => removeAspect("21:9"));
      expect(Array.from(findSelect()!.options, (option) => option.value)).not.toContain("21:9");
      expect(findSelect()!.value).toBe("");
      expect(findApply().disabled).toBe(true);
      expect(setFrame).not.toHaveBeenCalled();
      expect(host.doc.frame).toBe(expectedFrame);
    }
    act(() => { vi.advanceTimersByTime(UNDO_MS); });
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    useCreate.setState({ modelId });
    useKept.setState({ aspects, undo });
  }
});

it("keeps a staged result pending after its source revision changes", async () => {
  const stamp = { incarnation: "original", generation: 0, width: 3, height: 2 };
  const size = { width: stamp.width, height: stamp.height };
  let liveStamp = stamp;
  const png = new Blob(["image"], { type: "image/png" });
  const run: RegionRun = {
    kind: "region", source_work: "source", pid: "project", operation: "edit", size,
    bounds: fullBounds(size), mask: png, area: DEFAULT_AREA, options: { model: "mock", prompt: "edit", strength: 0.5 },
    compositeStamp: stamp,
  };
  vi.spyOn(regionApi, "watch").mockResolvedValue({ work: "result", work_id: "result", status: "accepted", attempts: [] });
  const ticket = { jobs: ["job"], task: null };
  const pending = { run: rememberRun(run), ticket, remaining: ticket.jobs, sourceStamp: stamp };
  useRegion.getState().patch("doc", { waiting: pending });
  await stageJob("doc", pending, new AbortController().signal);
  const state = () => useRegion.getState().documents.doc;
  const [item] = state().staged;
  expect(item.sourceStamp).toEqual(stamp);
  expect(state().waiting).toBeNull();

  const work = vi.spyOn(regionApi, "work").mockResolvedValue({
    ...size, id: "result", parent: { work: "source" }, recipe: { source_input: "composite" },
  } as Awaited<ReturnType<typeof regionApi.work>>);
  const file = vi.spyOn(regionApi, "file").mockResolvedValue(png);
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ ...size, close: vi.fn() })));
  const inserted: RegionHost["doc"]["layers"][number] = {
    id: "group", kind: "group", x: 0, y: 0, opacity: 1, visible: true, locked: false, name: "Result",
    meta: { regionWork: "result" },
  };
  const acceptComposite = vi.fn(async () => {
    host.doc = { ...host.doc, layers: [inserted] };
    return inserted.id;
  });
  const host: RegionHost = {
    doc: { ...size, pid: run.pid, id: "doc", name: "Source", sourceWork: run.source_work, frame: null, layers: [] },
    viewport: document.createElement("div"), selection: null, tool: "rect", activeLayerId: null, temporaryPan: false,
    readCompositeStamp: () => liveStamp, acceptComposite, addLayer: vi.fn(), layerPixels: vi.fn(), setTool: vi.fn(),
    setSelection: vi.fn(), toDocument: vi.fn(), toViewport: vi.fn(), undoLastEdit: vi.fn(), setBusy: vi.fn(), setFrame: vi.fn(),
  };
  const accept = (signal = new AbortController().signal) => insertResult(host, item, "Result", false, signal, () => host);
  for (const changed of [{ ...stamp, generation: 1 }, { ...stamp, incarnation: "reopened" }]) {
    liveStamp = changed;
    await expect(accept()).rejects.toMatchObject({ code: "source_changed" });
  }
  await expect(accept(AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(work).not.toHaveBeenCalled();
  expect(file).not.toHaveBeenCalled();

  liveStamp = stamp;
  file.mockImplementationOnce(async () => {
    liveStamp = { ...stamp, generation: 1 };
    return png;
  });
  await expect(accept()).rejects.toMatchObject({ code: "source_changed" });
  liveStamp = stamp;
  file.mockRejectedValueOnce(new Error("read failed"));
  await expect(accept()).rejects.toThrow("read failed");
  expect(state().staged).toEqual([item]);
  expect(host.doc.layers).toHaveLength(0);
  expect(acceptComposite).not.toHaveBeenCalled();
  expect(host.addLayer).not.toHaveBeenCalled();

  await expect(accept()).resolves.toBe(inserted.id);
  await expect(accept()).rejects.toMatchObject({ code: "result_invalid" });
  expect(acceptComposite).toHaveBeenCalledTimes(1);
  expect(host.doc.layers).toEqual([inserted]);
});
