import { useTranslation } from "react-i18next";
import type { Sides, Size } from "../../lib/art";
import { useCreate } from "./createStore";

/** A single added strip needs only its adjoining source pixels. On two
 * or more edges the enclosing context rectangle is the entire picture. */
export default function ExtendContext({ source, sides }: { source: Size; sides: Sides }) {
  const { t } = useTranslation();
  const requested = useCreate(s => s.extendContext);
  const grid = useCreate(s => s.models.find(model => model.id === s.modelId)?.size);
  const strips = Object.values(sides).filter(v => v > 0);
  if (strips.length !== 1) return null;
  const step = Math.max(1, grid?.multiple ?? 16);
  const max = sides.top || sides.bottom ? source.height : source.width;
  const min = Math.min(max, Math.ceil(Math.max(64, (grid?.min_side ?? 256) - strips[0]) / step) * step);
  const value = Math.min(max, Math.max(min, Math.ceil(requested / step) * step));
  if (min === max) return null;
  return <label className="cr-context-range" title={t("create.extendContextHint")}>
    <span>{t("create.extendContext")}</span>
    <input type="range" min={min} max={max} step={step} value={value} aria-label={t("create.extendContext")}
      aria-valuetext={value + " " + t("create.pixelUnit")} onChange={event => useCreate.getState().set({ extendContext: Number(event.currentTarget.value) })} />
    <span className="mono">{value} {t("create.pixelUnit")}</span>
  </label>;
}
