import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import Details from "../src/components/viewer/Details";
import Lightbox from "../src/components/viewer/Lightbox";
import { useWork } from "../src/components/viewer/useWork";
import en from "../src/locales/en.json";
import { appliedRows, differenceOf, dividerAt, moveDivider, pngText, sameShape, ViewerError } from "../src/components/viewer/viewerLogic";
import { isOriginalKey, keyAction } from "../src/components/viewer/lightboxLogic";
import type { Work } from "../src/lib/art";

const key = (code: string, extra: { shiftKey?: boolean; ctrlKey?: boolean; key?: string } = {}) =>
  ({ key: code.replace("Key", ""), code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...extra });

const work = (patch: Partial<Work> = {}, settings: Record<string, unknown> = {}): Work => ({
  id: "w1", created_at: 1, file: "a.png", width: 1024, height: 768, prompt: "a lake", operation: "create", favorite: false, disliked: false,
  recipe: { model: "m1", prompt: "a lake", negative: "blur", steps: 20 },
  origin: { engine: "sdcpp", engine_version: "1.2", model: "Krea", family: "krea", place: "local", seed: 7, settings },
  timings: { load_ms: 1000, steps_ms: 2000, decode_ms: 500 },
  ...patch,
});

describe("viewer keys", () => {
  it("opens the comparison on C and the strip on T", () => {
    expect(keyAction(key("KeyC"))).toBe("compare");
    expect(keyAction(key("KeyT"))).toBe("strip");
    expect(keyAction(key("KeyU"))).toBe("upscale");
    expect(keyAction(key("KeyU", { ctrlKey: true }))).toBeNull();
  });
  it("repeats settings only with Shift", () => {
    expect(keyAction(key("KeyA", { shiftKey: true }))).toBe("repeatAll");
    expect(keyAction(key("KeyR", { shiftKey: true }))).toBe("repeatNoSeed");
    expect(keyAction(key("KeyP", { shiftKey: true }))).toBe("repeatPrompt");
    expect(keyAction(key("KeyS", { shiftKey: true }))).toBe("repeatSeed");
    expect(keyAction(key("KeyD", { shiftKey: true }))).toBe("repeatSize");
    expect(keyAction(key("KeyA"))).toBeNull();
    expect(keyAction(key("KeyA", { shiftKey: true, ctrlKey: true }))).toBeNull();
  });
  it("knows the key held for the original", () => {
    expect(isOriginalKey(key("Backslash", { key: "\\" }))).toBe(true);
    expect(isOriginalKey(key("KeyA"))).toBe(false);
  });
});

describe("curtain divider", () => {
  it("moves by arrows and jumps to the ends", () => {
    expect(moveDivider(50, "ArrowRight")).toBe(55);
    expect(moveDivider(50, "ArrowLeft")).toBe(45);
    expect(moveDivider(98, "ArrowRight")).toBe(100);
    expect(moveDivider(50, "Home")).toBe(0);
    expect(moveDivider(50, "End")).toBe(100);
    expect(moveDivider(50, "a")).toBeNull();
  });
  it("follows the pointer inside the box only", () => {
    expect(dividerAt(150, 100, 200)).toBe(25);
    expect(dividerAt(50, 100, 200)).toBe(0);
    expect(dividerAt(500, 100, 200)).toBe(100);
    expect(dividerAt(5, 0, 0)).toBe(50);
  });
});

describe("differenceOf", () => {
  it("is black for equal pictures and counts no changed pixel", () => {
    const a = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]);
    const { data, changed } = differenceOf(a, a.slice());
    expect(Array.from(data)).toEqual([0, 0, 0, 255, 0, 0, 0, 255]);
    expect(changed).toBe(0);
  });
  it("is the absolute difference per channel, amplified and clamped", () => {
    const a = new Uint8ClampedArray([10, 20, 30, 255, 0, 0, 0, 255]);
    const b = new Uint8ClampedArray([15, 10, 30, 255, 200, 0, 0, 255]);
    const { data, changed } = differenceOf(a, b, 2);
    expect(Array.from(data)).toEqual([10, 20, 0, 255, 255, 0, 0, 255]);
    expect(changed).toBe(2);
  });
  it("refuses pictures of different size", () => {
    expect(() => differenceOf(new Uint8ClampedArray(4), new Uint8ClampedArray(8))).toThrow();
  });
});

const resolvedRecord = {
  schema: "sdcpp.generation/v1",
  seed: "7",
  sample_params: { sample_method: "euler", sample_steps: 8, scheduler: "simple", guidance: { txt_cfg: 1.5 } },
  loras: [{ path: "style.safetensors", multiplier: 0.8 }, { path: "face.safetensors", multiplier: 1 }],
  models: { vae: "wan_2.1_vae.safetensors" },
};

