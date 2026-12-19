import { useTranslation } from "react-i18next";
import { Columns2, Expand, ImagePlus, Maximize2, Pencil, Power, Scan, Square, StepForward } from "lucide-react";
import type { ModelCard } from "../../lib/art";
import { keyLabel, useKeymap, withKey } from "../../lib/keyStore";
import { Tip } from "../Hint";
import { actionsFor, modelCan } from "./createLogic";
import { replacementOf, stopLimit, useCreate, type TaskView, type UnitView } from "./createStore";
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
import { openZonesForWork, zonesAvailable } from "./prompt/zonesStore";

const RESULT_STEPS = [
  { step: "refine", label: "create.launch.refine", Icon: Pencil },
  { step: "upscale", label: "create.upscale", Icon: Maximize2 },
  { step: "reference", label: "viewer.steps.asReference", Icon: ImagePlus },
  { step: "zones", label: "zones.action", Icon: Scan },
] as const;

type ResultStep = (typeof RESULT_STEPS)[number]["step"];

function resultStepRefusal(step: ResultStep, model: ModelCard | undefined, loadError: string | null, slots: Slot[], models: ModelCard[]): Words | null {
  if (loadError !== null) return { key: "create.unavailable.other" };
  if (step === "zones") return zonesAvailable(models) ? null : { key: "zones.modelMissing" };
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
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const models = useCreate((s) => s.models);
  const loadError = useCreate((s) => s.loadError);
  const replacement = useCreate((s) => replacementOf(s, unit));
  const activity = replacement?.units.find((candidate) => candidate.status === "running") ?? replacement?.units[0] ?? unit;
  const activityTask = replacement ?? task;
  const local = useCreate((s) => s.models.some((card) => card.id === activityTask?.model && card.place === "local"));
  const request = activity?.stopRequest?.job === activity?.jobId ? activity?.stopRequest : undefined;
  const level = request?.level ?? 0;
  const exhausted = !!activity && level >= stopLimit(activity, local);
  const StopIcon = level === 0 ? StepForward : level === 1 ? Square : Power;
  const label = exhausted ? (level === 3 ? "resetting" : "stopping") : level === 2 ? "reset" : level === 1 ? "now" : activity?.status === "queued" ? "cancel" : "after";
  const canStop = activity?.jobId && activityTask && actionsFor(activity.status, !!activity.work, mode).includes("stop");
  const work = unit?.status === "done" ? unit.work : null;
  const currentWork = useCreate((s) => {
    const current = shownOf(s).unit;
    return current?.status === "done" ? current.work : null;
  });
  const hidden = useFeed((s) => work !== null && s.hidden.includes(work));
  const slots = useReferences((s) => s.slots);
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
    if (resultStepRefusal(step, currentModel, state.loadError, useReferences.getState().slots, state.models)) return;
    if (step === "zones") void openZonesForWork(work);
    else if (step === "reference") void addReference(work);
    else if (step === "refine") refineShown();
    else state.setMode(step);
  };
  return (
    <div className="cr-under">
      {work ? <Lineage work={work} /> : <div className="cr-steps" aria-hidden="true" />}
      <div className={`cr-actions${showResult || canStop ? " on" : ""}`}>
        <button type="button" className="cr-act cr-stop-action" key={activity?.jobId}
          inert={!canStop} disabled={!canStop || exhausted} aria-live="polite"
          onKeyDown={(event) => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); }}
          onClick={() => { if (canStop && activity.jobId) void stop(activityTask.id, activity.jobId); }}>
          <StopIcon size={15} />{t(`create.interrupt.${label}`)}
        </button>
        {canStop && request?.error && <span role="alert" className="cr-failure">{request.error}</span>}
        <div className="cr-result-actions" inert={!showResult} aria-hidden={!showResult}>
          {RESULT_STEPS.map(({ step, label, Icon }) => {
            const refusal: Words | null = canUseWork
              ? resultStepRefusal(step, model, loadError, slots, models)
              : { key: "projects.boards.noPicture" };
            const name = t(label);
            const tip = refusal ? t(refusal.key, { ...refusal.values }) : step === "upscale" ? withKey(name, "create-upscale") : null;
            return (
              <Tip key={step} text={tip ?? name}>
                <button type="button" className="cr-act" disabled={refusal !== null}
                  aria-keyshortcuts={step === "upscale" && !refusal ? keyLabel("create-upscale") : undefined}
                  onClick={() => runStep(step)}><Icon size={16} /><span className="sr-only">{name}</span></button>
              </Tip>
            );
          })}
          <Tip text={canExtend ? null : t("create.modelCant")}>
            <button type="button" className="cr-act" title={t("create.extend")} disabled={!canUseWork || !canExtend} onClick={() => runStep("extend")}><Expand size={16} /><span className="sr-only">{t("create.extend")}</span></button>
          </Tip>
          <Tip text={t("create.compare")}>
            <button type="button" className="cr-icon" disabled={!showResult} aria-label={t("create.compare")} onClick={() => set({ viewing: work, viewingCompare: true })}><Columns2 size={16} /></button>
          </Tip>
          {work && showResult ? <PictureMenu key={work} work={work} /> : <span className="cr-icon" />}
        </div>
      </div>
    </div>
  );
}
