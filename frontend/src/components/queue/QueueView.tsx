import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import PromptVoice from "../voice/PromptVoice";
import { ArrowDown, ArrowRight, ArrowUp, Ellipsis, ChevronRight, ChevronsUp, CircleCheck, CircleX, Clock, CopyPlus, Eraser, Eye, GripVertical, Loader2, OctagonX, Pause, Pencil, Play, RefreshCw, RotateCcw, Save, Square, Trash2, TriangleAlert, Undo2, X } from "lucide-react";
import type { ParseKeys } from "i18next";
import { named } from "../../lib/a11y";
import type { Operation, TaskDuplicatePatch, ZoneBoundarySettings } from "../../lib/art";
import { useEscapeLayer } from "../../lib/escape";
import { comboOf, typingIn } from "../../lib/shortcuts";
import { useStore, type Section } from "../../store";
import { useNow } from "../create/useLaunch";
import type { TFunction } from "i18next";
import { loadingSpeed, remaining } from "../create/launch";
import { band, DEFAULT_AREA, MAX_BAND } from "../canvas/region/regionState";
import { actionsOf, countsOf, picturesOf, runningLine, rowsOf, secondsLeft, waitingLeft, type Action, type QueueProblem, type QueueRow } from "./queueLogic";
import { runAction } from "./queueActions";
import { livePicture, showOnCanvas } from "./runningCanvas";
import { duplicateBusy, useQueue, type DuplicateDraft, type LiveProgress } from "./queueStore";
import { useFeed } from "../create/feedStore";
import { storedGalleryPreferences } from "../library/galleryPreferences";
import { ResultDetails, ResultThumb } from "./QueueResults";
import QueueMenu from "./QueueMenu";
import "./queue.css";

const ICONS = {
  running: Loader2, waiting: Clock, removed: Undo2, interrupted: TriangleAlert, broken: TriangleAlert, done: CircleCheck, failed: CircleX, cancelled: OctagonX,
} as const;

const FIXES: Record<string, ParseKeys> = { engine_stalled: "queue.fix.engine_stalled" };

const LABELS = {
  stopAfter: "queue.action.stopAfter", stopNow: "queue.action.stopNow", cancel: "queue.action.cancel", up: "queue.action.up", down: "queue.action.down", top: "queue.action.top",
  remove: "queue.action.remove", restore: "queue.action.restore", repeat: "queue.action.repeat", duplicate: "queue.action.duplicate", open: "queue.action.open",
  editFailure: "queue.action.editFailure", retry: "queue.action.retry", continue: "queue.action.continue", discard: "queue.action.discard",
} as const satisfies Record<Action, ParseKeys>;

const ACTION_ICONS = {
  cancel: Square, up: ArrowUp, down: ArrowDown, top: ChevronsUp, remove: X, restore: Undo2, repeat: RotateCcw, duplicate: CopyPlus, open: Eye, editFailure: Pencil, retry: RefreshCw, continue: Play, discard: Trash2,
} as const;

