import { useEffect, useRef, useState } from "react";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import { Aperture, Images } from "lucide-react";
import type { TFunction } from "i18next";
import type { ModelCard } from "../../../lib/art";
import { useCreate, type PlanLine } from "../createStore";
import { GROUPS, applyFrame, lightVariants, optionsOf, readFrame, type Group, type Option } from "./frame";
import { stripComments } from "./syntax";
import { nearestPalette } from "./palette";

const SAMPLE = 48;

/** The reasons that stop the main button also stop the four lights; null means the button may be used. */
function lightsBlock(t: TFunction, model: ModelCard | undefined, plan: PlanLine, hasPrompt: boolean): string | null {
  if (!model) return t("create.frame.lightsNoModel");
  if (model.unavailable) return t("create.frame.lightsUnavailable", { detail: model.unavailable.detail });
  if (plan.state === "refused") return plan.text;
  if (plan.state === "ok" && plan.fit === "does_not_fit") return t("create.doesNotFit");
  if (!hasPrompt) return t("create.frame.fourLightsWhy");
  return null;
}

async function pixelsOf(file: File): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = SAMPLE;
  canvas.height = SAMPLE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("no 2d canvas");
  context.drawImage(bitmap, 0, 0, SAMPLE, SAMPLE);
  bitmap.close();
  return context.getImageData(0, 0, SAMPLE, SAMPLE).data;
}

/** The camera card: one list per group, the palette as swatches; its words are written at the end of the prompt and read back from it. */
export default function FrameCard({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const { t } = useTranslation();
  const frame = readFrame(value);
  const photo = useRef<HTMLInputElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const name = (option: Option) => option.label ?? t(`create.frame.opt.${option.id}` as ParseKeys);
  const latest = useRef(value);
  useEffect(() => { latest.current = value; }, [value]);
  const submitting = useCreate((s) => s.submitting);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const plan = useCreate((s) => s.plan);
  const hasPrompt = useCreate((s) => stripComments(s.prompt).trim() !== "");
  const queueSameSeed = useCreate((s) => s.queueSameSeed);
  const lightsReason = lightsBlock(t, model, plan, hasPrompt);
  const fourLights = async () => {
    setFailure(null);
    if (await queueSameSeed(lightVariants(latest.current))) return;
    if (!useCreate.getState().submitError) setFailure(t("create.frame.lightsNotQueued"));
  };
  const choose = (group: Group, id: string | null) => {
    const current = latest.current;
    onChange(applyFrame(current, { ...readFrame(current), [group]: id }));
  };

  const fromPhoto = async (file: File | undefined) => {
    if (!file) return;
    setFailure(null);
    try {
      const id = nearestPalette(await pixelsOf(file));
      if (id === null) setFailure(t("create.frame.photoEmpty"));
      else choose("palette", id);
    } catch (problem) {
      setFailure(t("create.frame.photoFailed", { detail: problem instanceof Error ? problem.message : String(problem) }));
    }
  };

  return (
    <div className="pf-frame" role="group" aria-label={t("create.frame.title")}>
      {GROUPS.filter((group) => group !== "palette").map((group: Group) => (
        <label key={group}>
          {t(`create.frame.group.${group}`)}
          <select value={frame[group] ?? ""} onChange={(event) => choose(group, event.target.value || null)}>
            <option value="">{t("create.frame.none")}</option>
            {optionsOf(group).map((option) => (
              <option key={option.id} value={option.id}>{name(option)}</option>
            ))}
          </select>
        </label>
      ))}
      <div className="pf-palette" role="group" aria-label={t("create.frame.group.palette")}>
        <span className="pf-palette-title">{t("create.frame.group.palette")}</span>
        <div className="pf-palette-list">
          {optionsOf("palette").map((option) => (
            <button key={option.id} type="button" aria-pressed={frame.palette === option.id} className={frame.palette === option.id ? "on" : ""} onClick={() => choose("palette", frame.palette === option.id ? null : option.id)}>
              <span className="pf-swatch" aria-hidden="true">
                {option.swatch?.map((colour) => <i key={colour} style={{ background: colour }} />)}
              </span>
              {name(option)}
            </button>
          ))}
        </div>
        <div className="pf-palette-tools">
          <button type="button" className="cr-chip cr-small" onClick={() => photo.current?.click()}><Images size={14} />{t("create.frame.fromPhoto")}</button>
          <input ref={photo} type="file" accept="image/*" hidden onChange={(event) => { void fromPhoto(event.target.files?.[0]); event.target.value = ""; }} />
          <button type="button" className="cr-chip cr-small" disabled={lightsReason !== null || submitting} title={lightsReason ?? t("create.frame.fourLightsWhy")} onClick={() => void fourLights()}><Aperture size={14} />{t("create.frame.fourLights")}</button>
        </div>
        {failure && <span className="pf-fail" role="alert">{failure}</span>}
      </div>
      <p>{t("create.frame.hint")}</p>
    </div>
  );
}
