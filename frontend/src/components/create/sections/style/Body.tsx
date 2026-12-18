import { useState } from "react";
import { listed } from "./logic";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, Palette, LayoutGrid, Star, X } from "lucide-react";
import { art, type ModelCard } from "../../../../lib/art";
import FaultNote from "../../prompt/FaultNote";
import { useStyle } from "./store";
import "./style.css";

export default function Body({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const { chosen: activeStyles, paused, list, covers, phase, error } = useStyle();
  const chosen = paused ?? activeStyles;
  const [text, setText] = useState("");
  const [liked, setLiked] = useState(false);
  const shown = listed(list, text, liked);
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
        <input type="search" className="cr-input" value={text} placeholder={t("prompts.style.search")} aria-label={t("prompts.style.search")} onChange={event => setText(event.target.value)} />
        <button type="button" className="cr-icon" aria-label={t("prompts.style.likedOnly")} title={t("prompts.style.likedOnly")} aria-pressed={liked} onClick={() => setLiked(!liked)}><Star size={16} /></button>
        <button type="button" className="cr-icon" title={t("prompts.style.choose")} aria-label={t("prompts.style.choose")} onClick={() => useStyle.getState().open()}><LayoutGrid size={16} /></button>
      </div>
      <div className="cr-catalog-cards">
        {shown.map(style => <button type="button" key={style.id} title={style.prompt} aria-pressed={chosen.includes(style.id)} onClick={() => useStyle.getState().toggle(style.id)}>
          {style.has_cover && <img loading="lazy" alt="" src={art.styleCoverUrl(style, covers[style.id] ?? 0)} />}
          <span>{style.name}</span>
        </button>)}
      </div>
      {!shown.length && phase === "ready" && <small className="st-muted">{liked ? t("prompts.style.noLiked") : t("prompts.style.nothing", {text})}</small>}
    </div>
  );
}
