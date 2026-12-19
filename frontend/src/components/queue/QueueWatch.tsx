import { lazy, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ParseKeys } from "i18next";
import { Undo2 } from "lucide-react";
import { useCommands, type Command } from "../../lib/commands";
import { QUEUE_CHANGED, useChanged } from "../../lib/mcpBridge";
import { useStore } from "../../store";
import { useNow } from "../create/useLaunch";
import type { TFunction } from "i18next";
import ConfirmDialog from "../ConfirmDialog";
import LazyPart from "../LazyPart";
import type { Operation } from "../../lib/art";
import { actionsOf, countsOf, livingUndo, queued, rowsOf, stopAllLosses, type Action, type QueueRow } from "./queueLogic";
import { runAction } from "./queueActions";
import { stopFollowing, useQueue } from "./queueStore";
import "./queue.css";

const QueuePanel = lazy(() => import("./QueuePanel"));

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
  { action: "editFailure", id: "queue-edit-failure", label: "queue.action.editFailure" },
  { action: "retry", id: "queue-retry", label: "queue.command.retry" },
  { action: "continue", id: "queue-continue", label: "queue.command.continue" },
  { action: "discard", id: "queue-discard", label: "queue.command.discard" },
];

/** What a task is called to the person: its prompt, or its operation and model when it has none. */
const nameOf = (row: QueueRow, t: TFunction): string => row.prompt || `${t(`queue.operation.${row.operation as Operation}`)} · ${row.model}`;

function Confirming() {
  const { t } = useTranslation();
  const confirm = useQueue((s) => s.confirm);
  const tasks = useQueue((s) => s.tasks);
  const asked = useQueue((s) => s.asked);
  const queue = useQueue((s) => s.queue);
  const rows = useMemo(() => rowsOf(tasks, asked), [tasks, asked]);
  if (!confirm) return null;
  const close = () => useQueue.getState().ask(null);
  if (confirm.kind === "clearAll" || confirm.kind === "clearErrors") {
    const all = confirm.kind === "clearAll";
    const counts = countsOf(rows);
    const label = t(all ? "queue.clearAll" : "queue.clearErrors");
    return (
      <ConfirmDialog
        danger title={label} confirmLabel={label}
        message={t(all ? "queue.clearAllWarning" : "queue.clearErrorsWarning", { n: all ? counts.clearable : counts.errors })}
        onConfirm={() => {
          close();
          return all ? useQueue.getState().clearAll() : useQueue.getState().clearErrors();
        }}
        onCancel={close}
      />
    );
  }
  if (confirm.kind === "stopAll") {
    const lost = stopAllLosses(queue, rows);
    const key = { picture: "queue.confirm.stopAll", other: "queue.confirm.stopAllOther", none: "queue.confirm.stopAllIdle" }[lost.running] as ParseKeys;
    return (
      <ConfirmDialog
        danger title={t("queue.confirm.stopAllTitle")} message={t(key, { pictures: lost.pictures, tasks: lost.tasks, jobs: lost.jobs })}
        confirmLabel={t("queue.confirm.stopAllDo")} onConfirm={() => useQueue.getState().stopAll()} onCancel={close}
      />
    );
  }
  const row = rows.find((one) => one.id === confirm.id);
  if (!row) return null;
  if (confirm.kind === "stop") {
    const left = row.units.filter(queued).length;
    const key = row.state !== "running" ? "queue.confirm.stopWaiting" : confirm.when === "now" ? "queue.confirm.stopNow" : "queue.confirm.stopAfter";
    const when = confirm.when;
    return (
      <ConfirmDialog
        danger title={t("queue.confirm.stopTitle", { name: nameOf(row, t) })} message={t(key, { left })}
        confirmLabel={t("queue.confirm.stopDo")}
        onConfirm={() => (row.state === "running" ? useQueue.getState().stop(row.id, when) : useQueue.getState().cancel(row.id))} onCancel={close}
      />
    );
  }
  const message = row.state === "broken"
    ? t("queue.confirm.discardBroken", { code: row.problem?.code ?? "" })
    : t("queue.confirm.discardInterrupted", { left: row.interrupted });
  return (
    <ConfirmDialog
      danger title={t("queue.confirm.discardTitle", { name: nameOf(row, t) })} message={message}
      confirmLabel={t("queue.action.discard")} onConfirm={() => useQueue.getState().discard(row.id)} onCancel={close}
    />
  );
}