describe("appliedRows", () => {
  it("takes the engine's own record as what was applied", () => {
    const rows = appliedRows(work({}, { steps: 20, sampler: "dpm++2m", scheduler: "karras", cfg_scale: 4, loras: [{ file: "other.safetensors", weight: 0.1 }], resolved: resolvedRecord }));
    const by = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    expect(by.model).toBe("Krea");
    expect(by.sampler).toBe("euler");
    expect(by.steps).toBe("8");
    expect(by.scheduler).toBe("simple");
    expect(by.guidance).toBe("1.5");
    expect(by.loras).toBe("style.safetensors × 0.8, face.safetensors × 1");
    expect(by.seed).toBe("7");
    expect(by.time).toBe("3.5 s");
    expect(by.hash).toBeUndefined();
  });
  it("falls back to the keys the adapter writes at the top level when the engine gave no record", () => {
    const rows = appliedRows(work({}, { steps: 12, scheduled_steps: 24, sampler: "euler", scheduler: "simple", cfg_scale: 3.5, loras: [{ file: "style.safetensors", weight: 0.8 }] }));
    const by = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    expect(by.steps).toBe("12");
    expect(by.sampler).toBe("euler");
    expect(by.scheduler).toBe("simple");
    expect(by.guidance).toBe("3.5");
    expect(by.loras).toBe("style.safetensors × 0.8");
  });
  it("labels LoRA by id with the actual strength, not just an ambiguous filename", () => {
    const assets = ["Fibo", "FLUX"].map(id => ({ id, name: "ForceEdit " + id, file: id + "/weights.safetensors" }));
    const saved = work({ recipe: { model: "m1", prompt: "mint", loras: [{ asset: "FLUX", weight: 1 }] } },
      { loras: [{ file: "weights.safetensors", weight: 0.8 }] });
    const label = () => appliedRows(saved, assets).find(row => row.key === "loras")?.value;
    expect(label()).toBe("ForceEdit FLUX × 0.8");
    assets.pop();
    expect(label()).toBe("weights.safetensors × 0.8");
    saved.origin.settings = {};
    expect(label()).toBeUndefined();
  });
  it("has no row for a value neither the record nor the adapter reported", () => {
    const rows = appliedRows(work({}, { sampler: "euler" }));
    const by = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    expect(by.sampler).toBe("euler");
    expect(by.guidance).toBeUndefined();
    expect(by.scheduler).toBeUndefined();
    expect(by.loras).toBeUndefined();
  });
  it("does not take the requested steps for applied ones", () => {
    expect(appliedRows(work()).some((row) => row.key === "steps")).toBe(false);
  });
  it("carries the model hash when the record has one", () => {
    expect(appliedRows(work({}, { model_hash: "abc123" })).find((row) => row.key === "hash")?.value).toBe("abc123");
  });
  it.each(["engine", "process", "card"])("keeps the measured bytes and the %s source together", (source) => {
    const rows = appliedRows(work({}, { peak_vram_bytes: 4_123_456_789, peak_source: source }));
    expect(rows.find((row) => row.key === "peak")).toEqual({ key: "peak", value: 4_123_456_789, source });
    expect(rows.find((row) => row.key === "time")?.value).toBe("3.5 s");
  });
  it.each([
    {},
    { plan_vram_bytes: 4_000_000_000 },
    { peak_vram_bytes: 4_000_000_000 },
    { peak_source: "process" },
    { peak_vram_bytes: null, peak_source: null },
    { peak_vram_bytes: 0, peak_source: "engine" },
    { peak_vram_bytes: -1, peak_source: "engine" },
    { peak_vram_bytes: 1.5, peak_source: "engine" },
    { peak_vram_bytes: Infinity, peak_source: "engine" },
    { peak_vram_bytes: Number.MAX_SAFE_INTEGER + 1, peak_source: "engine" },
    { peak_vram_bytes: "4000000000", peak_source: "engine" },
    { peak_vram_bytes: 4_000_000_000, peak_source: "estimated" },
  ])("omits the peak for legacy, incomplete or invalid settings %j", (settings) => {
    expect(appliedRows(work({}, settings)).some((row) => row.key === "peak")).toBe(false);
  });
});

