import { describe, expect, it } from "vitest";
import { stripComments, tokenize, validWildcardName, type Token } from "../src/components/create/prompt/syntax";

const kinds = (text: string) => tokenize(text).filter((token) => token.kind !== "text").map((token: Token) => `${token.kind}:${text.slice(token.from, token.to)}`);

describe("tokenize", () => {
  it("covers the whole text without gaps", () => {
    const text = "a {b|c} __d__ ${e}\n// f \\{ }";
    const tokens = tokenize(text);
    expect(tokens[0].from).toBe(0);
    expect(tokens.at(-1)!.to).toBe(text.length);
    tokens.slice(1).forEach((token, at) => expect(token.from).toBe(tokens[at].to));
  });
  it("marks the braces and bars of a choice group, not the words inside", () => {
    expect(kinds("a {red|blue|green} car")).toEqual(["choice:{", "choice:|", "choice:|", "choice:}"]);
  });
  it("takes nested groups and every brace pair as a choice, as the service does", () => {
    expect(kinds("{a|{b|c}}")).toEqual(["choice:{", "choice:|", "choice:{", "choice:|", "choice:}", "choice:}"]);
    expect(kinds("{just text}")).toEqual(["choice:{", "choice:}"]);
  });
  it("shows an unclosed brace and an unmatched closing brace as errors", () => {
    expect(kinds("{a|b")).toEqual(["error:{", "choice:|"]);
    expect(kinds("a } b")).toEqual(["error:}"]);
  });
  it("reads weights and picks as part of the group", () => {
    expect(kinds("{2::red|0.5::blue}")).toEqual(["choice:{", "choice:2::", "choice:|", "choice:0.5::", "choice:}"]);
    expect(kinds("{1-2$$ and $$a|b|c}")).toEqual(["choice:{", "choice:1-2$$ and $$", "choice:|", "choice:|", "choice:}"]);
    expect(kinds("{3-4 cats|dogs}")).toEqual(["choice:{", "choice:|", "choice:}"]);
    expect(kinds("{0::a|b}")).toContain("error:0::");
    expect(kinds("{3$$a|b}")[0]).toBe("error:{");
    expect(kinds("{2-1$$a|b}")[0]).toBe("error:{");
  });
  it("finds a wildcard name and a variable, also inside a choice", () => {
    expect(kinds("__colors__ and ${hero}")).toEqual(["wildcard:__colors__", "variable:${hero}"]);
    expect(kinds("{__a__|${b}}")).toEqual(["choice:{", "wildcard:__a__", "choice:|", "variable:${b}", "choice:}"]);
    expect(kinds("__Folder/Colors__")).toEqual(["wildcard:__Folder/Colors__"]);
  });
  it("reads a definition ${name=value} with a group inside as a definition, not a broken choice", () => {
    expect(kinds("${season={summer|autumn}} and ${season}")).toEqual([
      "variable:${season=", "choice:{", "choice:|", "choice:}", "variable:}", "variable:${season}",
    ]);
  });
  it("reads ${name:default} up to the next brace, and an unclosed one is an error", () => {
    expect(kinds("${tone:grey} coat ${tone: grey }")).toEqual(["variable:${tone:grey}", "variable:${tone: grey }"]);
    expect(kinds("${a:open")).toEqual(["error:${a:"]);
  });
  it("reads a wildcard call with arguments as the service does", () => {
    expect(kinds("__clothes(season=winter)__")).toEqual(["wildcard:__clothes(season=winter)__"]);
    expect(kinds("__Clothes(season = \"late summer\", x=1)__")).toEqual(["wildcard:__Clothes(season = \"late summer\", x=1)__"]);
    expect(kinds("__x(a)__")).toEqual(["error:__x(a)"]);
    expect(kinds("__x(a=1")).toEqual(["error:__x(a=1"]);
    expect(kinds("__x(a=1)")).toEqual(["error:__x(a=1)"]);
  });
  it("shows a variable without a name or without its end as an error", () => {
    expect(kinds("a ${ b")).toEqual(["error:${"]);
    expect(kinds("${a=b")).toEqual(["error:${a="]);
    expect(kinds("${1a}")).toEqual(["error:${1a", "error:}"]);
  });
  it("does not take a lone double underscore, a wildcard with a dot or a bad name", () => {
    expect(kinds("snake__case and __ and __init x")).toEqual([]);
    expect(kinds("__a.b__")).toEqual([]);
    expect(kinds("__con__ and ____ x")).toEqual([]);
    expect(kinds("a __abc")).toEqual(["error:__"]);
  });
  it("reads an escape as text, so an escaped group is not a group", () => {
    expect(kinds("\\{a\\|b\\} \\# \\_\\_x\\_\\_ \\$\\{y\\}")).toEqual([]);
    expect(kinds("back\\slash")).toEqual([]);
  });
  it("reads // and # as comments to the end of the line", () => {
    expect(kinds("a cat // not a dog\nb")).toEqual(["comment:// not a dog"]);
    expect(kinds("# a note\nb")).toEqual(["comment:# a note"]);
    expect(kinds("a cat # a note")).toEqual(["comment:# a note"]);
  });
  it("reads # after a space as a comment even when no space follows it, as the service does", () => {
    expect(kinds("hair #ff0000")).toEqual(["comment:#ff0000"]);
    expect(kinds("#1 choice")).toEqual(["comment:#1 choice"]);
  });
  it("leaves a web address, C# and a colour glued to a word as text", () => {
    expect(kinds("see http://example.com")).toEqual([]);
    expect(kinds("a//b and C# and a#b")).toEqual([]);
  });
  it("highlights nothing inside a comment", () => {
    expect(kinds("// {a|b} __c__")).toEqual(["comment:// {a|b} __c__"]);
    expect(kinds("{a|b // }\nc}")).toEqual(["choice:{", "choice:|", "comment:// }", "choice:}"]);
  });
});

describe("validWildcardName", () => {
  it("takes folders and refuses what the service refuses", () => {
    expect(validWildcardName("folder/colors-2")).toBe(true);
    expect(validWildcardName("a.b")).toBe(false);
    expect(validWildcardName("_a")).toBe(false);
    expect(validWildcardName("a__b")).toBe(false);
    expect(validWildcardName("nul")).toBe(false);
    expect(validWildcardName("a//b")).toBe(false);
  });
});

describe("stripComments", () => {
  it("cuts a comment off its line and drops a line that held only a comment", () => {
    expect(stripComments("a cat // note\n# whole line\nb")).toBe("a cat\nb");
    expect(stripComments("a cat # note\n# whole line\nsat // x\nhttp://x.y")).toBe("a cat\nsat\nhttp://x.y");
  });
  it("cuts #ff0000 after a space, as the service does", () => {
    expect(stripComments("hair #ff0000, eyes")).toBe("hair");
  });
  it("leaves a text without comments as it is", () => {
    expect(stripComments("hair#ff0000, http://x  ")).toBe("hair#ff0000, http://x  ");
  });
  it("leaves nothing of a prompt that is only comments", () => {
    expect(stripComments("// a\n# b").trim()).toBe("");
  });
});
