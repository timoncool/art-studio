import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Box, Maximize2, Mic, WandSparkles, X } from "lucide-react";
import type { ModelCard } from "../../lib/art";
import { EXTEND_ASPECTS, type Mode } from "./createLogic";
import { useCreate, type TaskView } from "./createStore";
import { MainButton, ProblemList, RouteLine } from "./LaunchButton";
import { useLaunch, useLaunchCommands } from "./useLaunch";
import { LaunchModeRow } from "./LaunchParts";
import { takePromptFocus } from "./promptFocus";
import { heard } from "../../lib/keyStore";
import PromptBlock from "./prompt/PromptBlock";
import ReferencesHost, { ReferenceButton } from "./sections/references/Host";
import UpscalePopover from "../upscale/UpscalePopover";
import { currentProjectId } from "../projects/current";
import { shownOf } from "./taskViews";

const PLACEHOLDER_KEYS = {
  upscale: "create.placeholderUpscale", extend: "create.placeholderExtend", vary: "create.launch.placeholderVary", refine: "create.launch.placeholderRefine",
} as const satisfies Record<NonNullable<Mode>, string>;

function ModeRow() {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const extendAspect = useCreate((s) => s.extendAspect);
  const setMode = useCreate((s) => s.setMode);
  const setExtendAspect = useCreate((s) => s.setExtendAspect);
  const leave = <button type="button" className="cr-icon" title={t("create.leave")} aria-label={t("create.leave")} onClick={() => setMode(null)}><X size={16} /></button>;
  return (
    <div className={`cr-ctx${mode ? " on" : ""}`} inert={!mode}>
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
      <LaunchModeRow leave={leave} />
    </div>
  );
}

type ResultUpscaleProps = Omit<ComponentProps<typeof UpscalePopover>, "onSubmit">;

function ResultUpscale(props: ResultUpscaleProps) {
  const [project] = useState(currentProjectId);
  return <UpscalePopover {...props}
    onSubmit={(request, size, ahead) => useCreate.getState().queueUpscale(request, size, project, ahead)} />;
}

