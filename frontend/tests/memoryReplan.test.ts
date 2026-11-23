import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCreate } from "../src/components/create/createStore";
import { useReplanOnSettings } from "../src/components/create/useReplan";
import MemorySection from "../src/components/settings/MemorySection";
import { quantCommands } from "../src/components/shell/memoryPinLogic";
import { api, SELECTION_CHANGED } from "../src/lib/api";
import { art, type MemoryStatus, type ModelCard, type Planned } from "../src/lib/art";
import { SETTINGS_CHANGED } from "../src/lib/mcpBridge";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useCreate.setState(useCreate.getInitialState(), true);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

function Replans() {
  useReplanOnSettings();
  return null;
}

describe("the Create plan follows the memory settings", () => {
  it("is asked again when this window or an agent changes a setting", () => {
    const askPlan = vi.fn(async () => {});
    useCreate.setState({ loaded: true, askPlan });
    act(() => root.render(createElement(Replans)));
    act(() => { window.dispatchEvent(new Event(SELECTION_CHANGED)); });
    expect(askPlan).toHaveBeenCalledTimes(1);
    act(() => { window.dispatchEvent(new CustomEvent(SETTINGS_CHANGED, { detail: { changed: "settings", by: "agent" } })); });
    expect(askPlan).toHaveBeenCalledTimes(2);
  });

  it("waits for the form to be loaded", () => {
    const askPlan = vi.fn(async () => {});
    useCreate.setState({ loaded: false, askPlan });
    act(() => root.render(createElement(Replans)));
    act(() => { window.dispatchEvent(new Event(SELECTION_CHANGED)); });
    expect(askPlan).not.toHaveBeenCalled();
  });
});

const card: ModelCard = {
  id: "m", name: "M", engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [], params: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: true },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 2048 * 2048 },
};

describe("a planned time measured on pictures that started otherwise", () => {
  const planned = (source: Planned["time_source"]) => vi.spyOn(art, "plan").mockResolvedValue({
    recipe: { model: "m", operation: "create", prompt: "a sea", width: 1024, height: 1024 },
    plan: { fit: "fits", vram_bytes: 0, ram_bytes: 0, seconds: 11, strategy: "" },
    problems: [], time_source: source, time_stale: false,
  } as unknown as Planned);

  it("is marked on the plan line and not given to the queue's estimate", async () => {
    planned("measured_other_start");
    const sent: { planned?: number | null }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const recipe = JSON.parse(String(init.body)) as object;
      sent.push(recipe);
      return new Response(JSON.stringify({ id: "n", recipe, units: [] }), { status: 200 });
    });
    useCreate.setState({ models: [card], modelId: "m", prompt: "a sea" });
    await useCreate.getState().askPlan();
    const plan = useCreate.getState().plan;
    expect(plan).toMatchObject({ state: "ok", seconds: 11, otherStart: true });
    await useCreate.getState().press();
    expect(useCreate.getState().tasks[0]?.planned).toBeNull();
    vi.unstubAllGlobals();
  });

  it("keeps a time measured on pictures that start as this one", async () => {
    planned("measured");
    useCreate.setState({ models: [card], modelId: "m", prompt: "a sea" });
    await useCreate.getState().askPlan();
    expect(useCreate.getState().plan).toMatchObject({ state: "ok", seconds: 11, otherStart: false });
  });
});

describe("a quantization a person chose", () => {
  const memory = {
    rules: { mode: "auto", reserve_bytes: 2 * 1024 ** 3, limit_bytes: null, idle: 600, pin: false, weights: "quant" },
    limits: { vram_reserve_mb: [512, 8192], vram_limit_mb: [2048, 49152], idle_unload_seconds: [60, 86400] },
    cards: [], ram: { total_bytes: 64 * 1024 ** 3, free_bytes: 32 * 1024 ** 3 }, budget: { card_bytes: null, ram_bytes: 30 * 1024 ** 3 },
    status: { busy: false, loaded: null }, driver: null, measures: [], last_run: null,
    quants: [{ family: "qwen-image-21-turbo", name: "Qwen-Image 2.1 Turbo", quant: "Q4_K_S", in_use: true }],
  } as unknown as MemoryStatus;

  it("is shown in the memory settings with a way back to automatic", async () => {
    vi.spyOn(art, "memory").mockResolvedValue(memory);
    vi.spyOn(art, "models").mockResolvedValue([]);
    const set = vi.spyOn(api, "setSelection").mockResolvedValue({} as Awaited<ReturnType<typeof api.setSelection>>);
    await act(async () => root.render(createElement(MemorySection)));
    const row = host.querySelector<HTMLElement>('[data-quant="qwen-image-21-turbo"]');
    expect(row?.textContent).toContain("Qwen-Image 2.1 Turbo · Q4_K_S");
    await act(async () => row?.querySelector("button")?.click());
    expect(set).toHaveBeenCalledWith("quant.qwen-image-21-turbo", "auto");
  });

  it("has a palette command that sets it back to automatic", () => {
    expect(quantCommands(memory.quants)).toEqual([{
      id: "memory-quant-auto-qwen-image-21-turbo",
      model: "Qwen-Image 2.1 Turbo",
      quant: "Q4_K_S",
      setting: { key: "quant.qwen-image-21-turbo", value: "auto" },
    }]);
    expect(quantCommands([])).toEqual([]);
  });
});
