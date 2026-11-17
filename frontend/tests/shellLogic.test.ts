import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lostAfter, MISSES_TO_LOSE } from "../src/lib/serviceWatch";
import { SECTION_LABEL, SETTINGS_SECTIONS } from "../src/lib/settingsNav";
import { dropUnsaved, hasUnsaved } from "../src/lib/unsaved";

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
