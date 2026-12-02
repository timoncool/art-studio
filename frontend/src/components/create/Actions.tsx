import { useTranslation } from "react-i18next";
import { Columns2, Ellipsis, Expand, Heart, Maximize2, Square, ThumbsDown, Workflow } from "lucide-react";
import { keyLabel, useKeymap, withKey } from "../../lib/keyStore";
import { actionsFor, modelCan, NO_MARKS } from "./createLogic";
import { replacementOf, useCreate, type TaskView, type UnitView } from "./createStore";
import Lineage from "./Lineage";
import PictureMenu from "./PictureMenu";

/** The chain of steps of the picture on screen and what can be done with it. */
export default function Actions({ task, unit }: { task: TaskView | null; unit: UnitView | null }) {
  const { t } = useTranslation();
  useKeymap();
  const mode = useCreate((s) => s.mode);
  const setMode = useCreate((s) => s.setMode);
  const set = useCreate((s) => s.set);
  const stop = useCreate((s) => s.stop);
  const mark = useCreate((s) => s.mark);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const replacement = useCreate((s) => replacementOf(s, unit));
  const activity = replacement?.units[0] ?? unit;
  const activityTask = replacement ?? task;
  const canStop = activity && activityTask && actionsFor(activity.status, !!activity.work, mode).includes("stop");
  const work = unit?.status === "done" ? unit.work : null;
  const marks = useCreate((s) => (work ? s.marks[work] ?? NO_MARKS : NO_MARKS));
  const showResult = work !== null && !mode;
  const canUpscale = modelCan(model, "upscale");
  const canExtend = modelCan(model, "extend");
  return (
    <div className="cr-under">
      {work ? <Lineage work={work} /> : <div className="cr-steps" aria-hidden="true" />}
      <div className={`cr-actions${showResult || canStop ? " on" : ""}`} style={{ position: "relative" }}>
        {canStop && (
          <button type="button" className="cr-act" style={{ position: "absolute", ...(showResult ? { right: "calc(100% + 8px)" } : { left: "50%", translate: "-50%" }) }} onClick={() => void stop(activityTask.id, activity.index)}><Square size={15} />{t("create.stop")}</button>
        )}
        <div inert={!showResult} aria-hidden={!showResult} style={{ display: "contents", visibility: showResult ? undefined : "hidden" }}>
          <button type="button" className={`cr-act cr-like${marks.favorite ? " on" : ""}`} disabled={!showResult} aria-pressed={marks.favorite} onClick={() => { if (work) void mark(work, "favorite"); }}><Heart size={16} />{t("create.like")}</button>
          <button type="button" className={`cr-icon cr-dislike${marks.disliked ? " on" : ""}`} disabled={!showResult} aria-pressed={marks.disliked} title={t("create.dislike")} aria-label={t("create.dislike")} onClick={() => { if (work) void mark(work, "disliked"); }}><ThumbsDown size={16} /></button>
          <span className="cr-sp" />
          <button type="button" className="cr-act" disabled={!showResult || !canUpscale} title={canUpscale ? withKey(t("create.upscale"), "create-upscale") : t("create.modelCant")} aria-keyshortcuts={keyLabel("create-upscale")} onClick={() => setMode("upscale")}><Maximize2 size={16} />{t("create.upscale")}</button>
          <button type="button" className="cr-act" disabled={!showResult || !canExtend} title={canExtend ? undefined : t("create.modelCant")} onClick={() => setMode("extend")}><Expand size={16} />{t("create.extend")}</button>
          <button type="button" className="cr-act" disabled title={t("create.soon")}><Workflow size={16} />{t("create.scenario")}</button>
          <button type="button" className="cr-icon" disabled={!showResult} title={t("create.compare")} aria-label={t("create.compare")} onClick={() => set({ viewing: work, viewingCompare: true })}><Columns2 size={16} /></button>
          {work && showResult ? <PictureMenu work={work} /> : <button type="button" className="cr-icon" disabled><Ellipsis size={16} /></button>}
        </div>
      </div>
    </div>
  );
}
