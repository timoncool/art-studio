import type { HudBox } from "./hudGeometry";

const edges = ["top", "bottom", "left", "right"] as const;
export type Edge = typeof edges[number];
export type ToolPosition = { edge: Edge; along: number };
export type RailBox = HudBox & ToolPosition;
export const horizontal = (edge: Edge) => edge === "top" || edge === "bottom";

export function railPosition(stored?: Partial<ToolPosition> | null): ToolPosition {
  return {
    edge: edges.find(edge => edge === stored?.edge) ?? "left",
    along: Number.isFinite(stored?.along) ? Math.min(1, Math.max(0, stored!.along!)) : 0.5,
  };
}

/** Coordinates are client pixels. A pointer centred over a short edge should not
 * accidentally snap to the window, the inspector or a neighbouring editor. */
export function railTarget(rect: DOMRect | undefined, x: number, y: number, zoom: number): ToolPosition | null {
  if (!rect?.width || !rect.height) return null;
  const radius = 32 * zoom;
  if (x < rect.left - radius || x > rect.right + radius || y < rect.top - radius || y > rect.bottom + radius) return null;
  let distance = radius;
  let result: ToolPosition | null = null;
  for (const edge of edges) {
    const row = horizontal(edge);
    const gap = Math.abs((row ? y : x) - rect[edge]);
    if (gap > distance) continue;
    distance = gap;
    result = railPosition({ edge, along: row ? (x - rect.left) / rect.width : (y - rect.top) / rect.height });
  }
  return result;
}

export function railOffset(available: number, length: number, along: number) {
  return Math.round(Math.max(0, Math.min(available - length, available * along - length / 2)));
}

/** The narrow palette has up to ten tools, a grip and a pair of colour swatches.
 * Preserve 24px hit targets when an unusually short edge needs scrolling. */
export function railDensity(length: number) {
  // Grip, both swatches, separators, padding and borders consume 113 CSS px.
  const pitch = Math.floor((length - 114) / 10);
  const gap = pitch >= 35 ? 3 : pitch >= 30 ? 2 : 1;
  return { size: Math.max(24, Math.min(32, pitch - gap)), gap };
}
