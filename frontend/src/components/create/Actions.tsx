import { useTranslation } from "react-i18next";
import { Columns2, Expand, Heart, Maximize2, Square, ThumbsDown, Workflow } from "lucide-react";
import { keyLabel, useKeymap, withKey } from "../../lib/keyStore";
import { actionsFor, modelCan, NO_MARKS } from "./createLogic";
import { useCreate, type TaskView, type UnitView } from "./createStore";
import Lineage from "./Lineage";
import PictureMenu from "./PictureMenu";

/** The chain of steps of the picture on screen and what can be done with it. */
export default function Actions({ task, unit }: { task: TaskView; unit: UnitView }) {
  const { t } = useTranslation();
  useKeymap();
  const mode = useCreate((s) => s.mode);
  const setMode = useCreate((s) => s.setMode);
  const set = useCreate((s) => s.set);
  const stop = useCreate((s) => s.stop);
  const mark = useCreate((s) => s.mark);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const marks = useCreate((s) => (unit.work ? s.marks[unit.work] ?? NO_MARKS : NO_MARKS));
  const shown = actionsFor(unit.status, !!unit.work, mode);
  const work = unit.work;
  const canUpscale = modelCan(model, "upscale");
  const canExtend = modelCan(model, "extend");
  return (
    <div className="cr-under">
      {work && unit.status === "done" && <Lineage work={work} />}
      <div className={`cr-actions${shown.length ? " on" : ""}`}>
        {shown.includes("stop") && (
          <button type="button" className="cr-act" onClick={() => void stop(task.id, unit.index)}><Square size={15} />{t("create.stop")}</button>
        )}
        {work && shown.includes("like") && (
          <>
            <button type="button" className={`cr-act cr-like${marks.favorite ? " on" : ""}`} aria-pressed={marks.favorite} onClick={() => void mark(work, "favorite")}><Heart size={16} />{t("create.like")}</button>
            <button type="button" className={`cr-icon cr-dislike${marks.disliked ? " on" : ""}`} aria-pressed={marks.disliked} title={t("create.dislike")} aria-label={t("create.dislike")} onClick={() => void mark(work, "disliked")}><ThumbsDown size={16} /></button>
            <span className="cr-sp" />
            <button type="button" className="cr-act" disabled={!canUpscale} title={canUpscale ? withKey(t("create.upscale"), "create-upscale") : t("create.modelCant")} aria-keyshortcuts={keyLabel("create-upscale")} onClick={() => setMode("upscale")}><Maximize2 size={16} />{t("create.upscale")}</button>
            <button type="button" className="cr-act" disabled={!canExtend} title={canExtend ? undefined : t("create.modelCant")} onClick={() => setMode("extend")}><Expand size={16} />{t("create.extend")}</button>
            <button type="button" className="cr-act" disabled title={t("create.soon")}><Workflow size={16} />{t("create.scenario")}</button>
            <button type="button" className="cr-icon" title={t("create.compare")} aria-label={t("create.compare")} onClick={() => set({ viewing: work, viewingCompare: true })}><Columns2 size={16} /></button>
            <PictureMenu work={work} />

          </>
        )}
      </div>
    </div>
  );
}
