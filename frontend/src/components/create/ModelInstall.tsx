import { useTranslation } from "react-i18next";
import { Download, Pause, Play } from "lucide-react";
import DownloadConfirm from "../DownloadConfirm";
import type { InstallView, ModelInstall } from "./useModelInstall";
import "./create.css";

/** The question before a set's download, while one is being asked. */
export function InstallConfirm({ install }: { install: ModelInstall }) {
  const { asking, status } = install;
  if (!asking || !status) return null;
  return <DownloadConfirm ids={asking} status={status} onConfirm={() => install.start(asking)} onCancel={() => install.ask(null)} />;
}

/** Download, resume or pause of one set. */
export function InstallButton({ install, view }: { install: ModelInstall; view: InstallView }) {
  const { t } = useTranslation();
  if (view.job?.status === "downloading") {
    const { id } = view.job;
    return <button type="button" className="cr-chip" onClick={() => install.pause(id)}><Pause size={14} />{t("downloads.pause")}</button>;
  }
  return (
    <button type="button" className="cr-chip" disabled={install.downloading || view.need.ids.length === 0} onClick={() => install.ask(view.need.ids)}>
      {view.paused ? <Play size={14} /> : <Download size={14} />}{view.paused ? t("downloads.resume") : t("setup.downloadOne")}
    </button>
  );
}

export function InstallBar({ pct }: { pct: number }) {
  return <span className="cr-dl-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: `${pct}%` }} /></span>;
}
