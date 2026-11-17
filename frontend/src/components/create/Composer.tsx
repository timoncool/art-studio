import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Box, ChevronDown, ImagePlus, Mic, WandSparkles, X } from "lucide-react";
import { sizeFor, type ModelCard } from "../../lib/art";
import { EXTEND_ASPECTS, mainLabel, sameAsTask, type MainLabel } from "./createLogic";
import { useCreate, type PlanLine, type TaskView } from "./createStore";
import { takePromptFocus } from "./promptFocus";
import { contributed, useSections } from "./sections";

const LABEL_KEYS = { go: "create.go", again: "create.again", enqueue: "create.enqueue", upscale: "create.upscale", extend: "create.extend" } as const satisfies Record<MainLabel, string>;

/** The text shown keeps the old words while the new ones swap in; the swap is the label's motion. */
function useSwap(text: string): [string, boolean] {
  const [shown, setShown] = useState(text);
  useEffect(() => {
    if (text === shown) return;
    const timer = window.setTimeout(() => setShown(text), 120);
    return () => window.clearTimeout(timer);
  }, [text, shown]);
  return [shown, text !== shown];
}

function PlanText({ plan }: { plan: PlanLine }) {
  const { t } = useTranslation();
  if (plan.state === "refused") return <span className="cr-plan bad" title={plan.text}>{plan.text}</span>;
  if (plan.state !== "ok" || plan.fit === "fits") return null;
  const text = plan.fit === "with_offload" ? t("create.withOffload") : t("create.doesNotFit");
  return <span className={`cr-plan${plan.fit === "does_not_fit" ? " bad" : ""}`} title={text}>{text}</span>;
}

function ModeRow() {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const factor = useCreate((s) => s.factor);
  const extendAspect = useCreate((s) => s.extendAspect);
  const set = useCreate((s) => s.set);
  const setMode = useCreate((s) => s.setMode);
  const setExtendAspect = useCreate((s) => s.setExtendAspect);
  const leave = <button type="button" className="cr-icon" title={t("create.leave")} aria-label={t("create.leave")} onClick={() => setMode(null)}><X size={16} /></button>;
  return (
    <div className={`cr-ctx${mode ? " on" : ""}`} inert={!mode}>
      {mode === "upscale" && (
        <div className="cr-cx">
          <b>{t("create.operation.upscale")}</b>
          <span className="cr-seg">
            <button type="button" className="on" aria-pressed="true">{t("create.fast")}</button>
            <button type="button" disabled title={t("create.soon")}>{t("create.redraw")}</button>
          </span>
          <span className="cr-seg">
            {([2, 4] as const).map((value) => (
              <button key={value} type="button" className={factor === value ? "on" : ""} aria-pressed={factor === value} onClick={() => set({ factor: value })}>×{value}</button>
            ))}
          </span>
          <button type="button" className="cr-chip cr-small" disabled title={t("create.soon")}>{t("create.upscaler")}<ChevronDown size={14} /></button>
          <span className="cr-grow" />
          {leave}
        </div>
      )}
      {mode === "extend" && (
        <div className="cr-cx">
          <b>{t("create.operation.extend")}</b>
          <span className="cr-seg">
            {EXTEND_ASPECTS.map((value) => (
              <button key={value} type="button" className={extendAspect === value ? "on" : ""} aria-pressed={extendAspect === value} onClick={() => setExtendAspect(value)}>
                {value === "all" ? t("create.allSides") : value}
              </button>
            ))}
          </span>
          <span className="cr-grow" />
          {leave}
        </div>
      )}
    </div>
  );
}

