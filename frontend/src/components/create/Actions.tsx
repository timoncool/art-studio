import { useTranslation } from "react-i18next";
import { Columns2, Expand, ImagePlus, Maximize2, Pencil, Power, Scan, Square, StepForward, type LucideIcon } from "lucide-react";
import type { ModelCard } from "../../lib/art";
import { keyLabel, useKeymap, withKey } from "../../lib/keyStore";
import { Tip } from "../Hint";
import { actionsFor, capableModelsFor, modelCan } from "./createLogic";
import { replacementOf, stopLimit, useCreate, type TaskView, type UnitView } from "./createStore";
import { useFeed } from "./feedStore";
import { prepareRefinement } from "./neuralize";
import Lineage from "./Lineage";
import CloudEdit from "./CloudEdit";
import CanvasTransform from "./CanvasTransform";
import { modelLabel } from "./modelLabel";
import { isNotInstalled, unavailableKey } from "./modelDownload";
import PictureMenu from "./PictureMenu";
import type { Words } from "./sections";
import { addReference } from "./sections/references/actions";
import { addVerdict, type Slot } from "./sections/references/logic";
import { useReferences } from "./sections/references/store";
import { shownOf } from "./taskViews";
import { openZonesForWork, zonesAvailable } from "./prompt/zonesStore";
import { useMenu } from "./useMenu";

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
  // Upscaling runs in its own dialog: fast needs no model, detail and huge offer the refiners there.
  if (step === "upscale") return null;
  if (model.caps.refine || capableModelsFor(models, "refine").length > 0) return null;
  return { key: "create.launch.problem.cantRefine", values: { name: model.name } };
}

// A reference is a separate conditioning input, not img2img. Offer
// only installed targets with a free slot, and never switch silently.
function referenceChoices(models: ModelCard[], slots: Slot[]) {
  return models.filter(card => card.place === "local" && !card.unavailable &&
    !card.caps.required_mask && !addVerdict(card, slots));
}

