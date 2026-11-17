import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ParseKeys } from "i18next";
import { Undo2 } from "lucide-react";
import { useCommands, type Command } from "../../lib/commands";
import { QUEUE_CHANGED, useChanged } from "../../lib/mcpBridge";
import { useStore } from "../../store";
import { useNow } from "../create/useLaunch";
import QueuePanel from "./QueuePanel";
import { actionsOf, countsOf, livingUndo, rowsOf, type Action } from "./queueLogic";
import { runAction } from "./queueActions";
import { useQueue } from "./queueStore";
import "./queue.css";

const COMMANDS: { action: Action; id: string; label: ParseKeys }[] = [
  { action: "stopAfter", id: "queue-stop-after", label: "queue.command.stopAfter" },
  { action: "stopNow", id: "queue-stop-now", label: "queue.command.stopNow" },
  { action: "cancel", id: "queue-cancel", label: "queue.command.cancel" },
  { action: "up", id: "queue-up", label: "queue.command.up" },
  { action: "down", id: "queue-down", label: "queue.command.down" },
  { action: "top", id: "queue-top", label: "queue.command.top" },
  { action: "remove", id: "queue-remove", label: "queue.command.remove" },
  { action: "restore", id: "queue-restore", label: "queue.command.restore" },
  { action: "repeat", id: "queue-repeat", label: "queue.command.repeat" },
  { action: "duplicate", id: "queue-duplicate", label: "queue.command.duplicate" },
  { action: "open", id: "queue-open-result", label: "queue.command.open" },
  { action: "retry", id: "queue-retry", label: "queue.command.retry" },
  { action: "continue", id: "queue-continue", label: "queue.command.continue" },
  { action: "discard", id: "queue-discard", label: "queue.command.discard" },
];

function Undone() {
  const { t } = useTranslation();
  const undo = useQueue((s) => s.undo);
  const tasks = useQueue((s) => s.tasks);
  const now = useNow(undo.length > 0);
  const alive = livingUndo(undo, now);
  if (alive.length === 0) return null;
  return (
    <div className="qu-toasts" role="status">
      {alive.map((one) => {
        const name = tasks.find((task) => task.id === one.task)?.recipe?.prompt ?? "";
        return (
          <div key={one.task} className="qu-toast">
            <span>{t("queue.removed", { name })}</span>
            <button type="button" className="qu-btn" onClick={() => void useQueue.getState().restore(one.task)}><Undo2 size={14} />{t("queue.undo")}</button>
          </div>
        );
      })}
    </div>
  );
}

/** The queue on every screen: reads it, follows what the service says changed, offers its commands, the slide-out panel and the Undo of a removal. */
export default function QueueWatch() {
  const { t } = useTranslation();
  const tasks = useQueue((s) => s.tasks);
  const asked = useQueue((s) => s.asked);
  const selected = useQueue((s) => s.selected);
  const queue = useQueue((s) => s.queue);
  const panelOpen = useQueue((s) => s.panelOpen);
  const timer = useRef<number | null>(null);
  useEffect(() => {
    void useQueue.getState().load();
    return () => { if (timer.current !== null) window.clearTimeout(timer.current); };
  }, []);
  // a burst of notices (one order touches several pictures) is read once
  useChanged(QUEUE_CHANGED, (notice) => {
    if (notice.changed !== "queue" && notice.changed !== "everything") return;
    if (timer.current !== null) return;
    timer.current = window.setTimeout(() => { timer.current = null; void useQueue.getState().load(); }, 120);
  });
  const rows = useMemo(() => rowsOf(tasks, asked), [tasks, asked]);
  const counts = countsOf(rows);
  const target = rows.find((row) => row.id === selected) ?? rows.find((row) => row.state === "running");
  const allowed = target ? actionsOf(target, counts.waiting) : [];
  const group = t("palette.groups.queue");
  const paused = queue?.paused ?? false;
  const commands: Command[] = [
    { id: "queue-open", label: t("queue.command.open_screen"), group, run: () => useStore.getState().setSection("queue") },
    { id: "queue-panel", label: t(panelOpen ? "queue.closePanel" : "queue.openPanel"), group, run: () => useQueue.getState().setPanel(!panelOpen) },
    { id: "queue-pause", label: t("queue.pause"), group, disabled: paused, run: () => void useQueue.getState().pause() },
    { id: "queue-resume", label: t("queue.resume"), group, disabled: !paused, run: () => void useQueue.getState().resume() },
    { id: "queue-clear-finished", label: t("queue.clearFinished"), group, disabled: counts.finished === 0, run: () => void useQueue.getState().clearFinished() },
    {
      id: "queue-stop-all", label: t("queue.command.stopAll"), group, disabled: counts.running + counts.waiting === 0,
      run: () => { for (const row of rows) if (row.state === "running" || row.state === "waiting") void useQueue.getState().stop(row.id, "after_current"); },
    },
    ...COMMANDS.map(({ action, id, label }): Command => ({ id, label: t(label), group, disabled: !target || !allowed.includes(action), run: () => { if (target) runAction(action, target.id); } })),
  ];
  useCommands("queue", commands);
  return (
    <>
      <QueuePanel />
      <Undone />
    </>
  );
}