function Detail({ row, live, now, left, activeLeft }: { row: QueueRow; live: LiveProgress | null; now: number; left: number | null; activeLeft: number | null }) {
  const { t, i18n } = useTranslation();
  const size = row.units[0]?.seeds?.length || row.recipe?.batch_size || 1;
  const counts = row.count * size > 1 ? [
    t("queue.batch", { made: row.made * size, total: row.count * size }),
    row.failed > 0 ? t("queue.batchFailed", { failed: row.failed * size }) : null,
  ].filter(Boolean).join(" · ") : null;
  if (row.state === "running") {
    if (row.stopping === "now") return <>{t("queue.stopping")}</>;
    const parts = runningLine(row, live, now);
    const estimate = activeLeft === null ? null : remaining(Math.ceil(activeLeft), true);
    if (estimate) parts.pop();
    const rate = live?.jobId === row.current?.job_id && live?.stage === "loading" ? loadingSpeed(live.loadingBps, i18n.language) : null;
    const words = parts.map((part) => t(part.key, part.values ?? {}));
    return <>
      {[row.stopping === "after_current" ? t("queue.stoppingAfter") : null, ...words, rate, counts].filter(Boolean).join(" · ")}
      {estimate && <> · <span role="timer">{t(estimate.key, estimate.values ?? {})}</span></>}
    </>;
  }
  if (row.state === "waiting") {
    const time = left === null ? null : remaining(left);
    return <>{[row.stopping ? t("queue.stoppingAfter") : t("queue.state.waiting", { place: row.place }), counts, time ? t(time.key, time.values ?? {}) : null].filter(Boolean).join(" · ")}</>;
  }
  if (row.state === "interrupted") return <>{t("queue.interrupted", { left: row.interrupted, made: row.made })}</>;
  if (row.state === "broken") return <>{t("queue.brokenText", { text: row.problem?.text ?? "" })}</>;
  return <>{[t(`queue.state.${row.state}`, { place: 0 }), counts].filter(Boolean).join(" · ")}</>;
}

function Problem({ row }: { row: QueueRow }) {
  const { t } = useTranslation();
  if (!row.problem || (row.state !== "failed" && row.state !== "broken")) return null;
  // The server already explains the notice and asks for prompt review.
  // Do not recommend a blind retry or an unrelated disk/model check.
  if (row.state === "failed" && row.problem.code === "safety_filter_blocked" && row.problem.text) {
    return <span className="qu-problem" role="status">{row.problem.text}</span>;
  }
  const cloud = /cloud_provider_failed: (openrouter|fal|runware) \(([^)]+)\)/i.exec(row.problem.text);
  if (cloud) {
    const provider = cloud[1] === "openrouter" ? "OpenRouter" : cloud[1];
    const reason = cloud[2];
    const code = /^HTTP [0-9]{3}$/.test(reason) ? " · " + reason : "";
    const key = reason === "HTTP 402" ? "balance" : reason === "authentication" ? "auth"
      : reason === "invalid seed" ? "seed" : reason === "image size" ? "size"
      : reason === "prompt length" ? "length" : reason === "moderation" ? "moderation"
      : reason === "busy" || reason === "server error" ? "busy"
      : reason === "request refused" || code ? "refused" : "failed";
    return <span className="qu-problem" role="status">{provider}{code}: {t(`queue.cloudError.${key}`)}</span>;
  }
  const fix = FIXES[row.problem.code];
  return (
    <span className="qu-problem" role="status">
      {row.state === "failed" && row.problem.text ? t("queue.notMade", { text: row.problem.text, code: row.problem.code })
        : row.state === "failed" ? `${t("queue.notMadeBare")} ${t("queue.codeOf", { code: row.problem.code })}` : t("queue.codeOf", { code: row.problem.code })}
      {" "}
      {row.state === "failed" ? t(fix ?? "queue.fix.generic") : t("queue.fix.broken")}
    </span>
  );
}

function Units({ row }: { row: QueueRow }) {
  const { t } = useTranslation();
  return (
    <ul className="qu-units">
      {row.units.map((unit) => (
        <li key={unit.index} className={`qu-unit ${unit.status}`}>
          <span className="mono">{(unit.seeds?.length ?? 1) > 1
            ? t("batching.progress", { index: unit.index + 1, count: row.count, size: unit.seeds!.length })
            : t("queue.unit", { index: unit.index + 1 })}</span>
          <span>{t(`queue.unitState.${unit.status}`)}</span>
          {unit.status === "error" && unit.error && <span className="mono">{unit.error}</span>}
        </li>
      ))}
    </ul>
  );
}

type RowProps = {
  blur: boolean; hidden: ReadonlySet<string>;
  row: QueueRow; waiting: number; live: LiveProgress | null; now: number; left: number | null; selected: boolean; onSelect: () => void;
  duplicateProblem?: QueueProblem | null;
  drag: { from: string | null; start: (id: string) => void; drop: (id: string) => void; end: () => void };
};

