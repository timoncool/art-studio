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
    expect(peak).toEqual({ running: true, since: 1000, bytes: null });
    peak = nextPeak(peak, true, 1004, [earlier, { at: 1003, peak_vram_bytes: 9 }]);
    expect(peak).toEqual({ running: true, since: 1000, bytes: 9 });
    peak = nextPeak(peak, true, 1008, [earlier, { at: 1003, peak_vram_bytes: 9 }, { at: 1007, peak_vram_bytes: 6 }]);
    expect(peak?.bytes).toBe(9);
  });

  it("keeps reading an ended run until its last picture is kept, then holds it until the next run", async () => {
    const { nextPeak, wantsTimings } = await import("../src/lib/runPeak");
    let peak = nextPeak(null, true, 1000, [earlier]);
    peak = nextPeak(peak, false, 1005, [earlier]);
    expect(peak).toEqual({ running: false, since: 1000, bytes: null });
    expect(wantsTimings(peak, false)).toBe(true);
    peak = nextPeak(peak, false, 1006, [earlier, { at: 1005, peak_vram_bytes: 12 }]);
    expect(peak).toEqual({ running: false, since: 1000, bytes: 12 });
    expect(nextPeak(peak, true, 1020, [earlier, { at: 1005, peak_vram_bytes: 12 }])).toEqual({ running: true, since: 1020, bytes: null });
    expect(wantsTimings(null, false)).toBe(false);
  });

  it("shows no peak for pictures that did not run on the card", async () => {
    const { nextPeak, peakSince } = await import("../src/lib/runPeak");
    const cloud = [{ at: 1003, peak_vram_bytes: null }, { at: 1004 }];
    expect(peakSince(cloud, 1000)).toBeNull();
    expect(nextPeak(nextPeak(null, true, 1000, []), false, 1005, cloud)?.bytes).toBeNull();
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
