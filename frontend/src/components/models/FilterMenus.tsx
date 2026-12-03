import { useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Bookmark, EyeOff, ListFilter, SlidersHorizontal, TriangleAlert, X } from "lucide-react";
import { named } from "../../lib/a11y";
import { filterCount, HIDES } from "./filterCount";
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

export function FiltersMenu({ source }: { source: string }) {
  const { t, i18n } = useTranslation();
  const hide = useModels((s) => s.hide);
  const favouritesOnly = useModels((s) => s.favouritesOnly);
  const bannedCount = useModels((s) => s.banned.filter((author) => author.startsWith(`${source}:`)).length);
  const count = filterCount(hide, favouritesOnly, bannedCount);
  const label = count === 0
    ? t("models.filters.more", { defaultValue: "Filters" })
    : t("models.filters.moreCount", {
      count,
      defaultValue: "Filters ({{count}})",
      replace: { count: new Intl.NumberFormat(i18n.language).format(count) },
    });
  const act = useModels.getState();
  return (
    <Pop label={label} icon={<ListFilter size={14} aria-hidden="true" />}>
      <label className="md-pop-check" title={t("models.fav.onlyHint")}>
        <input type="checkbox" checked={favouritesOnly} onChange={(event) => act.setFavouritesOnly(event.target.checked)} />
        <span>{t("models.fav.only")}</span>
      </label>
      {HIDES.map((what) => (
        <label key={what} className="md-pop-check">
          <input type="checkbox" checked={hide[what]} onChange={(event) => act.setHide({ [what]: event.target.checked })} />
          <span>{t(`models.hide.${what}`)}</span>
        </label>
      ))}
    </Pop>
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
      {problem && <p className="md-note md-status-text" role="status"><TriangleAlert size={14} className="tone-warn" aria-hidden="true" />{t("models.presets.stale", { name: problem })}</p>}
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

/** The authors of this site whose models are hidden from its grid: the switch that hides them, and each author with a way back. An author is hidden from a tile's menu. */
export function AuthorsMenu({ source }: { source: string }) {
  const { t } = useTranslation();
  const banned = useModels((s) => s.banned);
  const on = useModels((s) => s.hide.banned);
  const start = `${source}:`;
  const authors = banned.filter((one) => one.startsWith(start)).map((one) => one.slice(start.length));
  return (
    <Pop label={t("models.authors.title", { count: authors.length })} icon={<EyeOff size={14} />}>
      {authors.length === 0 && <p className="md-quiet">{t("models.authors.none")}</p>}
      {authors.length > 0 && (
        <label className="md-pop-check">
          <input type="checkbox" checked={on} onChange={(event) => useModels.getState().setHide({ banned: event.target.checked })} />
          <span>{t("models.authors.on")}</span>
        </label>
      )}
      {authors.map((author) => (
        <div key={author} className="md-pop-row">
          <span className="md-pick">{author}</span>
          <button type="button" className="md-icon" {...named(t("models.authors.drop", { author }))} onClick={() => useModels.getState().setBanned(source, author, false)}><X size={14} /></button>
        </div>
      ))}
    </Pop>
  );
}
