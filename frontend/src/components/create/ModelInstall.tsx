import { useTranslation } from "react-i18next";
import { Download, Pause, Play } from "lucide-react";
import { fmtBytes, fmtMemory } from "../../lib/format";
import ConfirmDialog from "../ConfirmDialog";
import { startBaseDownload } from "./startBaseDownload";
import { missingFor } from "./modelDownload";
import { installIssue, type InstallView, type ModelInstall } from "./useModelInstall";
import "./create.css";

/** The question before a set's download, while one is being asked. */
export function InstallConfirm({ install }: { install: ModelInstall }) {
  const { t } = useTranslation();
  const { asking, status, statusError } = install;
  if (!asking) return null;
  const need = missingFor({ components: asking }, statusError === null ? status : null);
  const free = status?.freeBytes;
  const fits = need.kind === "missing" && (free == null || need.space <= free);
  const canConfirm = fits && !install.downloading;
  const names = (need.kind === "missing" ? need.ids : asking)
    .map((id) => status?.components?.find((part) => part.id === id)?.name ?? id).join(", ");
  const message = need.kind === "unresolved" ? installIssue(t, need, status, statusError)
    : need.kind === "ready" ? t("setup.installed")
    : [
      t("create.install.expectedBytes", { total: fmtBytes(need.total), download: fmtBytes(need.bytes), disk: fmtBytes(need.space) }),
      free != null ? t(fits ? "settings.dlFree" : "settings.dlNoSpace", { free: fmtBytes(free) }) : "",
      need.vram > 0 ? t("settings.dlVram", { vram: fmtMemory(need.vram) }) : "",
    ].filter(Boolean).join(" ");
  return <ConfirmDialog title={t("settings.dlTitle", { name: names })} message={message} confirmLabel={t("setup.downloadOne")}
    disabled={!canConfirm} onConfirm={() => { if (canConfirm && need.kind === "missing") return install.start(need.ids); }}
    onCancel={() => install.ask(null)} />;
}

/** Download, resume or pause of one set. */
export function InstallButton({ install, view, familyId }: { install: ModelInstall; view: InstallView; familyId: string }) {
  const { t } = useTranslation();
  const { resolution, job } = view;
  return (
    <>
      {resolution?.kind === "unresolved" && <small role="status" className="md-status-text">{installIssue(t, resolution, install.status, install.statusError)}</small>}
      {job?.status === "downloading"
        ? <button type="button" className="cr-chip" onClick={() => install.pause(job.id)}><Pause size={14} />{t("downloads.pause")}</button>
        : <button type="button" className="cr-chip" disabled={install.downloading || resolution?.kind !== "missing"}
          onClick={() => startBaseDownload(install, view, familyId)}>
          {view.paused ? <Play size={14} /> : <Download size={14} />}{view.paused ? t("downloads.resume") : t("setup.downloadOne")}
        </button>}
    </>
  );
}

export function InstallBar({ pct }: { pct: number }) {
  return <span className="cr-dl-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: `${pct}%` }} /></span>;
}
