import { useRef, useState } from "react";
import { listed, STYLE_GROUPS, styleGroup } from "./logic";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, Palette, LayoutGrid, Star, X } from "lucide-react";
import { art, type ModelCard } from "../../../../lib/art";
import { faultOf } from "../../prompt/faults";
import FaultNote from "../../prompt/FaultNote";
import { useStyle } from "./store";
import "./style.css";

export default function Body({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const { chosen: activeStyles, paused, list, covers, phase, error } = useStyle();
  const chosen = paused ?? activeStyles;
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const favorite = async (id: string, on: boolean) => {
    if (saving) return;
    setSaving(id);
    setFailure(null);
    try {
      const saved = await art.updateStyle(id, { favorite: on });
      useStyle.setState(state => ({ list: state.list.map(style => style.id === id ? { ...style, favorite: saved.favorite } : style) }));
    } catch (problem) {
      setFailure(faultOf(problem).detail);
    } finally {
      setSaving(null);
    }
  };
  const [liked, setLiked] = useState(false);
  const [category, setCategory] = useState("all");
  const groups = STYLE_GROUPS.filter(group => list.some(style => styleGroup(style) === group));
  const filter = groups.find(group => group === category) ?? "all";
  const shown = listed(list, text, liked).filter(style => filter === "all" || styleGroup(style) === filter);
  return (
    <div className="st-body">
      {phase === "error" && error && (
        <FaultNote fault={error} what={t("prompts.style.loadFailed", { detail: error.detail })} why={t("prompts.fix.other")}
          action={{ label: t("create.prompt.retry"), run: () => void useStyle.getState().load() }} />
      )}
      {chosen.length > 0 && (
        <ol className="st-rows">
          {chosen.map((id, at) => {
            const style = list.find((one) => one.id === id);
            const name = style ? style.name : id;
            return (
              <li key={id} className={`st-row${!style && phase === "ready" ? " bad" : ""}`}>
                <span className="st-thumb">{style?.has_cover ? <img src={art.styleCoverUrl(style, covers[style.id] ?? 0)} alt="" loading="lazy" draggable={false} /> : <Palette size={16} aria-hidden="true" />}</span>
                <span className="st-rowname"><b>{name}</b>{model && style?.cover && style.cover.model !== model.id && <small className="st-muted">{t("prompts.style.cover.other_model")}</small>}</span>
                <button type="button" className="cr-icon" disabled={at === 0} title={t("prompts.style.earlier")} aria-label={t("prompts.style.earlierOf", { name })} onClick={() => useStyle.getState().move(id, -1)}><ArrowUp size={14} /></button>
                <button type="button" className="cr-icon" disabled={at === chosen.length - 1} title={t("prompts.style.later")} aria-label={t("prompts.style.laterOf", { name })} onClick={() => useStyle.getState().move(id, 1)}><ArrowDown size={14} /></button>
                <button type="button" className="cr-icon" title={t("prompts.style.removeOf", { name })} aria-label={t("prompts.style.removeOf", { name })} onClick={() => useStyle.getState().remove(id)}><X size={14} /></button>
              </li>
            );
          })}
        </ol>
      )}
      <div className="cr-catalog-search">
        <input ref={input} type="search" className="cr-input" value={text} placeholder={t("prompts.style.search")} aria-label={t("prompts.style.search")} onChange={event => setText(event.target.value)} />
        <button type="button" className="cr-icon" aria-label={t("prompts.style.likedOnly")} title={t("prompts.style.likedOnly")} aria-pressed={liked} onClick={() => setLiked(!liked)}><Star size={16} /></button>
        <button type="button" className="cr-icon" title={t("prompts.style.choose")} aria-label={t("prompts.style.choose")} onClick={() => useStyle.getState().open()}><LayoutGrid size={16} /></button>
      </div>
      {groups.length > 1 && <select className="cr-input cr-category" aria-label={t("create.assetCategory.label")}
        value={filter} onChange={event => setCategory(event.target.value)}>
        <option value="all">{t("create.assetCategory.all")}</option>
        {groups.map(group => <option key={group} value={group}>{t(`create.assetCategory.${group}`)}</option>)}
      </select>}
      <div className="cr-catalog-cards">
        {shown.map(style => <div key={style.id} className="st-inline-card">
          <button type="button" className="st-pick" title={style.prompt} aria-pressed={chosen.includes(style.id)} onClick={() => useStyle.getState().toggle(style.id)}>
          {style.has_cover && <img loading="lazy" alt="" src={art.styleCoverUrl(style, covers[style.id] ?? 0)} />}
          <span>{style.name}</span>
          </button>
          <button type="button" className="cr-icon" aria-pressed={style.favorite} disabled={saving !== null}
            title={t("prompts.style.favorite")} aria-label={`${t("prompts.style.favorite")} · ${style.name}`}
            onClick={() => void favorite(style.id, !style.favorite)}><Star size={14} /></button>
        </div>)}
      </div>
      {failure && <small role="alert">{failure}</small>}
      {!shown.length && phase === "ready" && <>
        <small className="st-muted" role="status">
          {liked && !list.some(style => style.favorite) ? t("prompts.style.noLiked") :
            t("prompts.style.nothing", { text: text.trim() || (filter === "all" ? t("create.assetCategory.all") : t(`create.assetCategory.${filter}`)) })}
        </small>
        {(liked || text || filter !== "all") && <button className="cr-chip cr-small" type="button" onClick={() => {
          setLiked(false); setCategory("all"); setText(""); input.current?.focus();
        }}>{t("models.resetFilters")}</button>}
      </>}
    </div>
  );
}
