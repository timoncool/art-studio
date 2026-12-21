import { useState } from "react";
import { Search, Check, ChevronRight, Download, ExternalLink, LockKeyhole, ThumbsUp } from "lucide-react";
import { useTranslation } from "react-i18next";
import { fmtBytes } from "../../lib/format";
import type { Edition, FamilyView } from "../../lib/families";
import { publicationDate } from "./editionIndex";
import { useModels } from "./modelsStore";

export function ModelFacts({ info, category }: { info?: Edition; category?: string }) {
  const { t, i18n } = useTranslation();
  if (!info) return null;
  return <div className="fm-facts">
    {category && <span>{category}</span>}
    <span>{t("editions.parameters", { n: info.billions.toLocaleString(i18n.language) })}</span>
    <time dateTime={info.published}>{t("editions.published", { date: publicationDate(info.published, i18n.language) })}</time>
  </div>;
}

export default function ModelEditions({ info }: { info?: Edition }) {
  const { t } = useTranslation();
  if (!info?.weights.length) return null;
  const open = useModels.getState().open;
  return <>
    <section className="fm-editions" aria-label={t("editions.weights")}>
      <div className="fm-row">
        <h3>{t("editions.weights")}</h3>
        <a href={"https://huggingface.co/" + info.repo + "/tree/main"} target="_blank" rel="noreferrer">
          {t("editions.repository")} <ExternalLink size={13} />
        </a>
      </div>
      {info.weights.length > 0 && <>
        <div className="fm-weight-list">
          {info.weights.map(w => <button key={(w.repo ?? info.repo) + w.files[0]} type="button" className="md-pick"
            title={[w.repo ?? info.repo, ...w.files].join("\n")}
            onClick={() => void open({ source: "hf", id: w.repo ?? info.repo, focusFiles: w.files })}>
            {w.gated && <LockKeyhole size={13} aria-label={t("models.needsKey")} />}
            <b>{w.label === "Original" ? t("editions.original") : w.label === "single" ? t("editions.single") : w.label}</b>
            {w.repo?.startsWith("Comfy-Org/") && <small>ComfyUI</small>}
            <span className="mono">{fmtBytes(w.bytes)}</span>
            {w.files.length > 1 && <small>{t("editions.parts", { n: w.files.length })}</small>}
            <ChevronRight size={13} aria-hidden="true" />
          </button>)}
        </div>
        <p className="md-quiet">{t("editions.hint")}</p>
      </>}
    </section>
  </>;
}

export function Community({ base, alternatives, selected, choose, offline, installed }: {
  base?: FamilyView; alternatives: FamilyView[]; selected?: string;
  choose: (id: string) => void; offline: boolean; installed: (v: FamilyView) => boolean;
}) {
  const { t, i18n } = useTranslation();
  const adult = useModels((state) => state.adult);
  const [expanded, setExpanded] = useState(false);
  const compact = new Intl.NumberFormat(i18n.language, { notation: "compact", maximumFractionDigits: 1 });
  const items = base?.edition?.featured ?? [];
  const count = alternatives.length + items.length;
  const query = encodeURIComponent(base?.name ?? "");
  if (!base?.edition && !count) return null;
  return <section className="fm-editions" aria-label={t("editions.featured")}>
    <div className="fm-row">
      <h3>{t("editions.featured")}</h3>
      {count > 6 && <button type="button" className="fm-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? t("editions.less") : t("editions.more", { n: count })}
      </button>}
      {query && !offline && <>
        <a href={(adult ? "https://civitai.red" : "https://civitai.com") + "/search/models?query=" + query} target="_blank" rel="noreferrer">
          <Search size={13} /> Civitai <ExternalLink size={12} />
        </a>
        <a href={"https://huggingface.co/models?search=" + query} target="_blank" rel="noreferrer">
          <Search size={13} /> Hugging Face <ExternalLink size={12} />
        </a>
      </>}
    </div>
    <div className="fm-community">
      {alternatives.map(v => <button key={v.id} type="button" data-community={v.id}
        aria-pressed={selected === v.id} onClick={() => choose(v.id)}>
        <span className="fm-pick-name"><b>{v.name}</b><small>{v.variants.map(q => q.quant).join(" · ")}</small></span>
        {installed(v) && <Check size={14} aria-label={t("setup.installed")} />}
        <ChevronRight size={14} />
      </button>)}
      {items.slice(0, expanded ? items.length : Math.max(0, 6 - alternatives.length)).map(item =>
        <button key={item.id} type="button" onClick={() => void useModels.getState().open({
          source: item.version ? "civitai" : "hf", id: item.id, preferredVersion: item.version,
        })}>
          {!offline && item.thumbnail && <img src={item.thumbnail} loading="lazy" alt="" referrerPolicy="no-referrer"
            onError={e => { e.currentTarget.hidden = true; }} />}
          <span className="fm-pick-name"><b>{item.name}</b><small>{item.version ? "Civitai" : "Hugging Face"}</small></span>
          <span title={t("editions.downloads")}><Download size={13} aria-label={t("editions.downloads")} />{compact.format(item.downloads)}</span>
          <span title={t("editions.likes")}><ThumbsUp size={13} aria-label={t("editions.likes")} />{compact.format(item.likes)}</span>
          <ChevronRight size={14} aria-hidden="true" />
        </button>)}
    </div>
  </section>;
}
