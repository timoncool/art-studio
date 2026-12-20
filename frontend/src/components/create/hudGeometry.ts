export type PanelId = "tools" | "layers" | "history" | "options" | "model" | "quality" | "extras";
export type HudBox = {
  x: number; y: number; w: number; h: number;
  auto?: boolean; docked?: boolean; collapsed?: boolean;
};

const limits = { tools: [64, 620], options: [360, 460], layers: [420, 720], history: [420, 520], model: [480, 760], quality: [480, 720], extras: [480, 820] };

export function fitHud(id: PanelId, box: HudBox, minW: number, minH: number, vw: number, vh: number) {
  const [width, height] = limits[id];
  const capacity = (available: number, preferred: number, min: number) =>
    Math.max(1, Math.min(available - 8, Math.max(min, Math.floor(preferred))));
  const maxW = capacity(vw, Math.min(width, vw * 0.44), minW);
  const maxH = capacity(vh, Math.min(height, vh * (id === "options" ? 0.58 : 0.82)), minH);
  const w = Math.min(maxW, Math.max(minW, box.w));
  const h = Math.min(maxH, Math.max(minH, box.h));
  const x = Math.max(4, Math.min(box.x, vw - w - 4));
  const y = Math.max(4, Math.min(box.y, vh - (box.collapsed ? 32 : h) - 4));
  return { w, h, x, y, maxW, maxH };
}