/** A step the chosen model cannot run, with the installed models that can run it. */
function StepChoiceMenu({ name, tip, Icon, choices, models, onPick, left }: {
  name: string; tip: string; Icon: LucideIcon; choices: ModelCard[]; models: ModelCard[]; onPick: (id: string) => void; left?: boolean;
}) {
  const { open, setOpen, box, trigger, menuProps } = useMenu();
  return (
    <div className="cr-more" ref={box}>
      <Tip text={tip}>
        <button ref={trigger} type="button" className="cr-act" aria-haspopup="menu" aria-expanded={open}
          aria-label={name} onClick={() => setOpen(!open)}>
          <Icon size={16} /><span className="sr-only">{name}</span>
        </button>
      </Tip>
      {open && (
        <div className={`cr-menu${left ? " left" : ""}`} role="menu" aria-label={name} {...menuProps}>
          {choices.map((card) => (
            <button key={card.id} type="button" role="menuitem" onClick={() => { setOpen(false); onPick(card.id); }}>
              {modelLabel(card, models)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The chain of steps of the picture on screen and what can be done with it. */
export default function Actions({ task, unit, canvasEditing = false, showOriginal }: {
  task: TaskView | null; unit: UnitView | null; canvasEditing?: boolean; showOriginal?: () => void;
}) {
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
  const extendChoices = canUseWork && !loadError && model && !modelCan(model, "extend") ? capableModelsFor(models, "extend") : [];
  const canExtend = !loadError && (modelCan(model, "extend") || extendChoices.length > 0);

  const choiceTip = (key: "create.launch.problem.cantRefine" | "create.launch.problem.cantExtend", name: string) => {
    const reason = t(key, { name });
    const action = t("create.launch.fix.anotherModel");
    return `${reason}: ${action.charAt(0).toLowerCase()}${action.slice(1)}`;
  };

  const runStep = (step: ResultStep | "extend", modelId?: string) => {
    const before = useCreate.getState();
    const current = shownOf(before).unit;
    if (!work || before.mode || before.loadError || current?.status !== "done" || current.work !== work || useFeed.getState().hidden.includes(work)) return;
    if (modelId) {
      const available = step === "reference" ? referenceChoices(before.models, useReferences.getState().slots)
        : step === "refine" || step === "extend" ? capableModelsFor(before.models, step) : [];
      if (!available.some(card => card.id === modelId)) return;
      before.set({ modelId });
    }
    const state = useCreate.getState();
    const currentModel = state.models.find((card) => card.id === state.modelId);
    if (step === "extend") {
      if (modelCan(currentModel, step)) state.setMode(step);
      return;
    }
    if (resultStepRefusal(step, currentModel, state.loadError, useReferences.getState().slots, state.models)) return;
    if (step === "zones") void openZonesForWork(work);
    else if (step === "reference") void addReference(work);
    else if (step === "refine") prepareRefinement(canvasEditing, work);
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
          {canUseWork && work && !loadError && <CloudEdit key={"cloud-edit:" + work} work={work}
            canvasEditing={canvasEditing} showOriginal={showOriginal} />}
          {RESULT_STEPS.map(({ step, label, Icon }) => {
            const refusal: Words | null = canUseWork
              ? resultStepRefusal(step, model, loadError, slots, models)
              : { key: "projects.boards.noPicture" };
            if (step === "refine" && canvasEditing && canUseWork && work && task) {
              // Series can have per-picture variants. A live task may also
              // carry a template instead of the actual generated prompt.
              const original = task.units.length === 1 && !unit?.jobId && !task.recipe?.variants ? task.prompt : undefined;
              return <CanvasTransform key={work} work={work} original={original} />;
            }
            const name = t(label);
            const choices = canUseWork && step === "refine" && model && !model.caps.refine && refusal === null
              ? capableModelsFor(models, "refine")
              : step === "reference" && refusal?.key === "create.refs.limit.none" ? referenceChoices(models, slots) : [];
            if (choices.length > 0 && model) {
              return (
                <StepChoiceMenu key={`${work}:${step}`} name={name} Icon={Icon} choices={choices} models={models} left
                  tip={step === "reference" ? name + " · " + t("create.launch.fix.anotherModel")
                    : choiceTip("create.launch.problem.cantRefine", model.name)} onPick={(id) => runStep(step, id)} />
              );
            }
            const tip = refusal ? t(refusal.key, { ...refusal.values }) : step === "upscale" ? withKey(name, "create-upscale") : null;
            return (
              <Tip key={step} text={tip ?? (step === "refine" && canvasEditing ? t("canvas.neuralize.tip") : name)}>
                <button type="button" className="cr-act" disabled={refusal !== null}
                  aria-keyshortcuts={step === "upscale" && !refusal ? keyLabel("create-upscale") : undefined}
                  onClick={() => runStep(step)}><Icon size={16} /><span className="sr-only">{name}</span></button>
              </Tip>
            );
          })}
          {extendChoices.length > 0 && model ? (
            <StepChoiceMenu key={`${work}:extend`} name={t("create.extend")} Icon={Expand} choices={extendChoices} models={models}
              tip={choiceTip("create.launch.problem.cantExtend", model.name)} onPick={(id) => runStep("extend", id)} />
          ) : (
            <Tip text={canExtend ? null : t("create.modelCant")}>
              <button type="button" className="cr-act" title={t("create.extend")} disabled={!canUseWork || !canExtend} onClick={() => runStep("extend")}><Expand size={16} /><span className="sr-only">{t("create.extend")}</span></button>
            </Tip>
          )}
          <Tip text={t("create.compare")}>
            <button type="button" className="cr-icon" disabled={!showResult} aria-label={t("create.compare")} onClick={() => set({ viewing: work, viewingCompare: true })}><Columns2 size={16} /></button>
          </Tip>
          {work && showResult ? <PictureMenu key={work} work={work} /> : <span className="cr-icon" />}
        </div>
      </div>
    </div>
  );
}
