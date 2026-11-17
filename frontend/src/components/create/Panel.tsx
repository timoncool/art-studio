import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Minus, PanelRightClose, Plus } from "lucide-react";
import { art, type ModelCard } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import Hint from "../Hint";
import ModelList from "./ModelList";
import { MAX_COUNT } from "./createLogic";
import { useCreate } from "./createStore";
import { applyPreset, chooseAspect, chooseBudget, chooseQuality, chooseSeedMode, followLaunches, resetSettings, resetSize, setLoop, swapSides } from "./form/actions";
import { useSize } from "./form/hooks";
import { useKept } from "./form/kept";
import { FormNotice, Presets, PresetsButton, UndoNote } from "./form/Presets";
import { AdvancedRow, LoopRow, QualityRow, SeedRow } from "./form/Rows";
import { SEED_MODES } from "./form/seed";
import { isTuned, QUALITIES } from "./form/settings";
import { budgetsFor, canonicalSizes, megapixels, size2k } from "./form/size";
import SizeMenu, { SizeLine } from "./form/SizeMenu";
import { unavailableKey } from "./modelDownload";
import { SECTIONS, useSections, type Section } from "./sections";

const LAYERS = ["references", "style", "lora", "post", "control"] as const;

/** The newest picture made with the model, the model's look while it has none. */
function Cover({ model }: { model: ModelCard | undefined }) {
  const work = useCreate((s) => s.tasks.find((task) => task.model === model?.id && task.units.some((unit) => unit.work))?.units.find((unit) => unit.work)?.work);
  if (!work) return <span className="cr-model-mark" />;
  return <img className="cr-cover" src={art.thumbUrl(work, 96)} alt="" />;
}

/** A section of the form as a row of the panel: its summary and the dot of a change closed, its body open. */
function SectionRow({ section, model }: { section: Section; model: ModelCard | undefined }) {
  const { t } = useTranslation();
  useSections((s) => s.revision);
  const [open, setOpen] = useState(false);
  const summary = section.summary(model);
  const { Body } = section;
  return (
    <>
      <button type="button" className="cr-layer" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="cr-l">
          <span className={`cr-tg${summary ? " on" : ""}`} aria-hidden="true" />
          {t(`create.layer.${section.id}`)}
          {section.changed() && <span className="cr-dot" role="img" aria-label={t("create.changed")} />}
        </span>
        <span className="cr-lv">{summary ? t(summary.key, summary.values ?? {}) : t("create.off")}</span>
      </button>
      {open && <div className="cr-section"><Body model={model} /></div>}
    </>
  );
}

