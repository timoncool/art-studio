import { useId, useLayoutEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../lib/api";
import { canLeadPipeline, getPipeline, savePipelineSteps, validStepEdits, validStepLabel, type Pipeline } from "./pipelineClient";

type Phase = "editing" | "saving" | "refreshing" | "refreshFailed" | "review";

type EditorKey = "edit" | "moveUp" | "moveDown" | "stepLabel" | "invalid" | "save" | "reviewConflict";
export type PipelineTranslation = TFunction & ((key: `scenarios.editor.${EditorKey}`) => string);

type Props = {
  pipeline: Pipeline;
  className: string;
  onClose: () => void;
  onDefinition: (value: Pipeline) => void;
};

export default function PipelineEditor({ pipeline, className, onClose, onDefinition }: Props) {
  const { t } = useTranslation() as { t: PipelineTranslation };
  const [base, setBase] = useState(pipeline);
  const [steps, setSteps] = useState(pipeline.steps);
  const [phase, setPhase] = useState<Phase>("editing");
  const [issue, setIssue] = useState<"invalid" | "failed" | null>(null);
  const request = useRef<AbortController | null>(null);
  const firstInput = useRef<HTMLInputElement>(null);
  const conflictAction = useRef<HTMLButtonElement>(null);
  const latestHeading = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef<HTMLButtonElement | null>(null);
  const issueId = useId();
  const headingId = useId();
  const latestHeadingId = useId();

  const busy = phase === "saving" || phase === "refreshing";
  const initialIds = new Set(base.steps.map(({ id }) => id));
  const stableIds = initialIds.size === base.steps.length && pipeline.steps.length === initialIds.size
    && new Set(pipeline.steps.map(({ id }) => id)).size === initialIds.size
    && pipeline.steps.every(({ id }) => initialIds.has(id));
  const orderChanged = steps.some(({ id }, index) => id !== base.steps[index].id);
  const changed = orderChanged || steps.some(({ label }, index) => label !== base.steps[index].label);
  const valid = validStepEdits(base, steps);
  const canSave = phase === "editing" && valid && changed;

  useLayoutEffect(() => {
    firstInput.current?.focus();
    return () => request.current?.abort();
  }, []);

  useLayoutEffect(() => {
    moveFocus.current?.focus();
    moveFocus.current = null;
  }, [steps]);

  useLayoutEffect(() => {
    if (phase === "review") latestHeading.current?.focus();
    if (phase === "refreshFailed") conflictAction.current?.focus();
  }, [phase]);

  function move(index: number, offset: number, target: HTMLButtonElement) {
    const destination = index + offset;
    if (phase !== "editing" || destination < 0 || destination >= steps.length) return;
    const reordered = [...steps];
    [reordered[index], reordered[destination]] = [reordered[destination], reordered[index]];
    if (!canLeadPipeline(reordered[0], base)) {
      setIssue("invalid");
      return;
    }
    moveFocus.current = target;
    setIssue(null);
    setSteps(reordered);
  }

  async function refresh(active: AbortController) {
    setPhase("refreshing");
    try {
      const latest = await getPipeline(base.id, active.signal);
      if (active.signal.aborted) return;
      if (latest.revision <= base.revision) {
        setPhase("refreshFailed");
        return;
      }
      onDefinition(latest);
      setPhase("review");
    } catch {
      if (!active.signal.aborted) setPhase("refreshFailed");
    }
  }

  async function save() {
    if (!canSave || request.current) return;
    const active = new AbortController();
    request.current = active;
    setIssue(null);
    setPhase("saving");
    try {
      const result = await savePipelineSteps(base, steps, active.signal);
      if (active.signal.aborted) return;
      onDefinition(result);
      onClose();
    } catch (error) {
      if (active.signal.aborted) return;
      if (error instanceof ApiError && ["pipeline_conflict", "http_409"].includes(error.code)) {
        await refresh(active);
      } else {
        setPhase("editing");
        setIssue(error instanceof ApiError && error.code === "pipeline_invalid" ? "invalid" : "failed");
      }
    } finally {
      request.current = null;
    }
  }

  async function retryRefresh() {
    if (phase !== "refreshFailed" || request.current) return;
    const active = new AbortController();
    request.current = active;
    try {
      await refresh(active);
    } finally {
      request.current = null;
    }
  }

  function review() {
    if (phase !== "review" || !stableIds) return;
    const originalById = new Map(base.steps.map((step) => [step.id, step]));
    const draftedById = new Map(steps.map((step) => [step.id, step]));
    const latestById = new Map(pipeline.steps.map((step) => [step.id, step]));
    const reviewed = (orderChanged ? steps : pipeline.steps).map(({ id }) => {
      const original = originalById.get(id)!;
      const drafted = draftedById.get(id)!;
      const latest = latestById.get(id)!;
      return drafted.label === original.label ? latest : { ...latest, label: drafted.label };
    });
    setBase(pipeline);
    setSteps(reviewed);
    setPhase("editing");
    firstInput.current?.focus();
  }

  return (
    <form
      className={`${className} grid gap-3 p-4`} aria-labelledby={headingId} aria-busy={busy}
      onSubmit={(event) => { event.preventDefault(); void save(); }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || busy || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <h2 id={headingId} className="text-sm font-semibold">{t("scenarios.editor.edit")}</h2>
      <ol className="grid list-decimal gap-2 ps-6 text-sm marker:text-[var(--color-muted)]">
        {steps.map((step, index) => (
          <li key={step.id} className="ps-1">
            <div role="group" aria-label={step.label} className="flex flex-wrap items-end gap-2">
              <label className="grid min-w-0 flex-1 gap-1 font-semibold">
                {t("scenarios.editor.stepLabel")}
                <input
                  ref={index === 0 ? firstInput : undefined} type="text" className="cr-input" required
                  value={step.label} readOnly={phase !== "editing"} aria-invalid={!validStepLabel(step.label) || undefined}
                  aria-describedby={!validStepLabel(step.label) ? issueId : undefined}
                  onChange={(event) => {
                    if (phase !== "editing") return;
                    const label = event.currentTarget.value;
                    setSteps((current) => current.map((entry) => entry.id === step.id ? { ...entry, label } : entry));
                    setIssue(null);
                  }}
                />
              </label>
              <button type="button" className="cr-chip min-h-11" aria-disabled={index === 0 || phase !== "editing"}
                onClick={(event) => move(index, -1, event.currentTarget)}>{t("scenarios.editor.moveUp")}</button>
              <button type="button" className="cr-chip min-h-11" aria-disabled={index === steps.length - 1 || phase !== "editing"}
                onClick={(event) => move(index, 1, event.currentTarget)}>{t("scenarios.editor.moveDown")}</button>
            </div>
          </li>
        ))}
      </ol>
      {(!valid || issue === "invalid" || (phase === "review" && !stableIds)) && (
        <p id={issueId} role="alert" className="cr-note warn">{t("scenarios.editor.invalid")}</p>
      )}
      {issue === "failed" && <p role="alert" className="cr-note warn">{t("projects.save.failed")}</p>}
      {phase === "refreshFailed" && <p role="alert" className="cr-note warn">{t("scenarios.renameRefreshFailed")}</p>}
      {phase === "review" && (
        <section aria-labelledby={latestHeadingId}>
          <h3 ref={latestHeading} id={latestHeadingId} tabIndex={-1} className="text-sm font-semibold">{t("scenarios.renameRefreshed")}</h3>
          <ol className="grid list-decimal gap-2 ps-6 text-sm">
            {pipeline.steps.map(({ id, label }) => <li key={id} className="wrap-anywhere"><bdi>{label}</bdi></li>)}
          </ol>
        </section>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="button" className="cr-chip min-h-11" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
        {phase === "refreshFailed" && (
          <button ref={conflictAction} type="button" className="cr-main min-h-11" onClick={() => { void retryRefresh(); }}>{t("scenarios.renameRefresh")}</button>
        )}
        {phase === "review" && stableIds && (
          <button type="button" className="cr-main min-h-11" onClick={review}>{t("scenarios.editor.reviewConflict")}</button>
        )}
        {(phase === "editing" || busy) && (
          <button type="submit" className={`cr-main min-h-11${canSave ? "" : " off"}`} aria-disabled={!canSave}>
            {phase === "saving" ? t("projects.save.saving")
              : phase === "refreshing" ? t("scenarios.renameRefreshing") : t("scenarios.editor.save")}
          </button>
        )}
      </div>
    </form>
  );
}
