import { expect, it } from "vitest";
import { snapPanel } from "../src/lib/useFloatable";

it("aligns with window edges and adjacent panels, leaving free positions alone", () => {
  expect(snapPanel(9, 495, 300, 300, 1200, 800)).toEqual({ x:4, y:496 });
  const peer = {left:600, right:900, top:40, bottom:420};
  expect(snapPanel(308, 43, 300, 300, 1200, 800, peer)).toEqual({ x:300, y:40 });
  expect(snapPanel(590, 412, 300, 300, 1200, 800, peer)).toEqual({ x:600, y:420 });
  expect(snapPanel(176, 132, 300, 300, 1200, 800, peer)).toEqual({ x:176, y:132 });
});
