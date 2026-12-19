export type Box = [number, number, number, number];
export type ElementSpec = { type: string; desc: string; text?: string; bbox?: Box };
export type Caption = {
  high_level_description?: string;
  compositional_deconstruction: { background: string; elements: ElementSpec[] };
};
export function parseCaption(raw: string): Caption | null {
  if (!raw.trimStart().startsWith("{")) {
    return { high_level_description: raw, compositional_deconstruction: { background: "", elements: [] } };
  }
  try {
    const parsed: Caption = JSON.parse(raw);
    const layout = parsed.compositional_deconstruction;
    if (typeof (parsed.high_level_description ?? "") !== "string" || typeof layout?.background !== "string" ||
        !Array.isArray(layout.elements) || !layout.elements.every(e =>
          typeof e?.type === "string" && typeof e.desc === "string" &&
          (e.text === undefined || typeof e.text === "string") &&
          (e.bbox === undefined || validBox(e.bbox)))) return null;
    return parsed;
  } catch { return null; }
}

export function validBox(b: Box): boolean {
  return Array.isArray(b) && b.length === 4 && b.every(n => Number.isInteger(n) && n >= 0 && n <= 1000)
    && b[0] < b[2] && b[1] < b[3];
}

export type Point = [number, number];
export type Handle = "nw" | "ne" | "sw" | "se" | "move";
const clamp = (n: number, min = 0, max = 1000) => Math.max(min, Math.min(max, Math.round(n)));
export function point(rect: DOMRect, x: number, y: number): Point {
  return [clamp((y - rect.top) * 1000 / rect.height), clamp((x - rect.left) * 1000 / rect.width)];
}
export function draw([y, x]: Point, [v, u]: Point): Box {
  return [Math.min(y, v), Math.min(x, u), Math.max(y, v), Math.max(x, u)];
}
export function adjust([t, l, b, r]: Box, mode: Handle, dy: number, dx: number): Box {
  if (mode === "move") {
    const y = clamp(dy, -t, 1000 - b), x = clamp(dx, -l, 1000 - r);
    return [t + y, l + x, b + y, r + x];
  }
  return [mode[0] === "n" ? clamp(t + dy, 0, b - 1) : t,
    mode[1] === "w" ? clamp(l + dx, 0, r - 1) : l,
    mode[0] === "s" ? clamp(b + dy, t + 1) : b,
    mode[1] === "e" ? clamp(r + dx, l + 1) : r];
}
