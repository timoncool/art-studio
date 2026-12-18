import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../../store";
import { useCreate } from "./createStore";
import { headerStatus } from "./launch";
import { useNow } from "./useLaunch";

/** Follows the tasks being made on every screen of the window: the header's line. The sound and the notice at a long task's end are the queue's (QueueWatch). */
export default function LaunchWatch() {
  const { t } = useTranslation();
  const tasks = useCreate((s) => s.tasks);
  const setLive = useStore((s) => s.setLive);
  const busy = tasks.some((task) => task.units.some((unit) => unit.status === "queued" || unit.status === "running"));
  const now = useNow(busy);
  const status = headerStatus(tasks, now);
  const words = status?.words.map((part) => t(part.key, part.values ?? {})) ?? [];
  const text = words.join(" · ");
  const said = words.filter((_, index) => status?.words[index]?.key !== "create.launch.stepOfLong").slice(0, 2).join(" · ");
  const left = status?.left ? t(status.left.key, status.left.values ?? {}) : null;
  const pct = status?.pct ?? null;
  useEffect(() => {
    setLive(text ? { text, said, left, pct } : null);
  }, [text, said, left, pct, setLive]);
  useEffect(() => () => setLive(null), [setLive]);
  return null;
}
