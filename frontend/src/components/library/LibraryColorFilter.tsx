import { Check, ChevronDown, X } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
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
  const { t, i18n } = useTranslation();
  const hintId = useId();
  const controlsRef = useRef<HTMLDetailsElement>(null);
  // Search clears facets while loading. The palette excludes the color predicate,
  // so keep the same buttons and keyboard focus until the next response arrives.
  const scope = useLibrarySearch((s) => JSON.stringify([s.projectId, { ...s.state, color: undefined }]));
  const incoming = useLibrarySearch((s) => s.facets?.palette);
  const loading = useLibrarySearch((s) => s.phase === "loading");
  const [cached, setCached] = useState({ scope, palette: incoming });
  if (scope !== cached.scope || (incoming && incoming !== cached.palette)) setCached({ scope, palette: incoming });
  const palette = incoming ?? (loading && scope === cached.scope ? cached.palette : undefined) ?? EMPTY_PALETTE;
  const selected = value ? [value.hex, ...(value.extra ?? [])].map((entry) => entry.toLowerCase()) : [];
  const [draft, setDraft] = useState<string | null>(null);
  const hex = draft ?? value?.hex ?? palette[0]?.hex ?? "";
  const [distance, setDistance] = useState(value?.distance ?? 48);
  const [theme, setTheme] = useState<Theme>("all");
  const external = value ? `${selected.join(",")}:${value.distance}` : "";
  const [synced, setSynced] = useState(external);
  if (external !== synced) {
    setSynced(external);
    setDraft(null);
    setDistance(value?.distance ?? 48);
  }
  const valid = /^#[0-9a-f]{6}$/i.test(hex);
  const shown = useMemo(() => palette.filter((swatch) => matchesTheme(swatch.hex, theme)), [palette, theme]);
  const update = (colors: string[], nextDistance = distance) => {
    const [first, ...extra] = colors;
    setDraft(null);
    onChange(first ? { hex: first, distance: nextDistance, ...(extra.length && { extra }) } : undefined);
  };
  const commit = (nextHex: string, nextDistance = distance) => {
    if (!/^#[0-9a-f]{6}$/i.test(nextHex)) return;
    const normalized = nextHex.toLowerCase();
    const adding = !selected.includes(normalized);
    if (adding && selected.length >= 16) return;
    if (!adding && nextDistance === value?.distance) { setDraft(null); return; }
    update(adding ? [...selected, normalized] : selected, nextDistance);
  };
  const remove = (entry: string) => update(selected.filter((item) => item !== entry));
  const selection = selected.length > 0 && (
    <div className="lb-color-selected" role="group" aria-label={t("library.color.selected")}>
      {selected.map((entry) => <button key={entry} type="button" className="cr-chip cr-small"
        aria-label={t("library.color.remove", { hex: entry })} onClick={(event) => {
          const button = event.currentTarget;
          const adjacent = button.nextElementSibling ?? button.previousElementSibling;
          (adjacent instanceof HTMLElement ? adjacent : controlsRef.current?.querySelector("summary"))?.focus();
          remove(entry);
        }}>
        <span className="inline-block size-3 rounded-full" style={{ backgroundColor: entry }} />
        {entry}<X size={12} aria-hidden="true" />
      </button>)}
      <button type="button" className="cr-chip cr-small" onClick={() => {
        controlsRef.current?.querySelector("summary")?.focus();
        update([]);
      }}>{t("studioTools.clear")}</button>
    </div>
  );
  const help = <p id={hintId} className="cr-note">{t("library.color.combine")}</p>;
  const swatches = (
    <div className="lb-color-swatches" role="group" aria-describedby={hintId} aria-label={t("library.color.palette")}>
      {shown.map((swatch) => {
        const entry = swatch.hex.toLowerCase();
        const checked = selected.includes(entry);
        return <button key={swatch.hex} type="button" className="lb-color-swatch"
          style={{ backgroundColor: swatch.hex }} aria-pressed={checked} disabled={!checked && selected.length >= 16}
          aria-label={t("library.color.swatch", { hex: swatch.hex, count: swatch.count })}
          title={`${swatch.hex} · ${swatch.count.toLocaleString(i18n.language)}`}
          onClick={() => checked ? remove(entry) : commit(entry)}>
          {checked && <Check aria-hidden="true" size={16} />}
        </button>;
      })}
    </div>
  );
  const controls = <details ref={controlsRef} className={inline ? "lb-filter-color" : "lb-popover"}
    onToggle={(event) => { if (inline && !event.currentTarget.open) setTheme("all"); }}>
    <summary>{value && <span className="inline-block size-3 rounded-full" style={{ backgroundColor: value.hex }} />}
      {selected.length > 1 ? `${t("studioTools.color")} · ${selected.length}` : value?.hex ?? t("studioTools.color")}<ChevronDown size={14} aria-hidden="true" /></summary>
    <div className={inline ? "lb-gallery-fields" : "lb-gallery-fields lb-popover-panel"}>
      {palette.length > 0 ? <>
        <div className="lb-color-themes" role="group" aria-label={t("library.color.themes")}>
          {THEMES.map((entry) => <button key={entry} type="button" className="cr-chip cr-small aria-pressed:border-[var(--color-accent)]!"
            aria-pressed={theme === entry} onClick={() => setTheme(entry)}>
            {t(`library.color.${entry}`)}
          </button>)}
        </div>
        {!inline && swatches}
        {shown.length === 0 && <p className="cr-note">{t("library.color.none")}</p>}
      </> : <p className="cr-note">{t("library.color.empty")}</p>}
      {!inline && <>{help}{selection}</>}
      <label>{t("studioTools.hex")}
        <input className="cr-input" value={hex} maxLength={7} aria-invalid={draft !== null && !valid}
          style={{ minHeight: 36 }} onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            commit(hex);
          }}
          onBlur={() => { if (draft !== null) commit(hex); }} />
      </label>
      <label>{t("studioTools.distance")} · {distance}
        <input type="range" disabled={!valid} min={0} max={100} value={distance}
          onChange={(event) => setDistance(event.currentTarget.valueAsNumber)}
          onPointerUp={(event) => commit(hex, event.currentTarget.valueAsNumber)}
          onKeyUp={(event) => {
            if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) {
              commit(hex, event.currentTarget.valueAsNumber);
            }
          }} />
      </label>
    </div>
  </details>;
  if (!inline) return controls;
  return <div className="lb-color-quick">
    {controls}
    {palette.length > 0 && swatches}
    {selection}
    {help}
  </div>;
}
