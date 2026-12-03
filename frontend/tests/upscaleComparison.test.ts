import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import UpscalePopover from "../src/components/upscale/UpscalePopover";
import type { UpscaleDraft } from "../src/components/upscale/upscaleState";
import { art, type Work } from "../src/lib/art";

const { locale } = vi.hoisted(() => ({ locale: { language: "en" } }));

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => {
      if (key === "upscale.dimensions") return `${values?.width} × ${values?.height} → ${values?.targetWidth} × ${values?.targetHeight}`;
      if (key === "upscale.megapixels") return `${values?.value} MP`;
      return key;
    },
    i18n: locale,
  }),
}));

type Props = ComponentProps<typeof UpscalePopover>;
const work = (id: string, width: number, height: number): Work => ({
  id, width, height, created_at: 1, file: "source.png", prompt: "", operation: "create", favorite: false, disliked: false,
  recipe: { model: "generator" },
  origin: { engine: "test", engine_version: "1", model: "generator", family: "fixture", place: "local", seed: 1, settings: {} },
  timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  locale.language = "en";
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
const submit = () => form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
const mount = (workId: string, scale: UpscaleDraft["scale"], onSubmit: Props["onSubmit"]) => act(async () => {
  root.render(createElement(UpscalePopover, {
    workId, models: [], onSubmit, onClose: vi.fn(),
    restore: { workId, draft: { mode: "fast", scale, model: "", strength: 0.35, tile: 512, overlap: 64 }, partial: false },
  }));
});

describe("Upscale output geometry", () => {
  it("reports the rendered fit inside a custom box without flagging the box's area", async () => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected", 4000, 2500));
    const onSubmit = vi.fn<Props["onSubmit"]>().mockResolvedValue(true);
    await mount("selected", { kind: "size", width: 10000, height: 5000 }, onSubmit);

    expect(form().textContent).toContain("4,000 × 2,500 → 8,000 × 5,000");
    expect(form().textContent).toContain("40 MP");
    expect(form().textContent).not.toContain("upscale.largeOutput");
  });

  it("marks exactly 50 MP and still sends only the existing Enlargement fields", async () => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected", 5000, 2500));
    const onSubmit = vi.fn<Props["onSubmit"]>().mockResolvedValue(true);
    await mount("selected", { kind: "width", width: 10000 }, onSubmit);

    expect(form().textContent).toContain("5,000 × 2,500 → 10,000 × 5,000");
    expect(form().textContent).toContain("50 MP");
    expect(form().textContent).toContain("upscale.largeOutput");
    expect(enqueue().disabled).toBe(false);
    await act(async () => { submit(); });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
      { kind: "image_upscale", source_work: "selected", mode: "fast", scale: { kind: "width", width: 10000 } },
      { width: 10000, height: 5000 },
      false,
    );
  });

  it("uses the interface locale and rounded pixel dimensions for fractional MP", async () => {
    locale.language = "fr";
    vi.spyOn(art, "work").mockResolvedValue(work("selected", 101, 51));
    await mount("selected", { kind: "factor", factor: 1.5 }, vi.fn<Props["onSubmit"]>());

    expect(form().textContent).toContain("101 × 51 → 152 × 77");
    expect(form().textContent).toContain("0,011704 MP");
  });

  it.each([["over the pixel bound", 8193], ["unchanged", 5000]])("refuses %s output", async (_, width) => {
    vi.spyOn(art, "work").mockResolvedValue(work("selected", 5000, 5000));
    const onSubmit = vi.fn<Props["onSubmit"]>();
    await mount("selected", { kind: "width", width }, onSubmit);

    expect(form().textContent).toContain("upscale.error.size");
    expect(form().textContent).not.toContain(" MP");
    expect(enqueue().disabled).toBe(true);
    act(() => { submit(); });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("hides previous geometry and refuses submission for a stale source", async () => {
    const onSubmit = vi.fn<Props["onSubmit"]>();
    const scale = { kind: "width", width: 10000 } as const;
    let resolveWork!: (value: Work) => void;
    const pendingWork = new Promise<Work>((resolve) => { resolveWork = resolve; });
    vi.spyOn(art, "work").mockResolvedValueOnce(work("selected", 5000, 2500)).mockReturnValueOnce(pendingWork);
    await mount("selected", scale, onSubmit);
    expect(form().textContent).toContain("50 MP");

    await mount("next", scale, onSubmit);
    expect(form().textContent).toContain("upscale.loading");
    expect(form().textContent).not.toContain(" MP");
    expect(enqueue().disabled).toBe(true);
    act(() => { submit(); });

    await act(async () => resolveWork(work("selected", 5000, 2500)));
    expect(form().textContent).toContain("upscale.sourceFailed");
    expect(form().textContent).not.toContain(" MP");
    expect(enqueue().disabled).toBe(true);
    act(() => { submit(); });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