export default function Composer({ model, task, busy, busyPct }: { model: ModelCard | undefined; task: TaskView | null; busy: boolean; busyPct: number | null }) {
  const { t } = useTranslation();
  const prompt = useCreate((s) => s.prompt);
  const modePrompt = useCreate((s) => s.modePrompt);
  const mode = useCreate((s) => s.mode);
  const factor = useCreate((s) => s.factor);
  const upscaleRestore = useCreate((s) => s.upscaleRestore);
  const aspect = useCreate((s) => s.aspect);
  const exactSize = useCreate((s) => s.exactSize);
  const count = useCreate((s) => s.count);
  const submitError = useCreate((s) => s.submitError);
  const panelOpen = useCreate((s) => s.panelOpen);
  const set = useCreate((s) => s.set);
  const setMode = useCreate((s) => s.setMode);
  const box = useRef<HTMLTextAreaElement>(null);
  const [shaking, setShaking] = useState(false);
  const [upscale, setUpscale] = useState<{ workId: string; project: string | null } | null>(null);
  const upscaleButton = useRef<HTMLButtonElement>(null);
  const shown = useCreate((s) => {
    const { unit } = shownOf(s);
    return unit?.status === "done" ? unit.work : null;
  });
  const models = useCreate((s) => s.models);
  const refiners = models.filter((card) =>
    card.place === "local" && !card.unavailable && card.caps.refine && !card.caps.required_mask &&
    !card.caps.required_reference && (card.caps.max_refine_strength ?? 1) > 0,
  ).map((card) => ({ id: card.id, name: card.name, maxStrength: card.caps.max_refine_strength ?? 1 }));
  const closeUpscale = () => {
    setUpscale(null);
    requestAnimationFrame(() => (upscaleButton.current ?? box.current)?.focus());
  };
  useEffect(() => {
    if (takePromptFocus()) box.current?.focus();
  }, []);
  useEffect(() => {
    if (mode && mode !== "upscale") box.current?.focus();
  }, [mode]);
  const launch = useLaunch({ model, task, busy, focusPrompt: () => box.current?.focus(), shake: () => setShaking(true) });
  useLaunchCommands(launch);
  const launchRef = useRef(launch);
  useEffect(() => { launchRef.current = launch; });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || document.querySelector('[aria-modal="true"]')) return;
      const { go, context, cancelContext } = launchRef.current;
      const inMode = useCreate.getState().mode;
      if (event.key === "Escape" && cancelContext) {
        event.preventDefault();
        cancelContext();
        return;
      }
      if (event.key === "Escape" && inMode && !context) {
        event.preventDefault();
        setMode(null);
        return;
      }
      const ahead = heard(event, "create-first");
      if (ahead || heard(event, "create-go") || heard(event, "prompt-create")) {
        event.preventDefault();
        go({ ahead });
        return;
      }
      if (event.key !== "Enter" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const onControl = event.target instanceof HTMLButtonElement || event.target instanceof HTMLAnchorElement;
      if (context ? event.target === box.current : inMode && !onControl) {
        event.preventDefault();
        go({ ahead: false });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setMode]);
  if (mode === "upscale" && shown && !launch.context) {
    const restore = upscaleRestore?.workId === shown ? upscaleRestore : undefined;
    const dialogKey = restore ? JSON.stringify(restore) : shown;
    return <ResultUpscale key={dialogKey} workId={shown} models={refiners} initialModel={model?.id} initialFactor={factor} restore={restore}
      onClose={() => {
        setMode(null);
        requestAnimationFrame(() => (upscaleButton.current ?? box.current)?.focus());
      }} />;
  }
  const formMode = launch.context ? null : mode;
  const placeholder = t(formMode ? PLACEHOLDER_KEYS[formMode] : "create.placeholder");
  return (
    <div className={`cr-composer${shaking ? " shake" : ""}${formMode ? " editing" : ""}`} onAnimationEnd={(event) => { if (event.target === event.currentTarget) setShaking(false); }}>
      {busyPct != null && <div className="cr-composer-clip"><div className="cr-composer-progress" style={{ width: `${busyPct}%` }} /></div>}
      {!launch.context && <ModeRow />}
      <PromptBlock
        boxRef={box}
        model={model}
        mode={!!formMode}
        value={formMode ? modePrompt : prompt}
        placeholder={placeholder}
        onChange={(text) => set(formMode ? { modePrompt: text } : { prompt: text })}
      />
      <ReferencesHost box={box} model={model} />
      {(launch.context ? launch.contextError : submitError) && <div className="cr-failure" role="alert">
        {launch.context ? launch.contextError : submitError}
      </div>}
      <ProblemList launch={launch} />
      <div className="cr-row cr-launch-row">
        <div className="cr-prompt-actions">
          <ReferenceButton />
          {shown && !mode && !launch.context && (
            <button ref={upscaleButton} type="button" className="cr-chip" aria-haspopup="dialog" aria-expanded={upscale !== null}
              onClick={() => setUpscale({ workId: shown, project: currentProjectId() })}>
              <Maximize2 size={16} aria-hidden="true" />{t("create.upscale")}
            </button>
          )}
          <button type="button" className="cr-chip gh" disabled title={t("create.soon")}><WandSparkles size={16} />{t("create.improve")}</button>
          <button type="button" className="cr-icon" disabled title={t("create.soon")} aria-label={t("create.dictation")}><Mic size={16} /></button>
        </div>
        <div className={`cr-sum${panelOpen || formMode ? " off" : ""}`} inert={panelOpen || !!formMode}>
          <button type="button" className="cr-chip" title={t("create.openSettings")} aria-expanded={panelOpen} onClick={() => set({ panelOpen: true })}>
            <Box size={16} aria-hidden="true" />
            <span>{model?.name ?? t("create.noModel")}</span>
            {!launch.context && <span className="cr-muted mono">· {exactSize ? `${exactSize.width}×${exactSize.height}` : aspect} · ×{count}</span>}
          </button>
        </div>
        <MainButton launch={launch} />
        {launch.cancelContext && <button type="button" className="cr-chip" onClick={launch.cancelContext}>{t("common.cancel")}</button>}
      </div>
      {!launch.context && <RouteLine model={model} busy={busy} />}
      {upscale && (
        <UpscalePopover key={upscale.workId} workId={upscale.workId} models={refiners} initialModel={model?.id}
          onSubmit={(request, size, ahead) => useCreate.getState().queueUpscale(request, size, upscale.project, ahead)}
          onClose={closeUpscale} />
      )}
    </div>
  );
}
