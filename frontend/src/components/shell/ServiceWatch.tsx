import { useEffect } from "react";
import { api } from "../../lib/api";
import { lostAfter, WATCH_EVERY_MS } from "../../lib/serviceWatch";
import { useStore } from "../../store";

export default function ServiceWatch({ onLost }: { onLost: () => void }) {
  const stage = useStore((s) => s.stage);
  useEffect(() => {
    if (stage !== "ready" && stage !== "setup") return;
    let misses = 0;
    let pending: { controller: AbortController; timeout: number } | null = null;
    const ask = () => {
      if (pending) return;
      const controller = new AbortController();
      const settle = (answered: boolean) => {
        if (pending?.controller !== controller) return;
        window.clearTimeout(pending.timeout);
        pending = null;
        const next = lostAfter(misses, answered);
        misses = next.misses;
        if (next.lost) {
          stop();
          onLost();
        }
      };
      const timeout = window.setTimeout(() => {
        controller.abort();
        settle(false);
      }, WATCH_EVERY_MS);
      pending = { controller, timeout };
      api.serverReachable(controller.signal).then(settle, () => settle(false));
    };
    const timer = window.setInterval(ask, WATCH_EVERY_MS);
    const stop = () => {
      window.clearInterval(timer);
      if (pending) {
        window.clearTimeout(pending.timeout);
        pending.controller.abort();
        pending = null;
      }
    };
    return stop;
  }, [stage, onLost]);
  return null;
}
