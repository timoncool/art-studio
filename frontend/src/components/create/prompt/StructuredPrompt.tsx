import { useTranslation } from "react-i18next";
import { Scan } from "lucide-react";
import { cleanCaption, type Caption } from "./zones";
import "./structured.css";

export default function StructuredPrompt({ caption, onChange, onPlain, onEdit }: {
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
          <Scan size={14} aria-hidden="true" />
          <b>{t("zones.structuredTitle")}</b>
          <span className="pf-struct-count" aria-label={t("zones.zonesList")}>{elements.length}</span>
        </div>
        <div className="pf-struct-acts">
          <button type="button" className="pf-struct-act" onClick={() => onEdit()}>
            <Scan size={13} aria-hidden="true" />{t("zones.configure")}
          </button>
          <button type="button" className="pf-struct-link" onClick={onPlain}>{t("zones.asPlain")}</button>
        </div>
      </div>
      <textarea
        className="pf-struct-scene"
        rows={1}
        value={caption.high_level_description ?? ""}
        placeholder={t("zones.sceneHint")}
        aria-label={t("zones.scene")}
        onChange={(event) => updateScene(event.target.value)}
      />
      {rows.length > 0 && (
        <dl className="pf-struct-meta">
          {rows.map((row) => (
            <div key={row.id} title={`${row.label}: ${row.value}`}>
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
                title={element.text || element.desc || t("zones.zone")}
                aria-label={`${t("zones.zone")} ${index + 1}: ${element.text || element.desc || t("zones.zone")}`}
                onClick={() => onEdit(index)}
              >
                <b>{index + 1}</b>
                {element.type === "text" && <small>{t("zones.text")}</small>}
                <span>{element.text || element.desc || t("zones.zone")}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
