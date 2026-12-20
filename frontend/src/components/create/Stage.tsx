import BatchPreview from "./BatchPreview";
import { thumbLayout } from "./thumbLayout";
import LiveFrame, { type PreviewPainted } from "./LiveFrame";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { api, SELECTION_CHANGED } from "../../lib/api";
import { useTranslation } from "react-i18next";
import { Maximize, Star, Download, Image as ImageIcon, ImagePlus, TriangleAlert } from "lucide-react";
import { art, type MemoryExit, type Refusal, type Size } from "../../lib/art";
import { MEMORY_CONSENT, readPrivacy, setConsent } from "../../lib/consents";
import ConfirmDialog from "../ConfirmDialog";
import { useQueue } from "../queue/queueStore";
import Compare, { type CompareOption } from "../viewer/Compare";
import { itemOfPreview, type PreviewItem } from "../viewer/lightboxLogic";
import { reasonOf, ViewerError, type CompareMode } from "../viewer/viewerLogic";
import { exitTime, exitWords, whereWords } from "./memoryExits";
import { againOf, runMemoryExit, type Again } from "./useMemoryExit";
import ExtendFrame from "./ExtendFrame";
import { replacementOf, useCreate, type TaskView, type UnitView } from "./createStore";
import PictureTools from "./PictureTools";
import { dragSnapshot, endSnapshotDrag } from "../assistant/imageDrag";
import { contextOf, dragWork } from "./feedDrag";
import { referencesReady, useFeed } from "./feedStore";
import { loadingSpeed, progressLine, startOnStage } from "./launch";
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

