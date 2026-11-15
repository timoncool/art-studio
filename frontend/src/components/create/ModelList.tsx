import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, Pause, Play } from "lucide-react";
import { api, SetupError } from "../../lib/api";
import type { ModelCard } from "../../lib/art";
import { fmtBytes } from "../../lib/format";
import { useDownloadErrorText } from "../../lib/setupText";
import { useSetupStatus } from "../../lib/useSetupStatus";
import DownloadConfirm from "../DownloadConfirm";
import { useCreate } from "./createStore";
import { isNotInstalled, jobOf, missingFor, percentOf, unavailableKey } from "./modelDownload";

const reloadModels = () => { void useCreate.getState().load(); };

export default function ModelList({ models, current, onPick }: { models: ModelCard[]; current: string | undefined; onPick: (id: string) => void }) {
  const { t } = useTranslation();
  const errText = useDownloadErrorText();
  const { status, refresh, downloading } = useSetupStatus(reloadModels);
  const [asking, setAsking] = useState<string[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const fail = (e: unknown) => setErr(e instanceof SetupError ? errText(e.code) : e instanceof Error ? e.message : String(e));
  const start = async (ids: string[]) => {
    setAsking(null);
    setErr(null);
    try { await api.setupDownload(ids); await refresh(); } catch (e) { fail(e); }
  };
  const pause = () => { api.setupCancel().then(() => refresh()).catch(fail); };

  const installable = (card: ModelCard) => {
    const need = missingFor(card, status);
    const job = jobOf(card, status?.active);
    const running = job?.status === "downloading";
    const paused = job?.status === "paused" || job?.status === "interrupted";
    const failed = job?.status === "failed";
    const pct = job && running ? Math.round(percentOf(card, job)) : 0;
    const line = running ? `${t("downloads.phaseDownload")} ${pct}%`
      : failed ? errText(job.errorCode)
      : paused ? t("downloads.paused")
      : `${t("create.notInstalled")}${need.bytes > 0 ? ` · ${fmtBytes(need.bytes)}` : ""}`;
    return (
      <div key={card.id} className="cr-model dl">
        <span className="cr-model-mark" />
        <span className="cr-model-text">
          <b>{card.name}</b>
          <small className={failed ? "bad" : ""} title={failed ? job.error ?? undefined : undefined}>{line}</small>
          {running && (
            <span className="cr-dl-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: `${pct}%` }} /></span>
          )}
        </span>
        {running ? (
          <button type="button" className="cr-chip" onClick={pause}><Pause size={14} />{t("downloads.pause")}</button>
        ) : (
          <button type="button" className="cr-chip" disabled={downloading || need.ids.length === 0} onClick={() => setAsking(need.ids)}>
            {paused ? <Play size={14} /> : <Download size={14} />}{paused ? t("downloads.resume") : t("setup.downloadOne")}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="cr-models">
      {asking && status && <DownloadConfirm ids={asking} status={status} onConfirm={() => start(asking)} onCancel={() => setAsking(null)} />}
      {models.map((card) => isNotInstalled(card) ? installable(card) : (
        <button key={card.id} type="button" className={`cr-model${card.id === current ? " on" : ""}`} disabled={!!card.unavailable}
          title={card.unavailable?.detail} onClick={() => onPick(card.id)}>
          <span className="cr-model-mark" />
          <span className="cr-model-text">
            <b>{card.name}</b>
            <small className={card.unavailable ? "bad" : ""}>{card.unavailable ? t(unavailableKey(card.unavailable.code)) : card.engine_name}</small>
          </span>
        </button>
      ))}
      {err && <div role="alert" className="cr-models-err">{err}</div>}
    </div>
  );
}
