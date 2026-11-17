import { describe, expect, it } from "vitest";
import en from "../src/locales/en.json";
import { EMPTY_FRAME, GROUPS, applyFrame, composeFragment, optionsOf, readFrame, withoutFrame, type Frame } from "../src/components/create/prompt/frame";

const only = (group: (typeof GROUPS)[number], id: string): Frame => ({ ...EMPTY_FRAME, [group]: id });

describe("frame card", () => {
  it("round-trips every option of every group", () => {
    for (const group of GROUPS) {
      for (const option of optionsOf(group)) {
        const frame = only(group, option.id);
        expect(readFrame(applyFrame("a cat on a roof", frame))).toEqual(frame);
      }
    }
  });
  it("round-trips a card with every group filled", () => {
    const frame = Object.fromEntries(GROUPS.map((group) => [group, optionsOf(group)[1].id])) as Frame;
    expect(readFrame(applyFrame("a cat", frame))).toEqual(frame);
  });
  it("phrases are unique, so a text names one option", () => {
    const phrases = GROUPS.flatMap((group) => optionsOf(group).map((option) => option.phrase.toLowerCase()));
    expect(new Set(phrases).size).toBe(phrases.length);
  });
  it("keeps what the person wrote and puts the card's words last", () => {
    expect(applyFrame("a cat on a roof", only("framing", "closeUp"))).toBe("a cat on a roof, close-up");
    expect(applyFrame("a cat on a roof.", only("framing", "closeUp"))).toBe("a cat on a roof. close-up");
  });
  it("changes a group without touching the rest of the text", () => {
    const first = applyFrame("a cat, soft light", { ...EMPTY_FRAME, framing: "closeUp", film: "portra" });
    const second = applyFrame(first, { ...EMPTY_FRAME, framing: "wideShot", film: "portra" });
    expect(second).toBe("a cat, soft light, wide shot, Kodak Portra 400 film");
  });
  it("clears the card's words with their commas", () => {
    expect(applyFrame("a cat, close-up, f/1.8, on a roof", EMPTY_FRAME)).toBe("a cat, on a roof");
    expect(withoutFrame("close-up, a cat")).toBe("a cat");
  });
  it("reads a phrase the person typed", () => {
    expect(readFrame("portrait, 85 mm, f/1.4, golden hour light").focal).toBe("mm85");
    expect(readFrame("portrait, 85 mm, f/1.4, golden hour light").aperture).toBe("f14");
  });
  it("does not read a shorter phrase inside a longer one", () => {
    expect(readFrame("extreme close-up of an eye").framing).toBe("extremeCloseUp");
    expect(readFrame("f/4.5 aperture").aperture).toBeNull();
  });
  it("does not read a phrase inside a comment, and does not extend a comment", () => {
    expect(readFrame("a cat // close-up").framing).toBeNull();
    const made = applyFrame("a cat\n// a note", only("framing", "closeUp"));
    expect(made).toBe("a cat\n// a note\nclose-up");
    expect(readFrame(made).framing).toBe("closeUp");
  });
  it("replaces a group's phrase where it stands", () => {
    expect(applyFrame("close-up of a cat, soft light", { ...readFrame("close-up of a cat, soft light"), framing: "wideShot" })).toBe("wide shot of a cat, soft light");
  });
  it("leaves every example prompt as written when an unrelated group is added", () => {
    const texts = [...Object.values(en.create.examples), en.create.empty.example1, en.create.empty.example2];
    for (const text of texts) {
      const free = GROUPS.find((group) => readFrame(text)[group] === null)!;
      const option = optionsOf(free)[0];
      expect(applyFrame(text, { ...readFrame(text), [free]: option.id })).toBe(`${text}, ${option.phrase}`);
    }
  });
  it("leaves the words of every example when its own group is cleared", () => {
    for (const text of Object.values(en.create.examples)) {
      const frame = readFrame(text);
      for (const group of GROUPS) {
        if (frame[group] === null) continue;
        const made = applyFrame(text, { ...frame, [group]: null });
        expect(readFrame(made)[group]).toBeNull();
        expect(made.length).toBeLessThan(text.length);
      }
    }
  });
  it("composes the words in the order of the groups", () => {
    expect(composeFragment({ ...EMPTY_FRAME, film: "portra", camera: "leicaM6" })).toBe("shot on a Leica M6, Kodak Portra 400 film");
  });
});