function Row({ row, waiting, live, now, left, selected, onSelect, duplicateProblem, drag, blur, hidden }: RowProps) {
  const details = useId();
  const pictures = useMemo(() => picturesOf(row, hidden), [row, hidden]);
  const watchable = useQueue(s => row.state === "running" && s.tasks.some(t => t.id === row.id && livePicture(t)));
  const { t } = useTranslation();
  const dispatch = useQueue(s => s.dispatches.get(row.id));
  const duplicateNotice = useId();
  const [open, setOpen] = useState(false);
  const activeLeft = row.state === "running" && row.stopping !== "now" ? secondsLeft(row, live, now) : null;
  const Icon = activeLeft === null ? ICONS[row.state] : Clock;
  const actions = actionsOf(row, waiting);
  const available = actions.filter((action) => action !== "stopAfter" && action !== "stopNow");
  const extras = available.filter(action => action === "duplicate" || action === "remove" || action === "top"
    || action === "up" || action === "down" || (action === "discard" && available.length > 1));
  const main = available.filter(action => !extras.some(extra => extra === action));
  const movable = row.state === "waiting";
  const over = (event: DragEvent) => { if (drag.from && drag.from !== row.id && movable) event.preventDefault(); };
  return (
    <li
      className={`qu-row ${row.state}${selected ? " sel" : ""}`} data-row={row.id} data-state={row.state} aria-current={selected ? "true" : undefined}
      draggable={movable && !open} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", row.id); drag.start(row.id); }}
      onDragOver={over} onDrop={(event) => { event.preventDefault(); drag.drop(row.id); }} onDragEnd={drag.end}
      onClick={event => {
        if ((event.target as Element).closest(".qu-extra")) return;
        onSelect();
        if (!(event.target as Element).closest("button, a, input, select, textarea, [role=menu]") && event.detail <= 1)
          setOpen(value => !value);
      }}
    >
      {pictures.length > 0 && <ResultThumb key={pictures[0].id} picture={pictures[0]} count={pictures.length} task={row.id} blur={blur} />}
      <span className="qu-main">
        <span className="qu-title" title={row.prompt || row.model}>
          {row.operation !== "create" && <b>{t(`queue.operation.${row.operation as Operation}`)}</b>}
          <span className="qu-prompt" dir="auto">{row.prompt || row.model}</span>
        </span>
        <span className="qu-line mono">
          <span className="qu-ico" aria-hidden="true" draggable={movable && open}>
            {movable ? <GripVertical size={14} /> : <Icon size={14} className={Icon === Loader2 ? "motion-safe:animate-spin" : undefined} />}
          </span>
          <span><Detail row={row} live={live} now={now} left={left} activeLeft={activeLeft} /></span>
        </span>
        <Problem row={row} />
        {duplicateProblem && <span className="qu-problem" id={duplicateNotice} role="status">{t(LABELS.duplicate)}: {problemWords(duplicateProblem, t)}</span>}

      </span>
      <span className="qu-acts">
        {watchable && <button type="button" className="qu-btn" onClick={() => showOnCanvas(row.id)}>
          <Eye size={14} aria-hidden="true" />{t("queue.showCanvas")}
        </button>}
        <button type="button" className="qu-btn quiet qu-details" {...named(t(open ? "queue.hide" : "queue.details"))} aria-controls={open ? details : undefined} aria-expanded={open}
          onClick={() => setOpen(!open)}>
          <ChevronRight size={14} className={open ? "qu-turn" : undefined} /><span>{t(open ? "queue.hide" : "queue.details")}</span>
        </button>
        {row.state === "running" && row.stopping !== "now" && (
          row.stopping === "after_current"
            ? <button type="button" className="qu-btn" onClick={() => runAction("stopNow", row.id)}><Square size={14} />{t("queue.action.stopNow")}</button>
            : <QueueMenu label={t("queue.stop")} icon={Square} items={[
              { label: t(LABELS.stopAfter), icon: Clock, run: () => runAction("stopAfter", row.id) },
              { label: t(LABELS.stopNow), icon: Square, run: () => runAction("stopNow", row.id) },
            ]} />
        )}
        {main.map((action) => {
          const Glyph = ACTION_ICONS[action];
          const label = t(LABELS[action]);
          const launches = action === "repeat" || action === "retry" || action === "continue";
          const sending = dispatch?.pending && action === dispatch.action;
          return (
            <button key={action} type="button" className="qu-btn" title={label}
              aria-busy={sending || undefined}
              aria-disabled={launches && dispatch?.pending || undefined}
              onKeyDown={event => { if (launches && event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); }}
              aria-describedby={(action === "duplicate" || action === "editFailure") && duplicateProblem ? duplicateNotice : undefined}
              onClick={(event) => {
                if (launches && (dispatch?.pending || event.detail > 1)) return;
                if (action === "duplicate" || action === "editFailure") event.currentTarget.focus();
                runAction(action, row.id);
              }}>
              {sending ? <Loader2 className="motion-safe:animate-spin" size={14} aria-hidden="true" /> : <Glyph size={14} />}{label}
            </button>
          );
        })}
        {extras.length > 0 && <QueueMenu label={t("queue.moreActions")} icon={Ellipsis} iconOnly
          describedBy={duplicateProblem ? duplicateNotice : undefined}
          items={extras.map(action => ({
            label: t(LABELS[action]), icon: ACTION_ICONS[action], run: () => runAction(action, row.id),
          }))} />}
      </span>
      {open && <div className="qu-extra" id={details}>
        <ResultDetails row={row} pictures={pictures} blur={blur} />
        {(row.count > 1 || row.units.some(unit => unit.error)) && <Units row={row} />}
      </div>}
    </li>
  );
}

