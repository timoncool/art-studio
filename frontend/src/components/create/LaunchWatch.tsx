import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../../store";
import { useCreate } from "./createStore";
import { headerStatus } from "./launch";
import { useNow } from "./useLaunch";
import { useQueue } from "../queue/queueStore";
import { currentPicture } from "../queue/runningCanvas";
import { rowsOf, runningLine } from "../queue/queueLogic";

/** Follows the tasks being made on every screen of the window: the header's line. The sound and the notice at a long task's end are the queue's (QueueWatch). */
export default function LaunchWatch() {
  const { t } = useTranslation();
  const tasks = useCreate((s) => s.tasks);
  const setLive = useStore((s) => s.setLive);
  const busy = tasks.some((task) => task.units.some((unit) => unit.status === "queued" || unit.status === "running"));
  const active = useQueue(currentPicture);
  const queueLive = useQueue(s => s.live);
  const now = useNow(busy || !!active);
  const status = headerStatus(tasks, now);
  const job = active?.units.find(u => u.status === "running");
  const fallback = active && job && !tasks.some(task => task.units.some(u => u.jobId === job.job_id && u.status === "running"));
  const parts = fallback && active ? runningLine(rowsOf([active])[0], queueLive, now) : status?.words;
  const words = parts?.map((part) => t(part.key, part.values ?? {})) ?? [];
  const text = words.join(" · ");
  const said = words.filter((_, index) => parts?.[index]?.key !== "create.launch.stepOfLong").slice(0, 2).join(" · ");
  const left = !fallback && status?.left ? t(status.left.key, status.left.values ?? {}) : null;
  const pct = fallback ? job?.pct ?? null : status?.pct ?? null;
  useEffect(() => {
    setLive(text ? { text, said, left, pct } : null);
  }, [text, said, left, pct, setLive]);
  useEffect(() => () => setLive(null), [setLive]);
  return null;
}
