import { defaultWorkFormat, exportUrl } from "../../lib/workExport";
import LiveFrame from "./LiveFrame";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type FormEvent } from "react";
import { api, SELECTION_CHANGED } from "../../lib/api";
import { useTranslation } from "react-i18next";
import { Download, Heart, Image as ImageIcon, ImagePlus, TriangleAlert } from "lucide-react";
import { art, type MemoryExit, type ModelCard, type Refusal, type Size } from "../../lib/art";
import { MEMORY_CONSENT, readPrivacy, setConsent } from "../../lib/consents";
import { useEscapeLayer } from "../../lib/escape";
import ConfirmDialog from "../ConfirmDialog";
import { useQueue } from "../queue/queueStore";
import Compare, { type CompareOption } from "../viewer/Compare";
import { itemOfPreview, type PreviewItem } from "../viewer/lightboxLogic";
import { reasonOf, ViewerError, type CompareMode } from "../viewer/viewerLogic";
import { LoaderCircle } from "lucide-react";
import { exitTime, exitWords, whereWords } from "./memoryExits";
import { againOf, runMemoryExit, type Again } from "./useMemoryExit";
import ExtendFrame from "./ExtendFrame";
import { replacementOf, useCreate, type TaskView, type UnitView } from "./createStore";
import { contextOf, dragWork } from "./feedDrag";
import { referencesReady, useFeed } from "./feedStore";
import { accepts, canonicalSizes, reduced } from "./form/size";
import { countdown, loadingSpeed, progressLine, remaining, startOnStage } from "./launch";
import { stripComments } from "./prompt/syntax";
import { shownOf } from "./taskViews";
import { useNow } from "./useLaunch";

const working = (unit: UnitView | null) => unit?.status === "queued" || unit?.status === "running";

function Empty() {
  const { t } = useTranslation();
  const set = useCreate((s) => s.set);
  return (
    <div className="cr-empty">
      <ImagePlus size={44} strokeWidth={1.5} />
      <div>
        <div className="cr-empty-title">{t("create.empty.title")}</div>
        <div className="cr-muted">{t("create.empty.hint")}</div>
      </div>
      <div className="cr-examples">
        {(["example1", "example2"] as const).map((key) => (
          <button key={key} type="button" className="cr-chip" onClick={() => {
            set({ prompt: t(`create.empty.${key}`) });
            document.querySelector<HTMLTextAreaElement>(".cr-composer textarea")?.focus();
          }}>{t(`create.empty.${key}`)}</button>
        ))}
      </div>
    </div>
  );
}

/**
 * The ways out of a picture that failed for lack of memory, as buttons that send that picture again (`again`,
 * its own recipe, not the form's), and what the symptom guide says.
 */
