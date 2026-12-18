import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { art, type ModelCard, type Planned, type Recipe } from "../src/lib/art";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";
import { formRecipe, useCreate } from "../src/components/create/createStore";
import { usePlanAsk } from "../src/components/create/usePlanAsk";
import { addFiles, addReference, takeSizeFrom } from "../src/components/create/sections/references/actions";
import Body from "../src/components/create/sections/references/Body";
import Host from "../src/components/create/sections/references/Host";
import { accepts, sizeNow } from "../src/components/create/form/size";
import { SECTIONS } from "../src/components/create/sections";
import en from "../src/locales/en.json";
import { clear, recallRefs, prepare, followModel, move, setCrop, toggle, useReferences } from "../src/components/create/sections/references/store";
import { bitmapOf, rendered } from "../src/components/create/sections/references/image";
import { PictureError, type Slot } from "../src/components/create/sections/references/logic";

vi.mock("../src/components/create/sections/references/image", () => ({ bitmapOf: vi.fn(), rendered: vi.fn() }));

const slot = (change: Partial<Slot> = {}): Slot => ({
  id: "s", source: { work: "w" }, width: 1000, height: 500, enabled: true, meaning: "none", crop: null, pad: null, offer: false,
  sent: { state: "pending" }, ...change,
});
const bitmap = (width: number, height: number) => ({ width, height, close: vi.fn() }) as unknown as ImageBitmap;
const wait = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  useReferences.setState({ slots: [], detail: "normal", notice: null, undo: null });
});
afterEach(() => { vi.mocked(bitmapOf).mockReset(); vi.mocked(rendered).mockReset(); vi.restoreAllMocks(); });

describe("prepare", () => {
  it("marks a picture of known size ready as it is, without reading it", async () => {
    const read = vi.mocked(bitmapOf);
    useReferences.setState({ slots: [slot()] });
    await prepare("s");
    expect(useReferences.getState().slots[0].sent).toEqual({ state: "ready", ref: { work: "w" } });
    expect(read).not.toHaveBeenCalled();
  });

  it("fails again when the picture of a failed slot is still gone, and turns ready once it is back", async () => {
    const read = vi.mocked(bitmapOf).mockRejectedValueOnce(new PictureError("picture_gone"));
    useReferences.setState({ slots: [slot({ sent: { state: "failed", code: "picture_gone" } })] });
    await prepare("s");
    const failed = useReferences.getState().slots[0].sent;
    expect(failed.state === "failed" && failed.code).toBe("picture_gone");
    read.mockResolvedValueOnce(bitmap(1000, 500));
    await prepare("s");
    expect(useReferences.getState().slots[0].sent).toEqual({ state: "ready", ref: { work: "w" } });
  });

  it("reads a recalled picture for its size before anything is drawn from it", async () => {
    vi.mocked(bitmapOf).mockResolvedValue(bitmap(3000, 1500));
    const draw = vi.mocked(rendered).mockResolvedValue(new Blob(["x"]));
    vi.spyOn(art, "addInput").mockResolvedValue({ id: "in-1", width: 1, height: 1 });
    recallRefs([{ work: "w" }]);
    setCrop(useReferences.getState().slots[0].id, { x: 0, y: 0, w: 0.5, h: 0.5 });
    await vi.waitFor(() => expect(useReferences.getState().slots[0].sent.state).toBe("ready"));
    const now = useReferences.getState().slots[0];
    expect([now.width, now.height]).toEqual([3000, 1500]);
    expect(draw).toHaveBeenCalled();
    expect(draw.mock.calls[0][1]).toMatchObject({ from: { x: 0, y: 0, width: 1500, height: 750 } });
  });

  it("does not upload a discarded crop, reuses the decoded original and releases its bitmap", async () => {
    const image = bitmap(1000, 500);
    const read = vi.mocked(bitmapOf).mockResolvedValue(image);
    const upload = vi.spyOn(art, "addInput");
    let finish!: (blob: Blob) => void;
    vi.mocked(rendered).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    useReferences.setState({ slots: [slot({ width: 0, height: 0, crop: { x: 0, y: 0, w: 0.5, h: 1 } })] });
    const pending = prepare("s");
    await wait();
    expect(rendered).toHaveBeenCalledTimes(1);
    setCrop("s", null);
    finish(new Blob(["discarded"]));
    await pending;
    expect(read).toHaveBeenCalledTimes(1);
    expect(image.close).toHaveBeenCalledTimes(1);
    expect(upload).not.toHaveBeenCalled();
    expect(useReferences.getState().slots[0].sent).toEqual({ state: "ready", ref: { work: "w" } });
  });

  it("drops a stale answer: the later request wins", async () => {
    let release: (value: ImageBitmap) => void = () => undefined;
    vi.mocked(bitmapOf)
      .mockImplementationOnce(() => new Promise<ImageBitmap>((resolve) => { release = resolve; }))
      .mockResolvedValueOnce(bitmap(800, 600));
    useReferences.setState({ slots: [slot({ width: 0, height: 0 })] });
    const first = prepare("s");
    await wait();
    const second = prepare("s");
    await second;
    release(bitmap(100, 100));
    await first;
    const now = useReferences.getState().slots[0];
    expect([now.width, now.height]).toEqual([800, 600]);
    expect(now.sent).toEqual({ state: "ready", ref: { work: "w" } });
  });
});


