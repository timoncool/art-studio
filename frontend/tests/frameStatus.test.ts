// @vitest-environment happy-dom
import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import ResourceMonitor from "../src/components/ResourceMonitor";
import { api, type HwSnapshot } from "../src/lib/api";
import { chipsOf, type StatusFacts } from "../src/lib/statusChips";
import { COMPACT_BELOW, RAIL_ICONS_BELOW, TIGHT_BELOW, headerLevel, inMenu, placeOf, railShowsWords } from "../src/lib/headerLevels";
import { HELP_TOPICS, searchHelp } from "../src/lib/helpTopics";
import en from "../src/locales/en.json";

const quiet: StatusFacts = { online: true, device: "gpu", runMode: "local", loaded: null, queue: { waiting: 0, paused: false }, unseenErrors: 0 };
const ids = (facts: StatusFacts) => chipsOf(facts).map((chip) => chip.id);

describe("the chips of the status line", () => {
  it("say only the device when nothing is going on, the automatic choice too", () => {
    expect(chipsOf(quiet)).toEqual([{ id: "device", tone: "plain", name: "GPU (CUDA)" }]);
    expect(chipsOf({ ...quiet, device: "auto" })).toEqual([{ id: "device", tone: "plain", key: "settings.auto" }]);
    expect(chipsOf({ ...quiet, device: "vulkan" })[0]).toEqual({ id: "device", tone: "plain", name: "Vulkan" });
    expect(chipsOf({ ...quiet, device: "cpu" })[0]).toEqual({ id: "device", tone: "plain", name: "CPU" });
    expect(chipsOf({ ...quiet, device: null, runMode: null })).toEqual([]);
  });

  it("say the run mode beside the device when pictures may go to the cloud", () => {
    expect(chipsOf({ ...quiet, device: "auto", runMode: "cloud" })).toEqual([
      { id: "device", tone: "plain", key: "settings.auto" }, { id: "runMode", tone: "plain", key: "frame.chip.cloud" },
    ]);
    expect(chipsOf({ ...quiet, runMode: "mixed" })[1]).toEqual({ id: "runMode", tone: "plain", key: "frame.chip.mixed" });
    expect(ids({ ...quiet, runMode: "local" })).toEqual(["device"]);
    expect(en.frame.chip.cloud).toBe("cloud");
  });

  it("say a lost connection and nothing else", () => {
    expect(chipsOf({ ...quiet, online: false, loaded: { name: "FLUX", vramBytes: 1 }, unseenErrors: 3 })).toEqual([{ id: "connection", tone: "bad", key: "frame.chip.offline", action: "retry" }]);
  });

  it("name the model in memory, with the card memory it takes when the engine tells it", () => {
    expect(chipsOf({ ...quiet, loaded: { name: "FLUX.3 Klein", vramBytes: 6.5 * 1024 ** 3 } })[1]).toEqual({ id: "model", tone: "plain", name: "FLUX.3 Klein", gb: "6.5" });
    expect(chipsOf({ ...quiet, loaded: { name: "FLUX.3 Klein", vramBytes: null } })[1]).toEqual({ id: "model", tone: "plain", name: "FLUX.3 Klein" });
  });

  it("show the queue while something waits or it is paused, and lead to it", () => {
    expect(ids(quiet)).not.toContain("queue");
    expect(chipsOf({ ...quiet, queue: { waiting: 3, paused: false } })[1]).toEqual({ id: "queue", tone: "work", key: "frame.chip.queue", values: { count: 3 }, action: "queue" });
    expect(chipsOf({ ...quiet, queue: { waiting: 2, paused: true } })[1]).toEqual({ id: "queue", tone: "warn", key: "frame.chip.queuePaused", values: { count: 2 }, action: "queue" });
    expect(chipsOf({ ...quiet, queue: { waiting: 0, paused: true } }).map((chip) => chip.id)).not.toContain("queue");
    expect(ids({ ...quiet, queue: null })).toEqual(["device"]);
  });

  it("count unseen errors and lead to the journal", () => {
    expect(chipsOf({ ...quiet, unseenErrors: 2 }).at(-1)).toEqual({ id: "notices", tone: "warn", key: "frame.chip.notices", values: { count: 2 }, action: "journal" });
  });

  it("give the gallery and the autosave a chip only when something reports them", () => {
    expect(ids(quiet)).toEqual(["device"]);
    expect(ids({ ...quiet, gallery: 12, autosave: "saving" })).toEqual(["device", "gallery", "autosave"]);
    expect(chipsOf({ ...quiet, autosave: "failed" }).at(-1)?.tone).toBe("bad");
    expect(chipsOf({ ...quiet, autosave: "saved" }).at(-1)?.key).toBe("frame.chip.saved");
  });

  it("keep one order: device, run mode, model, queue, gallery, autosave, notices", () => {
    expect(ids({ online: true, device: "gpu", runMode: "cloud", loaded: { name: "m", vramBytes: null }, queue: { waiting: 1, paused: false }, unseenErrors: 1, autosave: "saved", gallery: 0 }))
      .toEqual(["device", "runMode", "model", "queue", "gallery", "autosave", "notices"]);
  });
});