export default function Panel({ model, open }: { model: ModelCard | undefined; open: boolean }) {
  const { t } = useTranslation();
  const models = useCreate((s) => s.models);
  const aspect = useCreate((s) => s.aspect);
  const exact = useCreate((s) => s.exactSize !== null);
  const count = useCreate((s) => s.count);
  const loop = useCreate((s) => s.loop);
  const set = useCreate((s) => s.set);
  const tuned = useKept((s) => !!model && isTuned(s.defaults[model.id]));
  const ownAspects = useKept((s) => s.aspects);
  const presets = useKept((s) => s.presets);
  const [listOpen, setListOpen] = useState(false);
  const [sizesOpen, setSizesOpen] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const size = useSize(model);
  useEffect(() => {
    const stop = followLaunches();
    return () => {
      stop();
      if (useCreate.getState().loop) setLoop(false);
    };
  }, []);
  const group = t("create.settings");
  useCommands("create-form", [
    ...QUALITIES.map((quality) => ({ id: `create.quality.${quality}`, label: t("create.form.command.quality", { name: t(`create.form.quality.${quality}`) }), group, run: () => chooseQuality(quality), disabled: !model })),
    ...SEED_MODES.map((mode) => ({ id: `create.seed.${mode}`, label: t("create.form.command.seed", { name: t(`create.form.seedMode.${mode}`) }), group, run: () => chooseSeedMode(mode) })),
    { id: "create.size.swap", label: t("create.form.swap"), group, run: swapSides },
    { id: "create.size.optimal", label: t("create.form.sizeReset.optimal"), group, run: () => resetSize("optimal") },
    { id: "create.size.model", label: t("create.form.sizeReset.model"), group, run: () => resetSize("model"), disabled: !model },
    { id: "create.settings.reset", label: t("create.form.resetAll"), group, run: resetSettings, disabled: !model },
    { id: "create.loop", label: t(loop ? "create.form.command.loopOff" : "create.form.command.loopOn"), group, run: () => setLoop(!loop) },
    { id: "create.presets", label: t("create.form.presets"), group, run: () => { set({ panelOpen: true }); setPresetsOpen(true); } },
    ...[...new Set(model ? [...canonicalSizes(model).map((one) => one.aspect), ...ownAspects.map((one) => one.ratio)] : [])].map((ratio) => ({ id: `create.aspect.${ratio}`, label: t("create.form.command.aspect", { name: ratio }), group, run: () => chooseAspect(ratio) })),
    ...(model ? budgetsFor(model) : []).map((value) => ({ id: `create.budget.${value}`, label: t("create.form.command.budget", { value }), group, run: () => chooseBudget(value) })),
    { id: "create.budget.own", label: t("create.form.budgetModel"), group, run: () => chooseBudget(null), disabled: !model },
    { id: "create.budget.2k", label: t("create.form.command.native2k"), group, run: () => chooseBudget("2k"), disabled: !model || !size2k(model.size, aspect) },
    ...presets.map((preset) => ({ id: `create.preset.${preset.id}`, label: t("create.form.presetApply", { name: preset.name }), group, run: () => { applyPreset(preset); } })),
  ]);
  return (
    <aside className="cr-panel" aria-label={t("create.settings")} aria-hidden={!open} inert={!open}>
      <div className="cr-pin">
        <div className="cr-panel-head">
          <span className="cr-kick">{t("create.settings")}</span>
          <span className="cr-grow" />
          <PresetsButton open={presetsOpen} onToggle={() => setPresetsOpen(!presetsOpen)} />
          <button type="button" className="cr-icon" title={t("create.closeSettings")} aria-label={t("create.closeSettings")} onClick={() => set({ panelOpen: false })}><PanelRightClose size={16} /></button>
        </div>
        <UndoNote />
        <FormNotice />
        {presetsOpen && <Presets onApplied={() => setPresetsOpen(false)} />}
        <div>
          <div className="cr-label">{t("create.model")}{model && <> <Hint text={t("create.form.hint.model", { width: model.defaults.width, height: model.defaults.height, steps: model.defaults.steps })} /></>}</div>
          <button type="button" className="cr-chip cr-model-card" aria-label={t("create.chooseModel")} aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)}>
            <span className="cr-model-who">
              <Cover model={model} />
              <span className="cr-model-text">
                <b>{model?.name ?? t("create.noModel")}</b>
                {model?.unavailable && <small className="bad">{t(unavailableKey(model.unavailable.code))}</small>}
                {tuned && <small className="cr-tuned" title={t("create.form.tunedHint")}>{t("create.form.tuned")}</small>}
              </span>
            </span>
            <ChevronDown size={16} />
          </button>
          {listOpen && <div className="cr-model-pick"><ModelList models={models} current={model?.id} onPick={(id) => { set({ modelId: id }); setListOpen(false); }} /></div>}
        </div>
        <div className="cr-size-block">
          <div className="cr-pair cr-size-count">
            <div>
              <div className="cr-label">{t("create.size")}{model && <> <Hint text={t("create.form.hint.size", { width: model.defaults.width, height: model.defaults.height })} /></>}</div>
              <button type="button" className="cr-chip cr-wide" aria-label={t("create.chooseSize")} aria-expanded={sizesOpen} disabled={!model} title={size ? `${size.width} × ${size.height}` : undefined} onClick={() => setSizesOpen(!sizesOpen)}>
                <span className="mono">{exact && size ? `${size.width} × ${size.height}` : <>{aspect}{size && <> · {t("create.mp", { value: megapixels(size) })}</>}</>}</span><ChevronDown size={16} />
              </button>
            </div>
            <div>
              <div className="cr-label">{t("create.count")} <Hint text={t("create.form.hint.count", { max: MAX_COUNT })} /></div>
              <div className="cr-stepper mono">
                <button type="button" aria-label={t("create.fewer")} disabled={count <= 1} onClick={() => set({ count: count - 1 })}><Minus size={15} /></button>
                <span>{count}</span>
                <button type="button" aria-label={t("create.more")} disabled={count >= MAX_COUNT} onClick={() => set({ count: Math.min(MAX_COUNT, count + 1) })}><Plus size={15} /></button>
              </div>
            </div>
          </div>
          {model && <SizeLine model={model} />}
          {sizesOpen && model && <SizeMenu model={model} />}
        </div>
        <div className="cr-layers">
          {SECTIONS.map((section) => <SectionRow key={section.id} section={section} model={model} />)}
          {LAYERS.filter((key) => !SECTIONS.some((section) => section.id === key)).map((key) => (
            <button key={key} type="button" className="cr-layer" disabled title={t("create.soon")}>
              <span className="cr-l"><span className="cr-tg" aria-hidden="true" />{t(`create.layer.${key}`)}</span>
              <span className="cr-lv">{t("create.off")}</span>
            </button>
          ))}
          <QualityRow model={model} />
          <SeedRow onResize={() => setSizesOpen(true)} />
          <AdvancedRow model={model} />
          <LoopRow />
        </div>
      </div>
    </aside>
  );
}
