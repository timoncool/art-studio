import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const LANGS = ["en", "ru", "zh", "es", "pt", "fr"];
const LOCALES_DIR = join(import.meta.dirname, "..", "src", "locales");

/** The dotted paths of keys that occur twice in one object: `JSON.parse` keeps the last of them and loses the rest. */
export function duplicateKeys(text: string): string[] {
  const found: string[] = [];
  const stack: { keys: Set<string>; path: string; array: boolean; expectKey: boolean }[] = [];
  let at = 0;
  let last = "";
  const readString = (): string => {
    let out = "";
    at += 1;
    while (at < text.length && text[at] !== '"') {
      if (text[at] === "\\") {
        out += text[at] + text[at + 1];
        at += 2;
      } else {
        out += text[at];
        at += 1;
      }
    }
    at += 1;
    return out;
  };
  while (at < text.length) {
    const char = text[at];
    const top = stack[stack.length - 1];
    if (char === "{" || char === "[") {
      const path = top ? (top.array ? top.path : last ? `${top.path}${top.path ? "." : ""}${last}` : top.path) : "";
      stack.push({ keys: new Set(), path, array: char === "[", expectKey: char === "{" });
      at += 1;
    } else if (char === "}" || char === "]") {
      stack.pop();
      at += 1;
    } else if (char === ",") {
      if (top && !top.array) top.expectKey = true;
      at += 1;
    } else if (char === '"') {
      const value = readString();
      if (top && !top.array && top.expectKey) {
        top.expectKey = false;
        last = value;
        if (top.keys.has(value)) found.push(`${top.path}${top.path ? "." : ""}${value}`);
        top.keys.add(value);
      }
    } else {
      at += 1;
    }
  }
  return found;
}

describe("the locale files", () => {
  it("find a repeated key in one object", () => {
    expect(duplicateKeys('{"a":{"b":"x","b":"y"},"c":["q",{"d":1,"d":2}],"a2":{"b":1}}')).toEqual(["a.b", "c.d"]);
    expect(duplicateKeys('{"a":"he said \\"x\\"","a":"z"}')).toEqual(["a"]);
    expect(duplicateKeys('{"a":{"b":1},"c":{"b":2}}')).toEqual([]);
  });

  for (const lang of LANGS) {
    it(`${lang}.json has no repeated key`, () => {
      expect(duplicateKeys(readFileSync(join(LOCALES_DIR, `${lang}.json`), "utf8"))).toEqual([]);
    });
  }
});
