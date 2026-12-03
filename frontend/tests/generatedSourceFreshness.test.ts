import { describe, expect, it } from "vitest";
import {
  generatedSourceFreshness,
  type GeneratedSourceReceipt,
} from "../src/components/canvas/generatedSourceFreshness";

const base = { id: "base", sha256: "a".repeat(64), visible: true, opacity: 1 } as const;
const overlay = { id: "overlay", sha256: "b".repeat(64), visible: true, opacity: 0.5 } as const;
const generated = { outputId: "result", internalMaskId: "knockout" } as const;
const original = [base, overlay] as const;

describe("generated source freshness", () => {
  it("ignores locking, layer selection, and document history", () => {
    const before = { head: "first", selected: base.id, layers: [{ ...base, locked: false }, overlay] };
    const after = { head: "second", selected: overlay.id, layers: [{ ...base, locked: true }, overlay] };
    expect(generatedSourceFreshness(before.layers, after.layers, generated)).toBe("fresh");
  });

  it("excludes only the accepted output and its internal mask by layer ID", () => {
    const output = { ...base, id: generated.outputId };
    const mask = { ...overlay, id: generated.internalMaskId };
    expect(generatedSourceFreshness(original, [output, base, mask, overlay], generated)).toBe("fresh");
    expect(generatedSourceFreshness(original, [base, overlay, { ...mask, id: "other-mask" }], generated)).toBe("stale");
  });

  it.each([
    { change: "removal", current: [base] },
    { change: "removal of all inputs", current: [] },
    { change: "replacement with the same pixels", current: [base, { ...overlay, id: "copy" }] },
    { change: "content change", current: [base, { ...overlay, sha256: base.sha256 }] },
    { change: "visibility change", current: [base, { ...overlay, visible: false }] },
    { change: "opacity change", current: [base, { ...overlay, opacity: 0.75 }] },
    { change: "reordering", current: [overlay, base] },
  ] satisfies { change: string; current: GeneratedSourceReceipt }[])("marks $change stale", ({ current }) => {
    expect(generatedSourceFreshness(original, current, generated)).toBe("stale");
  });

  it("becomes fresh again after an exact undo", () => {
    expect(generatedSourceFreshness(original, [overlay, base], generated)).toBe("stale");
    expect(generatedSourceFreshness(original, [{ ...base }, { ...overlay }], generated)).toBe("fresh");
  });

  it("leaves old metadata and unavailable snapshots untracked", () => {
    expect(generatedSourceFreshness(undefined, original, generated)).toBe("untracked");
    expect(generatedSourceFreshness(original, null, generated)).toBe("untracked");
  });

  it("leaves duplicate contributor IDs on either side untracked even when their hashes differ", () => {
    const duplicate = [base, { ...overlay, id: base.id }];
    expect(generatedSourceFreshness(duplicate, original, generated)).toBe("untracked");
    expect(generatedSourceFreshness(original, duplicate, generated)).toBe("untracked");
  });
});
