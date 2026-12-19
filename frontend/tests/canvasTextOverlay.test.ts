import { describe, expect, it } from "vitest";
import { MIN_TEXT_BOX, scaledTextStyle, TEXT_SIZE_RANGE } from "../src/components/canvas/text/textOverlay";

describe("inline text scale handle", () => {
  it("grows the font with the box and keeps the ratio of the start", () => {
    expect(scaledTextStyle({ boxWidth: 200, size: 40 }, 400)).toEqual({ boxWidth: 400, size: 80 });
    expect(scaledTextStyle({ boxWidth: 200, size: 40 }, 100)).toEqual({ boxWidth: 100, size: 20 });
  });

  it("keeps the box above the minimum and the font inside its range", () => {
    const small = scaledTextStyle({ boxWidth: 200, size: 40 }, -50);
    expect(small.boxWidth).toBe(MIN_TEXT_BOX);
    expect(small.size).toBeGreaterThanOrEqual(TEXT_SIZE_RANGE.min);
    expect(scaledTextStyle({ boxWidth: 200, size: 400 }, 2000).size).toBe(TEXT_SIZE_RANGE.max);
    expect(scaledTextStyle({ boxWidth: 200, size: 40 }, Number.NaN)).toEqual({ boxWidth: 200, size: 40 });
  });
});
