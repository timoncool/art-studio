import { describe, expect, it } from "vitest";
import { adjust, draw, parseCaption, point, validBox, type Box } from "../src/components/create/prompt/zones";

describe("Ideogram zone prompts", () => {
  const box: Box = [20, 100, 500, 950];
  it("normalizes y before x on a wide canvas, even drawing backwards", () => {
    const rect = { left: 10, top: 20, width: 800, height: 400 } as DOMRect;
    expect(draw(point(rect, 770, 220), point(rect, 90, 28))).toEqual(box);
    expect(point(rect, 0, 600)).toEqual([1000, 0]);
  });
  it("keeps the dimensions on edge collisions and never inverts handles", () => {
    expect(adjust(box, "move", -90, 80)).toEqual([0, 150, 480, 1000]);
    for (const corner of ["nw", "ne", "sw", "se"] as const) {
      for (const dx of [-2000, 2000]) for (const dy of [-2000, 2000])
        expect(validBox(adjust(box, corner, dy, dx))).toBe(true);
    }
  });
  it("keeps extra fields, text and unboxed elements on import", () => {
    const scene = { style_description: { medium: "painting" }, compositional_deconstruction: { background: "sea",
      elements: [{ type: "text", bbox: box, text: "НЕЙРОСТРИМ", desc: "gold" }, { type: "obj", desc: "sky" }] } };
    expect(parseCaption(JSON.stringify(scene))).toEqual(scene);
    expect(parseCaption("кот")?.high_level_description).toBe("кот");
    expect(parseCaption("")?.compositional_deconstruction).toEqual({ background: "", elements: [] });
  });
  it("does not overwrite an unsupported caption or malformed coordinates", () => {
    expect(parseCaption("{bad")).toBeNull();
    expect(parseCaption('{"other":1}')).toBeNull();
    expect(parseCaption('{"compositional_deconstruction":{"background":"","elements":[{"type":"obj","desc":"sea","bbox":[1,0,0,42]}]}}')).toBeNull();
  });
});
