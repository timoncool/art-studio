import { describe, expect, it } from "vitest";
import { sceneEdit } from "../src/components/create/prompt/sceneEdit";

describe("assistant scene edits", () => {
  const page = {
    high_level_description: "River",
    style_description: { medium: "watercolour" },
    compositional_deconstruction: {
      background: "blue",
      elements: [{ type: "text", desc: "sign", text: "NORTH", bbox: [10, 100, 300, 600] }],
    },
  };
  it("sends just the scene and preserves boxes, lettering and style", () => {
    const edit = sceneEdit(JSON.stringify(page));
    expect(edit.source).toBe("River");
    expect(JSON.parse(edit.replace(" Evening river "))).toEqual({ ...page, high_level_description: "Evening river" });
    expect(JSON.parse(edit.append("at dusk"))).toEqual({ ...page, high_level_description: "River at dusk" });
  });
  it("does not duplicate the generated description on dictation", () => {
    const edit = sceneEdit(JSON.stringify({ ...page, high_level_description: "" }));
    expect(edit.source).toContain("NORTH");
    expect(JSON.parse(edit.append("My scene"))).toEqual({ ...page, high_level_description: "My scene" });
  });
  it("distinguishes a damaged layout from wildcard text and guards reference order", () => {
    expect(sceneEdit('{"compositional_deconstruction":').invalidDocument).toBe(true);
    expect(sceneEdit("{blue|red} coat").invalidDocument).toBe(false);
    const edit = sceneEdit("@1 left, @2 right");
    expect(edit.preservesReferences("@1 at left and @2 at right")).toBe(true);
    expect(edit.preservesReferences("left and right")).toBe(false);
    expect(edit.preservesReferences("@2 right, @1 left")).toBe(false);
  });
  it("keeps ordinary prompts plain", () => {
    expect(sceneEdit("  Hi ").append(" there ")).toBe("Hi there");
    expect(sceneEdit("x").replace(" y ")).toBe("y");
  });
});