export default function Composer({ model, task, busy, busyPct }: { model: ModelCard | undefined; task: TaskView | null; busy: boolean; busyPct: number | null }) {
  const { t } = useTranslation();
  const prompt = useCreate((s) => s.prompt);
  const modePrompt = useCreate((s) => s.modePrompt);
  const mode = useCreate((s) => s.mode);
  const aspect = useCreate((s) => s.aspect);
  const count = useCreate((s) => s.count);
  const sides = useCreate((s) => s.sides);
  const plan = useCreate((s) => s.plan);
  const submitting = useCreate((s) => s.submitting);
  const submitError = useCreate((s) => s.submitError);
  const panelOpen = useCreate((s) => s.panelOpen);
  const set = useCreate((s) => s.set);
  const press = useCreate((s) => s.press);
  const setMode = useCreate((s) => s.setMode);
  const box = useRef<HTMLTextAreaElement>(null);
  const [shaking, setShaking] = useState(false);
  useEffect(() => {
    if (takePromptFocus()) box.current?.focus();
  }, []);
  useEffect(() => {
    if (mode) box.current?.focus();
  }, [mode]);
  const size = model ? sizeFor(model, aspect) : null;
  useSections((s) => s.revision);
  const sent = model && prompt.trim() ? contributed({ model: model.id, prompt: prompt.trim() }, model).prompt ?? prompt : prompt;
  const again = sameAsTask(task, { prompt: sent, model: model?.id ?? null, count, size });
  const label = t(LABEL_KEYS[mainLabel({ mode, busy, again })]);
  const [shown, swapping] = useSwap(label);
  const blocked = mode
    ? submitting || !model || (mode === "extend" && sides.left + sides.right + sides.top + sides.bottom === 0)
    : !model || !!model.unavailable || plan.state === "refused" || (plan.state === "ok" && plan.fit === "does_not_fit") || submitting;
  const empty = !mode && prompt.trim() === "";
  const go = () => {
    if (blocked) return;
    if (empty) {
      setShaking(true);
      box.current?.focus();
      return;
    }
    void press();
  };
  const goRef = useRef(go);
  useEffect(() => { goRef.current = go; });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('[aria-modal="true"]')) return;
      const inMode = useCreate.getState().mode;
      if (event.key === "Escape" && inMode) {
        event.preventDefault();
        setMode(null);
        return;
      }
      if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
      const onControl = event.target instanceof HTMLButtonElement || event.target instanceof HTMLAnchorElement;
      if (event.ctrlKey || event.metaKey || (inMode && !onControl)) {
        event.preventDefault();
        goRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setMode]);
  const placeholder = mode === "upscale" ? t("create.placeholderUpscale") : mode === "extend" ? t("create.placeholderExtend") : t("create.placeholder");
  return (
    <div className={`cr-composer${shaking ? " shake" : ""}${mode ? " editing" : ""}`} onAnimationEnd={(event) => { if (event.target === event.currentTarget) setShaking(false); }}>
      {busyPct != null && <div className="cr-composer-progress" style={{ width: `${busyPct}%` }} />}
      <ModeRow />
      <textarea
        ref={box}
        value={mode ? modePrompt : prompt}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(event) => set(mode ? { modePrompt: event.target.value } : { prompt: event.target.value })}
      />
      {submitError && <div className="cr-failure">{submitError}</div>}
      <div className="cr-row">
        <button type="button" className="cr-chip gh" disabled title={t("create.soon")}><ImagePlus size={16} />{t("create.reference")}</button>
        <button type="button" className="cr-chip gh" disabled title={t("create.soon")}><WandSparkles size={16} />{t("create.improve")}</button>
        <button type="button" className="cr-icon" disabled title={t("create.soon")} aria-label={t("create.dictation")}><Mic size={16} /></button>
        <div className={`cr-sum${panelOpen || mode ? " off" : ""}`} inert={panelOpen || !!mode}>
          <button type="button" className="cr-chip" title={t("create.openSettings")} aria-expanded={panelOpen} onClick={() => set({ panelOpen: true })}>
            <Box size={16} />{model?.name ?? t("create.noModel")}<span className="cr-muted mono">· {aspect} · ×{count}</span>
          </button>
        </div>
        <span className="cr-grow" />
        {!mode && <PlanText plan={plan} />}
        <button type="button" className={`cr-main${blocked || empty ? " off" : ""}`} disabled={blocked} aria-label={label} onClick={go}>
          <span className={swapping ? "sw" : ""}>{shown}</span>
        </button>
      </div>
    </div>
  );
}
