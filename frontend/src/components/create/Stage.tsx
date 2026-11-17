import type { CSSProperties, DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { Brush, Download, Eraser, Heart, Image as ImageIcon, ImagePlus, MousePointerClick, SquareDashed, TriangleAlert, Type } from "lucide-react";
import { art, type Refusal } from "../../lib/art";
import Grain from "./Grain";
import { exitTime, exitWords, whereWords } from "./memoryExits";
import { againOf, runMemoryExit, type Again } from "./useMemoryExit";
import ExtendFrame from "./ExtendFrame";
import { useCreate, type TaskView, type UnitView } from "./createStore";
import { contextOf, dragWork } from "./feedDrag";
import { progressLine, startOnStage } from "./launch";
import { useNow } from "./useLaunch";

const working = (unit: UnitView | null) => unit?.status === "queued" || unit?.status === "running";

const TOOLS = [
  ["point", MousePointerClick], ["frame", SquareDashed], ["brush", Brush], ["eraser", Eraser], ["text", Type],
] as const;

function Tools() {
  const { t } = useTranslation();
  return (
    <div className="cr-tools" role="toolbar" aria-orientation="vertical" aria-label={t("create.tools")}>
      {TOOLS.map(([key, Icon]) => (
        <button key={key} type="button" className="cr-tool" disabled aria-label={t(`create.tool.${key}`)} title={t("create.soon")}><Icon size={16} /></button>
      ))}
    </div>
  );
}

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
  const problems = refusal.problems;
  const exits = problems?.flatMap((problem) => problem.exits);
  const symptoms = refusal.symptoms;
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
            return <button key={at} type="button" className="cr-chip" onClick={() => void runMemoryExit(exit, again)}>{t(words.key, words.values ?? {})}</button>;
          })}
        </div>
      ) : null}
      {symptoms?.length ? (
        <div className="cr-guide">
          <b>{t("create.memory.whatToDo")}</b>
          <ul>{symptoms.map((symptom) => <li key={symptom.code}>{symptom.text}</li>)}</ul>
        </div>
      ) : null}
    </>
  );
}

function Hero({ task, unit }: { task: TaskView | null; unit: UnitView | null }) {
  const { t, i18n } = useTranslation();
  const set = useCreate((s) => s.set);
  const enqueue = useCreate((s) => s.enqueue);
  const startFrom = useCreate((s) => s.startFrom);
  const mode = useCreate((s) => s.mode);
  const factor = useCreate((s) => s.factor);
  const start = startOnStage(useCreate((s) => (s.mode === "refine" ? s.start : null)), unit);
  const held = useCreate((s) => s.held);
  const busy = working(unit);
  const now = useNow(busy);
  const alternative = unit?.refusal.alternative;
  const again = unit?.status === "error" ? againOf(task, unit) : null;
  const finished = unit?.status === "done" ? unit.work : null;
  const decimal = (value: number) => value.toLocaleString(i18n.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const line = task && unit && busy ? progressLine(task, unit, now, decimal).map((words) => t(words.key, words.values ?? {})).join(" · ") : "";
  const before = unit && busy && unit.frame === 0 && held && held.task === task?.id ? held.work : null;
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
    <div className="cr-hero" onDragOver={over} onDrop={drop}>
      {!unit && <Empty />}
      {unit && busy && (
        <>
          {before && <img className="cr-picture cr-held" src={art.fileUrl(before)} alt="" />}
          <Grain density={unit.frame > 0 || before ? 0.5 : 1} />
          {unit.frame > 0 && unit.jobId && <img key={unit.jobId} className="cr-frame" src={art.previewUrl(unit.jobId, unit.frame)} alt="" />}
          <div className="cr-glab">
            <span>{line}</span>
            <div className="cr-bar"><i style={{ width: `${unit.pct}%` }} /></div>
          </div>
        </>
      )}
      {finished && (
        <button key={finished} type="button" className="cr-picture-open" title={t("viewer.open")} aria-label={t("viewer.open")} disabled={!!mode} onClick={() => set({ viewing: finished })} onContextMenu={(event) => contextOf(event, finished)}>
          <img className="cr-picture" src={art.fileUrl(finished)} alt={task?.prompt ?? ""} draggable onDragStart={(event) => dragWork(event, finished)} />
        </button>
      )}
      {finished && unit && (
        <div className={`cr-badge mono${mode === "upscale" ? " on" : ""}`} aria-hidden={mode !== "upscale"}>
          {unit.size.width} × {unit.size.height} → {unit.size.width * factor} × {unit.size.height * factor}
        </div>
      )}
      {finished && unit && mode === "extend" && <ExtendFrame source={unit.size} src={art.fileUrl(finished)} />}
      {unit && (unit.status === "error" || unit.status === "cancelled") && (
        <div className="cr-empty">
          <TriangleAlert size={36} strokeWidth={1.5} />
          <div className="cr-failure">{unit.status === "cancelled" ? t("create.cancelled") : unit.error}</div>
          {alternative && again && (
            <button type="button" className="cr-chip" onClick={() => void enqueue({ ...again.recipe, width: alternative.width, height: alternative.height }, alternative)}>{t("create.useSize", { width: alternative.width, height: alternative.height })}</button>
          )}
          {unit.status === "error" && <MemoryWays refusal={unit.refusal} again={again} />}
        </div>
      )}
    </div>
  );
}

function Thumbs({ task, active }: { task: TaskView; active: number }) {
  const { t } = useTranslation();
  const select = useCreate((s) => s.select);
  const marks = useCreate((s) => s.marks);
  const mark = useCreate((s) => s.mark);
  return (
    <div className="cr-thumbs">
      {task.units.map((unit, at) => {
        const failed = unit.status === "error" || unit.status === "cancelled";
        const reason = unit.status === "cancelled" ? t("create.cancelled") : unit.error;
        const liked = !!unit.work && !!marks[unit.work]?.favorite;
        return (
          <div key={unit.jobId ?? unit.work ?? unit.index} className="cr-cell">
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
                <a className="cr-cell-act" href={art.fileUrl(unit.work)} download={`${unit.work}.png`} title={t("create.cell.download")} aria-label={t("create.cell.download")}><Download size={13} /></a>
                <button type="button" className="cr-cell-act" aria-disabled="true" title={t("viewer.steps.referenceSoon")} aria-label={t("create.cell.toReference")}><ImageIcon size={13} /></button>
              </div>
            )}
            {failed && reason && <p className="cr-cell-error" role="alert">{reason}</p>}
          </div>
        );
      })}
    </div>
  );
}

export default function Stage({ task, unit }: { task: TaskView | null; unit: UnitView | null }) {
  const start = startOnStage(useCreate((s) => (s.mode === "refine" ? s.start : null)), unit);
  const held = useCreate((s) => s.held);
  // the stage keeps the shape of the picture it still shows: a start picture, or the one held until the new task's first frame
  const holding = unit && working(unit) && unit.frame === 0 && held && held.task === task?.id ? held.size : null;
  const size = start?.size ?? holding ?? unit?.size;
  const ratio = size && size.width > 0 && size.height > 0 ? size.width / size.height : 1;
  const thumbs = !!task && task.units.length > 1;
  const room = { "--cr-ratio": ratio, "--cr-thumbs": thumbs ? "108px" : "0px" } as CSSProperties;
  return (
    <div className="cr-stage" style={room}>
      <Tools />
      <Hero task={task} unit={unit} />
      {thumbs && task && <Thumbs task={task} active={unit?.index ?? 0} />}
    </div>
  );
}