const model: ModelCard = {
  id: "qwen", name: "Qwen", engine: "mock", engine_name: "Mock", family: "qwen-image-21", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: true, references: 2, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 64, max_side: 2048, multiple: 8, max_pixels: 4 * 1024 * 1024 },
  params: [],
};

describe("planning with references", () => {
  it.each(["approve before B", "refuse before B", "refuse after B"] as const)(
    "ignores a plan resolved during the reference debounce (%s)",
    async (outcome) => {
      const before = useCreate.getState();
      const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
      const prior = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
      vi.useFakeTimers();
      const root = createRoot(document.createElement("div"));
      const answer = (recipe: Recipe, seconds: number): Planned => ({
        recipe, plan: { fit: "fits", vram_bytes: 0, ram_bytes: 0, seconds, strategy: "" },
        problems: [], time_source: "engine", time_stale: false,
      });
      let approve!: () => void;
      let refuse!: () => void;
      const request = vi.spyOn(art, "plan")
        .mockImplementationOnce((recipe) => new Promise((resolve, reject) => {
          approve = () => resolve(answer(recipe, 99));
          refuse = () => reject(new Error("obsolete plan"));
        }))
        .mockImplementation(async (recipe) => answer(recipe, 5));
      const published = vi.fn();
      const unsubscribe = useCreate.subscribe((state, previous) => {
        if (state.plan !== previous.plan && (state.plan.state === "ok" || state.plan.state === "refused")) published(state.plan);
      });
      function PlanProbe() {
        usePlanAsk();
        return null;
      }
      try {
        useCreate.setState({ loaded: true, models: [model], modelId: model.id, prompt: "a landscape", count: 1, plan: { state: "idle" } });
        useReferences.setState({ slots: [
          slot({ id: "a", sent: { state: "ready", ref: { work: "a" } } }),
          slot({ id: "b", sent: { state: "ready", ref: { work: "b" } } }),
          slot({ id: "pending" }),
        ] });
        await act(async () => root.render(createElement(PlanProbe)));
        await act(async () => { await vi.advanceTimersToNextTimerAsync(); });
        expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ references: [{ work: "a" }, { work: "b" }] }));

        act(() => toggle("a"));
        expect(useCreate.getState().plan).toEqual({ state: "idle" });
        if (outcome !== "refuse after B") await act(async () => { (outcome === "approve before B" ? approve : refuse)(); });
        expect(request).toHaveBeenCalledTimes(1);
        expect(published).not.toHaveBeenCalled();
        expect(useCreate.getState().plan).toEqual({ state: "idle" });

        await act(async () => { await vi.advanceTimersToNextTimerAsync(); });
        if (outcome === "refuse after B") await act(async () => refuse());
        expect(request).toHaveBeenCalledTimes(2);
        expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({ references: [{ work: "b" }] }));
        expect(published).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ state: "ok", seconds: 5 }));
        expect(useCreate.getState().plan).toMatchObject({ state: "ok", seconds: 5 });

        act(() => clear());
        expect(useReferences.getState().slots).toHaveLength(0);
        expect(useCreate.getState().plan).toEqual({ state: "idle" });
        await act(async () => { await vi.advanceTimersToNextTimerAsync(); });
        expect(request).toHaveBeenCalledTimes(3);
        expect(request.mock.calls[2][0]).not.toHaveProperty("references");
      } finally {
        act(() => root.unmount());
        unsubscribe();
        vi.useRealTimers();
        useCreate.setState(before);
        actEnvironment.IS_REACT_ACT_ENVIRONMENT = prior;
      }
    },
  );
});

