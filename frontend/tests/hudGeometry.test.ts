import { expect, it } from "vitest";
import { fitHud } from "../src/components/create/hudGeometry";

const oversized = { x: 1100, y: 800, w: 980, h: 820, auto: false };

it("caps saved and dragged panel sizes per tool even on large monitors", () => {
  expect(fitHud("tools", oversized, 52, 120, 1920, 1080)).toMatchObject({ w: 64, h: 620 });
  expect(fitHud("options", oversized, 228, 80, 1920, 1080)).toMatchObject({ w: 360, h: 460 });
  expect(fitHud("layers", oversized, 200, 120, 1920, 1080)).toMatchObject({ w: 420, h: 720 });
});

it("fits small and zoomed windows without overwriting desktop geometry", () => {
  for (const [width, height] of [[375, 640], [200, 150], [720, 300]]) {
    const { x, y, w, h } = fitHud("options", oversized, 228, 80, width, height);
    expect(x + w).toBeLessThanOrEqual(width - 4);
    expect(y + h).toBeLessThanOrEqual(height - 4);
  }
  expect(oversized.w).toBe(980);
});

it("allows folded panels to sit at the bottom while keeping the grip visible", () => {
  const box = fitHud("layers", { ...oversized, collapsed: true }, 200, 120, 800, 600);
  expect(box.y).toBe(564);
});
