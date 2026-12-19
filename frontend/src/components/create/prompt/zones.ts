export type Box = [number, number, number, number];
export type ElementSpec = { type: string; desc: string; text?: string; bbox?: Box };
export type StyleDescription = {
  aesthetics?: string;
  lighting?: string;
  photo?: string;
  medium?: string;
  color_palette?: string[];
};
export type Compositional = {
  background: string;
  elements: ElementSpec[];
  canvas?: string;
  layout?: string;
};
export type Caption = {
  high_level_description?: string;
  style_description?: StyleDescription;
  compositional_deconstruction: Compositional;
};

export function emptyCaption(): Caption {
  return { high_level_description: "", compositional_deconstruction: { background: "", elements: [] } };
}

/** Parses a caption written as JSON, or turns plain prompt text into a caption with the whole text as the scene. */
export function parseCaption(raw: string): Caption | null {
  if (!raw.trimStart().startsWith("{")) {
    return { high_level_description: raw, compositional_deconstruction: { background: "", elements: [] } };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const layout = parsed.compositional_deconstruction;
    if (typeof (parsed.high_level_description ?? "") !== "string" || typeof layout?.background !== "string" ||
        !Array.isArray(layout.elements) || !layout.elements.every((e: ElementSpec) =>
          typeof e?.type === "string" && typeof e.desc === "string" &&
          (e.text === undefined || typeof e.text === "string") &&
          (e.bbox === undefined || validBox(e.bbox)))) return null;
    const style = parsed.style_description;
    if (style !== undefined) {
      if (!style || typeof style !== "object" || Array.isArray(style)) return null;
      for (const key of ["aesthetics", "lighting", "photo", "medium"] as const) {
        if (style[key] !== undefined && typeof style[key] !== "string") return null;
      }
      if (style.color_palette !== undefined &&
          (!Array.isArray(style.color_palette) || !style.color_palette.every((color: unknown) => typeof color === "string"))) return null;
    }
    for (const key of ["canvas", "layout"] as const) {
      if (layout[key] !== undefined && typeof layout[key] !== "string") return null;
    }
    return parsed as Caption;
  } catch { return null; }
}

/** The caption only when the prompt really is a JSON object; plain text that starts with a brace stays plain. */
export function structuredCaption(raw: string): Caption | null {
  const text = raw.trim();
  if (!text.startsWith("{") || !text.endsWith("}")) return null;
  return parseCaption(text);
}

/** Removes empty optional fields so the caption sent to the model stays compact. */
export function cleanCaption(caption: Caption): Caption {
  const layout = { ...caption.compositional_deconstruction };
  for (const key of ["canvas", "layout"] as const) {
    if (layout[key] !== undefined && !layout[key]!.trim()) delete layout[key];
  }
  const copy = { ...caption, compositional_deconstruction: layout } as Caption;
  const style = caption.style_description;
  if (style) {
    const cleaned: StyleDescription & Record<string, unknown> = { ...style };
    for (const key of ["aesthetics", "lighting", "photo", "medium"] as const) {
      if (cleaned[key] !== undefined && !cleaned[key]!.trim()) delete cleaned[key];
    }
    if (cleaned.color_palette && cleaned.color_palette.length === 0) delete cleaned.color_palette;
    if (Object.keys(cleaned).length > 0) copy.style_description = cleaned;
    else delete copy.style_description;
  }
  return copy;
}

/** Plain text a person can edit without seeing the caption structure. */
export function captionToText(caption: Caption): string {
  const parts: string[] = [];
  const add = (text: string | undefined) => { if (text?.trim()) parts.push(text.trim()); };
  add(caption.high_level_description);
  const style = caption.style_description;
  if (style) add([style.medium, style.aesthetics, style.lighting, style.photo].map((value) => value?.trim()).filter((value): value is string => Boolean(value)).join(", "));
  add(caption.compositional_deconstruction.background);
  add(caption.compositional_deconstruction.canvas);
  add(caption.compositional_deconstruction.layout);
  for (const element of caption.compositional_deconstruction.elements) {
    add(element.type === "text" && element.text ? `${element.text} — ${element.desc}` : element.desc);
  }
  let text = "";
  for (const part of parts) {
    if (!text) text = part;
    else text += /[.!?…:]$/.test(text) ? ` ${part}` : `. ${part}`;
  }
  return text;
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
