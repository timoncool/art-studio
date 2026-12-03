import { useRef, useState } from "react";

export type TrainingProgressState =
  | { stage: "preparingImages" | "preparingCaptions" }
  | { stage: "training"; step: number | null; total: number | null; loss: number | null; etaSeconds: number | null }
  | { stage: "stopped" | "failed" | "completed" };

export type TrainingProgressLabels = {
  stages: Record<TrainingProgressState["stage"], string>;
  progress: string;
  step: string;
  total: string;
  loss: string;
  eta: string;
  unknown: string;
  failure: string;
  stop: string;
  stopping: string;
  stopFailed: string;
};

type Props = {
  state: TrainingProgressState;
  labels: TrainingProgressLabels;
  locale: string;
  onStop: () => void | Promise<void>;
};

function TrainingMetrics({ state, labels, locale }: {
  state: Extract<TrainingProgressState, { stage: "training" }>;
  labels: TrainingProgressLabels;
  locale: string;
}) {
  const { step, total, loss, etaSeconds } = state;
  const knownStep = step !== null && Number.isSafeInteger(step) && step >= 0 ? step : null;
  const knownTotal = total !== null && Number.isSafeInteger(total) && total > 0 ? total : null;
  const number = new Intl.NumberFormat(locale);
  const lossNumber = new Intl.NumberFormat(locale, { maximumSignificantDigits: 6 });
  const seconds = new Intl.NumberFormat(locale, { style: "unit", unit: "second", unitDisplay: "short" });

  return (
    <>
      {knownStep !== null && knownTotal !== null && knownStep <= knownTotal && (
        <progress aria-label={labels.progress} value={knownStep} max={knownTotal} />
      )}
      <dl>
        <dt>{labels.step}</dt><dd>{knownStep === null ? labels.unknown : number.format(knownStep)}</dd>
        <dt>{labels.total}</dt><dd>{knownTotal === null ? labels.unknown : number.format(knownTotal)}</dd>
        <dt>{labels.loss}</dt><dd>{loss !== null && Number.isFinite(loss) ? lossNumber.format(loss) : labels.unknown}</dd>
        <dt>{labels.eta}</dt><dd>{etaSeconds !== null && Number.isFinite(etaSeconds) && etaSeconds >= 0
          ? seconds.format(etaSeconds) : labels.unknown}</dd>
      </dl>
    </>
  );
}

export default function TrainingProgress({ state, labels, locale, onStop }: Props) {
  const stopping = useRef(false);
  const [stopStatus, setStopStatus] = useState<"idle" | "pending" | "failed">("idle");
  const running = state.stage === "preparingImages" || state.stage === "preparingCaptions" || state.stage === "training";
  const pending = stopStatus === "pending";

  async function stop() {
    if (!running || pending || stopping.current) return;
    stopping.current = true;
    setStopStatus("pending");
    try {
      await onStop();
      setStopStatus("idle");
    } catch {
      setStopStatus("failed");
    } finally {
      stopping.current = false;
    }
  }

  return (
    <div>
      <p role="status">{labels.stages[state.stage]}</p>
      {state.stage === "training" && <TrainingMetrics state={state} labels={labels} locale={locale} />}
      {state.stage === "failed" && <p role="alert">{labels.failure}</p>}
      {running && stopStatus === "failed" && <p role="alert">{labels.stopFailed}</p>}
      {/* Keep an already focused button in place as the request or run finishes. */}
      <button type="button" aria-disabled={!running || pending} tabIndex={running ? undefined : -1} onClick={() => void stop()}>
        {running && pending ? labels.stopping : labels.stop}
      </button>
    </div>
  );
}
