import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, Layers, Minus, PanelRightClose, PanelRightDashed, PictureInPicture2, Plus } from "lucide-react";
import { art, type ModelCard } from "../../lib/art";
import { familyCoverUrl } from "../../lib/familyCovers";
import { useFloatable } from "../../lib/useFloatable";
import { Tip } from "../Hint";
import PanelHelp from "../shell/PanelHelp";
import { useSettingsGeometry } from "../shell/framePanels";
import ModelFit from "./ModelFit";
import ModelPicker from "./ModelPicker";
import { MAX_COUNT } from "./createLogic";
import { basePlanForLaunch, useCreate } from "./createStore";
import { ModelNeeds } from "./LaunchParts";
import { chooseAspect, followLaunches, setLoop } from "./form/actions";
import { useFormCommands } from "./form/commands";
import { useSettings, useSize } from "./form/hooks";
import { useKept } from "./form/kept";
import { FormNotice, Presets, PresetsButton, UndoNote } from "./form/Presets";
import { AdvancedRow, LoopRow, QualityRow, SeedRow } from "./form/Rows";
import { canSwitchSection, sectionEnabled } from "./form/sectionSwitches";
import { changedFields, isTuned } from "./form/settings";
import { megapixels } from "./form/size";
import SizeMenu, { SizeLine } from "./form/SizeMenu";
import { unavailableKey } from "./modelDownload";
import type { ModelInstall } from "./useModelInstall";
import { SECTIONS, toggleSection, useSections, type Section } from "./sections";
import CompareButton from "./sections/grid/CompareButton";
import { useGrid } from "./sections/grid/store";
import { useGridCommands } from "./sections/grid/useGridCommands";
import { carriesPicture } from "./sections/references/actions";
import { limitOf } from "./sections/references/logic";

const QUICK_ASPECTS = ["1:1", "4:3", "3:4", "16:9", "9:16"] as const;
const ADVANCED_SECTIONS = new Set(["parts", "grid"]);

/** The newest picture made with the model, the model's look while it has none. */
function Cover({ model }: { model: ModelCard | undefined }) {
  const work = useCreate((s) => s.tasks.find((task) => task.model === model?.id && task.units.some((unit) => unit.work))?.units.find((unit) => unit.work)?.work);
  const fallback = familyCoverUrl(model?.family, model?.id);
  if (!work && !fallback) return <span className="cr-model-mark" />;
  return <img className="cr-cover" src={work ? art.thumbUrl(work, 96) : fallback!} alt="" />;
}