function RunningPreview({ jobId, frame, frozen, onPainted }: {
  jobId: string; frame: number; frozen: boolean; onPainted: PreviewPainted;
}) {
  const { t } = useTranslation();
  const [comparing, setComparing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const canCompare = !frozen && frame > 1;
  useEffect(() => {
    const hero = trigger.current?.closest<HTMLElement>(".cr-hero");
    if (!hero || !canCompare || comparing) return;
    const compare = (event: MouseEvent) => {
      event.preventDefault();
      setComparing(true);
    };
    hero.addEventListener("contextmenu", compare);
    return () => hero.removeEventListener("contextmenu", compare);
  }, [canCompare, comparing]);
  return (
    <>
      <LiveFrame className="cr-frame" jobId={jobId} frame={frame} frozen={frozen} onPainted={onPainted} />
      {canCompare && <button ref={trigger} type="button" className="cr-chip cr-frame-compare absolute right-4 top-4" aria-haspopup="dialog" aria-expanded={comparing}
        tabIndex={comparing ? -1 : undefined} onClick={() => setComparing(true)}>{t("viewer.compare.steps")}</button>}
      {comparing && !frozen && <PreviewComparison jobId={jobId} frame={frame} onClose={() => {
        setComparing(false);
        trigger.current?.focus();
      }} />}
    </>
  );
}

function Hero({ task, unit, previous, covered }: { covered: boolean; task: TaskView | null; unit: UnitView | null; previous: { work: string; size: Size } | null }) {
  const { t, i18n } = useTranslation();
  const set = useCreate((s) => s.set);
  const enqueue = useCreate((s) => s.enqueue);
  const startFrom = useCreate((s) => s.startFrom);
  const mode = useCreate((s) => s.mode);
  const original = useCreate((s) => s.gallerySource);
  const start = startOnStage(useCreate((s) => (s.mode === "refine" ? s.start : null)), unit);
  const replacement = useCreate((s) => replacementOf(s, unit));
  const activity = replacement?.units.find((candidate) => candidate.status === "running") ?? replacement?.units[0] ?? unit;
  const busy = working(activity);
  const following = useCreate((s) => s.followBatch === task?.id);
  // Following a GPU group shows its first result, not its last thumbnail.
  const previousGroup = activity && task?.units[activity.index - (activity.batchSize ?? 1)]?.work;
  // The uploaded composite includes text, paint and transforms absent from the
  // gallery file. Use the accepted task's source, never the mutable editor.
  const runningTask = replacement ?? task;
  const input = busy && runningTask?.operation === "refine" ? runningTask.recipe?.source?.input : undefined;
  const backdrop = !input && busy && activity?.status === "running"
    ? (replacement ? unit?.work : following ? previousGroup ?? task?.units.slice(0, activity.index).filter(u => u.work).at(-1)?.work : null)
    : null;
  const now = useNow(busy);
  const alternative = activity?.refusal.alternative;
  const again = activity?.status === "error" ? againOf(replacement ?? task, activity) : null;
  const finished = unit?.status === "done" && activity?.status !== "running" && !input ? unit.work : null;
  const decimal = (value: number) => value.toLocaleString(i18n.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // Keep the already painted buffers, not the job stream or a copy of its RGB
  // data, between a terminal event and the matching full-size image decode.
  const [painted, setPainted] = useState<{ job: string; slots: Set<number> } | null>(null);
  const onPainted = useCallback<PreviewPainted>((job, slot) => {
    setPainted(old => old?.job === job && old.slots.has(slot) ? old :
      { job, slots: new Set(old?.job === job ? old.slots : []).add(slot) });
  }, []);
  const hold = !!(painted && finished && !start && activity === unit && unit?.jobId === painted.job &&
    painted.slots.has(unit.batchIndex ?? 0));
  if (painted && !hold && (start || activity?.status !== "running" || activity.jobId !== painted.job)) setPainted(null);
  const reveal = async (image: HTMLImageElement) => {
    try { await image.decode?.(); } catch { if (!image.naturalWidth) return; }
    if (image.isConnected) setPainted(old => old === painted ? null : old);
  };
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
  const over = (event: DragEvent<HTMLDivElement>) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); };
  const drop = (event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    const file = [...event.dataTransfer.files].find((one) => one.type.startsWith("image/"));
    if (file) void startFrom(file);
    else useCreate.setState({ submitError: t("create.launch.notPicture") });
  };
  if (start) {
    const read = async () => {
      const response = await fetch(art.inputUrl(start.input));
      if (!response.ok) throw new Error(t("create.launch.notPicture"));
      return response.blob();
    };
    return (
      <div className="cr-hero" onDragOver={over} onDrop={drop}>
        <img key={start.input} className="cr-picture" src={art.inputUrl(start.input)} draggable onDragEnd={endSnapshotDrag}
          onDragStart={event => dragSnapshot(event, read)} alt={t("create.launch.startPicture")} />
      </div>
    );
  }
  return (
    <div className={unit ? "cr-hero" : "cr-hero cr-hero-empty"} onDragOver={over} onDrop={drop}>
      {!unit && <Empty />}
      {activity && ((busy && !finished) || hold) && (
        <>
          {input && <img key={input} className="cr-preview-backdrop" fetchPriority="high"
            src={art.inputUrl(input)} alt={t("create.launch.startPicture")} />}
          {backdrop && <img className="cr-preview-backdrop" src={art.fileUrl(backdrop)} alt="" />}
          {!input && !backdrop && activity.frame === 0 && <span className="cr-preview-pending" aria-hidden="true"><span>···</span></span>}
          {activity.frame > 0 && activity.jobId && (activity.batchSize && activity.batchSize > 1 && runningTask
            ? <BatchPreview key={activity.jobId} jobId={activity.jobId} frame={activity.frame} size={activity.batchSize}
                onPainted={onPainted} finalIndex={hold ? activity.batchIndex ?? 0 : undefined}
                onSelect={at => useCreate.getState().select(runningTask.id, activity.index - (activity.batchIndex ?? 0) + at)} />
            : activity.status === "running" || hold ? <RunningPreview key={activity.jobId} jobId={activity.jobId} frame={activity.frame}
                frozen={hold} onPainted={onPainted} />
            : <LiveFrame key={activity.jobId} className="cr-frame" jobId={activity.jobId} frame={activity.frame} />)}
        </>
      )}
      {finished && (
        <button key={finished} type="button" className="cr-picture-open" inert={covered} title={t("viewer.open")} aria-label={t("viewer.open")} disabled={!!mode && mode !== "refine"} onClick={() => set({ viewing: finished })} onContextMenu={(event) => contextOf(event, finished)}>
          <img className="cr-picture" fetchPriority="high" src={art.fileUrl(finished)}
            style={{ animation: "none", visibility: hold ? "hidden" : undefined }}
            onLoad={hold ? event => { void reveal(event.currentTarget); } : undefined} alt={task?.prompt ?? ""} draggable onDragStart={(event) => dragWork(event, finished)} />
          {!covered && <span className="cr-zoom-hint"><Maximize size={17} /></span>}
        </button>
      )}
      {finished && !covered && !mode && <PictureTools id={finished} />}
      {finished && unit && mode === "extend" && <ExtendFrame source={original?.size ?? unit.size}
        src={original?.source.input ? art.inputUrl(original.source.input) : art.fileUrl(original?.source.work ?? finished)}
        preview={original?.sides ? { sides: original.sides, url: art.fileUrl(finished) } : undefined} />}
      {activity && busy && (
        <div className="cr-glab sr-only" style={{ pointerEvents: "none" }}>
          <span>
            {line}
            {line && waitingForPreview && <span aria-hidden="true">{" · "}</span>}
            <span role="status">{waitingForPreview ? t("create.previewWaiting") : null}</span>
          </span>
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

// Keep a selection made from outside the strip visible without scrolling
// the page or moving focus away from the prompt.
function revealThumb(strip: HTMLElement) {
  const cell = strip.querySelector<HTMLElement>(".cr-thumb.on")?.parentElement;
  if (!cell) return;
  const horizontal = strip.parentElement?.hasAttribute("data-thumbs-below");
  const start = horizontal ? cell.offsetLeft : cell.offsetTop;
  const end = start + (horizontal ? cell.offsetWidth : cell.offsetHeight);
  const extent = horizontal ? strip.clientWidth : strip.clientHeight;
  const axis = horizontal ? "scrollLeft" : "scrollTop";
  if (start - 4 < strip[axis]) strip[axis] = Math.max(0, start - 4);
  else if (end + 4 > strip[axis] + extent) strip[axis] = end + 4 - extent;
}

function Thumbs({ task, active, ratio }: { task: TaskView; active: number | null; ratio: number }) {
  const rail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = rail.current!;
    const stage = strip.parentElement!;
    const place = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      const { bottom, tile, gutter } = thumbLayout(width, height, ratio);
      stage.toggleAttribute("data-thumbs-below", bottom);
      stage.style.setProperty("--cr-tile", tile + "px");
      stage.style.setProperty("--cr-gutter", gutter + "px");
      revealThumb(strip);
    };
    // Measure the contained stage, never its children. Changing the rail cannot
    // resize the observer target, even while the opposite panels are dragged.
    place(stage.clientWidth, stage.clientHeight);
    const sizing = new ResizeObserver(([entry]) => place(entry.contentRect.width, entry.contentRect.height));
    sizing.observe(stage);
    const wheel = (event: WheelEvent) => {
      if (!stage.hasAttribute("data-thumbs-below") || event.ctrlKey || event.shiftKey ||
          event.deltaX || !event.deltaY || strip.scrollWidth <= strip.clientWidth) return;
      const before = strip.scrollLeft;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1;
      strip.scrollLeft += event.deltaY * unit;
      if (strip.scrollLeft !== before) event.preventDefault();
    };
    strip.addEventListener("wheel", wheel, { passive: false });
    return () => {
      sizing.disconnect();
      strip.removeEventListener("wheel", wheel);
      stage.removeAttribute("data-thumbs-below");
      stage.style.removeProperty("--cr-tile");
      stage.style.removeProperty("--cr-gutter");
    };
  }, [ratio]);
  useLayoutEffect(() => { revealThumb(rail.current!); }, [active]);
  const { t } = useTranslation();
  const select = useCreate((s) => s.select);
  const marks = useCreate((s) => s.marks);
  const mark = useCreate((s) => s.mark);
  const takeAsReference = useFeed((s) => s.takeAsReference);
  return (
    <div ref={rail} className="cr-thumbs">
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
              <span className="cr-hrt" aria-hidden="true"><Star size={11} /></span>
            </button>
            {unit.work && unit.status === "done" && (
              <div className="cr-cell-acts">
                <button type="button" className="cr-cell-act" aria-pressed={liked} title={t("libraryReview.favorite")} aria-label={t("libraryReview.favorite")} onClick={() => void mark(unit.work as string, "favorite")}><Star size={13} /></button>
                <button type="button" className="cr-cell-act" onClick={() => { if (unit.work) void useFeed.getState().saveWorks([unit.work]); }} title={t("create.cell.download")} aria-label={t("create.cell.download")}><Download size={13} /></button>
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

export default function Stage({ task, unit, overlay }: { task: TaskView | null; unit: UnitView | null; overlay?: ReactNode }) {
  const start = startOnStage(useCreate((s) => (s.mode === "refine" ? s.start : null)), unit);
  const replacement = useCreate((s) => replacementOf(s, unit));
  const thumbTask = replacement?.operation === "create" && replacement.units.length > 1 ? replacement : task;
  const last = unit?.status === "error" || unit?.status === "cancelled"
    ? task?.units.filter((picture) => picture.status === "done" && picture.work).at(-1)
    : null;
  const previous = last?.work ? { work: last.work, size: last.size } : null;
  const live = replacement?.units.find((candidate) => candidate.status === "running");
  const size = start?.size ?? live?.size ?? previous?.size ?? unit?.size;
  const ratio = size && size.width > 0 && size.height > 0 ? size.width / size.height : 1;
  const thumbs = thumbTask && thumbTask.units.length > 1;
  const room = { "--cr-ratio": ratio } as CSSProperties;
  return (
    <>
      <div className="cr-stage" style={room}>
        <Hero covered={!!overlay} task={task} unit={unit} previous={previous} />
        {thumbs && <Thumbs key={thumbTask.id} task={thumbTask} ratio={ratio} active={thumbTask.id === task?.id ? unit?.index ?? 0 : null} />}
        {overlay}
      </div>
    </>
  );
}
