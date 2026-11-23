import { describe, expect, it } from "vitest";
import { ArtError } from "../src/lib/art";
import { countBadge, errorRange, faultOf, fixOf, inField, marked, refusesText, slices, styleWords, usesSyntax, utf16At } from "../src/components/create/prompt/faults";

describe("when the service has anything to check", () => {
  it("asks only for a text with syntax or with styles", () => {
    expect(usesSyntax("a red kite", [])).toBe(false);
    expect(usesSyntax("a {red|blue} kite", [])).toBe(true);
    expect(usesSyntax("a __color__ kite", [])).toBe(true);
    expect(usesSyntax("${x=1}", [])).toBe(true);
    expect(usesSyntax(String.raw`a \{ kite`, [])).toBe(true);
    expect(usesSyntax("a red kite", ["ink"])).toBe(true);
    expect(usesSyntax("snake_case word", [])).toBe(false);
  });
});

describe("a refusal of the text", () => {
  it("keeps the position the service names", () => {
    const refusal = new ArtError("prompt_unclosed", "The brace is not closed", {}, { position: 7, line: 1, column: 8 });
    expect(faultOf(refusal)).toEqual({ code: "prompt_unclosed", detail: "The brace is not closed", position: 7, line: 1, column: 8, field: "prompt" });
  });
  it("has no position for a fault inside a wildcard or a style, and none for a failure that is not a refusal", () => {
    expect(faultOf(new ArtError("wildcard_syntax", "in list color", {}, { name: "color" }))).toMatchObject({ position: null, line: null });
    expect(faultOf(new TypeError("Failed to fetch"))).toEqual({ code: "failed", detail: "Failed to fetch", position: null, line: null, column: null, field: "prompt" });
  });
  it("takes a fault of another field out of the prompt field, and tells a refusal of the text from a failure to ask", () => {
    const refusal = faultOf(new ArtError("prompt_unclosed", "open", {}, { position: 3, line: 1, column: 4 }));
    expect(inField(refusal, "negative")).toMatchObject({ field: "negative", position: null, line: null, column: null });
    expect(inField(refusal, "prompt")).toBe(refusal);
    expect(refusesText(refusal)).toBe(true);
    expect(refusesText(faultOf(new ArtError("wildcard_unknown", "no list", {})))).toBe(true);
    expect(refusesText(faultOf(new ArtError("unknown_model", "no model", {})))).toBe(false);
    expect(refusesText(faultOf(new ArtError("prompts_failed", "disk", {})))).toBe(false);
    expect(refusesText(faultOf(new TypeError("Failed to fetch")))).toBe(false);
  });
  it("says what to do by the code", () => {
    expect(fixOf("prompt_unclosed")).toBe("syntax");
    expect(fixOf("wildcard_unknown")).toBe("wildcard");
    expect(fixOf("variable_unknown")).toBe("variable");
    expect(fixOf("style_name_taken")).toBe("style");
    expect(fixOf("prompt_too_deep")).toBe("size");
    expect(fixOf("anything_else")).toBe("other");
  });
});

describe("where a fault is marked in the field", () => {
  it("counts characters the way the service does, not UTF-16 units", () => {
    const text = "a \u{1F600} {b|c";
    expect(utf16At(text, 2)).toBe(2);
    expect(utf16At(text, 3)).toBe(4);
    expect(errorRange(text, 5)).toEqual([6, 7]);
  });
  it("marks the last character when the position is the end, and nothing for no position or no text", () => {
    expect(errorRange("a {b", 4)).toEqual([3, 4]);
    expect(errorRange("a {b", null)).toBeNull();
    expect(errorRange("", 0)).toBeNull();
  });
  it("cuts the marked range out of the colour slices without losing a character", () => {
    const text = "a {red|blue";
    const parts = slices(text, errorRange(text, 2));
    expect(parts.map((part) => part.text).join("")).toBe(text);
    expect(parts.filter((part) => part.marked).map((part) => part.text).join("")).toBe("{");
    expect(slices(text, null).some((part) => part.marked)).toBe(false);
  });
});

describe("the count on the variants button", () => {
  it("shows nothing for one text, the number for more, and a plus when the count is cut", () => {
    expect(countBadge(1, false)).toBeNull();
    expect(countBadge(12, false)).toBe("12");
    expect(countBadge(10000, true)).toBe("10000+");
    expect(countBadge(1234, false, (n) => `<${n}>`)).toBe("<1234>");
  });
});

describe("the words the styles add", () => {
  const ink = { prompt: "ink drawing of {prompt}, sharp focus", negative: "color" };
  it("finds the plain words of a style in the final text", () => {
    const final = "ink drawing of a cat, sharp focus";
    const ranges = styleWords(final, [ink], "prompt");
    expect(ranges.map(([from, to]) => final.slice(from, to))).toEqual(["ink drawing of", "sharp focus"]);
    expect(marked(final, ranges).map((part) => [part.text, part.style])).toEqual([["ink drawing of", true], [" a cat, ", false], ["sharp focus", true]]);
  });
  it("leaves a style with syntax of its own and one that is not in the text unmarked", () => {
    expect(styleWords("a cat", [{ prompt: "{golden|silver} light", negative: undefined }], "prompt")).toEqual([]);
    expect(styleWords("a cat", [ink], "prompt")).toEqual([]);
    expect(styleWords("a cat, color", [ink], "negative")).toEqual([[7, 12]]);
  });
  it("merges ranges that touch", () => {
    expect(marked("abcdef", [[0, 3], [2, 4]]).map((part) => part.text)).toEqual(["abcd", "ef"]);
  });
});
