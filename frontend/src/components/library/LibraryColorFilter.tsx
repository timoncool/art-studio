import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { SearchState } from "../create/search/worksQuery";
import { useLibrarySearch } from "./librarySearch";

type Color = SearchState["color"];
type Theme = "all" | "warm" | "cool" | "dark" | "light";
const THEMES: Theme[] = ["all", "warm", "cool", "dark", "light"];
const EMPTY_PALETTE: { hex: string; count: number }[] = [];

function hsl(hex: string): { h: number; s: number; l: number } | null {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) return null;
  const [r, g, b] = match.slice(1).map((part) => Number.parseInt(part, 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return { h, s, l };
}

function matchesTheme(hex: string, theme: Theme): boolean {
  if (theme === "all") return true;
  const color = hsl(hex);
  if (!color) return false;
  if (theme === "dark") return color.l < 0.38;
  if (theme === "light") return color.l > 0.62;
  if (color.s < 0.18) return false;
  if (theme === "warm") return color.h < 70 || color.h >= 300;
  return color.h >= 150 && color.h < 300;
}

export function LibraryColorFilter({ value, onChange, inline = false }: {
  value: Color; onChange: (value: Color) => void; inline?: boolean;
}) {
  const { t } = useTranslation();
  const palette = useLibrarySearch((state) => state.facets?.palette) ?? EMPTY_PALETTE;
  const [hex, setHex] = useState(value?.hex ?? palette[0]?.hex ?? "#8070cc");
  const [distance, setDistance] = useState(value?.distance ?? 48);
  const [theme, setTheme] = useState<Theme>("all");
  const external = value ? `${value.hex}:${value.distance}` : "";
  const [synced, setSynced] = useState(external);
  if (external !== synced) {
    setSynced(external);
    if (value) { setHex(value.hex); setDistance(value.distance); }
  }
  const valid = /^#[0-9a-f]{6}$/i.test(hex);
  const shown = palette.filter((swatch) => matchesTheme(swatch.hex, theme));
  const commit = (nextHex: string, nextDistance = distance) => {
    if (/^#[0-9a-f]{6}$/i.test(nextHex)) onChange({ hex: nextHex.toLowerCase(), distance: nextDistance });
  };
  return <details className={inline ? "lb-filter-color" : "lb-popover"}>
    <summary>{value && <span className="inline-block size-3 rounded-full" style={{ backgroundColor: value.hex }} />}
      {value?.hex ?? t("studioTools.color")}</summary>
    <div className={inline ? "lb-gallery-fields" : "lb-gallery-fields lb-popover-panel"}>
      {palette.length > 0 ? <>
        <div className="lb-color-themes" role="group" aria-label={t("library.color.themes")}>
          {THEMES.map((entry) => <button key={entry} type="button" className="cr-chip cr-small aria-pressed:border-[var(--color-accent)]!"
            aria-pressed={theme === entry} onClick={() => setTheme(entry)}>
            {t(`library.color.${entry}`)}
          </button>)}
        </div>
        <div className="lb-color-swatches" role="group" aria-label={t("library.color.palette")}>
          {shown.map((swatch) => <button key={swatch.hex} type="button" className="lb-color-swatch"
            style={{ backgroundColor: swatch.hex }}
            aria-pressed={value?.hex.toLowerCase() === swatch.hex.toLowerCase()}
            aria-label={t("library.color.swatch", { hex: swatch.hex, count: swatch.count })}
            title={`${swatch.hex} · ${swatch.count}`}
            onClick={() => {
              setHex(swatch.hex);
              onChange({ hex: swatch.hex.toLowerCase(), distance });
            }} />)}
        </div>
        {shown.length === 0 && <p className="cr-note">{t("library.color.none")}</p>}
      </> : <p className="cr-note">{t("library.color.empty")}</p>}
      <label>{t("studioTools.hex")}
        <input className="cr-input" value={hex} maxLength={7} aria-invalid={!valid}
          style={{ minHeight: 36 }} onChange={(event) => setHex(event.currentTarget.value)}
          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
          onBlur={() => commit(hex)} />
      </label>
      <label>{t("studioTools.distance")} · {distance}
        <input type="range" min={0} max={100} value={distance}
          onChange={(event) => setDistance(event.currentTarget.valueAsNumber)}
          onPointerUp={(event) => commit(hex, event.currentTarget.valueAsNumber)}
          onKeyUp={(event) => commit(hex, event.currentTarget.valueAsNumber)}
          onBlur={(event) => commit(hex, event.currentTarget.valueAsNumber)} />
      </label>
      {value && <button type="button" className="cr-chip" onClick={() => onChange(undefined)}>{t("studioTools.clear")}</button>}
    </div>
  </details>;
}
