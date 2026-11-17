import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Columns2, Ellipsis, Expand, Heart, Maximize2, Square, ThumbsDown, Trash2, Workflow, ZoomIn } from "lucide-react";
import { actionsFor, chainOf, NO_MARKS } from "./createLogic";
import { useCreate, type TaskView, type UnitView } from "./createStore";
import { LaunchMenuItems } from "./LaunchParts";

const CHAIN = ["create", "refine", "fill", "edit", "upscale", "extend"] as const;
type ChainKey = (typeof CHAIN)[number];
const isChainKey = (operation: string): operation is ChainKey => CHAIN.some((known) => known === operation);

function Steps({ task, work }: { task: TaskView; work: string }) {
  const { t } = useTranslation();
  const lineage = useCreate((s) => s.lineage);
  const chain = chainOf(work, lineage, task.operation).filter(isChainKey);
  return (
    <div className="cr-steps">
      {chain.map((operation, at) => (
        <span key={at} className="cr-steps-item">
          {at > 0 && <span className="cr-muted" aria-hidden="true">›</span>}
          <span className={`cr-v${at === chain.length - 1 ? " on" : ""}`}>{t(`create.chain.${operation}`)}</span>
        </span>
      ))}
    </div>
  );
}

function More({ task, unit, work }: { task: TaskView; unit: UnitView; work: string }) {
  const { t } = useTranslation();
  const set = useCreate((s) => s.set);
  const remove = useCreate((s) => s.remove);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", escape); };
  }, [open]);
  return (
    <div className="cr-more" ref={box}>
      <button type="button" className="cr-icon" title={t("create.more")} aria-label={t("create.more")} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Ellipsis size={16} /></button>
      {open && (
        <div className="cr-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => { setOpen(false); set({ viewing: work }); }}><ZoomIn size={15} />{t("viewer.open")}</button>
          <LaunchMenuItems work={work} onPick={() => setOpen(false)} />
          <button type="button" role="menuitem" className="bad" onClick={() => { setOpen(false); void remove(task.id, unit.index); }}><Trash2 size={15} />{t("create.delete")}</button>
        </div>
      )}
    </div>
  );
}

/** The chain of steps of the picture on screen and what can be done with it. */
export default function Actions({ task, unit }: { task: TaskView; unit: UnitView }) {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const setMode = useCreate((s) => s.setMode);
  const stop = useCreate((s) => s.stop);
  const mark = useCreate((s) => s.mark);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const marks = useCreate((s) => (unit.work ? s.marks[unit.work] ?? NO_MARKS : NO_MARKS));
  const shown = actionsFor(unit.status, !!unit.work, mode);
  const work = unit.work;
  const canUpscale = !!model?.caps.upscale;
  const canExtend = !!model && model.caps.mask !== "none";
  return (
    <div className="cr-under">
      {work && unit.status === "done" && <Steps task={task} work={work} />}
      <div className={`cr-actions${shown.length ? " on" : ""}`}>
        {shown.includes("stop") && (
          <button type="button" className="cr-act" onClick={() => void stop(task.id, unit.index)}><Square size={15} />{t("create.stop")}</button>
        )}
        {work && shown.includes("like") && (
          <>
            <button type="button" className={`cr-act cr-like${marks.favorite ? " on" : ""}`} aria-pressed={marks.favorite} onClick={() => void mark(work, "favorite")}><Heart size={16} />{t("create.like")}</button>
            <button type="button" className={`cr-icon cr-dislike${marks.disliked ? " on" : ""}`} aria-pressed={marks.disliked} title={t("create.dislike")} aria-label={t("create.dislike")} onClick={() => void mark(work, "disliked")}><ThumbsDown size={16} /></button>
            <span className="cr-sp" />
            <button type="button" className="cr-act" disabled={!canUpscale} title={canUpscale ? undefined : t("create.modelCant")} aria-keyshortcuts="U" onClick={() => setMode("upscale")}><Maximize2 size={16} />{t("create.upscale")}</button>
            <button type="button" className="cr-act" disabled={!canExtend} title={canExtend ? undefined : t("create.modelCant")} onClick={() => setMode("extend")}><Expand size={16} />{t("create.extend")}</button>
            <button type="button" className="cr-act" disabled title={t("create.soon")}><Workflow size={16} />{t("create.scenario")}</button>
            <button type="button" className="cr-icon" disabled title={t("create.soon")} aria-label={t("create.compare")}><Columns2 size={16} /></button>
            <More task={task} unit={unit} work={work} />
          </>
        )}
      </div>
    </div>
  );
}
