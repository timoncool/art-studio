import { useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { api, SetupError, type DownloadJob, type SetupStatus } from "../../lib/api";
import { fmtBytes } from "../../lib/format";
import { useDownloadErrorText } from "../../lib/setupText";
import { notify } from "../../lib/notices";
import { useSetupStatus } from "../../lib/useSetupStatus";
import { jobOf, missingFor, percentOf, type InstallCard, type ModelNeed, type UnresolvedNeed } from "./modelDownload";

export function installIssue(t: TFunction, need: UnresolvedNeed, status: SetupStatus | null, statusError: string | null): string {
  return need.issues.map((issue) => {
    if (issue.reason === "status") {
      return statusError !== null || status ? t("models.alert.unread") : t("models.loading");
    }
    if ("id" in issue) return t(`create.install.${issue.reason}`, { id: issue.id });
    return t("create.install.unknownParts");
  }).join(" ");
}

/** How a set that is not installed stands now: what is missing, the download that touches it and the line under its name. */
export type InstallView = {
  need: { ids: string[]; bytes: number }; job: DownloadJob | null; running: boolean; paused: boolean; failed: boolean; pct: number;
  line: string;
  resolution?: ModelNeed;
  /** The download's own error words, for a hover. */
  cause: string | undefined;
};

export type ModelInstall = {
  status: SetupStatus | null;
  downloading: boolean;
  /** The components a download was asked for and is being confirmed. */
  asking: string[] | null;
  error: string | null;
  clearError: () => void;
  /** Why the downloader's state could not be read; null once it is read again. */
  statusError: string | null;
  /** Reads the status again, so a download started outside this hook shows at once; a failure is kept in `statusError`. */
  reload: () => void;
  ask: (ids: string[] | null) => void;
  start: (ids: string[]) => Promise<void>;
  pause: (jobId: string) => void;
  view: (card: InstallCard) => InstallView;
};

/** Downloading the program's sets from a list of models: the status with its polling, the question, start, pause and each set's state. */
export function useModelInstall(onSettled: () => void): ModelInstall {
  const { t } = useTranslation();
  const errText = useDownloadErrorText();
  const { status, error: statusError, refresh, reload, downloading } = useSetupStatus(onSettled);
  const [asking, setAsking] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown) => setError(e instanceof SetupError ? errText(e.code) : e instanceof Error ? e.message : String(e));
  const start = async (ids: string[]) => {
    setAsking(null);
    setError(null);
    try {
      const { download } = await api.setupDownload(ids);
      const name = download.label || status?.components.find(c => ids.includes(c.id))?.name || t("models.bar.program");
      notify(t("models.families.started", { name }), "success");
      await refresh();
    } catch (e) {
      fail(e);
      if (e instanceof SetupError && e.code === "busy") reload();
    }
  };
  const pause = (jobId: string) => { api.setupCancel(jobId).then(() => refresh()).catch(fail); };
  const view = (card: InstallCard): InstallView => {
    const need = missingFor(card, statusError === null ? status : null);
    const job = jobOf(card, status?.active);
    const running = job?.status === "downloading";
    const paused = job?.status === "paused" || job?.status === "interrupted";
    const failed = job?.status === "failed";
    const pct = job && running ? Math.round(percentOf(card, job)) : 0;
    const line = running ? `${t("downloads.phaseDownload")} ${pct}%`
      : failed ? errText(job.errorCode)
      : paused ? t("downloads.paused")
      : `${t("create.notInstalled")}${need.kind === "missing" && need.bytes > 0 ? ` · ${fmtBytes(need.bytes)}` : ""}`;
    const remainingInJob = need.kind === "unresolved" && running && job
      ? job.parts.filter((part) => card.components?.includes(part.id)).reduce((sum, part) => sum + Math.max(0, part.total - part.done), 0)
      : 0;
    return {
      need: { ids: need.ids, bytes: need.kind === "unresolved" ? remainingInJob : need.bytes },
      resolution: need, job, running, paused, failed, pct, line, cause: failed ? job.error ?? undefined : undefined,
    };
  };
  return { status, downloading, asking, error, clearError: () => setError(null), statusError, reload, ask: setAsking, start, pause, view };
}