function Undone() {
  const { t } = useTranslation();
  const undo = useQueue((s) => s.undo);
  const dispatches = useQueue((s) => s.dispatches);
  const tasks = useQueue((s) => s.tasks);
  const asked = useQueue((s) => s.asked);
  const rows = useMemo(() => rowsOf(tasks, asked), [tasks, asked]);
  const now = useNow(undo.length > 0);
  const alive = livingUndo(undo, now);
  return (
    <div className="qu-toasts" role="status">
      {[...dispatches].map(([id, entry]) => {
        const row = rows.find((candidate) => candidate.id === id);
        return <div key={`send:${id}`} className="qu-toast">
          <span>{t(entry.pending ? "batching.sending" : "batching.queued")}{row && ` · ${nameOf(row, t)}`}</span>
        </div>;
      })}
      {alive.map((one) => {
        const row = rows.find((candidate) => candidate.id === one.task);
        const name = row ? nameOf(row, t) : "";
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
  const dispatches = useQueue((s) => s.dispatches);
  const queue = useQueue((s) => s.queue);
  const panelOpen = useQueue((s) => s.panelOpen);
  const timer = useRef<number | null>(null);
  useEffect(() => {
    void useQueue.getState().load();
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      stopFollowing();
    };
  }, []);
  useChanged(QUEUE_CHANGED, (notice) => {
    if (notice.changed !== "queue" && notice.changed !== "everything") return;
    if (timer.current !== null) return;
    timer.current = window.setTimeout(() => { timer.current = null; void useQueue.getState().load(); }, 120);
  });
  const rows = useMemo(() => rowsOf(tasks, asked), [tasks, asked]);
  const counts = countsOf(rows);
  const running = rows.find((row) => row.state === "running");
  const target = rows.find((row) => row.id === selected) ?? running;
  const group = t("palette.groups.queue");
  const paused = queue?.paused ?? false;
  const lost = stopAllLosses(queue, rows);
  const nothingToStop = lost.running === "none" && lost.pictures === 0 && lost.jobs === 0;
  const commands: Command[] = [
    { id: "queue-open", label: t("queue.command.open_screen"), group, run: () => useStore.getState().setSection("queue") },
    { id: "queue-panel", label: t(panelOpen ? "queue.closePanel" : "queue.openPanel"), group, run: () => useQueue.getState().setPanel(!panelOpen) },
    { id: "queue-pause", label: t("queue.pause"), group, disabled: paused, run: () => void useQueue.getState().pause() },
    { id: "queue-resume", label: t("queue.resume"), group, disabled: !paused, run: () => void useQueue.getState().resume() },
    { id: "queue-clear-finished", label: t("queue.clearFinished"), group, disabled: counts.finished === 0, run: () => void useQueue.getState().clearFinished() },
    { id: "queue-clear-errors", label: t("queue.clearErrors"), group, disabled: counts.errors === 0, run: () => useQueue.getState().ask({ kind: "clearErrors" }) },
    { id: "queue-clear-all", label: t("queue.clearAll"), group, disabled: counts.clearable === 0, run: () => useQueue.getState().ask({ kind: "clearAll" }) },
    { id: "queue-stop-all", label: t("queue.command.stopAll"), group, disabled: nothingToStop, run: () => useQueue.getState().ask({ kind: "stopAll" }) },
    { id: "queue-save", label: t("queue.save"), group, disabled: counts.waiting === 0, run: () => void useQueue.getState().save() },
    ...COMMANDS.map(({ action, id, label }): Command => {
      const who = action === "stopAfter" || action === "stopNow" ? running : target;
      return { id, label: t(label), group, disabled: !who || !actionsOf(who, counts.waiting).includes(action) || (["continue", "repeat", "retry"].includes(action) && !!dispatches.get(who.id)?.pending), run: () => { if (who) runAction(action, who.id); } };
    }),
  ];
  useCommands("queue", commands);
  return (
    <>
      {panelOpen && <LazyPart floating onClose={() => useQueue.getState().setPanel(false)}><QueuePanel /></LazyPart>}
      <Undone />
      <Confirming />
    </>
  );
}
