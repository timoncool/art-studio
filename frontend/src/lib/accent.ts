import { THEME_EVENT } from "./theme";

/** The accent a person picked instead of the studio's own fuchsia: one colour, from which the three accent variables
 * of the theme are worked out so that text stays readable (contrast 4.5:1 or more). */
export type Rgb = readonly [number, number, number];
export type Mode = "dark" | "light";
export type AccentVars = { accent: string; fill: string; onAccent: string };

/** The least contrast of text against what lies under it (WCAG 2.2 AA, normal text). */
export const MIN_CONTRAST = 4.5;

/** The swatches offered beside the studio's own accent: tokens of `index.css` holding fills, as a person sees them on
 * a button. */
export const SWATCHES = [
  { id: "violet", token: "--color-swatch-violet" },
  { id: "blue", token: "--color-swatch-blue" },
  { id: "teal", token: "--color-swatch-teal" },
  { id: "green", token: "--color-swatch-green" },
  { id: "amber", token: "--color-swatch-amber" },
  { id: "red", token: "--color-swatch-red" },
] as const;
export type SwatchId = (typeof SWATCHES)[number]["id"];
/** The studio's own fill; the picked accent never overrides it, so the "own" swatch always shows what it gives back. */
export const DEFAULT_TOKEN = "--color-accent-default";

/** The colour a token holds on the page, as `#rrggbb`; null, with an error line, when it cannot be read. */
export function tokenColour(token: string, root: HTMLElement = document.documentElement): string | null {
  const rgb = parseHex(getComputedStyle(root).getPropertyValue(token));
  if (!rgb) {
    console.error(`[ERROR] the colour ${token} of the theme could not be read`);
    return null;
  }
  return toHex(rgb);
}

/** Picks a swatch: keeps and applies the colour its token holds. Nothing changes when the token cannot be read. */
export function pickSwatch(token: string): void {
  const fill = tokenColour(token);
  if (fill !== null) setAccent(fill);
}

const KEY = "art-studio:accent";
/** Sent when the accent changes, so the picker in Settings shows the same choice wherever it was made. */
export const ACCENT_EVENT = "art:accent";

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
const INK: Rgb = [11, 12, 14];

export function parseHex(text: string): Rgb | null {
  const hex = /^#?([0-9a-f]{6})$/i.exec(text.trim())?.[1];
  if (!hex) return null;
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}

export function toHex(rgb: Rgb): string {
  return `#${rgb.map((channel) => Math.round(Math.min(255, Math.max(0, channel))).toString(16).padStart(2, "0")).join("")}`;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const part = channel / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The contrast ratio of two colours, 1 to 21 (WCAG). */
export function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** The text colour on a fill of this colour: white where it reads, else the studio's near-black, else black, which
 * reads on every fill white does not. */
export function textOn(fill: Rgb): Rgb {
  const fits = [WHITE, INK, BLACK].find((ink) => contrast(ink, fill) >= MIN_CONTRAST);
  if (!fits) throw new Error(`no text colour reads on ${toHex(fill)}`);
  return fits;
}

const mix = (from: Rgb, to: Rgb, part: number): Rgb => [0, 1, 2].map((at) => from[at] + (to[at] - from[at]) * part) as unknown as Rgb;

/** The accent as a colour of text and icons over `ground`: the picked colour itself where it reads, else the same hue
 * moved towards white (on a dark ground) or black (on a light one) just far enough to read. */
export function readableOn(base: Rgb, ground: Rgb): Rgb {
  const towards = luminance(ground) < 0.5 ? WHITE : BLACK;
  for (let step = 0; step <= 50; step++) {
    const shade = mix(base, towards, step / 50);
    if (contrast(shade, ground) >= MIN_CONTRAST) return shade;
  }
  return towards;
}

/** The three accent variables for a picked colour over the theme's ground. */
export function accentVars(base: Rgb, ground: Rgb): AccentVars {
  return { accent: toHex(readableOn(base, ground)), fill: toHex(base), onAccent: toHex(textOn(base)) };
}

/** The accent kept in this window's storage: a colour, or null for the studio's own. */
export function savedAccent(): string | null {
  try {
    const kept = localStorage.getItem(KEY);
    const rgb = kept === null ? null : parseHex(kept);
    return rgb ? toHex(rgb) : null;
  } catch (problem) {
    console.error("[ERROR] the accent colour could not be read:", problem);
    return null;
  }
}

const VARS = { accent: "--color-accent", fill: "--color-accent-fill", onAccent: "--color-on-accent" } as const;

/** Puts the accent on the page: a picked colour overrides the theme's three variables, null gives them back to the
 * theme. The ground is read from the theme in force, so the same colour is re-worked when the theme changes. */
export function applyAccent(colour: string | null, root: HTMLElement = document.documentElement): void {
  for (const name of Object.values(VARS)) root.style.removeProperty(name);
  const base = colour === null ? null : parseHex(colour);
  if (!base) return;
  const ground = parseHex(getComputedStyle(root).getPropertyValue("--color-surface-2"));
  if (!ground) {
    console.error("[ERROR] the accent colour was not applied: the theme's surface colour could not be read");
    return;
  }
  const vars = accentVars(base, ground);
  for (const [part, name] of Object.entries(VARS)) root.style.setProperty(name, vars[part as keyof AccentVars]);
}

/** Keeps and applies an accent (null: the studio's own), and tells the rest of the window. */
export function setAccent(colour: string | null): void {
  const rgb = colour === null ? null : parseHex(colour);
  const next = rgb ? toHex(rgb) : null;
  try {
    if (next === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch (problem) {
    console.error("[ERROR] the accent colour could not be kept:", problem);
  }
  applyAccent(next);
  window.dispatchEvent(new CustomEvent<string | null>(ACCENT_EVENT, { detail: next }));
}

/** Applies the kept accent now and again whenever the theme changes, here or in the system. Returns the stop. */
export function followTheme(): () => void {
  const again = () => applyAccent(savedAccent());
  again();
  const system = window.matchMedia("(prefers-color-scheme: light)");
  window.addEventListener(THEME_EVENT, again);
  system.addEventListener("change", again);
  return () => {
    window.removeEventListener(THEME_EVENT, again);
    system.removeEventListener("change", again);
  };
}
