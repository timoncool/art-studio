import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lostAfter, MISSES_TO_LOSE } from "../src/lib/serviceWatch";
import { SECTION_LABEL, SETTINGS_SECTIONS } from "../src/lib/settingsNav";
import { dropUnsaved, hasUnsaved } from "../src/lib/unsaved";
import { ApiError } from "../src/lib/api";
import { shown } from "../src/lib/errorText";
import { checkOutcome, type UpdatesView } from "../src/lib/shell";
import { headerLevel, inMenu, NARROW_BELOW, placeOf } from "../src/lib/headerLevels";

const en = JSON.parse(readFileSync(join(import.meta.dirname, "..", "src", "locales", "en.json"), "utf8")) as Record<string, unknown>;
const text = (key: string): unknown => key.split(".").reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), en);

describe("the header at the narrowest widths", () => {
  it("moves the news and keyboard shortcuts into the same overflow as Help and Settings", () => {
    expect(headerLevel(NARROW_BELOW)).toBe("tight");
    const level = headerLevel(NARROW_BELOW - 1);
    expect(level).toBe("narrow");
    expect(inMenu(level)).toEqual(["news", "shortcuts", "help", "settings"]);
    expect(placeOf(level, "layouts")).toBe("icon");
    expect(placeOf(level, "monitor")).toBe("icon");
  });
});

describe("the service watch", () => {
  it("loses the service only after several misses in a row, and an answer starts the count again", () => {
    let state = { misses: 0, lost: false };
    state = lostAfter(state.misses, false);
    expect(state.lost).toBe(false);
    state = lostAfter(state.misses, true);
    expect(state).toEqual({ misses: 0, lost: false });
    for (let n = 1; n < MISSES_TO_LOSE; n++) state = lostAfter(state.misses, false);
    expect(state.lost).toBe(false);
    state = lostAfter(state.misses, false);
    expect(state.lost).toBe(true);
  });
});

describe("the sections of the settings", () => {
  it("name every section, the engines among them, with words that exist", () => {
    expect(SETTINGS_SECTIONS).toContain("engines");
    for (const section of SETTINGS_SECTIONS) {
      for (const key of SECTION_LABEL[section]) expect(typeof text(key), key).toBe("string");
    }
  });
});

describe("the edits not saved yet", () => {
  it("are none until a part of the settings reports one, and dropping forgets them", () => {
    expect(hasUnsaved()).toBe(false);
    dropUnsaved();
    expect(hasUnsaved()).toBe(false);
  });
});

describe("an error as the window shows it", () => {
  it("keeps the service's words and its code apart, so the code goes in brackets after the words", () => {
    expect(shown(new ApiError("engine_in_use", "Close the studio, start it again and update before the first picture."))).toEqual({ text: "Close the studio, start it again and update before the first picture.", code: "engine_in_use" });
    expect(shown(new ApiError("offline", ""))).toEqual({ text: "offline", code: "offline" });
    expect(shown(new Error("network down"))).toEqual({ text: "network down", code: null });
    expect(text("shell.problem.code")).toBe("({{code}})");
    for (const key of ["shell.problem.retry", "shell.problem.engines", "shell.problem.network", "shell.machine.cancelled", "shell.machine.failed", "shell.machine.again"]) expect(typeof text(key)).toBe("string");
  });
});

describe("a check for updates the window asked", () => {
  const view = (round: number, state: UpdatesView["check"]["state"], program: UpdatesView["program"] = null): UpdatesView => ({
    current: "1.0.0", checked: state === "done", check: { round, state }, program, engines: [], whats_new: null, progress: { state: "idle" },
  });
  const offer = { version: "1.1.0", notes: null, in_place: true, postponed: true };

  it("runs until its own round ends, then says the version is the latest or shows what it found", () => {
    expect(checkOutcome(3, null)).toBe("checking");
    expect(checkOutcome(3, view(2, "done"))).toBe("checking");
    expect(checkOutcome(3, view(3, "checking"))).toBe("checking");
    expect(checkOutcome(3, view(3, "done"))).toBe("latest");
    expect(checkOutcome(3, view(3, "done", offer))).toBe("found");
    expect(checkOutcome(3, view(3, "failed"))).toBe("failed");
    expect(text("shell.update.latest")).toContain("{{version}}");
    expect(typeof text("shell.update.checking")).toBe("string");
  });

  it("never reads an older round as the answer, takes a later one as fresher, and shows a check an agent asked as running", () => {
    expect(checkOutcome(null, view(2, "done"))).toBeNull();
    expect(checkOutcome(2, view(3, "done"))).toBe("latest");
    expect(checkOutcome(2, view(3, "failed"))).toBe("failed");
    expect(checkOutcome(null, view(4, "checking"))).toBe("checking");
    expect(checkOutcome(null, null)).toBeNull();
  });
});
