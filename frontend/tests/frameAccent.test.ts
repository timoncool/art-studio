import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TOKEN, MIN_CONTRAST, SWATCHES, accentVars, applyAccent, contrast, followTheme, parseHex, pickSwatch, readableOn, savedAccent, setAccent, textOn, toHex, tokenColour, type Rgb } from "../src/lib/accent";
import { savedTheme, setTheme } from "../src/lib/theme";
import { putSwatchTokens, token } from "./themeTokens";

const rgb = (hex: string): Rgb => {
  const parsed = parseHex(hex);
  if (!parsed) throw new Error(hex);
  return parsed;
};
const DARK = rgb("#1a1c22");
const LIGHT = rgb("#edf0f4");

describe("the accent colour", () => {
  it("reads a colour with or without the hash and refuses anything else", () => {
    expect(parseHex("#C026D3")).toEqual([192, 38, 211]);
    expect(parseHex("c026d3")).toEqual([192, 38, 211]);
    expect(parseHex("#fff")).toBeNull();
    expect(parseHex("fuchsia")).toBeNull();
    expect(toHex([192, 38, 211])).toBe("#c026d3");
  });

  it("counts contrast as WCAG does", () => {
    expect(contrast(rgb("#ffffff"), rgb("#000000"))).toBeCloseTo(21, 5);
    expect(contrast(rgb("#ffffff"), rgb("#c026d3"))).toBeCloseTo(4.7, 1);
    expect(contrast(rgb("#777777"), rgb("#777777"))).toBe(1);
  });

  it("puts white text on the studio's fuchsia and dark text on a light fill", () => {
    expect(toHex(textOn(rgb("#a21caf")))).toBe("#ffffff");
    expect(toHex(textOn(rgb("#facc15")))).toBe("#0b0c0e");
  });

  it("finds readable text on every fill, also where neither white nor the near-black reads", () => {
    for (let r = 0; r <= 255; r += 15) for (let g = 0; g <= 255; g += 15) for (let b = 0; b <= 255; b += 15) {
      const fill: Rgb = [r, g, b];
      expect(contrast(textOn(fill), fill), toHex(fill)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
    const between: Rgb = [128, 128, 128];
    expect(contrast([255, 255, 255], between)).toBeLessThan(MIN_CONTRAST);
    expect(contrast(textOn(between), between)).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });

  it("keeps a colour that already reads as text and moves one that does not", () => {
    const bright = rgb("#e879f9");
    expect(toHex(readableOn(bright, DARK))).toBe("#e879f9");
    const deep = rgb("#7c3aed");
    expect(contrast(deep, DARK)).toBeLessThan(MIN_CONTRAST);
    const lifted = readableOn(deep, DARK);
    expect(contrast(lifted, DARK)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(lifted[2]).toBeGreaterThan(lifted[1]);
    const sunk = readableOn(rgb("#facc15"), LIGHT);
    expect(contrast(sunk, LIGHT)).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });

  it("gives every swatch three readable variables on both themes", () => {
    for (const swatch of SWATCHES) for (const ground of [DARK, LIGHT]) {
      const fill = token(swatch.token);
      const vars = accentVars(rgb(fill), ground);
      expect(vars.fill).toBe(fill);
      expect(contrast(rgb(vars.onAccent), rgb(vars.fill)), swatch.id).toBeGreaterThanOrEqual(MIN_CONTRAST);
      expect(contrast(rgb(vars.accent), ground), swatch.id).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
  });
});

describe("the accent on the page", () => {
  const root = document.documentElement;
  beforeEach(() => {
    localStorage.clear();
    root.removeAttribute("style");
    root.style.setProperty("--color-surface-2", "#1a1c22");
  });

  it("overrides the three variables at once and gives them back to the theme", () => {
    applyAccent("#2563eb");
    expect(root.style.getPropertyValue("--color-accent-fill")).toBe("#2563eb");
    expect(root.style.getPropertyValue("--color-on-accent")).toBe("#ffffff");
    expect(contrast(rgb(root.style.getPropertyValue("--color-accent")), DARK)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    applyAccent(null);
    expect(root.style.getPropertyValue("--color-accent")).toBe("");
    expect(root.style.getPropertyValue("--color-accent-fill")).toBe("");
    expect(root.style.getPropertyValue("--color-on-accent")).toBe("");
  });

  it("keeps a custom accent across a theme change and restores the original appearance settings", () => {
    const originalTheme = root.getAttribute("data-theme");
    const surfaces = document.createElement("style");
    surfaces.textContent = `
      :root[data-theme="dark"] { --color-surface-2: ${toHex(DARK)}; }
      :root[data-theme="light"] { --color-surface-2: ${toHex(LIGHT)}; }
    `;
    document.head.append(surfaces);
    root.style.removeProperty("--color-surface-2");
    setTheme("dark");
    const initialSettings = { ...localStorage };
    vi.stubGlobal("matchMedia", () => new EventTarget());
    const stopFollowing = followTheme();
    try {
      setAccent("#7c3aed");
      const onDark = root.style.getPropertyValue("--color-accent");
      expect(savedAccent()).toBe("#7c3aed");

      setTheme("light");
      expect(root.dataset.theme).toBe("light");
      expect(savedTheme()).toBe("light");
      expect(savedAccent()).toBe("#7c3aed");
      expect(root.style.getPropertyValue("--color-accent-fill")).toBe("#7c3aed");
      const onLight = root.style.getPropertyValue("--color-accent");
      expect(onLight).not.toBe(onDark);
      expect(contrast(rgb(onLight), LIGHT)).toBeGreaterThanOrEqual(MIN_CONTRAST);

      setTheme("dark");
      expect(root.dataset.theme).toBe("dark");
      expect(root.style.getPropertyValue("--color-accent")).toBe(onDark);
      setAccent(null);
      expect(savedAccent()).toBeNull();
      expect(root.style.getPropertyValue("--color-accent")).toBe("");
      expect(root.style.getPropertyValue("--color-accent-fill")).toBe("");
      expect(root.style.getPropertyValue("--color-on-accent")).toBe("");
      expect({ ...localStorage }).toEqual(initialSettings);
    } finally {
      stopFollowing();
      vi.unstubAllGlobals();
      surfaces.remove();
      setAccent(null);
      localStorage.clear();
      if (originalTheme === null) root.removeAttribute("data-theme");
      else root.setAttribute("data-theme", originalTheme);
    }
  });

  it("keeps the choice, tells the window, and forgets it with the studio's own", () => {
    const heard: (string | null)[] = [];
    const listen = (event: Event) => heard.push((event as CustomEvent<string | null>).detail);
    window.addEventListener("art:accent", listen);
    setAccent("#16A34A");
    expect(savedAccent()).toBe("#16a34a");
    setAccent(null);
    expect(savedAccent()).toBeNull();
    expect(heard).toEqual(["#16a34a", null]);
    window.removeEventListener("art:accent", listen);
  });

  it("takes a swatch's colour from its token and leaves the studio's own fill alone", () => {
    putSwatchTokens(root);
    expect(token(DEFAULT_TOKEN)).toBe(token("--color-accent-fill"));
    pickSwatch("--color-swatch-blue");
    expect(root.style.getPropertyValue("--color-accent-fill")).toBe(token("--color-swatch-blue"));
    expect(savedAccent()).toBe(token("--color-swatch-blue"));
    expect(tokenColour(DEFAULT_TOKEN, root)).toBe(token(DEFAULT_TOKEN));
    setAccent(null);
    expect(tokenColour(DEFAULT_TOKEN, root)).toBe(token(DEFAULT_TOKEN));
  });

  it("changes nothing and says so when a swatch's token cannot be read", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    setAccent("#16a34a");
    pickSwatch("--color-swatch-missing");
    expect(savedAccent()).toBe("#16a34a");
    expect(logged).toHaveBeenCalledWith("[ERROR] the colour --color-swatch-missing of the theme could not be read");
    logged.mockRestore();
  });
});
