import { useId, useState } from "react";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../../lib/art";
import { acceptsSeed } from "../../create/cloudChoices";
import { MAX_SEED } from "../../create/form/seed";
import type { Area } from "./regionApi";
import { areaForModel, DEFAULT_AREA, initialState, MAX_BAND, MAX_CONTEXT_PADDING, patchSizes, regionMethod, regionSampling, type Draft } from "./regionState";

const contexts = ["auto", "selection_bounds", "whole"] as const;

export default function RegionSettings({ model, draft, change }: {
  model: ModelCard; draft: Draft; change: (patch: Partial<Draft>) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  const area = areaForModel(draft.area, model);
  const sizes = patchSizes(model, area.target_long_side);
  const sampling = regionSampling(model, draft);
  const steps = sampling.steps ?? model.defaults.steps;
  const method = regionMethod(model.caps);
  const remote = model.place === "cloud";
  const strengthLabel = t(remote || method === "reference_only" ? "canvasRegion.opacity" : "canvasRegion.strength");
  const max = method === "img2img" ? model.caps.max_refine_strength ?? 1 : 1;
  const strength = Math.min(draft.strength, max);
  const padding = area.context_padding ?? 0;
  const paddingLabel = t("canvasRegion.contextPadding") + " · " + t("create.pixelUnit");
  const setPadding = (value: number) => {
    if (Number.isInteger(value) && value >= 0 && value <= MAX_CONTEXT_PADDING) {
      change({ area: { ...area, context_padding: value } });
    }
  };
  const size = area.target_long_side ?? sizes.native;
  const summary = remote ? "OpenRouter · " + (area.target_long_side != null ? size + " " + t("create.pixelUnit") : t("canvasRegion.context.auto")) : `${size} ${t("create.pixelUnit")} · ${t("create.stepsN", { count: steps })}`;
  const number = (key: "steps" | "guidance" | "seed", label: string, fallback: number | undefined,
    min: number, max: number, step: number | "any" = 1) => (
    <label>{label}
      <input type="number" name={key} min={min} max={max} step={step} value={sampling[key] ?? ""}
        placeholder={fallback === undefined ? t("create.seedNew") : String(fallback)}
        onChange={({ currentTarget: field }) => {
          if (field.validity.valid) change({ sampling: { model: model.id, ...sampling,
            [key]: field.value === "" ? undefined : field.valueAsNumber } });
        }} />
    </label>
  );

  return <>
    <button type="button" className="region-settings-toggle" aria-expanded={open}
      aria-controls={id} aria-label={`${t("canvasRegion.settings")}: ${summary}`}
      onClick={() => setOpen(!open)}>
      <SlidersHorizontal size={15} aria-hidden />{summary}<ChevronDown size={14} aria-hidden />
    </button>
    <div className="region-settings" id={id} hidden={!open}>
      {(!remote || sizes.sides.length > 0) && <label className="region-resolution" title={t("canvasRegion.resolutionHint")}>
        {t("canvasRegion.resolution")}
        <select value={area.target_long_side ?? ""} aria-label={t("canvasRegion.resolution")}
          aria-description={t("canvasRegion.resolutionHint")} onChange={({ currentTarget: field }) => {
            const next = { ...area };
            if (field.value) next.target_long_side = Number(field.value);
            else delete next.target_long_side;
            change({ area: next });
          }}>
          <option value="">{t("canvasRegion.context.auto")}{!remote && <> · {sizes.native} {t("create.pixelUnit")}</>}</option>
          {sizes.sides.map(side => <option key={side} value={side}>{side} {t("create.pixelUnit")}</option>)}
        </select>
      </label>}
      {!remote && number("steps", t("create.steps"), model.defaults.steps, 1, Math.max(50, model.defaults.steps * 3))}
      {!remote && model.defaults.guidance != null && number("guidance", t("create.form.guidance"), model.defaults.guidance,
        Math.min(1, model.defaults.guidance), Math.max(20, model.defaults.guidance), "any")}
      {acceptsSeed(model) && number("seed", t("create.seed"), undefined, 0, MAX_SEED)}
      <label className="region-strength">{strengthLabel}
        <span><input type="range" min={0.01} max={max} step={0.01} value={strength}
          onChange={(event) => change({ strength: event.currentTarget.valueAsNumber })} />
          <output>{Math.round(strength * 100)}%</output>
        </span>
      </label>
      <label>{t("canvasRegion.feather")} · {t("create.pixelUnit")}
        <input type="number" min={0} max={MAX_BAND - area.expansion} value={area.blend}
          onChange={({ currentTarget: field }) => {
            if (field.validity.valid && field.value) change({ area: { ...area, blend: field.valueAsNumber } });
          }} />
      </label>
      <label>{t("canvasRegion.area.context")}
        <select name="context" value={area.context} onChange={(event) => {
          const next = { ...area, context: event.currentTarget.value as Area["context"] };
          if (next.context === "selection_bounds") next.context_padding ??= 64;
          else delete next.context_padding;
          change({ area: next });
        }}>
          {contexts.map(value => <option key={value} value={value}>{t(`canvasRegion.context.${value}`)}</option>)}
        </select>
      </label>
      {area.context === "selection_bounds" &&
        <div className="region-context-padding" title={t("canvasRegion.contextPaddingHint")}>
          <label htmlFor={id + "-padding"}>{paddingLabel}</label>
          <div>
            <input type="range" id={id + "-padding"} name="context_padding" min={0} max={MAX_CONTEXT_PADDING}
              value={padding} aria-description={t("canvasRegion.contextPaddingHint")}
              onChange={event => setPadding(event.currentTarget.valueAsNumber)} />
            <input type="number" name="context_padding_px" min={0} max={MAX_CONTEXT_PADDING}
              aria-label={paddingLabel} value={padding} onChange={event => setPadding(Number(event.currentTarget.value))} />
          </div>
        </div>}
      <button type="button" onClick={() => {
        change({ area: { ...DEFAULT_AREA, each_area: area.each_area }, operation: null, strength: initialState.draft.strength, sampling: undefined });
      }}>{t("canvasRegion.reset")}</button>
    </div>
  </>;
}
