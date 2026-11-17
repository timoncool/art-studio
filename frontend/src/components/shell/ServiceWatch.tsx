import { useEffect } from "react";
import { BASE } from "../../lib/api";
import { lostAfter, WATCH_EVERY_MS } from "../../lib/serviceWatch";
import { useStore } from "../../store";

/** Watches the service while the window is open: when it stops answering, the "service lost" screen takes the window
 * over, whatever the window was doing, and brings it back by itself when the service answers again. */
export default function ServiceWatch() {
  const stage = useStore((s) => s.stage);
  const setStage = useStore((s) => s.setStage);
  useEffect(() => {
    if (stage !== "ready" && stage !== "setup") return;
    let misses = 0;
    const ask = () => {
      const settle = (answered: boolean) => {
        const next = lostAfter(misses, answered);
        misses = next.misses;
        if (next.lost) setStage("offline");
      };
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), WATCH_EVERY_MS);
      fetch(`${BASE}/health`, { cache: "no-store", headers: { "x-hub-skip": "1" }, signal: controller.signal })
        .then(() => settle(true), () => settle(false))
        .finally(() => window.clearTimeout(timeout));
    };
    const timer = window.setInterval(ask, WATCH_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [stage, setStage]);
  return null;
}
