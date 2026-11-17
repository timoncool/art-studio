import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Brush, Eraser, Heart, ImagePlus, MousePointerClick, SquareDashed, TriangleAlert, Type } from "lucide-react";
import { art } from "../../lib/art";
import Grain from "./Grain";
import ExtendFrame from "./ExtendFrame";
import { useCreate, type TaskView, type UnitView } from "./createStore";
import { contextOf, dragWork } from "./feedDrag";
import { useUnitLabel } from "./useUnitLabel";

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

function Hero({ task, unit }: { task: TaskView | null; unit: UnitView | null }) {
  const { t } = useTranslation();
  const label = useUnitLabel();
  const set = useCreate((s) => s.set);
  const submit = useCreate((s) => s.submit);
  const mode = useCreate((s) => s.mode);
  const factor = useCreate((s) => s.factor);
  const alternative = unit?.refusal.alternative;
  const finished = unit?.status === "done" ? unit.work : null;
  return (
    <div className="cr-hero">
      {!unit && <Empty />}
      {unit && working(unit) && (
        <>
          <Grain density={unit.frame > 0 ? 0.5 : 1} />
          {unit.frame > 0 && unit.jobId && <img key={unit.jobId} className="cr-frame" src={art.previewUrl(unit.jobId, unit.frame)} alt="" />}
          <div className="cr-glab">
            <span>{label(unit)}</span>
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
          {alternative && (
            <button type="button" className="cr-chip" onClick={() => void submit(alternative)}>{t("create.useSize", { width: alternative.width, height: alternative.height })}</button>
          )}
        </div>
      )}
    </div>
  );
}

function Thumbs({ task, active }: { task: TaskView; active: number }) {
  const select = useCreate((s) => s.select);
  const marks = useCreate((s) => s.marks);
  return (
    <div className="cr-thumbs">
      {task.units.map((unit, at) => (
        <button
          key={unit.jobId ?? unit.work ?? unit.index}
          type="button"
          className={`cr-thumb${unit.index === active ? " on" : ""}${working(unit) ? " wait" : ""}${unit.work && marks[unit.work]?.favorite ? " liked" : ""}`}
          aria-label={`${at + 1}`}
          aria-current={unit.index === active}
          draggable={!!unit.work}
          onDragStart={(event) => unit.work && dragWork(event, unit.work)}
          onContextMenu={(event) => contextOf(event, unit.work)}
          onClick={() => select(task.id, unit.index)}
        >
          {unit.work && <img src={art.thumbUrl(unit.work, 192)} alt="" />}
          {(unit.status === "error" || unit.status === "cancelled") && <TriangleAlert size={16} />}
          <span className="cr-hrt" aria-hidden="true"><Heart size={11} /></span>
        </button>
      ))}
    </div>
  );
}

export default function Stage({ task, unit }: { task: TaskView | null; unit: UnitView | null }) {
  const ratio = unit && unit.size.width > 0 && unit.size.height > 0 ? unit.size.width / unit.size.height : 1;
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
