/** How often the window asks the service whether it is there, and how many misses in a row mean it is lost. */
export const WATCH_EVERY_MS = 4000;
export const MISSES_TO_LOSE = 3;

/** Counts the answers: a service that misses `MISSES_TO_LOSE` times in a row is lost; one that answers resets it. */
export function lostAfter(misses: number, answered: boolean): { misses: number; lost: boolean } {
  const next = answered ? 0 : misses + 1;
  return { misses: next, lost: next >= MISSES_TO_LOSE };
}

/** A suspended webview may deliver a stale timeout before the queued fetch response. */
function stale(start: number, duration: number) {
  const elapsed = Date.now() - start;
  return elapsed < 0 || elapsed > duration + 1000;
}

const RETRY_MS = 2000;

export type Outage = { checking: boolean; error: string | null };

export function watchService(
  request: (signal: AbortSignal) => Promise<boolean>,
  change: (state: Outage | null) => void,
  startup: boolean,
) {
  let misses = 0;
  let offline = startup;
  let suspended = document.hidden;
  let timer: number | undefined;
  let pending: AbortController | null = null;

  function cancel() {
    window.clearTimeout(timer);
    const old = pending;
    pending = null;
    old?.abort();
  }

  function reset() {
    cancel();
    misses = 0;
    offline = startup;
    change(startup ? { checking: false, error: null } : null);
  }

  function schedule(delay: number) {
    const start = Date.now();
    timer = window.setTimeout(() => {
      if (stale(start, delay)) reset();
      probe();
    }, delay);
  }

  function probe() {
    if (suspended || document.hidden || pending) return;
    window.clearTimeout(timer);
    const controller = new AbortController();
    pending = controller;
    const start = Date.now();
    const limit = !offline && misses ? WATCH_EVERY_MS * 2 : WATCH_EVERY_MS;
    if (offline) change({ checking: true, error: null });

    function settle(answered: boolean, error: string | null = null) {
      if (pending !== controller) return;
      pending = null;
      window.clearTimeout(timer);
      if (document.hidden) return;
      if (stale(start, limit)) {
        reset();
        schedule(0);
        return;
      }
      if (answered) {
        if (startup) {
          suspended = true;
          unsubscribe();
          change(null);
          return;
        }
        reset();
        schedule(Math.max(RETRY_MS, WATCH_EVERY_MS - (Date.now() - start)));
        return;
      }
      if (!offline) {
        const next = lostAfter(misses, false);
        misses = next.misses;
        offline = next.lost;
      }
      if (offline) change({ checking: false, error });
      // Even after a timeout, leave a quiet interval for the webview to
      // drain its queue before starting the next independent confirmation.
      schedule(offline ? RETRY_MS : Math.max(RETRY_MS, WATCH_EVERY_MS - (Date.now() - start)));
    }

    timer = window.setTimeout(() => {
      if (pending !== controller) return;
      controller.abort();
      settle(false);
    }, limit);
    request(controller.signal).then((answered) => settle(answered), (error: unknown) => {
      settle(false, error instanceof Error ? error.message : String(error));
    });
  }

  const unsubscribe = watchVisibility((visible) => {
    suspended = !visible;
    reset();
    if (visible) probe();
  });
  if (!suspended) schedule(startup ? RETRY_MS : WATCH_EVERY_MS);
  return {
    retry: probe,
    stop() {
      suspended = true;
      unsubscribe();
      cancel();
    },
  };
}

/** Do not carry probes or a visible alert across a background/frozen page. */
function watchVisibility(change: (visible: boolean) => void) {
  let visible = !document.hidden;
  const update = (next: boolean) => {
    if (visible === next) return;
    visible = next;
    change(next);
  };
  const refresh = () => update(!document.hidden);
  const hide = () => update(false);
  document.addEventListener("freeze", hide);
  document.addEventListener("resume", refresh);
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", refresh);
  return () => {
    document.removeEventListener("freeze", hide);
    document.removeEventListener("resume", refresh);
    document.removeEventListener("visibilitychange", refresh);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", refresh);
  };
}
