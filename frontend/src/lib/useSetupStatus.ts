import { useCallback, useEffect, useRef, useState } from "react";
import { api, type DownloadJob, type SetupStatus } from "./api";
import { useStore } from "../store";

// The first-run status with the background download: while it runs, /setup/status is polled every second (progress, speed, the server's wait); onSettled fires when a running download finished, paused or failed.
export function useSetupStatus(onSettled?: (job: DownloadJob, status: SetupStatus) => void) {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requested = useRef(0);
  const handled = useRef(0);
  const wasRunning = useRef(false);
  const settled = useRef(onSettled);
  useEffect(() => { settled.current = onSettled; }, [onSettled]);

  const apply = useCallback((s: SetupStatus) => {
    setStatus(s);
    setError(null);
    const running = s.active?.status === "downloading";
    // A download runs outside the job queue: the header learns of it here, as of a "download" step.
    if (running && s.active) {
      const a = s.active;
      useStore.getState().setProgress("download", "", a.total > 0 ? Math.round((a.downloaded / a.total) * 100) : null);
    } else if (wasRunning.current) {
      useStore.getState().setProgress("", "", null);
    }
    if (wasRunning.current && !running && s.active) settled.current?.(s.active, s);
    wasRunning.current = running;
    return s;
  }, []);
  const fail = useCallback((e: unknown) => { setError(e instanceof Error ? e.message : String(e)); }, []);
  // A request error is both shown (error) and handed to the caller.
  const refresh = useCallback(async () => {
    const request = ++requested.current;
    try {
      const next = await api.setupStatus();
      if (request > handled.current) {
        handled.current = request;
        apply(next);
      }
      return next;
    } catch (e) {
      if (request > handled.current) {
        handled.current = request;
        fail(e);
      }
      throw e;
    }
  }, [apply, fail]);

  /** Reads the status again; a request error is shown (error), not thrown. */
  const reload = useCallback(() => { void refresh().catch(() => undefined); }, [refresh]);

  const downloading = status?.active?.status === "downloading";
  useEffect(() => {
    reload();
    if (!downloading) return;
    const id = setInterval(reload, 1000);
    return () => clearInterval(id);
  }, [downloading, reload]);

  // The status came from another route's answer (removal / import): accepted without a download transition.
  const adopt = useCallback((s: SetupStatus) => {
    handled.current = ++requested.current;
    setStatus(s);
    wasRunning.current = s.active?.status === "downloading";
  }, []);

  return { status, error, refresh, reload, adopt, downloading };
}
