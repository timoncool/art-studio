import { useMemo } from "react";
import { activeCount, countsOf, rowsOf, type Counts } from "./queueLogic";
import { useQueue } from "./queueStore";

/** The counts of the queue for the rail and the status line, read from the one store. */
export function useQueueCounts(): Counts & { active: number; paused: boolean } {
  const tasks = useQueue((s) => s.tasks);
  const asked = useQueue((s) => s.asked);
  const paused = useQueue((s) => s.queue?.paused ?? false);
  return useMemo(() => {
    const counts = countsOf(rowsOf(tasks, asked));
    return { ...counts, active: activeCount(counts), paused };
  }, [tasks, asked, paused]);
}
