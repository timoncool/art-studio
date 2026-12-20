import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCreate } from "../src/components/create/createStore";
import MemorySection from "../src/components/settings/MemorySection";
import MemoryPin from "../src/components/shell/MemoryPin";
import { failureOf } from "../src/components/shell/memoryPinLogic";
import { api, ApiError } from "../src/lib/api";
import { art, ArtError, type MemoryStatus, type ModelCard } from "../src/lib/art";
import { useAllCommands, type Command } from "../src/lib/commands";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const palette: { commands: Command[] } = { commands: [] };

function Palette() {
  const all = useAllCommands();
  useEffect(() => { palette.commands = all; });
  return null;
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const memory = {
  rules: { mode: "auto", reserve_bytes: 2 * 1024 ** 3, limit_bytes: null, idle: 600, pin: false, weights: "quant" },
  limits: { vram_reserve_mb: [512, 8192], vram_limit_mb: [2048, 49152], idle_unload_seconds: [60, 86400] },
  cards: [], ram: { total_bytes: 64 * 1024 ** 3, free_bytes: 32 * 1024 ** 3 }, budget: { card_bytes: null, ram_bytes: 30 * 1024 ** 3 },
  status: { busy: false, loaded: { engine: "sdcpp", set: "krea", family: "krea2-turbo", vram_bytes: 7 * 1024 ** 3, idle_seconds: 0, pinned: false, unloads_in_seconds: 600 } },
  driver: null, measures: [], last_run: null, quants: [],
} as unknown as MemoryStatus;

const krea = { id: "krea", name: "Krea 2 Turbo" } as ModelCard;

async function shown() {
  await act(async () => root.render(createElement("div", null, createElement(Palette), createElement(MemoryPin))));
}

describe("the loaded model in the header", () => {
  it("is shown at every width: the pin is never hidden by the window's size", async () => {
    vi.spyOn(art, "memory").mockResolvedValue(memory);
    vi.spyOn(art, "models").mockResolvedValue([krea]);
    await shown();
    const pin = host.querySelector<HTMLButtonElement>("button[aria-pressed]");
    expect(pin).not.toBeNull();
    for (let node: HTMLElement | null = pin; node && node !== host; node = node.parentElement) {
      expect(node.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    }
  });

  it("puts the calibration of the loaded model into the palette on every screen", async () => {
    vi.spyOn(art, "memory").mockResolvedValue(memory);
    vi.spyOn(art, "models").mockResolvedValue([krea]);
    const calibrate = vi.spyOn(art, "calibrate").mockResolvedValue(memory);
    await shown();
    const command = palette.commands.find((one) => one.id === "memory-calibrate-loaded");
    expect(command?.label).toContain("Krea 2 Turbo");
    await act(async () => command?.run());
    expect(calibrate).toHaveBeenCalledWith("krea");
  });

  it("with no model loaded, offers the model the Create form has chosen", async () => {
    const idle = { ...memory, status: { busy: false, loaded: null } } as MemoryStatus;
    vi.spyOn(art, "memory").mockResolvedValue(idle);
    const calibrate = vi.spyOn(art, "calibrate").mockResolvedValue(idle);
    useCreate.setState({ models: [{ ...krea, place: "local", unavailable: null }], modelId: "krea" });
    await shown();
    const command = palette.commands.find((one) => one.id === "memory-calibrate-loaded");
    expect(command?.label).toContain("Krea 2 Turbo");
    await act(async () => command?.run());
    expect(calibrate).toHaveBeenCalledWith("krea");
    useCreate.setState(useCreate.getInitialState(), true);
  });

  it("says why a calibration failed, with its code and a button that tries again", async () => {
    vi.spyOn(art, "memory").mockResolvedValue(memory);
    vi.spyOn(art, "models").mockResolvedValue([krea]);
    const calibrate = vi.spyOn(art, "calibrate").mockRejectedValue(new ArtError("out_of_memory", "the card ran out", {}));
    await shown();
    await act(async () => palette.commands.find((one) => one.id === "memory-calibrate-loaded")?.run());
    const alert = host.querySelector<HTMLElement>("[role=alert]");
    expect(alert?.textContent).toContain("the card ran out");
    expect(alert?.textContent).toContain("(out_of_memory)");
    await act(async () => alert?.querySelector("button")?.click());
    expect(calibrate).toHaveBeenCalledTimes(2);
  });

  it("says in its own words which setting was refused: the memory mode, the quantization", async () => {
    const chosen = { ...memory, quants: [{ family: "qwen-image-21-turbo", name: "Qwen-Image 2.1 Turbo", quant: "Q4_K_S", in_use: true }] } as MemoryStatus;
    vi.spyOn(art, "memory").mockResolvedValue(chosen);
    vi.spyOn(art, "models").mockResolvedValue([krea]);
    const set = vi.spyOn(api, "setSelection").mockRejectedValue(new ApiError("bad_value", "the service refused it"));
    await shown();

    await act(async () => palette.commands.find((one) => one.id === "memory-mode-ram")?.run());
    const mode = host.querySelector<HTMLElement>("[role=alert]");
    expect(mode?.textContent).toContain("The memory mode did not change to “Use the computer's memory”: the service refused it.");
    expect(mode?.textContent).toContain("(bad_value)");
    expect(mode?.textContent).not.toContain("pin");
    await act(async () => mode?.querySelector("button")?.click());
    expect(set).toHaveBeenLastCalledWith("memory_mode", "ram");

    await act(async () => palette.commands.find((one) => one.id === "memory-quant-auto-qwen-image-21-turbo")?.run());
    const quant = host.querySelector<HTMLElement>("[role=alert]");
    expect(quant?.textContent).toContain("The quantization of Qwen-Image 2.1 Turbo was not set back to automatic: the service refused it. It stays Q4_K_S");
    expect(quant?.textContent).toContain("(bad_value)");
    expect(quant?.textContent).not.toContain("pin");
    expect(quant?.textContent).not.toContain("memory mode");
    await act(async () => quant?.querySelector("button")?.click());
    expect(set).toHaveBeenLastCalledWith("quant.qwen-image-21-turbo", "auto");

    await act(async () => palette.commands.find((one) => one.id === "memory-pin")?.run());
    expect(host.querySelector<HTMLElement>("[role=alert]")?.textContent).toContain("The pin was not changed: the service refused it.");
  });

  it("offers to read the memory again when it cannot be read", async () => {
    const read = vi.spyOn(art, "memory").mockRejectedValue(new TypeError("Failed to fetch"));
    await shown();
    const alert = host.querySelector<HTMLElement>("[role=alert]");
    expect(alert?.textContent).toContain("(network)");
    const before = read.mock.calls.length;
    await act(async () => alert?.querySelector("button")?.click());
    expect(read.mock.calls.length).toBe(before + 1);
  });
});

describe("idle memory policy", () => {
  it.each([[0, "queue"], [null, "0"], [600, "600"]] as const)("keeps idle=%s distinct from the other retention options", async (idle, value) => {
    vi.spyOn(art, "models").mockResolvedValue([]);
    vi.spyOn(art, "memory").mockResolvedValue({ ...memory, rules: { ...memory.rules, idle } });
    await act(async () => root.render(createElement(MemorySection)));
    const choice = host.querySelector<HTMLOptionElement>('option[value="queue"]')?.closest("select");
    expect(choice?.value).toBe(value);
    expect(choice?.querySelector('option[value="0"]')).not.toBeNull();
  });
});

describe("a failure in the memory settings", () => {
  it("says what failed with its code, and the button asks the same again", async () => {
    vi.spyOn(art, "models").mockResolvedValue([]);
    const read = vi.spyOn(art, "memory").mockRejectedValue(new ArtError("memory_unreadable", "the driver did not answer", {}));
    await act(async () => root.render(createElement(MemorySection)));
    const alert = host.querySelector<HTMLElement>("[role=alert]");
    expect(alert?.textContent).toContain("the driver did not answer");
    expect(alert?.textContent).toContain("(memory_unreadable)");
    read.mockResolvedValue(memory);
    await act(async () => alert?.querySelector("button")?.click());
    expect(host.querySelector("[role=alert]")).toBeNull();
  });
});

describe("the code of a refusal", () => {
  it("is the route's own code, else the network's", () => {
    expect(failureOf(new ArtError("engines_busy", "busy", {}))).toEqual({ reason: "busy", code: "engines_busy" });
    expect(failureOf(new ApiError("bad_value", "no such mode"))).toEqual({ reason: "no such mode", code: "bad_value" });
    expect(failureOf(new TypeError("Failed to fetch")).code).toBe("network");
    expect(failureOf(new Error("409 refused")).code).toBe("request_failed");
  });
});
