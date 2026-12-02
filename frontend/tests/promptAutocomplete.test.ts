import { describe, expect, it } from "vitest";
import { accept, suggest, suggestTags, wordAt, type Tag } from "../src/components/create/prompt/autocomplete";
import { avoidState } from "../src/components/create/prompt/avoid";
import { EmptyPromptError, bundledSource, rollPrompt } from "../src/components/create/prompt/dice";
import { GUIDE_FAMILIES, guideFamilyOf } from "../src/components/create/prompt/guides";
import { useCreate } from "../src/components/create/createStore";
import type { ModelCard } from "../src/lib/art";

const TAGS: Tag[] = [
  { name: "long_hair", count: 900 },
  { name: "long_sleeves", count: 500 },
  { name: "very_long_hair", count: 300 },
  { name: "blue_eyes", count: 800 },
  { name: "1girl", count: 2000 },
];

describe("wordAt", () => {
  it("takes the tag before the caret, two letters at least", () => {
    expect(wordAt("1girl, lon", 10)).toEqual({ kind: "tag", from: 7, query: "lon" });
    expect(wordAt("a", 1)).toBeNull();
  });
  it("takes a wildcard name after two underscores", () => {
    expect(wordAt("a __col", 7)).toEqual({ kind: "wildcard", from: 2, query: "col" });
    expect(wordAt("a __", 4)).toEqual({ kind: "wildcard", from: 2, query: "" });
  });
  it("offers nothing inside a comment", () => {
    expect(wordAt("// long", 7)).toBeNull();
    expect(wordAt("// x\nlong", 9)).not.toBeNull();
  });
});

describe("suggestTags", () => {
  it("lists prefix matches by use, then the names that only contain the query", () => {
    expect(suggestTags("long", TAGS).map((s) => s.label)).toEqual(["long hair", "long sleeves", "very long hair"]);
  });
  it("matches without regard to case and writes spaces for underscores", () => {
    expect(suggestTags("BLUE", TAGS)[0]).toEqual({ kind: "tag", label: "blue eyes", insert: "blue eyes" });
  });
  it("gives nothing for no dictionary", () => {
    expect(suggest({ kind: "tag", from: 0, query: "long" }, [], [])).toEqual([]);
  });
  it("lists wildcard names the person has", () => {
    expect(suggest({ kind: "wildcard", from: 0, query: "co" }, TAGS, ["colors", "heroes", "scoop"]).map((s) => s.insert)).toEqual(["__colors__", "__scoop__"]);
  });
});

describe("accept", () => {
  it("replaces the word and adds a separator after a tag", () => {
    const word = wordAt("1girl, lon", 10)!;
    expect(accept("1girl, lon", 10, word, suggestTags("lon", TAGS)[0])).toEqual({ text: "1girl, long hair, ", caret: 18 });
  });
  it("does not add a second separator before a comma", () => {
    const word = wordAt("lon, blue", 3)!;
    expect(accept("lon, blue", 3, word, suggestTags("lon", TAGS)[0]).text).toBe("long hair, blue");
  });
  it("closes a wildcard name with its underscores and no separator", () => {
    const word = wordAt("__co", 4)!;
    expect(accept("__co", 4, word, { kind: "wildcard", label: "__colors__", insert: "__colors__" }).text).toBe("__colors__");
  });
});

const card = (negative: boolean): ModelCard => ({ id: "m", family: "krea2-raw", caps: { negative_prompt: negative }, defaults: { guidance: 4 } }) as ModelCard;

describe("avoidState", () => {
  it("follows the capability of the service for the chosen model", () => {
    expect(avoidState(card(true), 4)).toEqual({ usable: true });
    expect(avoidState(card(true), 1)).toEqual({ usable: false, reason: "cfgOne" });
    expect(avoidState(card(false), 4)).toEqual({ usable: false, reason: "unused" });
    expect(avoidState(undefined, undefined)).toEqual({ usable: false, reason: "noModel" });
  });
  it("keeps the text typed in Avoid when another model is chosen", () => {
    useCreate.setState({ negative: "" });
    useCreate.getState().set({ negative: "blurry" });
    useCreate.getState().set({ modelId: "other" });
    expect(useCreate.getState().negative).toBe("blurry");
  });
});

describe("dice", () => {
  it("gives a bundled example other than the one in the field", async () => {
    const source = bundledSource(["a", "b"], () => "a", () => 0);
    expect(await source()).toBe("b");
  });
  it("tries again after a failure and gives the prompt of the second try", async () => {
    let calls = 0;
    const flaky = async () => { calls += 1; if (calls === 1) throw new Error("down"); return " cat "; };
    expect(await rollPrompt(flaky)).toBe("cat");
    expect(calls).toBe(2);
  });
  it("throws the last failure when every try fails", async () => {
    await expect(rollPrompt(async () => { throw new Error("down"); })).rejects.toThrow("down");
    await expect(rollPrompt(async () => "  ")).rejects.toBeInstanceOf(EmptyPromptError);
  });
});

describe("guideFamilyOf", () => {
  it("maps every family id of the sets to a guide", () => {
    const ids = ["flux3-klein", "flux3-klein-base", "qwen-image-21", "qwen-image-21-turbo", "krea2-turbo", "krea2-raw", "krea2-turbo-edit", "ideogram4", "fibo2-dev", "fibo2-edit-turbo", "minimax-h3-image"];
    for (const id of ids) expect(GUIDE_FAMILIES as readonly (string | null)[]).toContain(guideFamilyOf(id));
  });
  it("gives no guide to a family that has none", () => {
    expect(guideFamilyOf("sdxl")).toBeNull();
    expect(guideFamilyOf(undefined)).toBeNull();
  });
});
