import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Brush, Download, Eraser, Heart, Image as ImageIcon, ImagePlus, MousePointerClick, SquareDashed, TriangleAlert, Type } from "lucide-react";
import { art } from "../../lib/art";
import Grain from "./Grain";
import ExtendFrame from "./ExtendFrame";
import { useCreate, type TaskView, type UnitView } from "./createStore";

const STAGES = ["loading", "encoding", "sampling", "decoding", "upscaling", "saving"] as const;
type StageName = (typeof STAGES)[number];
const isStage = (stage: string | null): stage is StageName => STAGES.some((known) => known === stage);
const working = (unit: UnitView | null) => unit?.status === "queued" || unit?.status === "running";

function useUnitLabel() {
  const { t } = useTranslation();
  return (unit: UnitView): string => {
    if (unit.status === "queued") return unit.position ? t("create.queued", { position: unit.position }) : t("create.waiting");
    if (unit.stage === "sampling" && unit.steps > 0) return t("create.step", { step: unit.step, steps: unit.steps });
    return isStage(unit.stage) ? t(`create.stage.${unit.stage}`) : t("create.waiting");
  };
}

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
        <button key={finished} type="button" className="cr-picture-open" title={t("viewer.open")} aria-label={t("viewer.open")} disabled={!!mode} onClick={() => set({ viewing: finished })}>
          <img className="cr-picture" src={art.fileUrl(finished)} alt={task?.prompt ?? ""} />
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
  const { t } = useTranslation();
  const select = useCreate((s) => s.select);
  const marks = useCreate((s) => s.marks);
  const mark = useCreate((s) => s.mark);
  return (
    <div className="cr-thumbs">
      {task.units.map((unit) => {
        const failed = unit.status === "error" || unit.status === "cancelled";
        const reason = unit.status === "cancelled" ? t("create.cancelled") : unit.error;
        const liked = !!unit.work && !!marks[unit.work]?.favorite;
        return (
          <div key={unit.jobId ?? unit.work ?? unit.index} className="cr-cell">
            <button
              type="button"
              className={`cr-thumb${unit.index === active ? " on" : ""}${working(unit) ? " wait" : ""}${liked ? " liked" : ""}`}
              aria-label={failed && reason ? `${unit.index + 1}: ${reason}` : `${unit.index + 1}`}
              title={failed && reason ? reason : undefined}
              aria-current={unit.index === active}
              onClick={() => select(task.id, unit.index)}
            >
              {unit.work && <img src={art.thumbUrl(unit.work, 192)} alt="" />}
              {failed && <TriangleAlert size={16} />}
              <span className="cr-hrt" aria-hidden="true"><Heart size={11} /></span>
            </button>
            {unit.work && unit.status === "done" && (
              <div className="cr-cell-acts">
                <button type="button" className="cr-cell-act" aria-pressed={liked} title={t("create.cell.save")} aria-label={t("create.cell.save")} onClick={() => void mark(unit.work as string, "favorite")}><Heart size={13} /></button>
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
