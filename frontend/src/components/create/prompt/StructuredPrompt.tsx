import { useTranslation } from "react-i18next";
import { ChevronRight, Scan } from "lucide-react";
import type { ModelCard } from "../../../lib/art";
import { cleanCaption, type Caption } from "./zones";
import "./structured.css";

export default function StructuredPrompt({ model, caption, onChange, onPlain, onEdit }: {
  model: ModelCard;
  caption: Caption;
  onChange: (text: string) => void;
  onPlain: () => void;
  onEdit: (index?: number) => void;
}) {
  const { t } = useTranslation();
  const layout = caption.compositional_deconstruction;
  const style = caption.style_description;
  const elements = layout.elements;
  const updateScene = (text: string) => onChange(JSON.stringify(cleanCaption({ ...caption, high_level_description: text })));
  const rows: { id: string; label: string; value: string }[] = [];
  const addRow = (id: string, label: string, value: string | undefined) => {
    if (value?.trim()) rows.push({ id, label, value: value.trim() });
  };
  addRow("background", t("zones.bg"), layout.background);
  if (style) {
    addRow("aesthetics", t("zones.optAesthetics"), style.aesthetics);
    addRow("lighting", t("zones.optLighting"), style.lighting);
    addRow("photo", t("zones.optPhoto"), style.photo);
    addRow("medium", t("zones.optMedium"), style.medium);
    if (style.color_palette?.length) addRow("palette", t("zones.optPalette"), style.color_palette.join(" "));
  }
  addRow("canvas", t("zones.optCanvas"), layout.canvas);
  addRow("layout", t("zones.optLayout"), layout.layout);
  return (
    <div className="pf-struct" role="group" aria-label={t("zones.structuredTitle")}>
      <div className="pf-struct-head">
        <div className="pf-struct-title">
          <Scan size={15} aria-hidden="true" />
          <b>{t("zones.structuredTitle")}</b>
          <span>{model.name}</span>
        </div>
        <div className="pf-struct-acts">
          <button type="button" className="cr-chip cr-small" onClick={() => onEdit()}>
            <Scan size={14} />{t("zones.configure")}
          </button>
          <button type="button" className="cr-chip cr-small gh" onClick={onPlain}>{t("zones.asPlain")}</button>
        </div>
      </div>
      <label className="pf-struct-scene">
        <span>{t("zones.scene")}</span>
        <textarea
          rows={2}
          value={caption.high_level_description ?? ""}
          placeholder={t("zones.sceneHint")}
          onChange={(event) => updateScene(event.target.value)}
        />
      </label>
      {rows.length > 0 && (
        <dl className="pf-struct-meta">
          {rows.map((row) => (
            <div key={row.id}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {elements.length > 0 && (
        <ol className="pf-struct-zones" aria-label={t("zones.zonesList")}>
          {elements.map((element, index) => (
            <li key={index}>
              <button
                type="button"
                aria-label={`${t("zones.zone")} ${index + 1}: ${element.text || element.desc || t("zones.zone")}`}
                onClick={() => onEdit(index)}
              >
                <b>{index + 1}</b>
                <span className="pf-struct-kind">{element.type === "text" ? t("zones.text") : t("zones.obj")}</span>
                <span className="pf-struct-desc">
                  {element.text && <em>{element.text}</em>}
                  {element.text && element.desc ? " — " : ""}
                  {element.desc || t("zones.zone")}
                </span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