export function MemoryWays({ refusal, again }: { refusal: Refusal; again: Again | null }) {
  const { t } = useTranslation();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ exit: MemoryExit; again: Again } | null>(null);
  const [dontAsk, setDontAsk] = useState(false);
  const lifetime = useRef<AbortSignal | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    return () => controller.abort();
  }, []);
  const problems = refusal.problems;
  const exits = problems?.flatMap((problem) => problem.exits);
  const symptoms = refusal.symptoms;
  const takeExit = async (exit: MemoryExit) => {
    const signal = lifetime.current;
    if (!signal || signal.aborted || checking || ask) return;
    if (exit.kind !== "weights_to_ram" || !again) {
      await runMemoryExit(exit, again, signal);
      return;
    }
    setChecking(true);
    setError(null);
    setDontAsk(false);
    try {
      const privacy = await readPrivacy();
      if (signal.aborted) return;
      if (privacy.consents.some((consent) => consent.id === MEMORY_CONSENT && consent.given)) {
        await runMemoryExit(exit, again, signal);
      } else {
        setAsk({ exit, again });
      }
    } catch (problem) {
      if (!signal.aborted) setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      if (!signal.aborted) setChecking(false);
    }
  };
  if (!problems?.length && !symptoms?.length) return null;
  return (
    <>
      {problems?.map((problem, at) => {
        const where = whereWords(problem);
        return <div key={at} className="cr-muted">{t(where.key, where.values ?? {})}</div>;
      })}
      {exits?.length ? (
        <div className="cr-ways" role="group" aria-label={t("create.memory.whatToDo")}>
          {exits.map((exit, at) => {
            const timed = exitTime(exit);
            const words = exitWords(exit, timed ? t(timed.key, timed.values ?? {}) : null);
            return <button key={at} type="button" className="cr-chip" disabled={checking || ask !== null} onClick={() => void takeExit(exit)}>{t(words.key, words.values ?? {})}</button>;
          })}
        </div>
      ) : null}
      {error && <p role="alert" className="cr-muted">{t("privacy.failed", { error })}</p>}
      {ask && <ConfirmDialog title={t("prefs.memory.modes.ram")} message={t("prefs.memory.modeHint.ram")} confirmLabel={t("create.feed.retry")}
        extra={<label className="inline-flex items-center gap-2 text-[13px] cursor-pointer">
          <input type="checkbox" className="h-4 w-4 accent-[var(--color-accent)]" checked={dontAsk} onChange={(event) => setDontAsk(event.target.checked)} />
          {t("consent.dontAsk")}
        </label>}
        onCancel={() => setAsk(null)} onConfirm={async () => {
          const signal = lifetime.current;
          if (!signal || signal.aborted) return;
          if (dontAsk) await setConsent(MEMORY_CONSENT, true);
          if (signal.aborted) return;
          await runMemoryExit(ask.exit, ask.again, signal);
          if (!signal.aborted) setAsk(null);
        }} />}
      {symptoms?.length ? (
        <div className="cr-guide">
          <b>{t("create.memory.whatToDo")}</b>
          <ul>{symptoms.map((symptom) => <li key={symptom.code}>{symptom.text}</li>)}</ul>
        </div>
      ) : null}
    </>
  );
}

const PREVIEW_LIST_REFRESH_MS = 2000;

function PreviewComparison({ jobId, frame, onClose }: { jobId: string; frame: number; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const [list, setList] = useState<{ items: PreviewItem[] } | { error: unknown } | null>(null);
  const [base, setBase] = useState<PreviewItem | null>(null);
  const [other, setOther] = useState<PreviewItem | null>(null);
  const [mode, setMode] = useState<CompareMode>("curtain");

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const refresh = async () => {
      try {
        const answer = await art.previewFrames(jobId, controller.signal);
        if (controller.signal.aborted) return;
        if (!Array.isArray(answer?.frames) ||
            !answer.frames.every((one) => one && [one.number, one.width, one.height].every((value) => Number.isSafeInteger(value) && value > 0)) ||
            new Set(answer.frames.map((one) => one.number)).size !== answer.frames.length) {
          throw new ViewerError("viewer.error.unexpected");
        }
        const items = answer.frames.map(({ number, width, height }) => itemOfPreview(jobId, { frame: number, width, height }));
        setList({ items: items.sort((a, b) => a.frame - b.frame) });
      } catch (error) {
        if (!controller.signal.aborted) setList({ error });
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void refresh(), PREVIEW_LIST_REFRESH_MS);
    };
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [jobId, frame]);

  const available = list && "items" in list ? list.items : [];
  const options: CompareOption[] = available.map((item) => ({
    id: item.id, label: t("viewer.compare.step", { step: item.frame.toLocaleString(i18n.language) }),
  }));
  for (const selected of [base, other]) {
    if (selected && !available.some((item) => item.id === selected.id)) {
      options.push({
        id: selected.id, label: t("viewer.compare.unavailableStep", { step: selected.frame.toLocaleString(i18n.language) }), unavailable: true,
      });
    }
  }
  const choose = (id: string, select: (item: PreviewItem) => void) => {
    const item = available.find((one) => one.id === id);
    if (item) select(item);
  };
  const unavailable = list && "error" in list ? reasonOf(list.error, t)
    : list && options.length === 0 ? t("viewer.compare.unavailableStep", { step: frame.toLocaleString(i18n.language) })
      : null;
  return <Compare base={base} other={other} options={options} mode={mode} onMode={setMode} onClose={onClose}
    live={{ onBase: (id) => choose(id, setBase), unavailable }} onOther={(id) => choose(id, setOther)} />;
}