describe("taking the size of a reference", () => {
  beforeEach(() => {
    useCreate.setState({ models: [model], modelId: model.id, exactSize: { width: 600, height: 1000 }, budget: null, aspect: "3:5", prompt: "a landscape" });
  });

  it("uses the exact cropped dimensions in the form and its next recipe", () => {
    const reference = slot({ width: 1600, height: 1200, crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.4 } });
    takeSizeFrom(reference);

    const form = useCreate.getState();
    expect(form.exactSize).toEqual({ width: 800, height: 480 });
    expect(sizeNow(model, form)).toEqual({ width: 800, height: 480 });
    expect(formRecipe(form, model)).toMatchObject({ width: 800, height: 480 });
  });

  it("uses the original dimensions when the reference is sent as is", () => {
    takeSizeFrom(slot({ width: 960, height: 512 }));

    expect(useCreate.getState().exactSize).toEqual({ width: 960, height: 512 });
  });

  it.each([
    { detail: "normal", side: 1024 },
    { detail: "full", side: 1280 },
  ] as const)("uses the dimensions of the extended canvas at $detail detail", ({ detail, side }) => {
    useReferences.setState({ detail });
    takeSizeFrom(slot({ width: 1280, height: 960, layout: { kind: "extend", target: { width: 600, height: 600 } } }));

    expect(useCreate.getState().exactSize).toEqual({ width: side, height: side });
  });

  it("uses the nearest aspect within the model rule when the cropped size is not allowed", () => {
    takeSizeFrom(slot({ width: 1600, height: 1200, crop: { x: 0, y: 0, w: 0.401, h: 1 } }));

    const form = useCreate.getState();
    expect(form).toMatchObject({ aspect: "9:16", exactSize: null });
    expect(accepts(model.size, sizeNow(model, form))).toBe(true);
  });

  it("leaves the form untouched before the reference dimensions are read", () => {
    const before = useCreate.getState();
    takeSizeFrom(slot({ width: 0, height: 0, layout: { kind: "fit", target: { width: 800, height: 480 } } }));

    expect(useCreate.getState()).toBe(before);
  });
});

