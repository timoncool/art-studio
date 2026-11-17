import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lostAfter, MISSES_TO_LOSE } from "../src/lib/serviceWatch";
import { SECTION_LABEL, SETTINGS_SECTIONS } from "../src/lib/settingsNav";
import { dropUnsaved, hasUnsaved } from "../src/lib/unsaved";
import { ApiError } from "../src/lib/api";
import { shown } from "../src/lib/errorText";

const en = JSON.parse(readFileSync(join(import.meta.dirname, "..", "src", "locales", "en.json"), "utf8")) as Record<string, unknown>;
const text = (key: string): unknown => key.split(".").reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), en);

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
