import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import UpscalePopover from "../src/components/upscale/UpscalePopover";
import { art, type Work } from "../src/lib/art";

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

describe("the advanced Upscale dialog", () => {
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
