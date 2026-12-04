import { useEffect, useRef, useState } from "react";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import { Aperture, Images } from "lucide-react";
import framePreviews from "../../../data/frame-previews.json";
import { basePlanForLaunch, useCreate } from "../createStore";
import { wordsStops } from "../launch";
import { problemsOf, SECTIONS, useSections } from "../sections";
import { GROUPS, applyFrame, lightVariants, optionsOf, readFrame, type Group, type Option } from "./frame";
import { stripComments } from "./syntax";
import { nearestPalette } from "./palette";
import FrameChoice, { type FramePreviewIndex } from "./FrameChoice";

const SAMPLE = 48;
const bundledPreviews = GROUPS.filter((group) => group !== "palette").map((group) => ({
  group,
  sources: new Map(Object.entries(framePreviews[group])),
}));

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
export default function FrameCard({ value, onChange, previews }: {
  value: string;
  onChange: (text: string) => void;
  previews?: FramePreviewIndex;
}) {
  const { t } = useTranslation();
  const frame = readFrame(value);
  const photo = useRef<HTMLInputElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const name = (option: Option) => option.label ?? t(`create.frame.opt.${option.id}` as ParseKeys);
  const latest = useRef(value);
  useEffect(() => { latest.current = value; }, [value]);
  const submitting = useCreate((s) => s.submitting);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const plan = useCreate(basePlanForLaunch);
  const prompt = useCreate((s) => stripComments(s.prompt));
  const queueSameSeed = useCreate((s) => s.queueSameSeed);
  useSections((s) => s.revision);
  const stops = wordsStops({ model, prompt, plan, sections: problemsOf(model, SECTIONS.filter((section) => section.id !== "grid")) });
  const lightsReason = stops.length ? stops.map((problem) => t(problem.words.key, problem.words.values ?? {})).join("; ") : null;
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
      {bundledPreviews.map(({ group, sources }) => {
        const options = optionsOf(group);
        const label = t(`create.frame.group.${group}`);
        const noneLabel = t("create.frame.none");
        const groupPreviews = previews === undefined ? sources : previews[group];
        if (groupPreviews && (previews === undefined || options.some((option) => groupPreviews.has(option.id)))) {
          return <FrameChoice key={group} label={label} noneLabel={noneLabel} options={options} name={name}
            value={frame[group]} previews={groupPreviews} onChoose={(id) => choose(group, id)} />;
        }
        return (
          <label key={group}>
            {label}
            <select value={frame[group] ?? ""} onChange={(event) => choose(group, event.target.value || null)}>
              <option value="">{noneLabel}</option>
              {options.map((option) => <option key={option.id} value={option.id}>{name(option)}</option>)}
            </select>
          </label>
        );
      })}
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
