import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import UpscalePopover from "../src/components/upscale/UpscalePopover";
import { restoreUpscaleRecipe } from "../src/components/upscale/upscaleState";
import { useModels } from "../src/components/models/modelsStore";
import { art, type Asset, type Work } from "../src/lib/art";
import { useStore } from "../src/store";

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => key === "upscale.dimensions"
      ? `${values?.width} × ${values?.height} → ${values?.targetWidth} × ${values?.targetHeight}`
      : key,
    i18n: { language: "en" },
  }),
}));

type Props = ComponentProps<typeof UpscalePopover>;
const work = (id: string, width = 101, height = 51): Work => ({
  id, width, height, created_at: 1, file: "source.png", prompt: "", operation: "create", favorite: false, disliked: false,
  recipe: { model: "generator" },
  origin: { engine: "test", engine_version: "1", model: "generator", family: "fixture", place: "local", seed: 1, settings: {} },
  timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
});

const hugeRestore = restoreUpscaleRecipe({
  kind: "image_upscale", source_work: "selected", mode: "huge", scale: { kind: "width", width: 404 },
  options: { model: "saved-refiner", strength: 0.8, prompt: "Restore fine details" }, tile: 256, overlap: 32,
});
if (!hugeRestore) throw new Error("The Huge receipt fixture must be restorable");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const form = () => host.querySelector<HTMLFormElement>("form")!;
const enqueue = () => form().querySelector<HTMLButtonElement>('button[type="submit"]')!;
const mount = (props: Partial<Props> = {}) => act(async () => {
  root.render(createElement(UpscalePopover, { workId: "selected", models: [], onSubmit: vi.fn().mockResolvedValue(false), onClose: vi.fn(), ...props }));
});
const submit = () => form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
const child = { ...work("selected", 80, 50), parent: { work: "parent", relation: "refine" } };
const originalRequest = {
  kind: "image_upscale", source_work: child.id, mode: "fast",
  scale: { kind: "source_size", width: 160, height: 104 },
};
const originalRestore = restoreUpscaleRecipe(originalRequest);
if (!originalRestore) throw new Error("The original-size receipt fixture must be restorable");

