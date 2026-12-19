import { modelLabel } from "./modelLabel";
import PanelResize from "./PanelResize";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, PanelRightClose, PanelRightDashed, PictureInPicture2 } from "lucide-react";
import type { ModelCard } from "../../lib/art";
import { ModelCover } from "./ModelList";
import { useFloatable } from "../../lib/useFloatable";
import { Tip } from "../Hint";
import PanelHelp from "../shell/PanelHelp";
import { useSettingsGeometry } from "../shell/framePanels";
import { useStyle } from "./sections/style/store";
import ModelFit from "./ModelFit";
import ModelPicker from "./ModelPicker";
import { MAX_COUNT } from "./createLogic";
import Quantity from "./form/Quantity";
import { useBatch } from "./form/useBatch";
import { basePlanForLaunch, useCreate } from "./createStore";
import { ModelNeeds } from "./LaunchParts";
import { followLaunches, setLoop } from "./form/actions";
import { useFormCommands } from "./form/commands";
import { useSize } from "./form/hooks";
import { useKept } from "./form/kept";
import { FormNotice, Presets, PresetsButton, UndoNote } from "./form/Presets";
import { AdvancedRow, LoopRow, QualityRow, SeedRow } from "./form/Rows";
import { canSwitchSection, sectionEnabled } from "./form/sectionSwitches";
import { isTuned } from "./form/settings";
import SizeMenu from "./form/SizeMenu";
import { unavailableKey } from "./modelDownload";
import type { ModelInstall } from "./useModelInstall";
import { SECTIONS, toggleSection, useSections, type Section } from "./sections";
import CompareButton from "./sections/grid/CompareButton";
import { useGrid } from "./sections/grid/store";
import { useGridCommands } from "./sections/grid/useGridCommands";
import { carriesPicture } from "./sections/references/actions";
import { limitOf } from "./sections/references/logic";


const ADVANCED_SECTIONS = new Set(["parts", "grid"]);