/** A section of the form as a row of the panel: its summary and the dot of a change closed, its body open. */
function SectionRow({ section, model }: { section: Section; model: ModelCard | undefined }) {
  const { t } = useTranslation();
  useSections((s) => s.revision + s.shown);
  const enabled = useSections((s) => sectionEnabled(s.switches, section.id, model));
  const [open, setOpen] = useState(false);
  const [dragOpen, setDragOpen] = useState(false);
  const asked = useSections((s) => (s.asked?.id === section.id ? s.asked.at : 0));
  const [answered, setAnswered] = useState(asked);
  const row = useRef<HTMLButtonElement>(null);
  const region = useRef<HTMLDivElement>(null);
  if (asked !== answered) {
    setAnswered(asked);
    setOpen(true);
  }
  useEffect(() => {
    if (asked) window.requestAnimationFrame(() => row.current?.scrollIntoView({ block: "nearest" }));
  }, [asked]);
  useEffect(() => {
    if (section.id !== "references") return;
    const area = region.current;
    const panel = area?.closest(".cr-panel");
    const screen = panel?.closest(".cr-screen");
    if (!area || !panel || !screen) return;

    const inside = (target: EventTarget | null) => target instanceof Element &&
      (area.contains(target) || (screen.contains(target) && !!target.closest(".cr-composer")));
    const clear = () => setDragOpen(false);
    const over = (event: DragEvent) => {
      setDragOpen(!panel.hasAttribute("inert") && inside(event.target) && carriesPicture(event.dataTransfer));
    };
    const leave = (event: DragEvent) => { if (!inside(event.relatedTarget)) clear(); };
    const cancel = (event: KeyboardEvent) => { if (event.key === "Escape") clear(); };

    window.addEventListener("dragover", over, true);
    window.addEventListener("dragleave", leave, true);
    window.addEventListener("dragend", clear, true);
    window.addEventListener("drop", clear, true);
    window.addEventListener("keydown", cancel, true);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("dragover", over, true);
      window.removeEventListener("dragleave", leave, true);
      window.removeEventListener("dragend", clear, true);
      window.removeEventListener("drop", clear, true);
      window.removeEventListener("keydown", cancel, true);
      window.removeEventListener("blur", clear);
    };
  }, [section.id]);
  const expanded = open || (dragOpen && !!model && limitOf(model.caps) > 0);
  const summary = enabled ? section.summary(model) : null;
  const name = t(`create.layer.${section.id}`);
  const { Body } = section;
  return (
    <div ref={region}>
      <div className="flex items-center">
        <button ref={row} type="button" className="cr-layer min-w-0" aria-expanded={expanded} onClick={() => setOpen(!open)}>
          <span className="cr-l">
            <span className={`cr-tg${summary ? " on" : ""}`} aria-hidden="true" />
            {name}
            {section.changed() && <span className="cr-dot" role="img" aria-label={t("create.changed")} />}
          </span>
          <span className="cr-lv">{summary ? t(summary.key, summary.values ?? {}) : t("create.off")}</span>
        </button>
        {canSwitchSection(section.id, model) && (
          <button type="button" className="cr-icon cr-icon-s" aria-label={name} aria-pressed={enabled} title={t(enabled ? "lora.switchOff" : "lora.switchOn", { name })} onClick={() => toggleSection(section.id, model)}>
            <Layers size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {expanded && <div className="cr-section"><Body model={model} /></div>}
    </div>
  );
}

export default function Panel({ model, open, install }: { model: ModelCard | undefined; open: boolean; install: ModelInstall }) {
  const { t } = useTranslation();
  const models = useCreate((s) => s.models);
  const aspect = useCreate((s) => s.aspect);
  const exact = useCreate((s) => s.exactSize !== null);
  const count = useCreate((s) => s.count);
  const mode = useCreate((s) => s.mode);
  const plan = useCreate(basePlanForLaunch);
  const gridOn = useGrid((s) => s.on);
  const loop = useCreate((s) => s.loop);
  const seedMode = useCreate((s) => s.seedMode);
  const askedSection = useSections((s) => s.asked?.id ?? null);
  const set = useCreate((s) => s.set);
  const kept = useKept((s) => model ? s.defaults[model.id] : undefined);
  const settings = useSettings();
  const changed = model ? changedFields(settings, model, kept).length : 0;
  const tuned = isTuned(kept);
  const [listOpen, setListOpen] = useState(false);
  const [sizesOpen, setSizesOpen] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const basicSections = SECTIONS.filter((section) => !ADVANCED_SECTIONS.has(section.id));
  const advancedSections = SECTIONS.filter((section) => ADVANCED_SECTIONS.has(section.id));
  const advancedChanged = gridOn || loop || seedMode !== "random" || advancedSections.some((section) => section.changed());
  const advancedExpanded = moreOpen || gridOn || (askedSection !== null && ADVANCED_SECTIONS.has(askedSection));
  const size = useSize(model);
  const geometry = useSettingsGeometry((s) => s.geometry);
  const writeGeometry = useSettingsGeometry((s) => s.write);
  const float = useFloatable("create.settings", { x: window.innerWidth - 380, y: 72 }, { geometry, writeGeometry });
  useEffect(() => {
    const stop = followLaunches();
    return () => {
      stop();
      if (useCreate.getState().loop) setLoop(false);
    };
  }, []);
  useGridCommands(model);
  const closeSettings = () => set({ panelOpen: false });
  useFormCommands(model, { sizes: () => setSizesOpen(true), presets: () => setPresetsOpen(true), models: () => setListOpen(true) }, open ? closeSettings : undefined);
  const onEscape = (event: ReactKeyboardEvent) => {
    if (event.key !== "Escape" || (!presetsOpen && !sizesOpen && !listOpen)) return;
    event.stopPropagation();
    if (presetsOpen) setPresetsOpen(false);
    else if (sizesOpen) setSizesOpen(false);
    else setListOpen(false);
  };
  return (
    <aside className={`cr-panel${float.floating ? " cr-float" : ""}`} style={float.floating ? { left: float.pos.x, top: float.pos.y } : undefined} aria-label={t("create.settings")} aria-hidden={!open} inert={!open} onKeyDown={onEscape}>
      <div className="cr-pin">
        <div className="cr-panel-head" onPointerDown={float.floating ? (event) => { if (!(event.target as Element).closest("button")) float.onDragStart(event); } : undefined}>
          <span className="cr-kick">{t("create.settings")}</span>
          <span className="cr-grow" />
          <PanelHelp topic="settings" />
          <Tip text={t(float.floating ? "frame.panel.dock" : "frame.panel.detach")}>
            <button type="button" className="cr-icon" aria-label={t(float.floating ? "frame.panel.dock" : "frame.panel.detach")} aria-pressed={float.floating} onClick={float.floating ? float.dock : float.pop}>
              {float.floating ? <PanelRightDashed size={16} /> : <PictureInPicture2 size={16} />}
            </button>
          </Tip>
          <PresetsButton open={presetsOpen} onToggle={() => setPresetsOpen(!presetsOpen)} />
          <Tip text={t("create.closeSettings")}>
            <button type="button" className="cr-icon" aria-label={t("create.closeSettings")} onClick={closeSettings}><PanelRightClose size={16} /></button>
          </Tip>
        </div>
        <UndoNote />
        <FormNotice />
        {presetsOpen && <Presets onApplied={() => setPresetsOpen(false)} />}
        <div>
          <div className="cr-label gr-label">{t("create.model")}{model && <CompareButton what="model" values={[model.id]} name={t("create.model")} label={t("grid.compareModels")} />}</div>
          <button type="button" className="cr-chip cr-model-card" aria-label={t("create.chooseModel")} aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)}>
            <span className="cr-model-who">
              <Cover model={model} />
              <span className="cr-model-text">
                <b>{model?.name ?? t("create.noModel")}</b>
                {model?.unavailable && <small className="bad">{t(unavailableKey(model.unavailable.code))}</small>}
                {tuned && <small className="cr-tuned" title={t("create.form.tunedHint")}>{t("create.form.tuned")}</small>}
                <ModelNeeds model={model} />
              </span>
            </span>
            <ChevronDown size={16} />
          </button>
          {model && !model.unavailable && !mode && !gridOn && plan.state === "refused" && !plan.refusal.asset && (
            <p className="cr-note warn">{t("create.launch.problem.refused", { text: plan.text })}</p>
          )}
          {model && <div role="status">{changed > 0 && <p className="cr-note">{t("create.form.changedN", { n: changed })}</p>}</div>}
          <ModelFit model={model} install={install} />
          {listOpen && <ModelPicker models={models} current={model?.id} onPick={(id) => { set({ modelId: id }); setListOpen(false); }} />}
        </div>
        <div className="cr-size-block">
          <div className="cr-pair cr-size-count">
            <div>
              <div className="cr-label gr-label">{t("create.size")}{size && <CompareButton field="size" values={[`${size.width}x${size.height}`]} name={t("create.size")} />}</div>
              <button type="button" className="cr-chip cr-wide" aria-label={t("create.chooseSize")} aria-expanded={sizesOpen} disabled={!model} title={size ? `${size.width} × ${size.height}` : t("create.noModel")} onClick={() => setSizesOpen(!sizesOpen)}>
                <span className="mono">{exact && size ? `${size.width} × ${size.height}` : <>{aspect}{size && <> · {t("create.mp", { value: megapixels(size) })}</>}</>}</span><ChevronDown size={16} />
              </button>
            </div>
            <div>
              <div className="cr-label">{t("create.count")}</div>
              <div className="cr-stepper mono">
                <button type="button" aria-label={t("create.fewer")} disabled={count <= 1} onClick={() => set({ count: count - 1 })}><Minus size={15} /></button>
                <span>{count}</span>
                <button type="button" aria-label={t("create.oneMore")} disabled={count >= MAX_COUNT} onClick={() => set({ count: Math.min(MAX_COUNT, count + 1) })}><Plus size={15} /></button>
              </div>
            </div>
          </div>
          {model && (
            <div className="cr-quick-aspects" role="group" aria-label={t("create.form.aspects")}>
              {QUICK_ASPECTS.map((ratio) => (
                <button key={ratio} type="button" className={`cr-aspect-pill mono${aspect === ratio ? " on" : ""}`} aria-pressed={aspect === ratio}
                  onClick={() => chooseAspect(ratio)}>
                  {ratio}
                </button>
              ))}
            </div>
          )}
          {model && <SizeLine model={model} />}
          {sizesOpen && model && <SizeMenu model={model} />}
        </div>
        <div className="cr-layers">
          {basicSections.map((section) => <SectionRow key={section.id} section={section} model={model} />)}
          <QualityRow model={model} />
          <div className="cr-adv-group">
            <button type="button" className="cr-layer cr-adv-toggle" aria-expanded={advancedExpanded} onClick={() => setMoreOpen((was) => !was)}>
              <span className="cr-l">
                {advancedExpanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                {t("create.advancedGroup")}
                {advancedChanged && <span className="cr-dot" role="img" aria-label={t("create.changed")} />}
              </span>
            </button>
            {advancedExpanded && (
              <div className="cr-adv-body">
                {advancedSections.map((section) => <SectionRow key={section.id} section={section} model={model} />)}
                <SeedRow onResize={() => setSizesOpen(true)} />
                <AdvancedRow model={model} />
                <LoopRow />
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
