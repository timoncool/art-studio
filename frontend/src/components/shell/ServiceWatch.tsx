import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { watchService, type Outage } from "../../lib/serviceWatch";
import ServerOffline from "../ServerOffline";

export default function ServiceWatch({ startup = false }: { startup?: boolean }) {
  const [outage, setOutage] = useState<Outage | null>(startup ? { checking: false, error: null } : null);
  const retry = useRef<(() => void) | null>(null);

  useEffect(() => {
    const watch = watchService(api.serverReachable, (state) => {
      // Only the startup screen has no live session to preserve.
      if (startup && !state) window.location.reload();
      else setOutage(state);
    }, startup);
    retry.current = watch.retry;
    return () => {
      retry.current = null;
      watch.stop();
    };
  }, [startup]);

  return outage && <ServerOffline modal={!startup} {...outage} retry={() => retry.current?.()} />;
}
