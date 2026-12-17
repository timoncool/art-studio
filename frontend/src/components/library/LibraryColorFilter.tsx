import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { SearchState } from "../create/search/worksQuery";

type Color = SearchState["color"];

export function LibraryColorFilter({ value, onChange }: { value: Color; onChange: (value: Color) => void }) {
  const { t } = useTranslation();
  const [hex, setHex] = useState(value?.hex ?? "#8070cc");
  const [distance, setDistance] = useState(value?.distance ?? 48);
  const valid = /^#[0-9a-f]{6}$/i.test(hex);
  return <details className="lb-gallery-settings">
    <summary>{value && <span className="inline-block size-3 rounded-full" style={{ backgroundColor: value.hex }} />}
      {value?.hex ?? t("studioTools.color")}</summary>
    <div className="lb-gallery-fields">
      <label>{t("studioTools.color")}
        <input type="color" value={valid ? hex : "#000000"} onChange={e => setHex(e.target.value)} />
      </label>
      <label>{t("studioTools.hex")}<input value={hex} maxLength={7} aria-invalid={!valid} onChange={e => setHex(e.target.value)} /></label>
      <label>{t("studioTools.distance")} · {distance}
        <input type="range" min={0} max={100} value={distance} onChange={e => setDistance(e.target.valueAsNumber)} />
      </label>
      <button type="button" className="cr-chip" disabled={!valid} onClick={e => {
        e.currentTarget.closest("details")?.removeAttribute("open");
        onChange({ hex, distance });
      }}>{t("studioTools.apply")}</button>
      {value && <button type="button" className="cr-chip" onClick={() => onChange(undefined)}>{t("studioTools.clear")}</button>}
    </div>
  </details>;
}