describe("the resource meter", () => {
  it("distinguishes measured zero and a missing counter, and retains the last reading while a poll is hung", async () => {
    const snapshot: HwSnapshot = {
      gpuName: "Synthetic GPU", gpuUtilization: 0, temperature: 0,
      totalVram: 8 * 1024 ** 3, usedVram: 0, freeVram: 8 * 1024 ** 3,
      powerDraw: 0, powerLimit: 0, totalRam: 0, usedRam: 0, processRam: 0, message: "",
    };
    const hung = new Promise<HwSnapshot>(() => {});
    const i18n = createInstance();
    await i18n.init({ resources: { en: { translation: en } }, lng: "en" });
    const host = document.createElement("header");
    const dock = document.createElement("div");
    dock.id = "dock-slot";
    host.append(dock);
    document.body.append(host);
    const root = createRoot(host.appendChild(document.createElement("div")));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ loaded: { busy: false } })));
    vi.useFakeTimers();
    const read = vi.spyOn(api, "hwSnapshot")
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce({ ...snapshot, gpuUtilization: 42, totalVram: 0 })
      .mockReturnValue(hung);
    const label = () => dock.querySelector("button")?.getAttribute("aria-label");
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    try {
      await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(ResourceMonitor))));
      expect(label()).toBe("Resources: GPU 0% · VRAM 0.0 GB / 8.0 GB");

      await tick(1000);
      expect(label()).toBe("Resources: GPU 42%");

      await tick(3000);
      expect(read).toHaveBeenCalledTimes(3);
      expect(label()).toBe("Resources: GPU 42%");
    } finally {
      await act(async () => root.unmount());
      host.remove();
      read.mockRestore();
      vi.useRealTimers();
      vi.unstubAllGlobals();
      localStorage.removeItem("fl:monitor:on");
      localStorage.removeItem("fl:monitor:pos");
    }
  });
});

describe("the header by width", () => {
  it("changes level exactly at its two widths", () => {
    expect(headerLevel(COMPACT_BELOW)).toBe("full");
    expect(headerLevel(COMPACT_BELOW - 1)).toBe("compact");
    expect(headerLevel(TIGHT_BELOW)).toBe("compact");
    expect(headerLevel(TIGHT_BELOW - 1)).toBe("tight");
    expect(headerLevel(1600)).toBe("full");
    expect(headerLevel(640)).toBe("tight");
  });

  it("is compact at the smallest window once the interface is scaled up", () => {
    expect(headerLevel(1280 / 1.5)).toBe("tight");
    expect(headerLevel(1280 / 1.1)).toBe("compact");
  });

  it("turns words into icons first and moves the rare items into the menu last", () => {
    expect(placeOf("full", "layouts")).toBe("words");
    expect(placeOf("compact", "layouts")).toBe("icon");
    expect(placeOf("compact", "version")).toBeNull();
    expect(inMenu("full")).toEqual([]);
    expect(inMenu("compact")).toEqual([]);
    expect(inMenu("tight")).toEqual(["help", "settings"]);
    expect(placeOf("tight", "monitor")).toBe("icon");
  });

  it("shows the rail's words from 1440 px unless a person chose", () => {
    expect(railShowsWords(RAIL_ICONS_BELOW, "auto")).toBe(true);
    expect(railShowsWords(RAIL_ICONS_BELOW - 1, "auto")).toBe(false);
    expect(railShowsWords(1280, "words")).toBe(true);
    expect(railShowsWords(1920, "icons")).toBe(false);
  });
});

describe("the help's search", () => {
  const read = (key: string): string => key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], en) as string;
  const entries = HELP_TOPICS.map((topic) => ({ id: topic.id, title: read(topic.title), text: topic.parts.map((part) => `${"head" in part ? read(part.head) : ""} ${read(part.text)}`).join(" ") }));
  const found = (query: string) => searchHelp(entries, query).map((entry) => entry.id);

  it("has a text for every part of every topic", () => {
    for (const entry of entries) {
      expect(entry.title, entry.id).toBeTruthy();
      expect(entry.text.trim().length, entry.id).toBeGreaterThan(40);
    }
  });

  it("gives every topic for an empty query", () => {
    expect(found("  ")).toEqual(HELP_TOPICS.map((topic) => topic.id));
  });

  it("finds a topic by any word of its text, whatever the case", () => {
    expect(found("NVIDIA-SMI")).toEqual(["memory"]);
    expect(found("driver")).toEqual(["symptoms"]);
    expect(found("xyzzy")).toEqual([]);
  });

  it("needs every word and puts a title match first", () => {
    expect(found("layout dot")).toEqual(["panels"]);
    expect(found("memory")[0]).toBe("memory");
    expect(found("memory")).toContain("symptoms");
  });

  it("carries the symptom guide and the hardware record", () => {
    expect(HELP_TOPICS.find((topic) => topic.id === "symptoms")?.parts).toHaveLength(4);
    expect(HELP_TOPICS.some((topic) => topic.id === "hardware")).toBe(true);
  });
});
