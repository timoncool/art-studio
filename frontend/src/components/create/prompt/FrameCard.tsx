import { useEffect, useRef, useState } from "react";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import { Aperture, Copy, Eraser, Images, Library, Pencil, Plus, Trash2 } from "lucide-react";
import framePreviews from "../../../data/frame-previews.json";
import { art } from "../../../lib/art";
import PromptVoice from "../../voice/PromptVoice";
import { basePlanForLaunch, useCreate } from "../createStore";
import { wordsStops } from "../launch";
import { problemsOf, SECTIONS, useSections } from "../sections";
import {
  BUILTIN_PRESETS,
  applyCustomPresetOption,
  clearCustomPreset,
  labelFor,
  optionsToText,
  parseOptionsText,
  presetFromBuiltin,
  presetTitle,
  readCustomPreset,
  useBuilderPresets,
  type BuilderGroup,
  type BuilderPreset,
} from "./builderPresets";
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

type DraftBlock = { id: string; label: string; text: string };

function PresetEditor({
  initial,
  lang,
  onCancel,
  onSave,
}: {
  initial: BuilderPreset;
  lang: string;
  onCancel: () => void;
  onSave: (preset: BuilderPreset) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial.name);
  const [blocks, setBlocks] = useState<DraftBlock[]>(() =>
    initial.groups.length > 0
      ? initial.groups.map((g) => ({ id: g.id, label: labelFor(g, lang), text: optionsToText(g.options, lang) }))
      : [{ id: `grp_${Date.now().toString(36)}`, label: "", text: "" }],
  );
  const [wildcardNames, setWildcardNames] = useState<string[] | null>(null);
  const [wcOpen, setWcOpen] = useState(false);

  const openWildcardPick = async () => {
    if (wcOpen) {
      setWcOpen(false);
      return;
    }
    setWcOpen(true);
    if (wildcardNames === null) {
      try {
        const res = await art.wildcards({ limit: 100 });
        setWildcardNames(res.wildcards.map((w) => w.name));
      } catch {
        setWildcardNames([]);
      }
    }
  };

  const addFromWildcard = async (wcName: string) => {
    setWcOpen(false);
    try {
      const wc = await art.wildcard(wcName);
      setBlocks((prev) => [
        ...prev,
        { id: `wc_${Date.now().toString(36)}`, label: wc.name, text: wc.values.join("\n") },
      ]);
    } catch {
      // ignore failed single wildcard read
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const groups: BuilderGroup[] = blocks
      .map((b, i) => ({
        id: b.id || `grp_${i}`,
        label: b.label.trim() || `Block ${i + 1}`,
        options: parseOptionsText(b.text),
      }))
      .filter((g) => g.options.length > 0);
    onSave({
      id: initial.id,
      name: name.trim() || t("create.frame.presets.customDefault"),
      kind: "custom",
      builtin: false,
      groups,
    });
  };

  return (
    <form className="pf-builder-editor" onSubmit={submit}>
      <label className="pf-be-name">
        <span>{t("create.frame.presets.name")}</span>
        <input className="cr-input" value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="pf-be-blocks">
        {blocks.map((block, index) => (
          <div key={block.id} className="pf-be-block">
            <div className="pf-be-block-head">
              <input
                className="cr-input"
                value={block.label}
                placeholder={t("create.frame.presets.blockName")}
                aria-label={t("create.frame.presets.blockName")}
                onChange={(e) => setBlocks((prev) => prev.map((b, i) => (i === index ? { ...b, label: e.target.value } : b)))}
              />
              <PromptVoice fieldKey={`frame:${initial.id}:${block.id}`} value={block.text} separator={"\n"}
                label={block.label.trim() || t("create.frame.presets.optionsPlaceholder")}
                onChange={next => setBlocks(prev => prev.map(b => b.id === block.id ? { ...b, text: next } : b))} />
              {blocks.length > 1 && (
                <button
                  type="button"
                  className="cr-icon cr-icon-s"
                  aria-label={t("create.frame.presets.delete")}
                  onClick={() => setBlocks((prev) => prev.filter((_, i) => i !== index))}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
            <textarea
              className="cr-input pf-be-opts"
              rows={3}
              value={block.text}
              placeholder={t("create.frame.presets.optionsPlaceholder")}
              aria-label={t("create.frame.presets.optionsPlaceholder")}
              onChange={(e) => setBlocks((prev) => prev.map((b, i) => (i === index ? { ...b, text: e.target.value } : b)))}
            />
          </div>
        ))}
      </div>
      <div className="pf-be-acts">
        <button
          type="button"
          className="cr-chip cr-small"
          onClick={() => setBlocks((prev) => [...prev, { id: `grp_${Date.now().toString(36)}`, label: "", text: "" }])}
        >
          <Plus size={14} />{t("create.frame.presets.addBlock")}
        </button>
        <div className="pf-be-wc">
          <button type="button" className="cr-chip cr-small" onClick={() => void openWildcardPick()}>
            <Library size={14} />{t("create.frame.presets.fromWildcard")}
          </button>
          {wcOpen && (
            <div className="cr-menu pf-be-wc-menu" role="menu">
              {wildcardNames === null && <span className="st-muted">{t("prompts.wildcards.loading")}</span>}
              {wildcardNames && wildcardNames.length === 0 && <span className="st-muted">{t("prompts.wildcards.none")}</span>}
              {wildcardNames?.map((w) => (
                <button key={w} type="button" role="menuitem" onClick={() => void addFromWildcard(w)}>
                  <span className="mono">{w}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <span className="cr-grow" />
        <button type="button" className="cr-chip cr-small" onClick={onCancel}>{t("create.frame.presets.cancel")}</button>
        <button type="submit" className="cr-main pf-be-save">{t("create.frame.presets.save")}</button>
      </div>
    </form>
  );
}

/** The prompt builder card: photo/camera by default, plus domain presets and user-built presets. */
export default function FrameCard({ value, onChange, previews }: {
  value: string;
  onChange: (text: string) => void;
  previews?: FramePreviewIndex;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.resolvedLanguage ?? i18n.language;
  const { custom, activeId, storageError, setActive, saveCustom, deleteCustom } = useBuilderPresets();
  const allPresets = [...BUILTIN_PRESETS, ...custom];
  const activePreset = allPresets.find((p) => p.id === activeId) ?? BUILTIN_PRESETS[0];
  const [editing, setEditing] = useState<BuilderPreset | null>(null);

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

  const customValues = activePreset.kind === "custom" ? readCustomPreset(value, activePreset) : {};
  const hasCustomSelection = Object.values(customValues).some((v) => v !== null);

  return (
    <div className="pf-builder-wrap">
      <div className="pf-preset-bar" role="toolbar" aria-label={t("create.frame.title")}>
        <div className="pf-preset-list">
          {allPresets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`pf-preset-pill${activePreset.id === preset.id ? " on" : ""}`}
              aria-pressed={activePreset.id === preset.id}
              onClick={() => { setEditing(null); setActive(preset.id); }}
            >
              {presetTitle(preset, lang)}
            </button>
          ))}
        </div>
        <div className="pf-preset-actions">
          <button
            type="button"
            className="cr-chip cr-small"
            onClick={() => setEditing({ id: `custom_${Date.now().toString(36)}`, name: t("create.frame.presets.customDefault"), kind: "custom", groups: [] })}
          >
            <Plus size={13} />{t("create.frame.presets.new")}
          </button>
          {activePreset.builtin ? (
            <button
              type="button"
              className="cr-icon cr-icon-s"
              title={t("create.frame.presets.copy")}
              aria-label={t("create.frame.presets.copy")}
              onClick={() => setEditing(presetFromBuiltin(activePreset, `${presetTitle(activePreset, lang)} (${t("create.frame.presets.copy")})`))}
            >
              <Copy size={13} />
            </button>
          ) : (
            <>
              <button
                type="button"
                className="cr-icon cr-icon-s"
                title={t("create.frame.presets.edit")}
                aria-label={t("create.frame.presets.edit")}
                onClick={() => setEditing(activePreset)}
              >
                <Pencil size={13} />
              </button>
              <button
                type="button"
                className="cr-icon cr-icon-s"
                title={t("create.frame.presets.delete")}
                aria-label={t("create.frame.presets.delete")}
                onClick={() => { setEditing(null); deleteCustom(activePreset.id); }}
              >
                <Trash2 size={13} />
              </button>
            </>
          )}
        </div>
      </div>

      {storageError && <span className="pf-fail" role="alert">{storageError}</span>}

      {editing ? (
        <PresetEditor
          initial={editing}
          lang={lang}
          onCancel={() => setEditing(null)}
          onSave={(saved) => { saveCustom(saved); setEditing(null); }}
        />
      ) : activePreset.kind === "photo" ? (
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
      ) : (
        <div className="pf-frame" role="group" aria-label={presetTitle(activePreset, lang)}>
          {activePreset.groups.map((group) => (
            <label key={group.id}>
              {labelFor(group, lang)}
              <select
                value={customValues[group.id] ?? ""}
                onChange={(event) => onChange(applyCustomPresetOption(latest.current, group, event.target.value || null))}
              >
                <option value="">{t("create.frame.none")}</option>
                {group.options.map((option) => (
                  <option key={option.id} value={option.id}>{labelFor(option, lang)}</option>
                ))}
              </select>
            </label>
          ))}
          {hasCustomSelection && (
            <div className="pf-palette-tools">
              <button type="button" className="cr-chip cr-small" onClick={() => onChange(clearCustomPreset(latest.current, activePreset))}>
                <Eraser size={14} />{t("create.frame.presets.reset")}
              </button>
            </div>
          )}
          <p>{t("create.frame.hint")}</p>
        </div>
      )}
    </div>
  );
}