describe("Details memory peak", () => {
  it("shows the selected work's measurement and removes it for an old or incomplete work", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      const i18n = createInstance();
      await i18n.init({ resources: { en: { translation: en } }, lng: "en" });
      const measured = work({}, { peak_vram_bytes: 4_123_456_789, peak_source: "process" });
      const old = work({ id: "w2" }, { plan_vram_bytes: 4_000_000_000 });
      const incomplete = work({ id: "w3" }, { peak_vram_bytes: 4_000_000_000 });
      const render = (item: Work, loaded: Work) => act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(Details, {
        item, info: { work: loaded, error: null, reload: () => {} }, variant: null,
      }))));
      const fact = (label: string) => [...host.querySelectorAll("dt")].find((term) => term.textContent === label)?.nextElementSibling?.textContent;
      await render(measured, measured);
      expect(fact(en.runs.col.peak)).toBe("4,123,456,789 B (by the engine's process)");
      expect(fact(en.viewer.applied.time)).toBe("3.5 s");
      await render(old, measured);
      expect(fact(en.runs.col.peak)).toBeUndefined();
      await render(old, old);
      expect(fact(en.runs.col.peak)).toBeUndefined();
      await render(incomplete, incomplete);
      expect(fact(en.runs.col.peak)).toBeUndefined();
      expect(fact(en.viewer.applied.time)).toBe("3.5 s");
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it("reads one peak per work from GET and retries after a sidecar read error", async () => {
    const first = work({}, { peak_vram_bytes: 4_123_456_789, peak_source: "process" });
    const second = work({ id: "w2" }, { peak_vram_bytes: 2_345_678_901, peak_source: "engine" });
    let workCalls = 0;
    const fetchWork = vi.fn<typeof fetch>((input) => {
      if (String(input).includes("/similar")) {
        return Promise.resolve(Response.json({ error: "no_detector_vector", detail: "none" }, { status: 404 }));
      }
      workCalls += 1;
      if (workCalls === 1) return Promise.resolve(Response.json(first));
      if (workCalls === 2) return Promise.resolve(Response.json({ error: "library_io", detail: "Invalid sidecar" }, { status: 500 }));
      return Promise.resolve(Response.json(second));
    });
    vi.stubGlobal("fetch", fetchWork);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      const i18n = createInstance();
      await i18n.init({ resources: { en: { translation: en } }, lng: "en" });
      function SelectedDetails({ item }: { item: Work }) {
        const info = useWork(item.id, false);
        return createElement(Details, { item, info, variant: null });
      }
      const render = (item: Work) => act(async () => root.render(createElement(
        I18nextProvider, { i18n }, createElement(SelectedDetails, { item }),
      )));
      const peaks = () => [...host.querySelectorAll("dt")]
        .filter((term) => term.textContent === en.runs.col.peak)
        .map((term) => term.nextElementSibling?.textContent);

      await render(first);
      expect(peaks()).toEqual(["4,123,456,789 B (by the engine's process)"]);
      await render(second);
      expect(peaks()).toEqual([]);
      const alert = host.querySelector('[role="alert"]');
      expect(alert?.querySelector("p")?.textContent).toBe(i18n.t("viewer.info.failed", {
        reason: en.viewer.error.unexpected,
      }));
      const retry = alert!.querySelector("button")!;
      expect(retry.textContent).toBe(en.viewer.info.retry);
      await act(async () => retry.click());
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(peaks()).toEqual(["2,345,678,901 B (by the engine)"]);
      expect(fetchWork.mock.calls.map(([url]) => String(url)).filter((url) => !url.includes("/similar"))).toEqual([
        expect.stringMatching(/\/works\/w1$/),
        expect.stringMatching(/\/works\/w2$/),
        expect.stringMatching(/\/works\/w2$/),
      ]);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});

describe("sameShape", () => {
  it("accepts a copy at another scale and refuses another proportion", () => {
    expect(sameShape(1024, 768, 2048, 1536)).toBe(true);
    expect(sameShape(1024, 768, 1360, 768)).toBe(false);
    expect(sameShape(0, 768, 1024, 768)).toBe(false);
  });
});

describe("pngText", () => {
  const chunk = (type: string, body: number[]) => {
    const out = [0, 0, 0, body.length, ...Array.from(type).map((c) => c.charCodeAt(0)), ...body, 0, 0, 0, 0];
    return out;
  };
  const text = (value: string) => Array.from(new TextEncoder().encode(value));
  const itxt = (keyword: string, value: string) => chunk("iTXt", [...text(keyword), 0, 0, 0, 0, 0, ...text(value)]);
  const png = (...chunks: number[][]) => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...chunks.flat(), ...chunk("IDAT", [1])]);
  it("reads the A1111 text and the own record before the image data", () => {
    const { text: found } = pngText(png(itxt("parameters", "a lake\nSteps: 20"), itxt("art-studio", "{\"id\":\"w1\"}"), chunk("tEXt", [...text("Software"), 0, ...text("x")])));
    expect(found.parameters).toBe("a lake\nSteps: 20");
    expect(found["art-studio"]).toBe("{\"id\":\"w1\"}");
    expect(found.Software).toBe("x");
  });
  it("refuses what is not a PNG with a problem that names its text", () => {
    expect(() => pngText(new Uint8Array([1, 2, 3]))).toThrow(ViewerError);
    try { pngText(new Uint8Array([1, 2, 3])); } catch (error) { expect((error as ViewerError).key).toBe("viewer.error.notPng"); }
  });
  it("reports a compressed text by its keyword and still reads the others", () => {
    const read = pngText(png(chunk("iTXt", [...text("Other"), 0, 1, 0, 0, 0, 9]), itxt("parameters", "a lake")));
    expect(read.compressed).toEqual(["Other"]);
    expect(read.text.parameters).toBe("a lake");
  });
});

