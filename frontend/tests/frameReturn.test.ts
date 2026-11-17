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

describe("the card memory peak of a run", () => {
  it("starts with a run, keeps the highest reading, and holds it after the run until the next one", async () => {
    const { nextPeak } = await import("../src/lib/runPeak");
    expect(nextPeak(null, false, 5)).toBeNull();
    let peak = nextPeak(null, true, 4);
    expect(peak).toEqual({ running: true, bytes: 4 });
    peak = nextPeak(peak, true, 9);
    peak = nextPeak(peak, true, 6);
    expect(peak).toEqual({ running: true, bytes: 9 });
    peak = nextPeak(peak, false, 2);
    expect(peak).toEqual({ running: false, bytes: 9 });
    expect(nextPeak(peak, false, 12)).toEqual({ running: false, bytes: 9 });
    expect(nextPeak(peak, true, 3)).toEqual({ running: true, bytes: 3 });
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