/** What happened, its code in brackets, then what to do; a refusal of the window's own carries its whole sentence. */
function problemWords(problem: QueueProblem, t: TFunction): string {
  if (problem.kind === "window") return `${problem.text} [${problem.code}]`;
  const what = t(problem.kind === "refused" ? "queue.refused" : "queue.problem", { text: problem.text, code: problem.code });
  return `${what} ${t(problem.kind === "refused" ? "queue.fix.refused" : "queue.fix.unreachable")}`;
}

/** Where a problem the window found sends the person to put it right. */
const GO_TO: Record<string, { section: Section; label: ParseKeys }> = {
  result_missing: { section: "library", label: "queue.openLibrary" },
  form_source: { section: "library", label: "queue.openLibrary" },
  form_model: { section: "models", label: "queue.openModels" },
  form_mode: { section: "create", label: "queue.openCreate" },
  form_operation: { section: "create", label: "queue.openCreate" },
};

/** The button of a banner: read again what could not be read, or go where the problem is put right. */
function ProblemButton({ problem }: { problem: QueueProblem }) {
  const { t } = useTranslation();
  const go = problem.kind === "window" ? GO_TO[problem.code] : undefined;
  if (go) {
    return (
      <button type="button" className="qu-btn" onClick={() => { useQueue.getState().dismiss(); useQueue.getState().setPanel(false); useStore.getState().setSection(go.section); }}>
        <ArrowRight size={14} />{t(go.label)}
      </button>
    );
  }
  if (problem.kind === "refused") return null;
  return <button type="button" className="qu-btn" onClick={() => void useQueue.getState().again()}><RefreshCw size={14} />{t("queue.retryRead")}</button>;
}

const BOUNDARIES = ["expansion", "blend", "softness"] as const;

