import { useTranslation } from "react-i18next";
import type { Area } from "./regionApi";
import { band, DEFAULT_AREA, MAX_BAND } from "./regionState";

const fields = ["expansion", "softness"] as const;

export default function MaskRegionPanel({ area, areas, change, useLayer }: {
  area: Area; areas: number; change: (area: Area) => void; useLayer: (() => void) | null;
}) {
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  const changed = fields.some((key) => area[key] !== DEFAULT_AREA[key]) || area.each_area;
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
          {area.target_long_side !== undefined && <span>{t("canvasRegion.resolution")} · {area.target_long_side} {t("create.pixelUnit")}</span>}
        </span>}
      </summary>
      {useLayer && <button type="button" onClick={useLayer}>{t("canvasRegion.area.useLayer")}</button>}
      <p role="status">{t("canvasRegion.area.band", { px: number.format(band(area)) })}</p>
      {band(area) > MAX_BAND && <p role="alert">{t("canvasRegion.error.area_limits")}</p>}
      {fields.map((field) => {
        const max = field === "softness" ? Math.floor((MAX_BAND - area.expansion - 8) / 3) : MAX_BAND - Math.max(area.blend, 3 * area.softness + 8);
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
      {areas > 1 && <label>
        <input type="checkbox" checked={area.each_area} onChange={(event) => change({ ...area, each_area: event.currentTarget.checked })} />
        {t("canvasRegion.area.each")}
      </label>}
      <button type="button" disabled={!changed} onClick={() => change({ ...area, expansion: DEFAULT_AREA.expansion, softness: DEFAULT_AREA.softness, each_area: false })}>{t("canvasRegion.reset")}</button>
    </details>
  );
}
