import { beforeEach, describe, expect, it } from "vitest";
import {
  BUILTIN_PRESETS,
  applyCustomPresetOption,
  clearCustomPreset,
  parseOptionsText,
  presetFromBuiltin,
  readCustomPreset,
  useBuilderPresets,
} from "../src/components/create/prompt/builderPresets";

beforeEach(() => {
  localStorage.clear();
  useBuilderPresets.setState({ custom: [], activeId: "photo", storageError: null });
});

describe("builderPresets", () => {
  it("defaults to photo preset so existing FrameCard behavior stays intact", () => {
    expect(useBuilderPresets.getState().activeId).toBe("photo");
    expect(BUILTIN_PRESETS.map((p) => p.id)).toEqual([
      "photo",
      "portrait",
      "interior",
      "architecture",
      "product",
      "illustration",
    ]);
  });

  it("reads, replaces and clears phrases of a custom preset without touching other words", () => {
    const interior = BUILTIN_PRESETS.find((p) => p.id === "interior")!;
    const room = interior.groups.find((g) => g.id === "room")!;
    const style = interior.groups.find((g) => g.id === "style")!;

    let prompt = "cozy warm apartment";
    prompt = applyCustomPresetOption(prompt, room, "living");
    expect(prompt).toBe("cozy warm apartment, spacious modern living room");

    prompt = applyCustomPresetOption(prompt, style, "japandi");
    expect(prompt).toBe("cozy warm apartment, spacious modern living room, japandi wabi-sabi aesthetic");

    expect(readCustomPreset(prompt, interior)).toMatchObject({
      room: "living",
      style: "japandi",
    });

    // Replacing existing option keeps order
    prompt = applyCustomPresetOption(prompt, room, "kitchen");
    expect(prompt).toBe("cozy warm apartment, designer kitchen with island, japandi wabi-sabi aesthetic");

    // Clearing removes preset phrases cleanly
    prompt = clearCustomPreset(prompt, interior);
    expect(prompt).toBe("cozy warm apartment");
  });

  it("parses label=phrase and plain lines, clones builtins, and persists custom presets", () => {
    const parsed = parseOptionsText("Сканди = scandinavian interior\nminimalist loft, warm wood");
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({ label: "Сканди", phrase: "scandinavian interior" });
    expect(parsed[1]).toMatchObject({ label: "minimalist loft", phrase: "minimalist loft" });

    const cloned = presetFromBuiltin(BUILTIN_PRESETS[0], "My Photo");
    expect(cloned.kind).toBe("custom");
    expect(cloned.groups.length).toBeGreaterThan(5);

    useBuilderPresets.getState().saveCustom(cloned);
    expect(useBuilderPresets.getState().custom).toHaveLength(1);
    expect(useBuilderPresets.getState().activeId).toBe(cloned.id);

    useBuilderPresets.getState().deleteCustom(cloned.id);
    expect(useBuilderPresets.getState().custom).toHaveLength(0);
    expect(useBuilderPresets.getState().activeId).toBe("photo");
  });
});
