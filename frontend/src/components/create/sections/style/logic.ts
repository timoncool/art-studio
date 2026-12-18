import type { PromptStyle } from "../../../../lib/art";

/** Later styles supply the guidance when the recipe leaves it out. */
export function styleGuidance(chosen: string[], styles: PromptStyle[]): number | undefined {
  for (let i = chosen.length - 1; i >= 0; i--) {
    const guidance = styles.find((style) => style.id === chosen[i])?.params?.guidance;
    if (typeof guidance === "number") return guidance;
  }
  return undefined;
}

/** Adds the id at the end of the chosen ones, or takes it out when it is there. */
export function toggled(chosen: string[], id: string): string[] {
  return chosen.includes(id) ? chosen.filter((one) => one !== id) : [...chosen, id];
}

/** Moves the id one place towards the front (-1) or the back (1); a place beyond the ends leaves the order as it was. */
export function moved(chosen: string[], id: string, step: -1 | 1): string[] {
  const from = chosen.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= chosen.length) return chosen;
  const next = [...chosen];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** How a style's picture stands against the model the form has now. */
export type CoverState = "none" | "rendering" | "ready" | "other_model" | "failed";

export function coverState(style: PromptStyle, modelId: string | undefined): CoverState {
  if (style.preview_job) return "rendering";
  if (style.preview_error && !style.has_cover) return "failed";
  const coverModel = style.cover?.model;
  if (!style.has_cover || !modelId || !coverModel?.trim()) return "none";
  return coverModel === modelId ? "ready" : "other_model";
}

/** The styles a "render previews" press makes pictures for: those with none, or with one of another model, that are not being made. */
export function toRender(styles: PromptStyle[], modelId: string | undefined, subject?: string): PromptStyle[] {
  return styles.filter((style) => {
    const state = coverState(style, modelId);
    if (state === "none" || state === "failed" || state === "other_model") return true;
    return state === "ready" && subject !== undefined && style.cover?.subject !== subject;
  });
}

export const STYLE_GROUPS = ["photo", "drawing", "digital", "genre", "custom"] as const;
export function styleGroup(style: PromptStyle): typeof STYLE_GROUPS[number] {
  if (!style.builtin) return "custom";
  switch (style.id) {
    case "builtin-photographic": case "builtin-cinematic": case "builtin-film-noir": case "builtin-macro": return "photo";
    case "builtin-watercolor": case "builtin-oil-painting": case "builtin-pencil-sketch": case "builtin-ink-drawing": return "drawing";
    case "builtin-pixel-art": case "builtin-3d-render": case "builtin-low-poly": case "builtin-isometric": case "builtin-flat-vector": return "digital";
    default: return "genre";
  }
}

/** The styles shown in the picker: by name or text, the liked ones only when asked, the liked first. */
export function listed(styles: PromptStyle[], text: string, likedOnly: boolean): PromptStyle[] {
  const wanted = text.trim().toLowerCase();
  return styles
    .filter((style) => (!likedOnly || style.favorite) && (wanted === "" || style.name.toLowerCase().includes(wanted) || style.prompt.toLowerCase().includes(wanted)))
    .sort((a, b) => Number(b.favorite) - Number(a.favorite));
}

/** Ids a window keeps that the service no longer lists. */
export const missingOf = (chosen: string[], styles: PromptStyle[]): string[] => chosen.filter((id) => !styles.some((style) => style.id === id));

/** The names of the chosen styles in their order; an id the service does not list stays as it is. */
export const namesOf = (chosen: string[], styles: PromptStyle[]): string[] => chosen.map((id) => styles.find((style) => style.id === id)?.name ?? id);

/** The settings a style may carry, with the kind each takes (the keys the service accepts). */
export const PARAM_FIELDS = [
  { id: "width", number: true }, { id: "height", number: true }, { id: "steps", number: true },
  { id: "guidance", number: true }, { id: "sampler", number: false }, { id: "scheduler", number: false },
] as const;
export type ParamId = (typeof PARAM_FIELDS)[number]["id"];
export type ParamTexts = Record<ParamId, string>;

/** The fields as the person typed them, from a style's params. */
export function paramTexts(params: Record<string, unknown> | undefined): ParamTexts {
  const texts = { width: "", height: "", steps: "", guidance: "", sampler: "", scheduler: "" };
  for (const { id } of PARAM_FIELDS) {
    const value = params?.[id];
    if (value !== undefined && value !== null) texts[id] = String(value);
  }
  return texts;
}

/** The params a style is saved with: a blank field is left out; a number field that is not a number is returned as `bad`. */
export function paramsOf(texts: ParamTexts): { params: Record<string, unknown>; bad: ParamId | null } {
  const params: Record<string, unknown> = {};
  for (const { id, number } of PARAM_FIELDS) {
    const text = texts[id].trim();
    if (text === "") continue;
    if (!number) {
      params[id] = text;
      continue;
    }
    const value = Number(text);
    if (!Number.isFinite(value)) return { params, bad: id };
    params[id] = value;
  }
  return { params, bad: null };
}
