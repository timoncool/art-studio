import { ChevronRight, Download, ExternalLink, LockKeyhole, ThumbsUp } from "lucide-react";
import { useTranslation } from "react-i18next";
import { fmtBytes } from "../../lib/format";
import { editionOf, publicationDate } from "./editionIndex";
import { useModels } from "./modelsStore";

export function ModelFacts({ id, category }: { id: string; category?: string }) {
  const { t, i18n } = useTranslation();
  const info = editionOf(id);
  if (!info) return null;
  return <div className="fm-facts">
    {category && <span>{category}</span>}
    <span>{t("editions.parameters", { n: info.billions.toLocaleString(i18n.language) })}</span>
    <time dateTime={info.published}>{t("editions.published", { date: publicationDate(info.published, i18n.language) })}</time>
  </div>;
}

export default function ModelEditions({ id, group }: { id: string; group: string }) {
  const { t, i18n } = useTranslation();
  const info = editionOf(id);
  if (!info) return null;
  const social = info.featured.length ? info.featured : editionOf(group)?.featured ?? [];
  const compact = new Intl.NumberFormat(i18n.language, { notation: "compact", maximumFractionDigits: 1 });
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
    {social.length > 0 && <section className="fm-editions" aria-label={t("editions.featured")}>
      <h3>{t("editions.featured")}</h3>
      <div className="fm-community">
        {social.map(item => <button key={item.id} type="button"
          onClick={() => void open({ source: item.version ? "civitai" : "hf", id: item.id, preferredVersion: item.version })}>
          <span><b>{item.name}</b> <small>{item.version ? "Civitai" : "Hugging Face"}</small></span>
          <span title={t("editions.downloads")}><Download size={13} aria-label={t("editions.downloads")} />{compact.format(item.downloads)}</span>
          <span title={t("editions.likes")}><ThumbsUp size={13} aria-label={t("editions.likes")} />{compact.format(item.likes)}</span>
          <ChevronRight size={14} aria-hidden="true" />
        </button>)}
      </div>
    </section>}
  </>;
}
