import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { playSfx } from "../../lib/sfx";
import { useStore } from "../../store";
import { useCreate } from "./createStore";
import { endedSince, headerStatus } from "./launch";
import { useNow } from "./useLaunch";

/** Follows the tasks being made on every screen of the window: the header's line, and the sound and the notification at a task's end. */
export default function LaunchWatch() {
  const { t } = useTranslation();
  const tasks = useCreate((s) => s.tasks);
  const setLive = useStore((s) => s.setLive);
  const busy = tasks.some((task) => task.units.some((unit) => unit.status === "queued" || unit.status === "running"));
  const now = useNow(busy);
  const status = headerStatus(tasks, now);
  const words = status?.words.map((part) => t(part.key, part.values ?? {})) ?? [];
  const text = words.join(" · ");
  const said = words.slice(0, 2).join(" · ");
  const left = status?.left ? t(status.left.key, status.left.values ?? {}) : null;
  const pct = status?.pct ?? null;
  useEffect(() => {
    setLive(text ? { text, said, left, pct } : null);
  }, [text, said, left, pct, setLive]);
  useEffect(() => () => setLive(null), [setLive]);
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const { task, outcome } of endedSince(seen.current, tasks)) {
      if (outcome === "stopped") continue;
      playSfx(outcome === "done" ? "success" : "error");
      if (document.hasFocus() || typeof Notification === "undefined" || Notification.permission !== "granted") continue;
      const made = task.units.filter((unit) => unit.status === "done").length;
      const title = outcome === "done" ? t("create.launch.doneTitle", { count: made }) : t("create.launch.failedTitle");
      new Notification(title, { body: task.prompt, tag: task.id });
    }
  }, [tasks, t]);
  return null;
}
