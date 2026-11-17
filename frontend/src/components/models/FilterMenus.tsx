import { useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Bookmark, SlidersHorizontal, X } from "lucide-react";
import { named } from "../../lib/a11y";
import type { Family } from "./modelsLogic";
import { useModels } from "./modelsStore";

/** A small panel under a button of the filters: it closes when the focus leaves it and on Escape. */
function Pop({ label, icon, children }: { label: string; icon: ReactNode; children: ReactNode }) {
  const left = (event: FocusEvent<HTMLDetailsElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  };
  const onKey = (event: KeyboardEvent<HTMLDetailsElement>) => {
    if (event.key !== "Escape" || !event.currentTarget.open) return;
    event.stopPropagation();
    event.currentTarget.open = false;
    event.currentTarget.querySelector("summary")?.focus();
  };
  return (
    <details className="md-pop" onBlur={left} onKeyDown={onKey}>
      <summary className="md-btn">{icon}{label}</summary>
      <div className="md-pop-box" tabIndex={-1}>{children}</div>
    </details>
  );
}

/** The filters of the tab kept under names: one click brings a set of filters back. */
export function PresetsMenu({ source }: { source: string }) {
  const { t } = useTranslation();
  const list = useModels((s) => s.presets[source]);
  const problem = useModels((s) => s.presetProblem);
  const [name, setName] = useState("");
  const act = useModels.getState();
  return (
    <Pop label={t("models.presets.title")} icon={<Bookmark size={14} />}>
      {(!list || list.length === 0) && <p className="md-quiet">{t("models.presets.none")}</p>}
      {list?.map((preset) => (
        <div key={preset.name} className="md-pop-row">
          <button type="button" className="md-pick" onClick={() => act.applyPreset(preset.name)}>{preset.name}</button>
          <button type="button" className="md-icon" {...named(t("models.presets.drop", { name: preset.name }))} onClick={() => act.dropPreset(preset.name)}><X size={14} /></button>
        </div>
      ))}
      {problem && <p className="md-note bad" role="alert">{t("models.presets.stale", { name: problem })}</p>}
      <form className="md-pop-row" onSubmit={(event) => { event.preventDefault(); act.savePreset(name); setName(""); }}>
        <input className="md-input" value={name} placeholder={t("models.presets.name")} aria-label={t("models.presets.name")} onChange={(event) => setName(event.target.value)} />
        <button type="submit" className="md-btn" disabled={!name.trim()}>{t("models.presets.save")}</button>
      </form>
    </Pop>
  );
}

/** Which bases the tab offers among its filters: a base without a tick is not shown as a chip and is not asked for. */
export function BasesMenu({ families }: { families: Family[] }) {
  const { t } = useTranslation();
  const hidden = useModels((s) => s.hiddenBases);
  return (
    <Pop label={t("models.bases.title")} icon={<SlidersHorizontal size={14} />}>
      <p className="md-quiet">{t("models.bases.hint")}</p>
      {families.map((family) => (
        <label key={family.id} className="md-pop-check">
          <input type="checkbox" checked={!hidden.includes(family.id)} onChange={(event) => useModels.getState().setBaseHidden(family.id, !event.target.checked)} />
          <span>{family.name}</span>
        </label>
      ))}
    </Pop>
  );
}