describe("sending a work to the references", () => {
  beforeEach(() => {
    useCreate.setState({ models: [model], modelId: model.id, exactSize: { width: 600, height: 1000 }, budget: null, aspect: "3:5", prompt: "" });
  });

  it("auto-crops a file to the form, preserves the original, and leaves a reversible frame", async () => {
    const source = new Blob(["source"], { type: "image/png" });
    const crop = new Blob(["cropped"], { type: "image/png" });
    vi.mocked(bitmapOf).mockResolvedValue(bitmap(1000, 500));
    vi.mocked(rendered).mockResolvedValue(crop);
    const upload = vi.spyOn(art, "addInput").mockResolvedValueOnce({ id: "original", width: 1000, height: 500 })
      .mockResolvedValueOnce({ id: "cropped", width: 300, height: 500 });
    await addFiles([source]);
    await wait();
    const slot = useReferences.getState().slots[0];
    expect(rendered).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ from: { x: 350, y: 0, width: 300, height: 500 } }));
    expect(slot).toMatchObject({ source: { input: "original" }, sent: { state: "ready", ref: { input: "cropped" } } });
    toggle(slot.id);
    toggle(slot.id);
    expect(useReferences.getState().slots[0]).toMatchObject({ enabled: true, crop: slot.crop, sent: slot.sent });
    setCrop(slot.id, null, slot.source);
    expect(useReferences.getState().slots[0]).toMatchObject({ crop: null, sent: { state: "ready", ref: { input: "original" } } });
    expect(upload.mock.calls).toEqual([[source], [crop]]);
    expect(useCreate.getState().exactSize).toEqual({ width: 600, height: 1000 });
  });

  it("never sends later files or a queued library item to a different project", async () => {
    const before = currentProjectId();
    const read = vi.spyOn(art, "work");
    const file = new Blob(["first"], { type: "image/png" });
    const upload = vi.spyOn(art, "addInput").mockImplementationOnce(async () => {
      setCurrentProjectId("another-project");
      return { id: "old-input", width: 600, height: 1000 };
    });
    try {
      await Promise.all([addFiles([file, file]), addReference("old-work")]);
      expect(upload).toHaveBeenCalledTimes(1);
      expect(read).not.toHaveBeenCalled();
      expect(useReferences.getState().slots).toHaveLength(0);
    } finally {
      setCurrentProjectId(before);
    }
  });

  it("bypasses conversion when both dimensions match the current size", async () => {
    vi.spyOn(art, "work").mockResolvedValue({ width: 600, height: 1000 } as Awaited<ReturnType<typeof art.work>>);
    const upload = vi.spyOn(art, "addInput");
    await addReference("same");
    expect(useCreate.getState().exactSize).toEqual({ width: 600, height: 1000 });
    expect(useReferences.getState().slots[0]).toMatchObject({ offer: false, sent: { state: "ready", ref: { work: "same" } } });
    expect(bitmapOf).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it("keeps a newer canvas choice when the library reference resolves to a known preset", async () => {
    vi.spyOn(art, "work").mockImplementationOnce(async () => {
      useCreate.getState().setForm({ aspect: "4:3", exactSize: { width: 800, height: 600 } });
      return { width: 1024, height: 1024 } as Awaited<ReturnType<typeof art.work>>;
    });
    await addReference("preset");
    expect(useCreate.getState()).toMatchObject({ aspect: "4:3", exactSize: { width: 800, height: 600 } });
    expect(useReferences.getState().slots[0]).toMatchObject({ offer: true, source: { work: "preset" } });
  });

  it("switches to the matching model preset even when the form had an exact size", async () => {
    vi.spyOn(art, "work").mockResolvedValue({ width: 1024, height: 1024 } as Awaited<ReturnType<typeof art.work>>);
    await addReference("preset");
    const form = useCreate.getState();
    expect(form.exactSize).toBeNull();
    expect(sizeNow(model, form)).toEqual({ width: 1024, height: 1024 });
    expect(useReferences.getState().slots[0]).toMatchObject({ offer: false, sent: { state: "ready", ref: { work: "preset" } } });
  });

  it("offers all conversions without changing the form when only the current proportions match", async () => {
    vi.spyOn(art, "work").mockResolvedValue({ width: 480, height: 800 } as Awaited<ReturnType<typeof art.work>>);
    const upload = vi.spyOn(art, "addInput");
    await addReference("same-proportions");
    expect(useCreate.getState()).toMatchObject({ aspect: "3:5", budget: null, exactSize: { width: 600, height: 1000 } });
    expect(useReferences.getState().slots[0]).toMatchObject({ offer: true, sent: { state: "ready", ref: { work: "same-proportions" } } });
    expect(bitmapOf).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();

    const i18n = createInstance();
    await i18n.init({ resources: { en: { translation: en } }, lng: "en", fallbackLng: false });
    const container = document.createElement("div");
    const root = createRoot(container);
    const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const prior = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(Host, { field: null, model }))));
      const buttons = [...container.querySelectorAll(".cr-ref-offer button")];
      expect(buttons.map((button) => button.textContent)).toEqual([
        "Crop to the form", "Fit 600 × 1,000", "Extend canvas 480 × 800", "Keep as it is",
      ]);
    } finally {
      act(() => root.unmount());
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = prior;
    }
  });

  it.each([
    { detail: "full", label: "Fit", fit: "Fit 600 × 1,000", extend: "Extend canvas 1,002 × 1,670", size: [600, 1000], scaled: [600, 471 * 600 / 1001] },
    { detail: "full", label: "Extend canvas", fit: "Fit 600 × 1,000", extend: "Extend canvas 1,002 × 1,670", size: [1002, 1670], scaled: [1001, 471] },
    { detail: "normal", label: "Extend canvas", fit: "Fit 600 × 1,000", extend: "Extend canvas 792 × 1,320", size: [792, 1320], scaled: [1001 * 792 / 1002, 471 * 792 / 1002] },
  ] as const)("draws $label with $detail detail and centers an odd-sized landscape source on a portrait canvas", async ({ detail, label, fit, extend, size, scaled }) => {
    vi.spyOn(art, "work").mockResolvedValue({ width: 1001, height: 471 } as Awaited<ReturnType<typeof art.work>>);
    vi.mocked(bitmapOf).mockResolvedValue(bitmap(1001, 471));
    const input = new Blob(["reference"]);
    const upload = vi.spyOn(art, "addInput").mockResolvedValue({ id: "padded", width: size[0], height: size[1] });
    const pen = { fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() };
    const real = await vi.importActual<typeof import("../src/components/create/sections/references/image")>("../src/components/create/sections/references/image");
    vi.mocked(rendered).mockImplementation(real.rendered);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(pen as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, done) {
      expect([this.width, this.height]).toEqual(size);
      done(input);
    });
    useReferences.setState({ detail });
    await addReference("orientation");
    expect(useReferences.getState().slots[0].offer).toBe(true);
    const i18n = createInstance();
    await i18n.init({ resources: { en: { translation: en } }, lng: "en", fallbackLng: false });
    const container = document.createElement("div");
    const root = createRoot(container);
    const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const prior = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () => root.render(createElement(I18nextProvider, { i18n },
        createElement("div", null, createElement(Host, { field: null, model }), createElement(Body, { model })),
      )));
      const buttons = [...container.querySelectorAll(".cr-ref-offer button")];
      expect(buttons.map((button) => button.textContent)).toEqual(["Crop to the form", fit, extend, "Keep as it is"]);
      const choice = buttons.find((button) => button.textContent?.startsWith(label + " "));
      if (!(choice instanceof HTMLButtonElement)) throw new Error("reference layout action missing");
      await act(async () => choice.click());
      expect(container.querySelector(".cr-ref-offer")).toBeNull();
      expect(container.querySelector(".cr-ref-thumb img")?.getAttribute("src")).toBe(art.inputUrl("padded"));
      expect(container.querySelector(".cr-ref-head .mono")?.textContent).toBe(size.map((side) => side.toLocaleString("en")).join(" × "));
    } finally {
      act(() => root.unmount());
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = prior;
    }
    expect(pen.fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, ...size);
    expect(pen.drawImage).toHaveBeenCalledTimes(1);
    const [, x, y, width, height, left, top, drawnWidth, drawnHeight] = pen.drawImage.mock.calls[0];
    expect([x, y, width, height]).toEqual([0, 0, 1001, 471]);
    expect(left).toBeCloseTo((size[0] - scaled[0]) / 2);
    expect(top).toBeCloseTo((size[1] - scaled[1]) / 2);
    expect(drawnWidth).toBeCloseTo(scaled[0]);
    expect(drawnHeight).toBeCloseTo(scaled[1]);
    expect(upload).toHaveBeenCalledExactlyOnceWith(input);
    expect(useReferences.getState().slots[0].sent).toEqual({ state: "ready", ref: { input: "padded" } });
  });

  it("preserves meaning and order across family switches without sending any fields for disabled slots", () => {
    const section = SECTIONS.find((part) => part.id === "references")!;
    const supported = { ...model, id: "minimax", family: "minimax-h3-image" };
    const unsupported = { ...model, id: "plain", family: "plain", caps: { ...model.caps, references: 0 } };
    useReferences.setState({ slots: [
      slot({ id: "a", meaning: "composition", sent: { state: "ready", ref: { work: "a" } } }),
      slot({ id: "b", meaning: "object", sent: { state: "ready", ref: { work: "b" } } }),
      slot({ id: "manual", enabled: false, meaning: "composition", sent: { state: "ready", ref: { work: "manual" } } }),
    ] });
    move("b", -1);
    const unavailable = { model: unsupported.id, prompt: "a landscape" };
    expect(followModel(unsupported)?.lines).toEqual([{ key: "create.refs.switchOffNone", values: { count: 2, limit: 0 } }]);
    expect(section.contribute(unavailable, unsupported)).toBe(unavailable);
    expect(useReferences.getState().slots.map(({ id, enabled, autoOff, meaning }) => [id, enabled, autoOff, meaning])).toEqual([
      ["b", false, true, "object"], ["a", false, true, "composition"], ["manual", false, undefined, "composition"],
    ]);
    followModel(supported);
    expect(section.contribute({ model: supported.id, prompt: "@1 and @2" }, supported)).toEqual({
      model: supported.id, prompt: "the object from <Picture 1> and the composition of <Picture 2>", references: [{ work: "b" }, { work: "a" }],
    });
    expect(useReferences.getState().slots[2].enabled).toBe(false);
  });
});