describe("the viewer when its area resizes", () => {
  it("recentres a 64px picture at the same fitted scale and retains an explicit zoom", async () => {
    let resizeArea: (() => void) | undefined;
    let width = 1100;
    let height = 700;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", class {
      private readonly callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
      }
      observe(target: Element) {
        if (target.classList.contains("lx-area")) resizeArea = this.callback;
      }
      unobserve() {}
      disconnect() {}
    });
    const clientWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
    const clientHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => height);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      const i18n = createInstance();
      await i18n.init({ resources: { en: { translation: en } }, lng: "en" });
      const item = { id: "a", prompt: "Amber", width: 64, height: 64, remote: { file: "/a.png", thumb: "/a-thumb.png" } };
      await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(Lightbox, {
        items: [item], currentId: item.id, onChange: () => {}, onClose: () => {},
      }))));
      const transform = () => document.querySelector<HTMLElement>(".lx-area .react-transform-component")?.style.transform;
      await act(async () => resizeArea!());
      expect(transform()).toBe("translate(518px, 334px) scale(1)");
      width = 375;
      height = 650;
      await act(async () => resizeArea!());
      expect(transform()).toBe("translate(155.5px, 309px) scale(1)");
      const scaleButton = document.querySelector<HTMLButtonElement>(".lx-pct")!;
      const zoomIn = document.querySelector<HTMLButtonElement>('.lx-toolbar button[aria-label="Zoom in"]')!;
      await act(async () => zoomIn.click());
      expect(scaleButton.textContent).toBe("120%");
      expect(scaleButton.getAttribute("aria-label")).toBe("Fit to the window");
      width = 320;
      await act(async () => resizeArea!());
      expect(scaleButton.textContent).toBe("120%");
      expect(transform()).toContain("translate(121.6px,");
      await act(async () => {
        scaleButton.click();
        await vi.waitFor(() => expect(transform()).toBe("translate(128px, 309px) scale(1)"));
      });
      expect(scaleButton.getAttribute("aria-label")).toBe("Actual size (100 %)");
    } finally {
      await act(async () => root.unmount());
      host.remove();
      clientWidth.mockRestore();
      clientHeight.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("closes default Details at the overlay breakpoint and leaves focus on Parameters", async () => {
    const originalWidth = window.innerWidth;
    window.innerWidth = 1440;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      const i18n = createInstance();
      await i18n.init({ resources: { en: { translation: en } }, lng: "en" });
      const item = { id: "a", prompt: "Amber", width: 64, height: 64, remote: { file: "/a.png", thumb: "/a-thumb.png" } };
      await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(Lightbox, {
        items: [item], currentId: item.id, onChange: () => {}, onClose: () => {},
      }))));
      const trigger = document.querySelector<HTMLButtonElement>('.lx-toolbar button[aria-label="Parameters"]')!;
      const panel = () => document.querySelector(".lx-panel");
      const resize = (width: number) => act(async () => {
        window.innerWidth = width;
        window.dispatchEvent(new Event("resize"));
      });
      const focusInPanel = () => panel()!.querySelector<HTMLButtonElement>("button")!.focus();
      expect(panel()).not.toBeNull();
      await resize(1100);
      expect(panel()).not.toBeNull();
      focusInPanel();
      await resize(1099);
      expect(panel()).toBeNull();
      expect(trigger.getAttribute("aria-pressed")).toBe("false");
      expect(document.activeElement).toBe(trigger);

      await act(async () => trigger.click());
      expect(panel()).not.toBeNull();
      await resize(375);
      expect(panel()).not.toBeNull();
      focusInPanel();
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", code: "KeyI", bubbles: true, cancelable: true })));
      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(trigger);

      await resize(1440);
      expect(panel()).not.toBeNull();
      await act(async () => trigger.click());
      await resize(375);
      await resize(1440);
      expect(panel()).toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
      window.innerWidth = originalWidth;
      vi.unstubAllGlobals();
    }
  });
});
