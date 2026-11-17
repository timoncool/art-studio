import { describe, expect, it } from "vitest";
import { stripComments, tokenize, type Token } from "../src/components/create/prompt/syntax";

const kinds = (text: string) => tokenize(text).filter((token) => token.kind !== "text").map((token: Token) => `${token.kind}:${text.slice(token.from, token.to)}`);

describe("tokenize", () => {
  it("covers the whole text without gaps", () => {
    const text = "a {b|c} __d__ ${e}\n// f";
    const tokens = tokenize(text);
    expect(tokens[0].from).toBe(0);
    expect(tokens.at(-1)!.to).toBe(text.length);
    tokens.slice(1).forEach((token, at) => expect(token.from).toBe(tokens[at].to));
  });
  it("marks the braces and bars of a choice group, not the words inside", () => {
    expect(kinds("a {red|blue|green} car")).toEqual(["choice:{", "choice:|", "choice:|", "choice:}"]);
  });
  it("takes nested groups and leaves a brace without a bar as text", () => {
    expect(kinds("{a|{b|c}}")).toEqual(["choice:{", "choice:|", "choice:{", "choice:|", "choice:}", "choice:}"]);
    expect(kinds("{just text}")).toEqual([]);
    expect(kinds("{a|b")).toEqual([]);
  });
  it("finds a wildcard name and a variable, also inside a choice", () => {
    expect(kinds("__colors__ and ${hero:a knight}")).toEqual(["wildcard:__colors__", "variable:${hero:a knight}"]);
    expect(kinds("{__a__|${b}}")).toEqual(["choice:{", "wildcard:__a__", "choice:|", "variable:${b}", "choice:}"]);
  });
  it("does not take a variable's braces for a choice group", () => {
    expect(kinds("{x|${y}}")).toEqual(["choice:{", "choice:|", "variable:${y}", "choice:}"]);
  });
  it("does not take a lone double underscore or an unfinished variable", () => {
    expect(kinds("snake__case and __ and ${")).toEqual([]);
  });
  it("reads // and # as comments to the end of the line", () => {
    expect(kinds("a cat // not a dog\nb")).toEqual(["comment:// not a dog"]);
    expect(kinds("# a note\nb")).toEqual(["comment:# a note"]);
    expect(kinds("a cat # a note")).toEqual(["comment:# a note"]);
  });
  it("leaves a colour code and a web address as text", () => {
    expect(kinds("hair #ff0000")).toEqual([]);
    expect(kinds("see http://example.com")).toEqual([]);
    expect(kinds("a//b")).toEqual([]);
  });
  it("highlights nothing inside a comment", () => {
    expect(kinds("// {a|b} __c__")).toEqual(["comment:// {a|b} __c__"]);
    expect(kinds("{a|b // }\nc}")).toEqual(["choice:{", "choice:|", "comment:// }", "choice:}"]);
  });
});

describe("stripComments", () => {
  it("cuts a comment off its line and drops a line that held only a comment", () => {
    expect(stripComments("a cat // note\n# whole line\nb")).toBe("a cat\nb");
  });
  it("leaves a text without comments as it is", () => {
    expect(stripComments("hair #ff0000, http://x")).toBe("hair #ff0000, http://x");
  });
  it("leaves nothing of a prompt that is only comments", () => {
    expect(stripComments("// a\n# b").trim()).toBe("");
  });
});
