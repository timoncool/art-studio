import { describe, expect, it } from "vitest";
import en from "../src/locales/en.json";
import { EMPTY_FRAME, GROUPS, applyFrame, optionsOf, readFrame, type Frame } from "../src/components/create/prompt/frame";
import { nearestPalette } from "../src/components/create/prompt/palette";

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
  it("writes the words in the order the card's groups are filled, each as its own phrase", () => {
    const made = applyFrame("a cat", { ...EMPTY_FRAME, film: "portra", camera: "leicaM6" });
    expect(made).toBe("a cat, shot on a Leica M6, Kodak Portra 400 film");
  });
  it("has colour grade and palette groups, and every palette shows swatches", () => {
    expect(GROUPS).toContain("grade");
    expect(GROUPS).toContain("palette");
    for (const option of optionsOf("palette")) expect(option.swatch?.length).toBeGreaterThan(1);
    expect(readFrame(applyFrame("a cat", { ...EMPTY_FRAME, grade: "gradeTealOrange", palette: "paletteTealOrange" }))).toMatchObject({ grade: "gradeTealOrange", palette: "paletteTealOrange" });
  });
  it("leaves no space at the start when a phrase at the very start is cleared", () => {
    expect(applyFrame("close-up of a cat", EMPTY_FRAME)).toBe("of a cat");
    expect(applyFrame("close-up, a cat", EMPTY_FRAME)).toBe("a cat");
  });
});

describe("palette from a picture", () => {
  const solid = (r: number, g: number, b: number, pixels = 64) => {
    const data = new Uint8ClampedArray(pixels * 4);
    for (let at = 0; at < data.length; at += 4) data.set([r, g, b, 255], at);
    return data;
  };
  it("takes the palette whose swatch is closest to the picture's colours", () => {
    expect(nearestPalette(solid(240, 150, 60))).toBe("paletteTealOrange");
    expect(nearestPalette(solid(20, 20, 20))).toBe("paletteMono");
    expect(nearestPalette(solid(184, 147, 47))).toBe("paletteGold");
    expect(nearestPalette(solid(255, 40, 215))).toBe("paletteNeon");
  });
  it("gives nothing for a picture without visible pixels", () => {
    expect(nearestPalette(new Uint8ClampedArray(16))).toBeNull();
  });
});

describe("same frame under four lights", () => {
  it("changes only the light phrase and keeps the rest", async () => {
    const { lightVariants, FOUR_LIGHTS } = await import("../src/components/create/prompt/frame");
    const text = "a cat, golden hour light, Kodak Portra 400 film";
    const variants = lightVariants(text);
    expect(variants).toHaveLength(FOUR_LIGHTS.length);
    expect(new Set(variants).size).toBe(4);
    for (const variant of variants) {
      expect(variant).toContain("a cat");
      expect(variant).toContain("Kodak Portra 400 film");
      expect(readFrame(variant).film).toBe("portra");
    }
    expect(variants.map((variant) => readFrame(variant).light)).toEqual([...FOUR_LIGHTS]);
  });
});
