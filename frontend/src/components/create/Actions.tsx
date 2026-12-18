import { useTranslation } from "react-i18next";
import { Columns2, Expand, Heart, ImagePlus, Maximize2, Pencil, Square, ThumbsDown } from "lucide-react";
import type { ModelCard } from "../../lib/art";
import { keyLabel, useKeymap, withKey } from "../../lib/keyStore";
import { Tip } from "../Hint";
import { actionsFor, modelCan, NO_MARKS } from "./createLogic";
import { replacementOf, useCreate, type TaskView, type UnitView } from "./createStore";
import { useFeed } from "./feedStore";
import { refineShown } from "./launchActions";
import Lineage from "./Lineage";
import { isNotInstalled, unavailableKey } from "./modelDownload";
import PictureMenu from "./PictureMenu";
import type { Words } from "./sections";
import { addReference } from "./sections/references/actions";
import { addVerdict, type Slot } from "./sections/references/logic";
import { useReferences } from "./sections/references/store";
import { shownOf } from "./taskViews";

const RESULT_STEPS = [
  { step: "refine", label: "create.launch.refine", Icon: Pencil },
  { step: "upscale", label: "create.upscale", Icon: Maximize2 },
  { step: "reference", label: "viewer.steps.asReference", Icon: ImagePlus },
] as const;

type ResultStep = (typeof RESULT_STEPS)[number]["step"];

function resultStepRefusal(step: ResultStep, model: ModelCard | undefined, loadError: string | null, slots: Slot[]): Words | null {
  if (loadError !== null) return { key: "create.unavailable.other" };
  if (!model) return { key: "create.launch.problem.noModel" };
  if (isNotInstalled(model)) return { key: "create.launch.problem.notInstalled", values: { name: model.name } };
  if (model.unavailable) return { key: unavailableKey(model.unavailable.code) };
  if (step === "reference") return addVerdict(model, slots);
  if (model.caps[step]) return null;
  return { key: step === "refine" ? "create.launch.problem.cantRefine" : "create.launch.problem.cantUpscale", values: { name: model.name } };
}

/** The chain of steps of the picture on screen and what can be done with it. */
export default function Actions({ task, unit }: { task: TaskView | null; unit: UnitView | null }) {
  const { t } = useTranslation();
  useKeymap();
  const mode = useCreate((s) => s.mode);
  const set = useCreate((s) => s.set);
  const stop = useCreate((s) => s.stop);
  const mark = useCreate((s) => s.mark);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const loadError = useCreate((s) => s.loadError);
  const replacement = useCreate((s) => replacementOf(s, unit));
  const activity = replacement?.units.find((candidate) => candidate.status === "running") ?? replacement?.units[0] ?? unit;
  const activityTask = replacement ?? task;
  const canStop = activity && activityTask && actionsFor(activity.status, !!activity.work, mode).includes("stop");
  const work = unit?.status === "done" ? unit.work : null;
  const currentWork = useCreate((s) => {
    const current = shownOf(s).unit;
    return current?.status === "done" ? current.work : null;
  });
  const hidden = useFeed((s) => work !== null && s.hidden.includes(work));
  const slots = useReferences((s) => s.slots);
  const marks = useCreate((s) => (work ? s.marks[work] ?? NO_MARKS : NO_MARKS));
  const showResult = work !== null && !mode && activity?.status !== "running";
  const canUseWork = showResult && currentWork === work && !hidden;
  const canExtend = modelCan(model, "extend");

  const runStep = (step: ResultStep | "extend") => {
    const state = useCreate.getState();
    const current = shownOf(state).unit;
    if (!work || state.mode || current?.status !== "done" || current.work !== work || useFeed.getState().hidden.includes(work)) return;
    const currentModel = state.models.find((card) => card.id === state.modelId);
    if (step === "extend") {
      if (modelCan(currentModel, step)) state.setMode(step);
      return;
    }
    if (resultStepRefusal(step, currentModel, state.loadError, useReferences.getState().slots)) return;
    if (step === "reference") void addReference(work);
    else if (step === "refine") refineShown();
    else state.setMode(step);
  };
  return (
    <div className="cr-under">
      {work ? <Lineage work={work} /> : <div className="cr-steps" aria-hidden="true" />}
      <div className={`cr-actions${showResult || canStop ? " on" : ""}`}>
        <button type="button" className={`cr-act cr-stop-action${showResult ? " beside-result" : ""}`}
          inert={!canStop} disabled={!canStop}
          onClick={() => { if (canStop) void stop(activityTask.id, activity.index); }}><Square size={15} />{t("create.stop")}</button>
        <div className="cr-result-actions" inert={!showResult} aria-hidden={!showResult}>
          <button type="button" className={`cr-act cr-like${marks.favorite ? " on" : ""}`} disabled={!showResult} aria-pressed={marks.favorite} onClick={() => { if (work) void mark(work, "favorite"); }}><Heart size={16} />{t("create.like")}</button>
          <Tip text={t("create.dislike")}>
            <button type="button" className={`cr-icon cr-dislike${marks.disliked ? " on" : ""}`} disabled={!showResult} aria-pressed={marks.disliked} aria-label={t("create.dislike")} onClick={() => { if (work) void mark(work, "disliked"); }}><ThumbsDown size={16} /></button>
          </Tip>
          <span className="cr-sp" />
          {RESULT_STEPS.map(({ step, label, Icon }) => {
            const refusal: Words | null = canUseWork
              ? resultStepRefusal(step, model, loadError, slots)
              : { key: "projects.boards.noPicture" };
            const name = t(label);
            const tip = refusal ? t(refusal.key, { ...refusal.values }) : step === "upscale" ? withKey(name, "create-upscale") : null;
            return (
              <Tip key={step} text={tip}>
                <button type="button" className="cr-act" disabled={refusal !== null}
                  aria-keyshortcuts={step === "upscale" && !refusal ? keyLabel("create-upscale") : undefined}
                  onClick={() => runStep(step)}><Icon size={16} />{name}</button>
              </Tip>
            );
          })}
          <Tip text={canExtend ? null : t("create.modelCant")}>
            <button type="button" className="cr-act" disabled={!canUseWork || !canExtend} onClick={() => runStep("extend")}><Expand size={16} />{t("create.extend")}</button>
          </Tip>
          <Tip text={t("create.compare")}>
            <button type="button" className="cr-icon" disabled={!showResult} aria-label={t("create.compare")} onClick={() => set({ viewing: work, viewingCompare: true })}><Columns2 size={16} /></button>
          </Tip>
          {work && showResult ? <PictureMenu work={work} /> : <span className="cr-icon" />}
        </div>
      </div>
    </div>
  );
}
