import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Minus, PanelRightClose, Plus } from "lucide-react";
import { art, ASPECTS, sizeFor, type ModelCard } from "../../lib/art";
import ModelList from "./ModelList";
import { MAX_COUNT } from "./createLogic";
import { useCreate } from "./createStore";
import { ModelNeeds } from "./LaunchParts";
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

function Quality({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const steps = useCreate((s) => s.steps);
  const seed = useCreate((s) => s.seed);
  const set = useCreate((s) => s.set);
  const [open, setOpen] = useState(false);
  const digits = (text: string) => text.replace(/\D/g, "");
  const count = Number(steps) || model?.defaults.steps || 0;
  return (
    <>
      <button type="button" className="cr-layer" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="cr-l"><span className="cr-tg-room" />{t("create.layer.quality")}</span>
        <span className="cr-lv">{count > 0 ? t("create.stepsN", { count }) : ""}</span>
      </button>
      {open && (
        <div className="cr-pair cr-quality">
          <div>
            <div className="cr-label">{t("create.steps")}</div>
            <input className="cr-input mono" inputMode="numeric" value={steps} placeholder={model ? String(model.defaults.steps) : ""} aria-label={t("create.steps")} onChange={(event) => set({ steps: digits(event.target.value).slice(0, 3) })} />
          </div>
          <div>
            <div className="cr-label">{t("create.seed")}</div>
            <input className="cr-input mono" inputMode="numeric" value={seed} placeholder={t("create.seedNew")} aria-label={t("create.seed")} onChange={(event) => set({ seed: digits(event.target.value).slice(0, 15) })} />
          </div>
        </div>
      )}
    </>
  );
}

export default function Panel({ model, open }: { model: ModelCard | undefined; open: boolean }) {
  const { t } = useTranslation();
  const models = useCreate((s) => s.models);
  const aspect = useCreate((s) => s.aspect);
  const count = useCreate((s) => s.count);
  const set = useCreate((s) => s.set);
  const [listOpen, setListOpen] = useState(false);
  const [sizesOpen, setSizesOpen] = useState(false);
  const size = model ? sizeFor(model, aspect) : null;
  const megapixels = size ? Math.max(0.1, Math.round((size.width * size.height) / 100_000) / 10) : null;
  return (
    <aside className="cr-panel" aria-label={t("create.settings")} aria-hidden={!open} inert={!open}>
      <div className="cr-pin">
        <div className="cr-panel-head">
          <span className="cr-kick">{t("create.settings")}</span>
          <span className="cr-grow" />
          <button type="button" className="cr-icon" title={t("create.closeSettings")} aria-label={t("create.closeSettings")} onClick={() => set({ panelOpen: false })}><PanelRightClose size={16} /></button>
        </div>
        <div>
          <div className="cr-label">{t("create.model")}</div>
          <button type="button" className="cr-chip cr-model-card" aria-label={t("create.chooseModel")} aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)}>
            <span className="cr-model-who">
              <Cover model={model} />
              <span className="cr-model-text">
                <b>{model?.name ?? t("create.noModel")}</b>
                {model?.unavailable && <small className="bad">{t(unavailableKey(model.unavailable.code))}</small>}
                <ModelNeeds model={model} />
              </span>
            </span>
            <ChevronDown size={16} />
          </button>
          {listOpen && <div className="cr-model-pick"><ModelList models={models} current={model?.id} onPick={(id) => { set({ modelId: id }); setListOpen(false); }} /></div>}
        </div>
        <div className="cr-pair cr-size-count">
          <div>
            <div className="cr-label">{t("create.size")}</div>
            <button type="button" className="cr-chip cr-wide" aria-label={t("create.chooseSize")} aria-expanded={sizesOpen} title={size ? `${size.width} × ${size.height}` : undefined} onClick={() => setSizesOpen(!sizesOpen)}>
              <span>{aspect}{megapixels != null && <> · {t("create.mp", { value: megapixels })}</>}</span><ChevronDown size={16} />
            </button>
          </div>
          <div>
            <div className="cr-label">{t("create.count")}</div>
            <div className="cr-stepper mono">
              <button type="button" aria-label={t("create.fewer")} disabled={count <= 1} onClick={() => set({ count: count - 1 })}><Minus size={15} /></button>
              <span>{count}</span>
              <button type="button" aria-label={t("create.more")} disabled={count >= MAX_COUNT} onClick={() => set({ count: Math.min(MAX_COUNT, count + 1) })}><Plus size={15} /></button>
            </div>
          </div>
        </div>
        {sizesOpen && (
          <div className="cr-seg cr-aspects">
            {ASPECTS.map((option) => (
              <button key={option} type="button" className={option === aspect ? "on" : ""} aria-pressed={option === aspect} onClick={() => { set({ aspect: option }); setSizesOpen(false); }}>{option}</button>
            ))}
          </div>
        )}
        <div className="cr-layers">
          {SECTIONS.map((section) => <SectionRow key={section.id} section={section} model={model} />)}
          {LAYERS.filter((key) => !SECTIONS.some((section) => section.id === key)).map((key) => (
            <button key={key} type="button" className="cr-layer" disabled title={t("create.soon")}>
              <span className="cr-l"><span className="cr-tg" aria-hidden="true" />{t(`create.layer.${key}`)}</span>
              <span className="cr-lv">{t("create.off")}</span>
            </button>
          ))}
          <Quality model={model} />
        </div>
      </div>
    </aside>
  );
}