function DuplicateEditor({ id, draft }: { id: string; draft: DuplicateDraft }) {
  const { t } = useTranslation();
  const { original, values, operation, problem } = draft;
  const busy = duplicateBusy(draft);
  const working = busy && (problem === null || operation.kind === "posting" || (operation.kind === "tracking" && operation.phase === "retry"));
  const form = useRef<HTMLFormElement>(null);
  const title = useId();
  const promptId = useId();
  const limits = useId();
  const notice = useId();
  const [focused, setFocused] = useState(false);
  const cancel = () => useQueue.getState().cancelDuplicate(id);
  useEscapeLayer(cancel, focused, false);
  useEffect(() => {
    const opener = document.activeElement;
    const editor = form.current;
    editor?.querySelector<HTMLElement>("textarea, input")?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected &&
        (document.activeElement === document.body || editor?.contains(document.activeElement))) opener.focus();
    };
  }, []);

  const patch: TaskDuplicatePatch = {};
  let overBand = false;
  if (original.operation === "refine" && values.operation === "refine") {
    const settings: Partial<ZoneBoundarySettings> = {};
    for (const key of BOUNDARIES) {
      if (values.settings[key] !== original.settings[key]) settings[key] = values.settings[key];
    }
    if (Object.keys(settings).length > 0) patch.settings = settings;
    overBand = band({ ...DEFAULT_AREA, ...values.settings }) > MAX_BAND;
  } else if (original.operation !== "refine" && values.operation !== "refine" && values.prompt !== original.prompt) {
    patch.prompt = values.prompt;
  }
  const unchanged = patch.prompt === undefined && patch.settings === undefined;
  const fieldClass = "w-full min-w-0 rounded-lg border border-border bg-surface px-2 py-1 text-text";
  return (
    <form ref={form} aria-labelledby={title} aria-describedby={problem ? notice : undefined}
      className="min-w-0 rounded-lg border border-border bg-surface-2 p-3 wrap-anywhere"
      onFocus={() => setFocused(true)} onKeyDown={(event) => { if (event.key === "Enter") event.stopPropagation(); }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !unchanged && !overBand && event.currentTarget.checkValidity()) void useQueue.getState().duplicate(id, patch);
      }}>
      <h2 id={title} className="text-sm font-semibold">{t(LABELS.duplicate)} · {t(`queue.operation.${original.operation}`)}</h2>
      {problem && <p className="qu-problem" id={notice} role="alert">{problemWords(problem, t)}</p>}
      {busy && problem?.kind === "unreachable" && <ProblemButton problem={problem} />}
      <fieldset className="mt-2 grid min-w-0 grid-cols-1 gap-2 text-sm">
        {values.operation === "refine" ? BOUNDARIES.map((key) => (
          <label key={key} className="grid grid-cols-1 gap-1">
            {t(`canvasRegion.area.${key}`)}
            <input className={fieldClass} type="number" required min={0} max={key === "softness" ? Math.floor((MAX_BAND - 8) / 3) : MAX_BAND}
              readOnly={busy} aria-invalid={overBand || undefined} aria-describedby={overBand ? limits : undefined}
              value={Number.isNaN(values.settings[key]) ? "" : values.settings[key]}
              onChange={(event) => useQueue.getState().editDuplicate(id, { ...values, settings: { ...values.settings, [key]: event.currentTarget.valueAsNumber } })} />
          </label>
        )) : (
          <div className="grid min-w-0 grid-cols-1 gap-1">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={promptId}>{t("canvasRegion.prompt")}</label>
              <PromptVoice fieldKey={id} label={t("canvasRegion.prompt")} disabled={busy} value={values.prompt}
                onChange={(prompt) => useQueue.getState().editDuplicate(id, { ...values, prompt })} />
            </div>
            <textarea id={promptId} className={`${fieldClass} resize-y`} rows={3} readOnly={busy} value={values.prompt} onChange={(event) => useQueue.getState().editDuplicate(id, { ...values, prompt: event.currentTarget.value })} />
          </div>
        )}
        {overBand && <p className="qu-problem" id={limits} role="alert">{t("canvasRegion.reason.areaLimit")}</p>}
        <div className="flex min-w-0 flex-wrap gap-2">
          <button type="button" className="qu-btn max-w-full" onClick={cancel}>{t("common.cancel")}</button>
          <button type="submit" className="qu-btn max-w-full" disabled={unchanged} aria-disabled={busy || undefined} aria-busy={working}>
            {working && <Loader2 size={14} className="motion-safe:animate-spin" />}{t(LABELS.duplicate)}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

