import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, SetupError, type DownloadJob, type SetupStatus } from "../../lib/api";
import type { ModelCard } from "../../lib/art";
import { fmtBytes } from "../../lib/format";
import { useDownloadErrorText } from "../../lib/setupText";
import { useSetupStatus } from "../../lib/useSetupStatus";
import { jobOf, missingFor, percentOf, type ModelNeed } from "./modelDownload";

/** How a set that is not installed stands now: what is missing, the download that touches it and the line under its name. */
export type InstallView = {
  need: ModelNeed; job: DownloadJob | null; running: boolean; paused: boolean; failed: boolean; pct: number;
  line: string;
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
  view: (card: Pick<ModelCard, "components">) => InstallView;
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
      await api.setupDownload(ids);
      await refresh();
    } catch (e) {
      fail(e);
      if (e instanceof SetupError && e.code === "busy") reload();
    }
  };
  const pause = (jobId: string) => { api.setupCancel(jobId).then(() => refresh()).catch(fail); };
  const view = (card: Pick<ModelCard, "components">): InstallView => {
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
    return { need, job, running, paused, failed, pct, line, cause: failed ? job.error ?? undefined : undefined };
  };
  return { status, downloading, asking, error, clearError: () => setError(null), statusError, reload, ask: setAsking, start, pause, view };
}
