import { readFileSync } from "node:fs";
import { join } from "node:path";

const CSS = readFileSync(join(import.meta.dirname, "..", "src", "index.css"), "utf8");

/** The colour tokens of `index.css` with a `#rrggbb` value, by name, as the first rule that sets them writes them. */
export const TOKENS: Record<string, string> = {};
for (const [, name, value] of CSS.matchAll(/(--color-[\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)) if (!(name in TOKENS)) TOKENS[name] = value.toLowerCase();

/** The value of a token; a token missing from `index.css` fails the test that asks for it. */
export function token(name: string): string {
  const value = TOKENS[name];
  if (!value) throw new Error(`${name} is not a colour token of index.css`);
  return value;
}

/** Puts the accent swatches and the studio's own fill on the page, which jsdom does not get from the stylesheet. */
export function putSwatchTokens(root: HTMLElement = document.documentElement): void {
  for (const [name, value] of Object.entries(TOKENS)) if (name.startsWith("--color-swatch-") || name === "--color-accent-default") root.style.setProperty(name, value);
}