function selectScale(value: string) {
  const scale = form().querySelectorAll<HTMLSelectElement>("select")[1];
  scale.value = value;
  scale.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("the advanced Upscale dialog", () => {
  it.each([
    ["larger direct parent", work("parent", 160, 104), 160, 104],
    ["parent smaller on one side", work("parent", 160, 49), 80, 50],
    ["standalone source", null, 80, 50],
  ] as const)("previews and queues the exact original size for a %s", async (_name, parent, width, height) => {
    const read = vi.spyOn(art, "work").mockResolvedValueOnce(parent ? child : work("selected", 80, 50));
    if (parent) read.mockResolvedValueOnce({ ...parent, parent: { work: "grandparent", relation: "refine" } });
    const onSubmit = vi.fn<Props["onSubmit"]>().mockResolvedValue(true);
    await mount({ onSubmit });
    expect(read.mock.calls).toEqual([["selected"]]);
    expect(form().querySelector('option[value="source_size"]')?.textContent).toBe("viewer.original");
    await act(async () => selectScale("source_size"));
    expect(read.mock.calls).toEqual(parent ? [["selected"], ["parent"]] : [["selected"]]);
    expect(form().textContent).toContain(`80 × 50 → ${width} × ${height}`);
    expect(enqueue().disabled).toBe(false);
    await act(async () => { submit(); });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      ...originalRequest, scale: { kind: "source_size", width, height },
    }, { width, height }, false);
  });

  it("blocks a failed required parent read and retries a matching original-size receipt", async () => {
    const read = vi.spyOn(art, "work").mockResolvedValueOnce(child)
      .mockRejectedValueOnce(new Error("Parent unavailable"))
      .mockResolvedValueOnce(child).mockResolvedValueOnce(work("parent", 160, 104));
    const onSubmit = vi.fn<Props["onSubmit"]>().mockResolvedValue(true);
    await mount({ restore: originalRestore, onSubmit });
    expect(form().querySelector('[role="alert"]')?.textContent).toBe("upscale.sourceFailed");
    expect(enqueue().disabled).toBe(true);
    act(() => { submit(); });
    expect(onSubmit).not.toHaveBeenCalled();

    const retry = [...form().querySelectorAll("button")].find((button) => button.textContent === "create.prompt.retry")!;
    await act(async () => retry.click());
    expect(read.mock.calls).toEqual([["selected"], ["parent"], ["selected"], ["parent"]]);
    expect(form().textContent).toContain("80 × 50 → 160 × 104");
    await act(async () => { submit(); });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(originalRequest, { width: 160, height: 104 }, false);
  });

  it("ignores a stale parent read and refuses a restored size that differs from the current reference", async () => {
    const oldParent = deferred<Work>();
    const currentParent = deferred<Work>();
    vi.spyOn(art, "work").mockResolvedValueOnce(child)
      .mockReturnValueOnce(oldParent.promise).mockReturnValueOnce(currentParent.promise);
    const onSubmit = vi.fn<Props["onSubmit"]>();
    await mount({ restore: originalRestore, onSubmit });
    await act(async () => selectScale("2"));
    await act(async () => selectScale("source_size"));
    await act(async () => oldParent.resolve(work("parent", 160, 104)));
    expect(form().textContent).toContain("upscale.loading");
    expect(enqueue().disabled).toBe(true);
    act(() => { submit(); });

    await act(async () => currentParent.resolve(work("parent", 160, 105)));
    expect(form().querySelector('[role="alert"]')?.textContent).toBe("viewer.steps.cannotRepeat");
    expect(enqueue().disabled).toBe(true);
    act(() => { submit(); });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("rejects a different source ID and lets the user retry the requested work", async () => {
    const read = vi.spyOn(art, "work").mockResolvedValueOnce(work("other", 300, 300)).mockResolvedValueOnce(work("selected"));
    const onSubmit = vi.fn<Props["onSubmit"]>();
    await mount({ onSubmit });
    expect(document.activeElement).toBe(form());
    expect(form().querySelector('[role="alert"]')?.textContent).toBe("upscale.sourceFailed");
    expect(enqueue().disabled).toBe(true);
    act(() => { submit(); });
    expect(onSubmit).not.toHaveBeenCalled();

    const retry = [...form().querySelectorAll("button")].find((button) => button.textContent === "create.prompt.retry")!;
    await act(async () => retry.click());
    expect(read.mock.calls).toEqual([["selected"], ["selected"]]);
    expect(form().querySelector('[role="status"]')?.textContent).toBe("101 × 51 → 202 × 102");
  });

  it("ignores a late read for a replaced source and uses the new work's exact size", async () => {
    const old = deferred<Work>();
    vi.spyOn(art, "work").mockReturnValueOnce(old.promise).mockResolvedValueOnce(work("next", 201, 79));
    await mount();
    expect(form().querySelector('[role="status"]')?.textContent).toBe("upscale.loading");
    await mount({ workId: "next" });
    const line = "201 × 79 → 402 × 158";
    expect(form().querySelector('[role="status"]')?.textContent).toBe(line);
    await act(async () => old.resolve(work("selected")));
    expect(form().querySelector('[role="status"]')?.textContent).toBe(line);
  });

  it("does not seed or submit a receipt after replacing its source with another pending work", async () => {
    const old = deferred<Work>();
    const next = deferred<Work>();
    const read = vi.spyOn(art, "work").mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const onSubmit = vi.fn<Props["onSubmit"]>();
    const onClose = vi.fn();
    await mount({ restore: hugeRestore, onSubmit, onClose });
    await mount({ workId: "next", restore: hugeRestore, onSubmit, onClose });
    expect(read.mock.calls).toEqual([["selected"], ["next"]]);
    await act(async () => old.resolve(work("selected")));
    expect(form().querySelector('[role="status"]')?.textContent).toBe("upscale.loading");
    expect(enqueue().disabled).toBe(true);
    act(() => { submit(); });

    await act(async () => next.resolve(work("next", 201, 79)));
    const [mode, scale] = form().querySelectorAll("select");
    expect(mode.value).toBe("fast");
    expect(scale.value).toBe("2");
    expect(form().textContent).toContain("201 × 79 → 402 × 158");
    expect(form().textContent).not.toContain("upscale.restorePartial");
    expect(form().querySelector('[role="alert"]')?.textContent).toBe("viewer.steps.cannotRepeat");
    expect(enqueue().disabled).toBe(true);
    act(() => { submit(); });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("restores a Huge receipt without substituting an unavailable model or clamping saved strength", async () => {
    const read = vi.spyOn(art, "work").mockResolvedValue(work("selected"));
    const result = deferred<boolean>();
    const onSubmit = vi.fn<Props["onSubmit"]>().mockReturnValue(result.promise);
    const onClose = vi.fn();
    await mount({ restore: hugeRestore, models: [{ id: "available-refiner", name: "Refiner", maxStrength: 0.5 }], onSubmit, onClose });

    expect(read).toHaveBeenCalledExactlyOnceWith("selected");
    const [mode, scale, model] = form().querySelectorAll("select");
    const [width, tile, overlap] = form().querySelectorAll<HTMLInputElement>('input[type="number"]');
    const strength = form().querySelector<HTMLInputElement>('input[type="range"]')!;
    expect([mode.value, scale.value, width.value, tile.value, overlap.value]).toEqual(["huge", "width", "404", "256", "32"]);
    expect(model.value).toBe("saved-refiner");
    expect(model.selectedOptions[0].disabled).toBe(true);
    expect(strength.value).toBe("0.8");
    expect(form().textContent).toContain("101 × 51 → 404 × 204");
    expect(form().textContent).toContain("upscale.restorePartial");
    expect(form().textContent).toContain("upscale.restoreMissingModel");
    expect(enqueue().disabled).toBe(true);
    act(() => { submit(); });
    expect(onSubmit).not.toHaveBeenCalled();

    act(() => {
      model.value = "available-refiner";
      model.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(strength.value).toBe("0.8");
    expect(form().textContent).toContain("upscale.restoreStrength");
    expect(enqueue().disabled).toBe(true);
    act(() => { submit(); });
    expect(onSubmit).not.toHaveBeenCalled();

    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(strength, "0.45");
      strength.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(enqueue().disabled).toBe(false);
    act(() => { submit(); });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      kind: "image_upscale", source_work: "selected", mode: "huge", scale: { kind: "width", width: 404 },
      options: { model: "available-refiner", strength: 0.45 }, tile: 256, overlap: 32,
    }, { width: 404, height: 204 }, false);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => result.resolve(true));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("queues Fast once without a refiner and closes after acceptance", async () => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected"));
    const result = deferred<boolean>();
    const onSubmit = vi.fn<Props["onSubmit"]>().mockReturnValue(result.promise);
    const onClose = vi.fn();
    await mount({ onSubmit, onClose });
    expect(enqueue().disabled).toBe(false);
    expect(form().textContent).not.toContain("upscale.model");
    act(() => { submit(); submit(); });
    expect(enqueue().disabled).toBe(true);
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
      { kind: "image_upscale", source_work: "selected", mode: "fast", scale: { kind: "factor", factor: 2 } },
      { width: 202, height: 102 },
      false,
    );
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => result.resolve(true));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("requests notification permission during launch before moving focus and queues without waiting", async () => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected"));
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const permission = deferred<NotificationPermission>();
    const requestPermission = vi.fn().mockReturnValue(permission.promise);
    vi.stubGlobal("Notification", { permission: "default", requestPermission });
    const onSubmit = vi.fn<Props["onSubmit"]>().mockResolvedValue(true);
    const onClose = vi.fn();
    await mount({ onSubmit, onClose });
    const button = enqueue();
    button.focus();
    const focus = vi.spyOn(form(), "focus");
    expect(requestPermission).not.toHaveBeenCalled();

    await act(async () => {
      button.click();
      expect(requestPermission).toHaveBeenCalledOnce();
      expect(requestPermission).toHaveBeenCalledBefore(focus);
      expect(requestPermission).toHaveBeenCalledBefore(onSubmit);
      expect(onSubmit).toHaveBeenCalledOnce();
    });
    expect(onClose).toHaveBeenCalledOnce();

    await act(async () => permission.resolve("denied"));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it.each(["denied", "granted", undefined])("queues without prompting when Notification permission is %s", async (permission) => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected"));
    const requestPermission = vi.fn();
    vi.stubGlobal("Notification", permission === undefined ? undefined : { permission, requestPermission });
    const onSubmit = vi.fn<Props["onSubmit"]>().mockResolvedValue(true);
    const onClose = vi.fn();
    await mount({ onSubmit, onClose });

    await act(async () => enqueue().click());
    expect(requestPermission).not.toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps geometry visible while Detail still needs a refiner", async () => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected"));
    await mount();
    const method = form().querySelector<HTMLSelectElement>("select")!;
    act(() => {
      method.value = "detail";
      method.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(form().textContent).toContain("101 × 51 → 202 × 102");
    expect(form().textContent).toContain("upscale.error.model");
    expect(form().textContent).not.toContain("upscale.tile");
    expect(enqueue().disabled).toBe(true);

    const scale = form().querySelectorAll<HTMLSelectElement>("select")[1];
    act(() => {
      scale.value = "size";
      scale.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const [width, height] = [...form().querySelectorAll<HTMLInputElement>('input[type="number"]')];
    expect(width.labels?.[0].textContent).toBe("upscale.width");
    expect(height.labels?.[0].textContent).toBe("upscale.height");
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(width, "404");
      width.dispatchEvent(new Event("input", { bubbles: true }));
      setValue.call(height, "153");
      height.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(form().textContent).toContain("101 × 51 → 303 × 153");

    act(() => {
      scale.value = "width";
      scale.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(form().textContent).toContain("101 × 51 → 404 × 204");
  });

  it("distinguishes a failed asset scan from an empty list and lets the user retry", async () => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected"));
    vi.spyOn(art, "assets").mockRejectedValueOnce(new Error("offline")).mockResolvedValue([]);
    await mount({ onSubmit: vi.fn(), onClose: vi.fn() });
    const mode = form().querySelector<HTMLSelectElement>("select")!;
    act(() => {
      mode.value = "upscaler";
      mode.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(form().textContent).toContain("upscale.assetsFailed");
    expect(form().textContent).not.toContain("upscale.noUpscalers");
    const retry = Array.from(form().querySelectorAll("button")).find((button) => button.textContent === "create.prompt.retry");
    await act(async () => retry!.click());
    expect(form().textContent).toContain("upscale.noUpscalers");
    expect(enqueue().disabled).toBe(true);
  });

  it("loads installed upscalers and queues an upscaler asset with tile controls", async () => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected"));
    const upscalerAsset = (id: string, name: string, sub_kind: string | null): Asset => ({
      id, name, kind: "upscaler", sub_kind, family: null, base: null, bytes: 1024, verified: true,
      file: `models/upscaler/other/${name}.pth`, triggers: [], description: null, cover: false, examples: [], problems: [],
    });
    const assets = vi.spyOn(art, "assets").mockResolvedValue([
      { ...upscalerAsset("unsupported", "Other", null), file: "models/test.ONNX" },
      upscalerAsset("asset-one", "4x UltraSharp", "ESRGAN"), upscalerAsset("asset-two", "MoSR 2x", null),
    ]);
    const onSubmit = vi.fn<Props["onSubmit"]>().mockResolvedValue(true);
    const onClose = vi.fn();
    await mount({ onSubmit, onClose });
    expect(assets).toHaveBeenCalledExactlyOnceWith({ kind: "upscaler" });
    const mode = form().querySelector<HTMLSelectElement>("select")!;
    act(() => {
      mode.value = "upscaler";
      mode.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {});
    const selects = form().querySelectorAll<HTMLSelectElement>("select");
    expect(selects).toHaveLength(3);
    const upscaler = selects[2];
    expect(Array.from(upscaler.options).map((option) => option.value)).toEqual(["", "asset-one", "asset-two"]);
    expect(Array.from(upscaler.options).map((option) => option.textContent)).toEqual([
      "upscale.chooseUpscaler", "4x UltraSharp (ESRGAN)", "MoSR 2x",
    ]);
    expect(form().querySelector('input[type="range"]')).toBeNull();
    expect(form().querySelector("textarea")).toBeNull();
    expect(form().textContent).toContain("upscale.error.upscaler");
    expect(enqueue().disabled).toBe(true);

    act(() => {
      upscaler.value = "asset-two";
      upscaler.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const [tile, overlap] = [...form().querySelectorAll<HTMLInputElement>('input[type="number"]')];
    expect([tile.value, overlap.value]).toEqual(["512", "64"]);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(tile, "256");
      tile.dispatchEvent(new Event("input", { bubbles: true }));
      setValue.call(overlap, "32");
      overlap.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(enqueue().disabled).toBe(false);
    await act(async () => { submit(); });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      kind: "image_upscale", source_work: "selected", mode: "upscaler", scale: { kind: "factor", factor: 2 },
      upscaler_asset: "asset-two", tile: 256, overlap: 32,
    }, { width: 202, height: 102 }, false);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("distinguishes a restored unsupported ONNX upscaler from a missing file and never queues it", async () => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected"));
    vi.spyOn(art, "assets").mockResolvedValue([{
      id: "unsupported", name: "Restored model", kind: "upscaler", sub_kind: null, family: null, base: null,
      bytes: 1024, verified: true, file: "models/upscaler/other/test.ONNX", triggers: [], description: null,
      cover: false, examples: [], problems: [],
    }]);
    const restore = restoreUpscaleRecipe({
      kind: "image_upscale", source_work: "selected", mode: "upscaler", scale: { kind: "factor", factor: 2 },
      upscaler_asset: "unsupported", tile: 256, overlap: 32,
    })!;
    const onSubmit = vi.fn<Props["onSubmit"]>();
    await mount({ restore, onSubmit });
    await act(async () => {});
    const choice = form().querySelectorAll<HTMLSelectElement>("select")[2].selectedOptions[0];
    expect(choice.textContent).toBe("Restored model");
    expect(choice.disabled).toBe(true);
    expect(form().textContent).toContain("ONNX · models.compat.notSupported");
    expect(form().textContent).not.toContain("upscale.noUpscalers");
    expect(enqueue().disabled).toBe(true);
    act(() => { submit(); });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("shows the OpenModelDB shortcut when none is installed and blocks a missing restored upscaler", async () => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected"));
    vi.spyOn(art, "assets").mockResolvedValue([]);
    const restore = restoreUpscaleRecipe({
      kind: "image_upscale", source_work: "selected", mode: "upscaler", scale: { kind: "factor", factor: 2 },
      upscaler_asset: "removed-asset", tile: 256, overlap: 32,
    })!;
    const onSubmit = vi.fn<Props["onSubmit"]>();
    const onClose = vi.fn();
    const previousSection = useStore.getState().section;
    const previousModels = useModels.getState();
    useModels.setState({
      tab: "mine",
      sources: [{
        id: "openmodeldb", name: "OpenModelDB", needs_key_for: [], key_set: false, key_source: null, environment_variable: "",
        adult_toggle: false, many_families: false, sorts: ["relevance", "newest"], periods: false, family_filter: false,
        kind_filter: ["upscaler"],
      }],
    });
    try {
      await mount({ restore, onSubmit, onClose });
      await act(async () => {});
      expect(form().textContent).toContain("upscale.noUpscalers");
      const upscaler = form().querySelectorAll<HTMLSelectElement>("select")[2];
      expect(upscaler.value).toBe("removed-asset");
      expect(upscaler.selectedOptions[0].disabled).toBe(true);
      expect(upscaler.selectedOptions[0].textContent).toBe("upscale.restoreMissingUpscaler");
      expect(form().textContent).toContain("upscale.error.upscaler");
      expect(enqueue().disabled).toBe(true);
      act(() => { submit(); });
      expect(onSubmit).not.toHaveBeenCalled();

      const open = [...form().querySelectorAll("button")].find((button) => button.textContent === "upscale.openOpenmodeldb")!;
      act(() => open.click());
      expect(onClose).toHaveBeenCalledOnce();
      expect(useModels.getState().tab).toBe("openmodeldb");
      expect(useStore.getState().section).toBe("models");
    } finally {
      useStore.setState({ section: previousSection });
      useModels.setState(previousModels, true);
    }
  });

  it("loads OpenModelDB on first use and keeps the dialog on a failed lookup", async () => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected"));
    vi.spyOn(art, "assets").mockResolvedValue([]);
    const restore = restoreUpscaleRecipe({
      kind: "image_upscale", source_work: "selected", mode: "upscaler", scale: { kind: "factor", factor: 2 },
      upscaler_asset: "removed-asset", tile: 256, overlap: 32,
    })!;
    const onClose = vi.fn();
    const previousSection = useStore.getState().section;
    const previousModels = useModels.getState();
    const loadSources = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    useModels.setState({ tab: "mine", sources: [], loadSources });
    try {
      await mount({ restore, onSubmit: vi.fn<Props["onSubmit"]>(), onClose });
      await act(async () => {});
      const open = [...form().querySelectorAll("button")].find((button) => button.textContent === "upscale.openOpenmodeldb")!;
      open.focus();
      await act(async () => open.click());
      expect(form().textContent).toContain("upscale.catalogueFailed");
      expect(document.activeElement).toBe(form());
      expect(onClose).not.toHaveBeenCalled();
      loadSources.mockImplementationOnce(async () => {
        useModels.setState({ sources: [{
          id: "openmodeldb", name: "OpenModelDB", needs_key_for: [], key_set: false, key_source: null, environment_variable: "",
          adult_toggle: false, many_families: false, sorts: ["relevance"], periods: false, family_filter: false,
          kind_filter: ["upscaler"],
        }] });
      });
      await act(async () => open.click());
      expect(onClose).toHaveBeenCalledOnce();
      expect(useModels.getState().tab).toBe("openmodeldb");
    } finally {
      useStore.setState({ section: previousSection });
      useModels.setState(previousModels, true);
    }
  });

  it("restores an installed upscaler asset and queues it with the saved tiles", async () => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected"));
    const asset: Asset = {
      id: "asset-one", name: "4x UltraSharp", kind: "upscaler", sub_kind: "ESRGAN", family: null, base: null,
      bytes: 1024, verified: true, file: "models/upscaler/other/4x.pth", triggers: [], description: null,
      cover: false, examples: [], problems: [],
    };
    vi.spyOn(art, "assets").mockResolvedValue([asset, { ...asset, id: "asset-two", name: "2x Anime" }]);
    const restore = restoreUpscaleRecipe({
      kind: "image_upscale", source_work: "selected", mode: "upscaler", scale: { kind: "factor", factor: 2 },
      upscaler_asset: "asset-one", tile: 256, overlap: 32,
    })!;
    const onSubmit = vi.fn<Props["onSubmit"]>().mockResolvedValue(true);
    const onClose = vi.fn();
    await mount({ restore, onSubmit, onClose });
    await act(async () => {});
    const [mode, , upscaler] = [...form().querySelectorAll<HTMLSelectElement>("select")];
    expect([mode.value, upscaler.value]).toEqual(["upscaler", "asset-one"]);
    const [tile, overlap] = [...form().querySelectorAll<HTMLInputElement>('input[type="number"]')];
    expect([tile.value, overlap.value]).toEqual(["256", "32"]);
    expect(enqueue().disabled).toBe(false);
    await act(async () => { submit(); });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      kind: "image_upscale", source_work: "selected", mode: "upscaler", scale: { kind: "factor", factor: 2 },
      upscaler_asset: "asset-one", tile: 256, overlap: 32,
    }, { width: 202, height: 102 }, false);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps Huge settings and the explicit queue priority after a refusal", async () => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected"));
    const onSubmit = vi.fn<Props["onSubmit"]>().mockResolvedValue(false);
    const onClose = vi.fn();
    await mount({ models: [{ id: "refine", name: "Refiner" }], initialModel: "refine", onSubmit, onClose });
    const mode = form().querySelector<HTMLSelectElement>("select")!;
    act(() => {
      mode.value = "huge";
      mode.dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => form().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => { submit(); });

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      kind: "image_upscale", source_work: "selected", mode: "huge", scale: { kind: "factor", factor: 2 },
      options: { model: "refine", strength: 0.35 }, tile: 512, overlap: 64,
    }, { width: 202, height: 102 }, true);
    expect(onClose).not.toHaveBeenCalled();
    expect(form().querySelector('[role="alert"]')?.textContent).toBe("upscale.refused");
    expect(mode.value).toBe("huge");
    expect(form().querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
    expect(enqueue().disabled).toBe(false);
  });
});
