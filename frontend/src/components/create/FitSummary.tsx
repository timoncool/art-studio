import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../lib/art";
import { chosenVariant, familyOf, fitOf } from "../models/familiesLogic";
import { useFamilies } from "../models/familiesStore";
import StatusLine, { StatusIcon } from "../models/StatusLine";
import { useCreate } from "./createStore";

const gib = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

/** The catalogue estimates a base model against the card. Only a matching
 * recipe plan knows current limits and whether the engine enforces them. */
export default function FitSummary({ model }: { model: ModelCard }) {
  const { t } = useTranslation();
  const overview = useFamilies((s) => s.overview);
  const current = useCreate((s) => s.modelId === model.id ? s.plan : null);
  const plan = current?.state === "ok" && (!current.modelId || current.modelId === model.id) ? current : null;
  const family = familyOf(overview, model.family);
  const variant = model.model_parts
    ? family?.variants.find((one) => one.quant === model.model_parts?.quant)
    : family && chosenVariant(family, null);
  const fit = family && (variant || !model.model_parts) ? fitOf(family, variant ?? null) : null;
  const blocking = plan?.problems.find((problem) => problem.blocks);
  const forecast = plan?.forecast;
  const native = model.engine === "sdcpp" && plan?.nativePlacement;
  const limited = plan && !blocking && !native && plan.fit !== "fits";
  const total = overview?.vram_bytes;
  const base = variant?.need?.resident_bytes;
  const budget = forecast?.budget;
  const live = forecast && budget != null && forecast.required > 0;
  const estimate = live
    ? t("create.parts.planMemory", { need: gib(forecast.required), budget: gib(budget) })
    : base && total && total > 0 ? t("create.parts.baseMemory", { need: gib(base), total: gib(total) }) : null;
  // With native placement the requested allocation is an estimate, not proof
  // of offloading. An explicit cap or a refusal is never treated as native.
  const status = plan || blocking ? null : fit;
  if (!blocking && !limited && !status && !estimate) return null;
  return (
    <div className="fm-fit-line">
      {blocking && <span className="md-status-text">
        <StatusIcon tone="bad" />{blocking.text || t("models.fitShort.no")}
      </span>}
      {limited && <span className="md-status-text">
        <StatusIcon tone={plan.fit === "with_offload" ? "warn" : "bad"} />
        {t(plan.fit === "with_offload" ? "create.parts.planOffload" : "models.fitShort.no")}
      </span>}
      {status && <StatusLine view={status} />}
      {estimate && <span className="cr-muted">{estimate}</span>}
      {forecast?.peak != null && forecast.peak > forecast.budget && <span className="md-status-text">
        <StatusIcon tone="warn" />{t("create.parts.planPeak", { peak: gib(forecast.peak) })}
      </span>}
    </div>
  );
}
