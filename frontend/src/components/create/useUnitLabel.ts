import { useTranslation } from "react-i18next";
import type { UnitView } from "./createStore";

const STAGES = ["loading", "encoding", "sampling", "decoding", "upscaling", "saving"] as const;
type StageName = (typeof STAGES)[number];
const isStage = (stage: string | null): stage is StageName => STAGES.some((known) => known === stage);

/** The words for where a picture is: its place in the queue, its step, or the stage it is in. */
export function useUnitLabel() {
  const { t } = useTranslation();
  return (unit: UnitView): string => {
    if (unit.status === "queued") return unit.position ? t("create.queued", { position: unit.position }) : t("create.waiting");
    if (unit.stage === "sampling" && unit.steps > 0) return t("create.step", { step: unit.step, steps: unit.steps });
    return isStage(unit.stage) ? t(`create.stage.${unit.stage}`) : t("create.waiting");
  };
}
