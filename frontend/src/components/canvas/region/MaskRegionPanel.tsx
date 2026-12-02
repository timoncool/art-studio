import { useTranslation } from "react-i18next";
import type { Area } from "./regionApi";
import { band, DEFAULT_AREA, MAX_BAND } from "./regionState";

const fields = ["expansion", "blend", "softness"] as const;
const contexts = ["auto", "selection_bounds", "whole"] as const;

export default function MaskRegionPanel({ area, areas, change, useLayer }: {
  area: Area; areas: number; change: (area: Area) => void; useLayer: (() => void) | null;
}) {
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  const changed = fields.some((key) => area[key] !== DEFAULT_AREA[key]) || area.context !== DEFAULT_AREA.context || area.each_area;
  return (
    <details className="region-panel" data-key-area="canvas">
      <summary>
        {t("canvasRegion.area.title")}
        {changed && <span className="region-area-summary">
          {t("canvasRegion.area.changed", {
            expansion: number.format(area.expansion), blend: number.format(area.blend),
            softness: number.format(area.softness), contextLabel: t(`canvasRegion.context.${area.context}`),
          })}
          {area.each_area && areas > 1 && <span>{t("canvasRegion.area.each")}</span>}
        </span>}
      </summary>
      {useLayer && <button type="button" onClick={useLayer}>{t("canvasRegion.area.useLayer")}</button>}
      <p role="status">{t("canvasRegion.area.band", { px: number.format(band(area)) })}</p>
      {band(area) > MAX_BAND && <p role="alert">{t("canvasRegion.error.area_limits")}</p>}
      {fields.map((field) => {
        const max = field === "softness" ? Math.floor((MAX_BAND - 8) / 3) : MAX_BAND;
        const label = t(`canvasRegion.area.${field}`);
        const update = (value: number) => {
          if (Number.isInteger(value) && value >= 0 && value <= max) change({ ...area, [field]: value });
        };
        return <div className="region-range" key={field}>
          <label>
            {label}
            <input type="range" min={0} max={max} value={area[field]} onChange={(event) => update(event.currentTarget.valueAsNumber)} />
          </label>
          <input type="number" aria-label={label} min={0} max={max} value={area[field]} onChange={(event) => update(event.currentTarget.valueAsNumber)} />
        </div>;
      })}
      <label>
        {t("canvasRegion.area.context")}
        <select value={area.context} onChange={(event) => change({ ...area, context: event.currentTarget.value as Area["context"] })}>
          {contexts.map((value) => <option key={value} value={value}>{t(`canvasRegion.context.${value}`)}</option>)}
        </select>
      </label>
      {areas > 1 && <label>
        <input type="checkbox" checked={area.each_area} onChange={(event) => change({ ...area, each_area: event.currentTarget.checked })} />
        {t("canvasRegion.area.each")}
      </label>}
      <button type="button" disabled={!changed} onClick={() => change({ ...DEFAULT_AREA })}>{t("canvasRegion.reset")}</button>
    </details>
  );
}
