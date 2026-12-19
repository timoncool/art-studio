import { describe, expect, it } from "vitest";
import { adjust, captionToText, cleanCaption, draw, missingZoneField, parseCaption, point, promptPosition, structuredCaption, validBox, type Box } from "../src/components/create/prompt/zones";

describe("Ideogram zone prompts", () => {
  const box: Box = [20, 100, 500, 950];
  it("normalizes y before x on a wide canvas, even drawing backwards", () => {
    const rect = { left: 10, top: 20, width: 800, height: 400 } as DOMRect;
    expect(draw(point(rect, 770, 220), point(rect, 90, 28))).toEqual(box);
    expect(point(rect, 0, 600)).toEqual([1000, 0]);
  });
  it("locates missing lettering separately from the description", () => {
    const element = { type: "text", desc: "bold", text: " " };
    const obj = { type: "obj", desc: "leaf" };
    expect(missingZoneField([obj, element])).toEqual({ index: 1, field: "text" });
    expect(missingZoneField([{ ...element, desc: "", text: "ART" }])).toEqual({ index: 0, field: "desc" });
    expect(missingZoneField([obj, { ...element, text: "ART" }])).toBeNull();
  });
  it("uses space beside portrait images and stays visible on small screens", () => {
    const stage = { left: 30, top: 60, width: 900, height: 500 };
    const image = { left: 380, top: 60, width: 200, height: 500 };
    const panel = { width: 300, height: 200 };
    const wide = promptPosition(stage, image, panel, [0, 0, 1000, 1000]);
    const twice = (rect: typeof stage) => ({ left: rect.left * 2, top: rect.top * 2, width: rect.width * 2, height: rect.height * 2 });
    expect(promptPosition(twice(stage), twice(image), { width: 600, height: 400 }, [0, 0, 1000, 1000], 2)).toEqual(wide);
    expect(wide.x).toBeGreaterThan(image.left + image.width - stage.left);
    expect(wide.x + panel.width).toBeLessThan(stage.width);
    const phone = { left: 8, top: 150, width: 340, height: 260 };
    const landscape = { left: 20, top: 195, width: 316, height: 170 };
    for (const box of [[0, 0, 1000, 1000], [500, 50, 980, 200], [50, 700, 650, 800]] as Box[]) {
      const { x, y } = promptPosition(phone, landscape, panel, box);
      expect(x).toBeGreaterThanOrEqual(8);
      expect(y).toBeGreaterThanOrEqual(8);
      expect(x + panel.width).toBeLessThanOrEqual(phone.width - 8);
      expect(y + panel.height).toBeLessThanOrEqual(phone.height - 8);
    }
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
    expect(parseCaption('{"high_level_description":null,"compositional_deconstruction":{"background":"","elements":[]}}')).toBeNull();
    expect(parseCaption('{"other":1}')).toBeNull();
    expect(parseCaption('{"compositional_deconstruction":{"background":"","elements":[{"type":"obj","desc":"sea","bbox":[1,0,0,42]}]}}')).toBeNull();
  });
  it("only treats a closed JSON object as a structured prompt", () => {
    expect(structuredCaption("{кот} портрет")).toBeNull();
    expect(structuredCaption("кот")).toBeNull();
    const caption = parseCaption(JSON.stringify({ high_level_description: "scene", compositional_deconstruction: { background: "", elements: [] } }));
    expect(caption).not.toBeNull();
    expect(structuredCaption(JSON.stringify(caption))).toEqual(caption);
  });
  it("edits readable text and removes empty optional fields", () => {
    const caption = parseCaption(JSON.stringify({
      high_level_description: "Ночная сцена.",
      style_description: { medium: "photo", lighting: "soft", aesthetics: " " },
      compositional_deconstruction: { background: "sea", elements: [{ type: "obj", desc: "маяк" }], canvas: "" },
    }))!;
    expect(captionToText(caption)).toBe("Ночная сцена. photo, soft. sea. маяк");
    expect(cleanCaption(caption)).toEqual({
      high_level_description: "Ночная сцена.",
      style_description: { medium: "photo", lighting: "soft" },
      compositional_deconstruction: { background: "sea", elements: [{ type: "obj", desc: "маяк" }] },
    });
  });
});