/** A section of the form as a row of the panel: its summary and the dot of a change closed, its body open. */
function SectionRow({ section, model }: { section: Section; model: ModelCard | undefined }) {
  const { t } = useTranslation();
  useSections((s) => s.revision + s.shown);
  const permitted = useSections((s) => sectionEnabled(s.switches, section.id, model));
  const stylePaused = useStyle(s => !!s.paused);
  const style = section.id === "style";
  const populated = section.changed();
  const enabled = style ? !stylePaused : permitted;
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
            <ChevronRight size={16} aria-hidden="true" />
            {name}
            {populated && <span className="cr-dot" role="img" aria-label={t("create.changed")} />}
          </span>
          <span className="cr-lv">{summary ? t(summary.key, summary.values ?? {}) : enabled || !populated ? null : t("create.off")}</span>
        </button>
        {populated && (style || canSwitchSection(section.id, model)) && (
          <button type="button" className="cr-section-switch" aria-label={name} aria-pressed={enabled} title={t(enabled ? "lora.switchOff" : "lora.switchOn", { name })} onClick={() => style ? useStyle.getState().toggleLayer() : toggleSection(section.id, model)}>
            <span className={enabled ? "cr-tg on" : "cr-tg"} aria-hidden="true" />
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
  const label = model ? modelLabel(model, models) : t("create.noModel");
  const { count, size: batchSize, limit, total, maxCount, automatic } = useBatch();
  const setForm = useCreate(s => s.setForm);
  const mode = useCreate((s) => s.mode);
  const plan = useCreate(basePlanForLaunch);
  const autoPlan = automatic && plan.state === "ok" && plan.autoBatch &&
    plan.autoBatch.batch_count * plan.autoBatch.batch_size === total ? plan.autoBatch : null;
  const maxSize = Math.min(limit, Math.floor(MAX_COUNT / count));
  const batchHint = automatic ? t("batching.autoHint") :
    limit > 1 ? t("batching.enabled", { limit: maxSize, total: MAX_COUNT }) : t("batching.hint");
  const gridOn = useGrid((s) => s.on);
  const loop = useCreate((s) => s.loop);
  const seedMode = useCreate((s) => s.seedMode);
  const askedSection = useSections((s) => s.asked?.id ?? null);
  const set = useCreate((s) => s.set);
  const kept = useKept((s) => model ? s.defaults[model.id] : undefined);
  const tuned = isTuned(kept);
  const [listOpen, setListOpen] = useState(false);
  const [sizesOpen, setSizesOpen] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const basicSections = SECTIONS.filter((section) => !ADVANCED_SECTIONS.has(section.id));
  const advancedSections = SECTIONS.filter((section) => ADVANCED_SECTIONS.has(section.id));
  const advancedChanged = automatic || batchSize > 1 || gridOn || loop || seedMode !== "random" || advancedSections.some((section) => section.changed());
  const advancedExpanded = moreOpen || gridOn || (askedSection !== null && ADVANCED_SECTIONS.has(askedSection));
  const size = useSize(model);
  const geometry = useSettingsGeometry((s) => s.geometry);
  const writeGeometry = useSettingsGeometry((s) => s.write);
  const float = useFloatable("create.settings", { x: window.innerWidth - 380, y: 72 }, { geometry, writeGeometry });
  const compact = useCreate((s) => !!s.desktopSidebars);
  const floating = float.floating && !compact;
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
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || (!presetsOpen && !sizesOpen && !listOpen)) return;
    event.preventDefault();
    event.stopPropagation();
    if (presetsOpen) setPresetsOpen(false);
    else if (sizesOpen) setSizesOpen(false);
    else setListOpen(false);
  };
  return (
    <aside className={`cr-panel${floating ? " cr-float" : ""}`} style={floating ? {
      left: float.pos.x, top: float.pos.y,
      maxWidth: `calc(100% - ${float.pos.x + 4}px)`, maxHeight: `calc(100% - ${float.pos.y + 4}px)`,
    } : undefined} aria-label={t("create.settings")} aria-hidden={!open} inert={!open} onKeyDown={onEscape}>
      <div className="cr-pin">
        <div className="cr-panel-head" onPointerDown={floating ? (event) => { if (!(event.target as Element).closest("button")) float.onDragStart(event); } : undefined}>
          <span className="cr-kick">{t("create.settings")}</span>
          <span className="cr-grow" />
          <PanelHelp topic="settings" />
          {!compact && <Tip text={t(floating ? "frame.panel.dock" : "frame.panel.detach")}>
            <button type="button" className="cr-icon" aria-label={t(floating ? "frame.panel.dock" : "frame.panel.detach")} aria-pressed={floating} onClick={floating ? float.dock : float.pop}>
              {floating ? <PanelRightDashed size={16} /> : <PictureInPicture2 size={16} />}
            </button>
          </Tip>}
          <PresetsButton open={presetsOpen} onToggle={() => setPresetsOpen(!presetsOpen)} />
          <Tip text={t("create.closeSettings")}>
            <button type="button" className="cr-icon" data-close-settings aria-label={t("create.closeSettings")} onClick={closeSettings}><PanelRightClose size={16} /></button>
          </Tip>
        </div>
        <UndoNote />
        <FormNotice />
        {presetsOpen && <Presets onApplied={() => setPresetsOpen(false)} />}
        <div>
          <div className="cr-label gr-label">{t("create.model")}{model && <CompareButton what="model" values={[model.id]} name={t("create.model")} label={t("grid.compareModels")} />}</div>
          <button type="button" className="cr-chip cr-model-card" aria-label={t("create.chooseModel")} aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)}>
            <span className="cr-model-who">
              <ModelCover model={model} />
              <span className="cr-model-text">
                <b title={model && label !== model.name ? label : undefined}>{label}</b>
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
          <ModelFit model={model} install={install} />
          {listOpen && <ModelPicker models={models} current={model?.id} onPick={(id) => { set({ modelId: id }); setListOpen(false); }} />}
        </div>
        <QualityRow model={model} />
        <div className="cr-size-block">
          <div className="cr-size-count">
            <div className="cr-label gr-label">{t("create.size")}{size && <CompareButton field="size" values={[`${size.width}x${size.height}`]} name={t("create.size")} />}</div>
            {(batchSize > 1 || automatic) && <output className="cr-batch-total mono">{automatic && t("settings.auto") + " · "}{t("batching.total", { total })}</output>}
          </div>
          {model && <SizeMenu key={model.id} model={model} open={sizesOpen} toggle={() => setSizesOpen(!sizesOpen)} />}
          <Quantity label={t(batchSize === 1 ? "batching.pictures" : "batching.count")}
            value={count} max={maxCount} onChange={count => set({ count })} />
        </div>
        <div className="cr-layers">
          {basicSections.map((section) => <SectionRow key={section.id} section={section} model={model} />)}
          <div className="cr-adv-group">
            <button type="button" className="cr-layer cr-adv-toggle" aria-expanded={advancedExpanded} onClick={() => setMoreOpen((was) => !was)}>
              <span className="cr-l">
                <ChevronRight size={16} aria-hidden="true" />
                {t("create.advancedGroup")}
                {advancedChanged && <span className="cr-dot" role="img" aria-label={t("create.changed")} />}
              </span>
            </button>
            {advancedExpanded && (
              <div className="cr-adv-body">
                {advancedSections.map((section) => <SectionRow key={section.id} section={section} model={model} />)}
                <SeedRow onResize={() => setSizesOpen(true)} />
                <AdvancedRow model={model} />
                {limit > 1 && (
                  <div className="cr-parallel">
                    <Quantity label={t("batching.parallel")} description={batchHint} disabled={automatic}
                      value={automatic ? autoPlan?.batch_size ?? 1 : batchSize} max={automatic ? limit : maxSize}
                      onChange={batchSize => setForm({ batchSize })} />
                    <button className="cr-batch-auto" type="button" role="switch" aria-checked={automatic}
                      aria-label={t("settings.auto")} aria-description={t("batching.autoHint")}
                      onClick={() => setForm({ batchSize: automatic ? 1 : "auto" })}>
                      <span className={automatic ? "cr-tg on" : "cr-tg"} aria-hidden="true" />
                      {t("settings.auto")}
                      {autoPlan && <span className="mono">{autoPlan.batch_count}×{autoPlan.batch_size}</span>}
                    </button>
                    <p className="cr-note">{automatic ? batchHint : t("batching.advice")}</p>
                  </div>
                )}
                <LoopRow />
              </div>
            )}
          </div>
        </div>
      </div>
      {open && !compact && <PanelResize left={false} floating={floating} label={t("create.settings")} />}
    </aside>
  );
}
