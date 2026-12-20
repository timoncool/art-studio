import { ArrowUpRight, Circle, Minus, Square, Triangle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { openShape, type ShapeStyle } from "./shapes";

const choices = [
  ["line", Minus], ["arrow", ArrowUpRight], ["rectangle", Square], ["ellipse", Circle], ["triangle", Triangle],
] as const;

export function ShapeOptions({ value, change }: { value: ShapeStyle; change: (next: ShapeStyle) => void }) {
  const { t } = useTranslation();
  const width = t("canvas.tool.shapeWidth");
  return <>
    <div className="cv-shape-choices" role="group" aria-label={t("canvas.tool.shapes")}>
      {choices.map(([kind, Icon]) => {
        const label = t(`canvas.tool.shape_${kind}`);
        return <button type="button" key={kind} className="cr-icon" aria-label={label} title={label}
          aria-pressed={value.kind === kind} onClick={() => change({ ...value, kind })}>
          <Icon size={16} aria-hidden />
        </button>;
      })}
    </div>
    <label className="cv-fabric-field">{t("canvas.tool.shapeStroke")}
      <input type="color" value={value.stroke} onChange={e => change({ ...value, stroke: e.target.value })} />
    </label>
    <div className="cv-fabric-field cv-fabric-size" role="group" aria-label={width}>
      <span>{width}</span>
      <input type="range" aria-label={width} min={1} max={128} value={value.width}
        onChange={e => change({ ...value, width: e.target.valueAsNumber })} />
      <input type="number" aria-label={width} min={1} max={128} value={value.width}
        onFocus={e => e.target.select()} onChange={e => {
          const next = e.target.valueAsNumber;
          if (Number.isInteger(next) && next >= 1 && next <= 128) change({ ...value, width: next });
        }} />
    </div>
    {!openShape(value.kind) && <div className="cv-fabric-field">
      <label><input type="checkbox" checked={value.filled}
        onChange={e => change({ ...value, filled: e.target.checked })} /> {t("canvas.tool.shapeFill")}</label>
      <input type="color" aria-label={t("canvas.tool.shapeFillColor")} value={value.fill}
        onChange={e => change({ ...value, fill: e.target.value, filled: true })} />
    </div>}
    <span className="cv-fabric-field">{t(openShape(value.kind) ? "canvas.tool.shapeLineTip" : "canvas.tool.shapeTip")}</span>
  </>;
}