function RunningPreview({ jobId, frame }: { jobId: string; frame: number }) {
  const { t } = useTranslation();
  const [comparing, setComparing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <LiveFrame className="cr-frame" jobId={jobId} frame={frame} />
      <button ref={trigger} type="button" className="cr-chip absolute right-4 top-4" aria-haspopup="dialog" aria-expanded={comparing}
        tabIndex={comparing ? -1 : undefined} onClick={() => setComparing(true)}>{t("viewer.compare.steps")}</button>
      {comparing && <PreviewComparison jobId={jobId} frame={frame} onClose={() => {
        setComparing(false);
        trigger.current?.focus();
      }} />}
    </>
  );
}

function Hero({ task, unit, previous }: { task: TaskView | null; unit: UnitView | null; previous: { work: string; size: Size } | null }) {
  const { t, i18n } = useTranslation();
  const set = useCreate((s) => s.set);
  const enqueue = useCreate((s) => s.enqueue);
  const startFrom = useCreate((s) => s.startFrom);
  const mode = useCreate((s) => s.mode);
  const start = startOnStage(useCreate((s) => (s.mode === "refine" ? s.start : null)), unit);
  const replacement = useCreate((s) => replacementOf(s, unit));
  const activity = replacement?.units[0] ?? unit;
  const busy = working(activity);
  const now = useNow(busy);
  const alternative = activity?.refusal.alternative;
  const again = activity?.status === "error" ? againOf(replacement ?? task, activity) : null;
  const finished = unit?.status === "done" ? unit.work : null;
  const decimal = (value: number) => value.toLocaleString(i18n.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const runningTask = replacement ?? task;
  const previewCapable = useCreate((s) => s.models.find((card) => card.id === runningTask?.model)?.caps?.preview === true);
  const [previewOff, setPreviewOff] = useState(false);
  useEffect(() => {
    if (!previewCapable) return;
    let current = 0;
    const refresh = () => {
      const revision = ++current;
      void api.engineSettings().then(({ selection }) => {
        if (current === revision) setPreviewOff(selection.preview_mode === "off");
      }).catch(() => {});
    };
    refresh();
    window.addEventListener(SELECTION_CHANGED, refresh);
    return () => { current++; window.removeEventListener(SELECTION_CHANGED, refresh); };
  }, [previewCapable]);
  const waitingForPreview = !previewOff && busy && !!activity?.jobId && activity.frame === 0 && previewCapable;
  const loadingBps = useQueue((s) => s.live?.jobId === activity?.jobId ? s.live?.loadingBps : undefined);
  const phase = runningTask && activity && busy ? progressLine(runningTask, activity, now, decimal, false).map((words) => t(words.key, words.values ?? {})) : [];
  const rate = activity?.stage === "loading" ? loadingSpeed(loadingBps, i18n.language) : null;
  const line = [...phase, rate].filter(Boolean).join(" · ");
  const left = activity?.status === "running" ? countdown(activity.eta, activity.etaAt, now) : null;
  const estimate = left === null ? null : remaining(left, true);
  const time = estimate ? t(estimate.key, estimate.values ?? {}) : null;
  const over = (event: DragEvent<HTMLDivElement>) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); };
  const drop = (event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    const file = [...event.dataTransfer.files].find((one) => one.type.startsWith("image/"));
    if (file) void startFrom(file);
    else useCreate.setState({ submitError: t("create.launch.notPicture") });
  };
  if (start) {
    return (
      <div className="cr-hero" onDragOver={over} onDrop={drop}>
        <img key={start.input} className="cr-picture" src={art.inputUrl(start.input)} alt={t("create.launch.startPicture")} />
      </div>
    );
  }
  return (
    <div className={unit ? "cr-hero" : "cr-hero cr-hero-empty"} onDragOver={over} onDrop={drop}>
      {!unit && <Empty />}
      {activity && busy && !finished && (
        <>
          {activity.frame === 0 && <span className="cr-preview-pending" aria-hidden="true"><LoaderCircle size={24} /></span>}
          {activity.frame > 0 && activity.jobId && (activity.status === "running"
            ? <RunningPreview key={activity.jobId} jobId={activity.jobId} frame={activity.frame} />
            : <LiveFrame key={activity.jobId} className="cr-frame" jobId={activity.jobId} frame={activity.frame} />)}
        </>
      )}
      {finished && (
        <button key={finished} type="button" className="cr-picture-open" title={t("viewer.open")} aria-label={t("viewer.open")} disabled={!!mode} onClick={() => set({ viewing: finished })} onContextMenu={(event) => contextOf(event, finished)}>
          <img className="cr-picture" src={art.fileUrl(finished)} alt={task?.prompt ?? ""} draggable onDragStart={(event) => dragWork(event, finished)} />
        </button>
      )}
      {finished && unit && mode === "extend" && <ExtendFrame source={unit.size} src={art.fileUrl(finished)} />}
      {activity && busy && (
        <div className={left === null ? "cr-glab" : "cr-glab flex items-center gap-3"} style={{ pointerEvents: "none" }}>
          <span>
            {line}
            {line && waitingForPreview && <span aria-hidden="true">{" · "}</span>}
            <span role="status">{waitingForPreview ? t("create.previewWaiting") : null}</span>
          </span>
          {left === null ? <div className="cr-bar"><i style={{ width: `${activity.pct}%` }} /></div> : (
            <div className="ml-auto shrink-0 rounded-full p-0.5" style={{ background: `conic-gradient(var(--color-accent-fill) ${activity.pct}%, var(--color-border) 0)` }}>
              <span className="mono flex h-14 min-w-14 items-center justify-center rounded-full bg-surface px-2" role="timer" aria-label={time ?? undefined}>
                {estimate?.key === "create.launch.leftSeconds" ? left.toLocaleString(i18n.language, { style: "unit", unit: "second", unitDisplay: "narrow" }) : time}
              </span>
            </div>
          )}
        </div>
      )}
      {previous && <img className="cr-picture cr-held" src={art.fileUrl(previous.work)} alt="" />}
      {activity && (activity.status === "error" || activity.status === "cancelled") && (
        <div className={finished ? "cr-glab" : "cr-empty"} style={finished ? { background: "var(--color-surface)", borderRadius: 10, padding: 12, maxHeight: "calc(100% - 32px)", overflow: "auto" } : undefined}>
          <div className={previous ? "max-h-full max-w-full overflow-auto rounded-lg bg-surface p-4" : "contents"}>
            <div className={previous ? "flex flex-col items-center gap-4" : "contents"}>
              {!finished && <TriangleAlert size={36} strokeWidth={1.5} />}
              <div className="cr-failure" role="status">{activity.status === "cancelled" ? t("create.cancelled") : activity.error}</div>
              {alternative && again && (
                <button type="button" className="cr-chip" onClick={() => void enqueue({ ...again.recipe, width: alternative.width, height: alternative.height }, alternative)}>{t("create.useSize", { width: alternative.width, height: alternative.height })}</button>
              )}
              {activity.status === "error" && <MemoryWays key={JSON.stringify([runningTask?.id, activity.index, activity.jobId])} refusal={activity.refusal} again={again} />}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Thumbs({ task, active }: { task: TaskView; active: number | null }) {
  const { t } = useTranslation();
  const select = useCreate((s) => s.select);
  const marks = useCreate((s) => s.marks);
  const mark = useCreate((s) => s.mark);
  const takeAsReference = useFeed((s) => s.takeAsReference);
  return (
    <div className="cr-thumbs">
      {task.units.map((unit, at) => {
        const failed = unit.status === "error" || unit.status === "cancelled";
        const reason = unit.status === "cancelled" ? t("create.cancelled") : unit.error;
        const liked = !!unit.work && !!marks[unit.work]?.favorite;
        return (
          <div key={unit.index} className="cr-cell">
            <button
              type="button"
              className={`cr-thumb${unit.index === active ? " on" : ""}${working(unit) ? " wait" : ""}${liked ? " liked" : ""}`}
              aria-label={failed && reason ? `${at + 1}: ${reason}` : `${at + 1}`}
              title={failed && reason ? reason : undefined}
              aria-current={unit.index === active}
              draggable={!!unit.work}
              onDragStart={(event) => unit.work && dragWork(event, unit.work)}
              onContextMenu={(event) => contextOf(event, unit.work)}
              onClick={() => select(task.id, unit.index)}
            >
              {unit.work && <img src={art.thumbUrl(unit.work, 192)} alt="" />}
              {failed && <TriangleAlert size={16} />}
              <span className="cr-hrt" aria-hidden="true"><Heart size={11} /></span>
            </button>
            {unit.work && unit.status === "done" && (
              <div className="cr-cell-acts">
                <button type="button" className="cr-cell-act" aria-pressed={liked} title={t("create.like")} aria-label={t("create.like")} onClick={() => void mark(unit.work as string, "favorite")}><Heart size={13} /></button>
                <a className="cr-cell-act" href={exportUrl(art.fileUrl(unit.work), defaultWorkFormat())} download={defaultWorkFormat() === "original" ? true : unit.work+"."+defaultWorkFormat()} title={t("create.cell.download")} aria-label={t("create.cell.download")}><Download size={13} /></a>
                <button type="button" className="cr-cell-act" aria-disabled={!referencesReady} disabled={!referencesReady} title={t(referencesReady ? "create.cell.toReference" : "create.feed.referencesMissing")} aria-label={t("create.cell.toReference")} onClick={() => { if (unit.work) takeAsReference([unit.work]); }}><ImageIcon size={13} /></button>
              </div>
            )}
            {failed && reason && <p className="cr-cell-error" role="alert">{reason}</p>}
          </div>
        );
      })}
    </div>
  );
}

function Reframe({ work, source, model, busy }: { work: string; source: Size; model: ModelCard; busy: boolean }) {
  const { t, i18n } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [open, setOpen] = useState(false);
  const [aspect, setAspect] = useState("");
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submitting = useCreate((s) => s.submitting);
  const close = () => {
    dialog.current?.close();
    setOpen(false);
  };
  const cancel = () => {
    if (!useCreate.getState().submitting) close();
  };
  useEscapeLayer(cancel, open);

  const sourceAspect = reduced(source);
  const formats = canonicalSizes(model).filter(({ aspect, size }) =>
    aspect !== sourceAspect && reduced(size) !== sourceAspect && accepts(model.size, size));
  const target = formats.find((format) => format.aspect === aspect)?.size;
  const words = stripComments(prompt).trim();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const state = useCreate.getState();
    if (!target || !words || busy || state.submitting) return;
    if (shownOf(state).unit?.work !== work || state.modelId !== model.id) {
      setError(t("canvas.stale"));
      return;
    }
    setError(null);
    const queued = await state.enqueue({
      model: model.id, operation: "edit", source: { work }, prompt: words,
      width: target.width, height: target.height, count: 1,
    }, target);
    if (queued) close();
    else setError(useCreate.getState().submitError ?? t("viewer.error.unexpected"));
  };

  if (!formats.length) return null;
  return (
    <>
      <button type="button" className="cr-chip max-w-full shrink-0 whitespace-normal break-words"
        aria-haspopup="dialog" aria-expanded={open} onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}>{t("create.reframe.action")}</button>
      <dialog ref={dialog} aria-labelledby={title} aria-modal={open ? true : undefined}
        onCancel={(event) => { event.preventDefault(); cancel(); }}
        className="m-auto max-h-[90dvh] w-[min(24rem,calc(100%-2rem))] overflow-y-auto rounded-xl border border-border bg-overlay p-4 text-text backdrop:bg-[color-mix(in_srgb,var(--color-bg)_70%,transparent)]">
        <h2 id={title} className="mb-3 break-words font-semibold">{t("create.reframe.action")}</h2>
        <form className="grid gap-3" onSubmit={(event) => void submit(event)}>
          <label className="grid gap-1">
            {t("create.form.aspects")}
            <select className="cr-input min-w-0" value={aspect} disabled={submitting}
              onChange={(event) => setAspect(event.target.value)} required>
              <option value="" disabled>{t("grid.what.choose")}</option>
              {formats.map(({ aspect, size }) => (
                <option key={aspect} value={aspect}>
                  {`${aspect} · ${size.width.toLocaleString(i18n.language)} × ${size.height.toLocaleString(i18n.language)}`}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            {t("create.reframe.prompt")}
            <textarea className="min-h-24 w-full resize-y rounded-lg border border-border bg-surface p-2"
              value={prompt} disabled={submitting} onChange={(event) => setPrompt(event.target.value)} required />
          </label>
          {error && <p className="cr-failure break-words" role="alert">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="cr-chip" disabled={submitting} onClick={cancel}>{t("common.cancel")}</button>
            <button type="submit" className="cr-chip" disabled={!target || !words || submitting || busy}>
              {t(error ? "create.feed.retry" : "create.go")}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

export default function Stage({ task, unit }: { task: TaskView | null; unit: UnitView | null }) {
  const start = startOnStage(useCreate((s) => (s.mode === "refine" ? s.start : null)), unit);
  const replacement = useCreate((s) => replacementOf(s, unit));
  const editModel = useCreate((s) => !s.mode && !s.loadError
    ? s.models.find((card) => card.id === s.modelId && card.caps.edit_by_words && !card.unavailable)
    : undefined);
  const currentWork = useCreate((s) => {
    const current = shownOf(s).unit;
    return current?.status === "done" ? current.work : null;
  });
  const thumbTask = replacement?.operation === "create" && replacement.units.length > 1 ? replacement : task;
  const last = unit?.status === "error" || unit?.status === "cancelled"
    ? task?.units.filter((picture) => picture.status === "done" && picture.work).at(-1)
    : null;
  const previous = last?.work ? { work: last.work, size: last.size } : null;
  const size = start?.size ?? previous?.size ?? unit?.size;
  const ratio = size && size.width > 0 && size.height > 0 ? size.width / size.height : 1;
  const thumbs = thumbTask && thumbTask.units.length > 1;
  const room = { "--cr-ratio": ratio, "--cr-thumbs": thumbs ? "108px" : "0px" } as CSSProperties;
  return (
    <>
      <div className="cr-stage" style={room}>
        <Hero task={task} unit={unit} previous={previous} />
        {thumbs && <Thumbs key={thumbTask.id} task={thumbTask} active={thumbTask.id === task?.id ? unit?.index ?? 0 : null} />}
      </div>
      {editModel && unit?.status === "done" && unit.work && unit.work === currentWork && (
        <Reframe key={JSON.stringify([unit.work, editModel.id])} work={unit.work} source={unit.size} model={editModel}
          busy={working(replacement?.units[0] ?? null)} />
      )}
    </>
  );
}
