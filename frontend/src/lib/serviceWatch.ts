/** How often the window asks the service whether it is there, and how many misses in a row mean it is lost. */
export const WATCH_EVERY_MS = 4000;
export const MISSES_TO_LOSE = 2;

/** Counts the answers: a service that misses `MISSES_TO_LOSE` times in a row is lost; one that answers resets it. */
export function lostAfter(misses: number, answered: boolean): { misses: number; lost: boolean } {
  const next = answered ? 0 : misses + 1;
  return { misses: next, lost: next >= MISSES_TO_LOSE };
}

/** A suspended webview may run an old timeout before delivering its queued fetch response. */
export function overdue(deadline: number): boolean {
  return Date.now() > deadline + WATCH_EVERY_MS / 2;
}

/** Do not carry probes or a visible alert across a background/frozen page. */
export function watchVisibility(change: (visible: boolean) => void) {
  let visible = !document.hidden;
  const update = (next: boolean) => {
    if (visible === next) return;
    visible = next;
    change(next);
  };
  const refresh = () => update(!document.hidden);
  const hide = () => update(false);
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", refresh);
  return () => {
    document.removeEventListener("visibilitychange", refresh);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", refresh);
  };
}