/** The queue as a list with its header: the screen and the slide-out panel show this one. */
export default function QueueView({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const tasks = useQueue((s) => s.tasks);
  const asked = useQueue((s) => s.asked);
  const queue = useQueue((s) => s.queue);
  const live = useQueue((s) => s.live);
  const selected = useQueue((s) => s.selected);
  const problem = useQueue((s) => s.problem);
  const duplicateDrafts = useQueue((s) => s.duplicateDrafts);
  const editingDuplicate = useQueue((s) => s.editingDuplicate);
  const panelOpen = useQueue((s) => s.panelOpen);
  const editorId = compact || !panelOpen ? editingDuplicate : null;
  const draft = editorId !== null ? duplicateDrafts.get(editorId) : undefined;
  const loaded = useQueue((s) => s.loaded);
  const today = useQueue((s) => s.today);
  const info = useQueue((s) => s.info);
  const paces = useQueue((s) => s.paces);
  const setStatusKeys = useStore((s) => s.setStatusKeys);
  const enterCanvas = tasks.some(task => (!selected || task.id === selected) && livePicture(task));
  useEffect(() => {
    if (compact) return;
    setStatusKeys([
      { keys: "↑ ↓", label: t("queue.keys.choose") },
      { keys: "Alt+↑ ↓", label: t("queue.keys.move") },
      { keys: "Shift+X", label: t("queue.keys.stop") },
      { keys: "Enter", label: t(enterCanvas ? "queue.showCanvas" : "queue.keys.open") },
    ]);
    return () => setStatusKeys(null);
  }, [compact, enterCanvas, setStatusKeys, t]);
  const rows = useMemo(() => rowsOf(tasks, asked), [tasks, asked]);
  const hiddenIds = useFeed(state => state.hidden);
  const hidden = useMemo(() => new Set(hiddenIds), [hiddenIds]);
  const [preferences] = useState(storedGalleryPreferences);
  const counts = countsOf(rows);
  const now = useNow(counts.running > 0);
  const waiting = counts.waiting;
  const [from, setFrom] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const order = rows.filter((row) => row.state === "waiting").map((row) => row.id);
  const paused = queue?.paused ?? false;
  const canStopAll = queue !== null && !queue.cancelling && (queue.running !== null || queue.waiting > 0 || queue.removed > 0);
  const drag = {
    from,
    start: (id: string) => setFrom(id),
    end: () => setFrom(null),
    drop: (to: string) => {
      const moved = from;
      setFrom(null);
      if (moved && moved !== to) void useQueue.getState().move(moved, order.indexOf(to));
    },
  };
  useEffect(() => {
    if (selected && selected !== editorId) list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(selected)}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [selected, editorId]);
  const keys = (event: ReactKeyboardEvent<HTMLUListElement>) => {
    if (event.target !== event.currentTarget || typingIn(event.target)) return;
    const combo = comboOf(event.nativeEvent);
    const at = rows.findIndex((row) => row.id === selected);
    const owned = combo === "ArrowDown" || combo === "ArrowUp" || combo === "Alt+ArrowUp" || combo === "Alt+ArrowDown" || combo === "Shift+X" || combo === "Enter";
    if (owned) event.stopPropagation();
    const choose = (to: number) => { event.preventDefault(); useQueue.getState().select(rows[Math.min(rows.length - 1, Math.max(0, to))]?.id ?? null); };
    if (combo === "ArrowDown") return choose(at + 1);
    if (combo === "ArrowUp") return choose(at < 0 ? 0 : at - 1);
    if (owned) event.preventDefault();
    const row = rows[at] ?? (combo === "Enter" ? rows.find(r => r.state === "running") : undefined);
    if (!row) return;
    if (combo === "Enter" && row.state === "running") return showOnCanvas(row.id);
    const allowed = actionsOf(row, waiting);
    const act = (action: Action) => { if (allowed.includes(action)) runAction(action, row.id); };
    if (combo === "Alt+ArrowUp") act("up");
    else if (combo === "Alt+ArrowDown") act("down");
    else if (combo === "Shift+X") act(row.state === "running" ? "stopAfter" : "cancel");
    else if (combo === "Enter") act(allowed.includes("editFailure") ? "editFailure" : "open");
  };
  return (
    <section className={`qu${compact ? " compact" : ""}`} aria-label={t("queue.title")}>
      <header className="qu-head">
        <span className="qu-nums mono">
          <span>{t("queue.now", { n: counts.running })}</span>
          <span>{t("queue.waiting", { n: counts.waiting })}</span>
          <span>{today === null ? t("queue.todayUnknown") : t("queue.today", { n: today })}</span>
          {paused && <b className="qu-paused">{t("queue.paused")}</b>}
        </span>
        <div className="qu-controls">
          <button type="button" className="qu-btn" onClick={() => void (paused ? useQueue.getState().resume() : useQueue.getState().pause())}>
            {paused ? <Play size={14} /> : <Pause size={14} />}{t(paused ? "queue.resume" : "queue.pause")}
          </button>
          {!compact && (
            <button type="button" className="qu-btn icon" {...named(t("queue.command.stopAll"))} disabled={!canStopAll} onClick={() => useQueue.getState().ask({ kind: "stopAll" })}>
              <Square size={14} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="qu-btn qu-save" {...named(t("queue.save"))} disabled={counts.waiting === 0} onClick={() => void useQueue.getState().save()}><Save size={14} /><span>{t("queue.save")}</span></button>
          <QueueMenu label={t("queue.clearMenu")} icon={Eraser} items={[
            { icon: CircleCheck, label: t("queue.clearFinished"), disabled: !counts.finished, run: () => void useQueue.getState().clearFinished() },
            { icon: CircleX, label: t("queue.clearErrors"), disabled: !counts.errors, run: () => useQueue.getState().ask({ kind: "clearErrors" }) },
            { icon: Trash2, label: t("queue.clearAll"), disabled: !counts.clearable, run: () => useQueue.getState().ask({ kind: "clearAll" }) },
          ]} />
        </div>
      </header>
      {paused && <p className="qu-note">{t("queue.pausedWhy")}</p>}
      {info && (
        <p className="qu-note" role="status">
          <span>{info}</span>
          <button type="button" className="qu-btn icon quiet" {...named(t("a11y.close"))} onClick={() => useQueue.getState().dismiss()}><X size={14} /></button>
        </p>
      )}
      {problem && (
        <p className="qu-error" role="alert">
          <span>{problemWords(problem, t)}</span>
          <ProblemButton problem={problem} />
          <button type="button" className="qu-btn icon quiet" {...named(t("a11y.close"))} onClick={() => useQueue.getState().dismiss()}><X size={14} /></button>
        </p>
      )}
      {editorId !== null && draft && <DuplicateEditor key={editorId} id={editorId} draft={draft} />}
      {!loaded && <p className="qu-note" role="status"><Loader2 size={14} className="motion-safe:animate-spin" />{t("queue.loading")}</p>}
      {loaded && rows.length === 0 && !problem && (
        <div className="qu-empty">
          <b>{t("queue.empty")}</b>
          <span>{t("queue.emptyHint")}</span>
        </div>
      )}
      <ul ref={list} className="qu-list" tabIndex={rows.length ? 0 : -1} onKeyDown={keys} aria-label={t("queue.title")}>
        {rows.map((row) => (
          <Row key={row.id} row={row} blur={preferences.blurMature} hidden={hidden} waiting={waiting} live={live} now={now} left={waitingLeft(row, rows, paces)} selected={row.id === selected}
            duplicateProblem={row.id === editorId ? null : duplicateDrafts.get(row.id)?.problem}
            onSelect={() => useQueue.getState().select(row.id)} drag={drag} />
        ))}
      </ul>
    </section>
  );
}
