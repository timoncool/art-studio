import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, KeyRound, RotateCw, TriangleAlert } from "lucide-react";
import type { FailureView } from "./modelsLogic";
import { useModels } from "./modelsStore";

/** What went wrong and what to do: the service's words, the wait a site asked for counting down, the key or the site's page when
 * the failure is about them, and the retry, which only a person presses. */
export default function Failure({ view, onRetry, row = false }: { view: FailureView; onRetry: () => void; row?: boolean }) {
  const { t } = useTranslation();
  const sources = useModels((s) => s.sources);
  const setKeysOf = useModels((s) => s.setKeysOf);
  const [left, setLeft] = useState(view.seconds ?? 0);
  const waiting = left > 0;
  useEffect(() => {
    if (!waiting) return;
    const tick = window.setInterval(() => setLeft((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => window.clearInterval(tick);
  }, [waiting]);
  const keyed = sources.find((source) => source.id === view.keyOf);
  return (
    <div className={`md-failure${row ? " row" : ""}`} role="alert">
      <TriangleAlert size={row ? 16 : 28} strokeWidth={1.5} />
      <div className="md-failure-text">
        <p>{view.text ?? t(view.code ? "models.error.noReason" : "models.error.offline")}{view.code && <> <span className="mono">({view.code})</span></>}</p>
        {view.code && !waiting && !keyed && !view.url && <p>{t("models.error.next")}</p>}
        {waiting && <p className="mono">{t("models.error.wait", { seconds: left })}</p>}
      </div>
      <div className="md-acts">
        {keyed && <button type="button" className="md-btn" onClick={() => setKeysOf(keyed.id)}><KeyRound size={14} />{t("models.keys.open", { site: keyed.name })}</button>}
        {view.url && <a className="md-btn" href={view.url} target="_blank" rel="noreferrer"><ExternalLink size={14} />{t("models.openSite")}</a>}
        <button type="button" className="md-btn" disabled={waiting} onClick={onRetry}><RotateCw size={14} />{t("models.error.retry")}</button>
      </div>
    </div>
  );
}
