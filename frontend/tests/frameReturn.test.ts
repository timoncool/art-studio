import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Music } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("fetch", () => new Promise(() => {}));

const { RETURN_TO_TASK, followReturnToTask } = await import("../src/lib/frame");
const { default: SettingSwitch } = await import("../src/components/settings/SettingSwitch");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

describe("the window brought back by a second launch", () => {
  it("shows the place of the work the shell names, and stops listening when asked", () => {
    const shown = vi.fn();
    const stop = followReturnToTask(shown);
    window.dispatchEvent(new CustomEvent(RETURN_TO_TASK, { detail: "queue" }));
    window.dispatchEvent(new CustomEvent(RETURN_TO_TASK, { detail: "models" }));
    expect(shown.mock.calls).toEqual([["queue"], ["models"]]);
    stop();
    window.dispatchEvent(new CustomEvent(RETURN_TO_TASK, { detail: "queue" }));
    expect(shown).toHaveBeenCalledTimes(2);
  });

  it("says so instead of guessing when the shell names no known place", () => {
    const shown = vi.fn();
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const stop = followReturnToTask(shown);
    window.dispatchEvent(new Event(RETURN_TO_TASK));
    window.dispatchEvent(new CustomEvent(RETURN_TO_TASK, { detail: "gallery" }));
    stop();
    expect(shown).not.toHaveBeenCalled();
    expect(said).toHaveBeenCalledTimes(2);
    said.mockRestore();
  });

  it("knows every place the shell can name", () => {
    const shell = readFileSync(join(__dirname, "../../desktop/src-tauri/src/lib.rs"), "utf8");
    expect(shell).toContain(`Work::Queue => "queue"`);
    expect(shell).toContain(`Work::Download => "models"`);
  });

  it("listens to the very event the desktop shell sends", () => {
    const shell = readFileSync(join(__dirname, "../../desktop/src-tauri/src/lib.rs"), "utf8");
    expect(shell).toContain(`const RETURN_TO_TASK: &str = "${RETURN_TO_TASK}";`);
  });
});

describe("the studio's card memory peak of a run", () => {
  const earlier = { at: 990, peak_vram_bytes: 50 };

  it("takes the service's own peaks of the run's pictures, the highest of a batch, and ignores an earlier run's", async () => {
    const { nextPeak } = await import("../src/lib/runPeak");
    expect(nextPeak(null, false, 1000, [earlier])).toBeNull();
    let peak = nextPeak(null, true, 1000.6, [earlier]);
    expect(peak).toEqual({ running: true, since: 1000, bytes: null, idleReads: 0 });
    peak = nextPeak(peak, true, 1004, [earlier, { at: 1003, peak_vram_bytes: 9 }]);
    expect(peak).toEqual({ running: true, since: 1000, bytes: 9, idleReads: 0 });
    peak = nextPeak(peak, true, 1008, [earlier, { at: 1003, peak_vram_bytes: 9 }, { at: 1007, peak_vram_bytes: 6 }]);
    expect(peak?.bytes).toBe(9);
  });

  it("keeps reading an ended run until its last picture is kept, then holds it until the next run", async () => {
    const { nextPeak, wantsTimings } = await import("../src/lib/runPeak");
    let peak = nextPeak(null, true, 1000, [earlier]);
    peak = nextPeak(peak, false, 1005, [earlier]);
    expect(peak).toEqual({ running: false, since: 1000, bytes: null, idleReads: 1 });
    expect(wantsTimings(peak, false)).toBe(true);
    peak = nextPeak(peak, false, 1006, [earlier, { at: 1005, peak_vram_bytes: 12 }]);
    expect(peak).toEqual({ running: false, since: 1000, bytes: 12, idleReads: 2 });
    peak = nextPeak(peak, false, 1007, null);
    expect(nextPeak(peak, true, 1020, [earlier, { at: 1005, peak_vram_bytes: 12 }])).toEqual({ running: true, since: 1020, bytes: null, idleReads: 0 });
    expect(wantsTimings(null, false)).toBe(false);
  });

  it("keeps one run across the moment the engines are idle between the pictures of a batch", async () => {
    const { nextPeak } = await import("../src/lib/runPeak");
    const steps = [earlier, { at: 1003, peak_vram_bytes: 14 }];
    let peak = nextPeak(null, true, 1000, [earlier]);
    peak = nextPeak(peak, true, 1003, steps);
    peak = nextPeak(peak, false, 1004, steps);
    peak = nextPeak(peak, true, 1005, steps);
    expect(peak).toEqual({ running: true, since: 1000, bytes: 14, idleReads: 0 });
    peak = nextPeak(peak, true, 1009, [...steps, { at: 1008, peak_vram_bytes: 11 }]);
    expect(peak).toEqual({ running: true, since: 1000, bytes: 14, idleReads: 0 });
  });

  it("stops asking the service a few readings after a run ended and keeps the peak it found", async () => {
    const { nextPeak, wantsTimings, SETTLE_READS } = await import("../src/lib/runPeak");
    const kept = [earlier, { at: 1003, peak_vram_bytes: 9 }];
    let peak = nextPeak(null, true, 1000, kept);
    let asked = 0;
    for (let reading = 0; reading < SETTLE_READS + 5; reading++) {
      const steps = wantsTimings(peak, false) ? (asked++, kept) : null;
      peak = nextPeak(peak, false, 1005 + reading, steps);
    }
    expect(asked).toBe(SETTLE_READS);
    expect(wantsTimings(peak, false)).toBe(false);
    expect(peak).toMatchObject({ running: false, since: 1000, bytes: 9 });
    expect(wantsTimings(peak, true)).toBe(true);
  });

  it("stops asking after a run whose pictures never ran on the card, and shows no peak", async () => {
    const { nextPeak, peakSince, wantsTimings, SETTLE_READS } = await import("../src/lib/runPeak");
    const cloud = [{ at: 1003, peak_vram_bytes: null }, { at: 1004 }];
    expect(peakSince(cloud, 1000)).toBeNull();
    let peak = nextPeak(null, true, 1000, []);
    for (let reading = 0; reading < SETTLE_READS; reading++) peak = nextPeak(peak, false, 1005 + reading, wantsTimings(peak, false) ? cloud : null);
    expect(peak?.bytes).toBeNull();
    expect(wantsTimings(peak, false)).toBe(false);
  });
});

describe("a settings row", () => {
  it("puts a “?” with its tip beside the label, and none when it has no tip", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const row = (tip?: string) => createElement(SettingSwitch, { icon: Music, label: "Sounds", hint: "A short sound", tip, on: false, onToggle: () => {} });
    await act(async () => root!.render(createElement("div", null, row("Three tones"))));
    expect(document.querySelector('[role="button"][aria-label="Three tones"]')).not.toBeNull();
    const labelledBy = document.querySelector('[role="switch"]')!.getAttribute("aria-labelledby")!;
    expect(document.getElementById(labelledBy)?.textContent).toBe("Sounds");
    await act(async () => root!.render(createElement("div", null, row())));
    expect(document.querySelector('[role="button"][aria-label]')).toBeNull();
  });
});
