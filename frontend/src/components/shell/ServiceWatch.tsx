import { useEffect } from "react";
import { api } from "../../lib/api";
import { lostAfter, overdue, watchVisibility, WATCH_EVERY_MS } from "../../lib/serviceWatch";
import { useStore } from "../../store";

export default function ServiceWatch({ onLost }: { onLost: () => void }) {
  const stage = useStore((s) => s.stage);
  useEffect(() => {
    if (stage !== "ready" && stage !== "setup") return;
    let misses = 0;
    let timer: number | undefined;
    let pending: AbortController | null = null;
    const pause = () => {
      window.clearTimeout(timer);
      const previous = pending;
      pending = null;
      previous?.abort();
      misses = 0;
    };
    const schedule = (delay: number) => {
      const due = Date.now() + delay;
      timer = window.setTimeout(() => {
        if (overdue(due)) misses = 0;
        ask();
      }, delay);
    };
    const ask = () => {
      if (pending || document.hidden) return;
      const controller = new AbortController();
      pending = controller;
      const started = Date.now();
      // Give a busy service longer for the confirming request. Two explicit
      // connection failures still trigger the alert at the normal cadence.
      const limit = WATCH_EVERY_MS * (misses ? 2 : 1);
      const settle = (answered: boolean) => {
        if (pending !== controller) return;
        window.clearTimeout(timer);
        pending = null;
        if (document.hidden) return;
        if (overdue(started + limit)) {
          misses = 0;
          schedule(0);
          return;
        }
        const next = lostAfter(misses, answered);
        misses = next.misses;
        if (next.lost) {
          unsubscribe();
          onLost();
          return;
        }
        schedule(Math.max(0, WATCH_EVERY_MS - Math.max(0, Date.now() - started)));
      };
      timer = window.setTimeout(() => {
        controller.abort();
        settle(false);
      }, limit);
      api.serverReachable(controller.signal).then(settle, () => settle(false));
    };
    const unsubscribe = watchVisibility((visible) => {
      pause();
      if (visible) ask();
    });
    if (!document.hidden) schedule(WATCH_EVERY_MS);
    return () => {
      unsubscribe();
      pause();
    };
  }, [stage, onLost]);
  return null;
}
