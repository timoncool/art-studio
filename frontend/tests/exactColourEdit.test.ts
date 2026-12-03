import { describe, expect, it } from "vitest";
import { parseColourHint } from "../src/components/canvas/region/colourHint";

describe("parseColourHint", () => {
  it("parses mixed-case ASCII hex for an active selection without changing the draft", () => {
    const draft = Object.freeze({ hex: "#1a00FF", target: "selection" });
    expect(parseColourHint(draft, true)).toEqual({
      ok: true, hint: { target: "selection", rgb: [26, 0, 255] },
    });
    expect(draft).toEqual({ hex: "#1a00FF", target: "selection" });
  });

  it.each([false, true])("preserves explicit background with active selection=%s", (hasSelection) => {
    expect(parseColourHint({ hex: "#1a00FF", target: "background" }, hasSelection)).toEqual({
      ok: true, hint: { target: "background", rgb: [26, 0, 255] },
    });
  });

  it.each([undefined, null, "", "whole"])("rejects an unspecified or unsupported target: %s", (target) => {
    expect(parseColourHint({ hex: "#1a00FF", target }, true)).toEqual({
      ok: false, reason: "missingTarget",
    });
  });

  it("rejects selection without an active nonempty selection", () => {
    expect(parseColourHint({ hex: "#1a00FF", target: "selection" }, false)).toEqual({
      ok: false, reason: "emptySelection",
    });
  });

  it.each(["", "1a00FF", "#1aF", "#1a00FF80", "#1a00FG", " #1a00FF", "#1a00FF\n", "#１a００FF"])(
    "rejects non-exact ASCII hex: %j",
    (hex) => {
      expect(parseColourHint({ hex, target: "background" }, false)).toEqual({
        ok: false, reason: "invalidHex",
      });
    },
  );
});
