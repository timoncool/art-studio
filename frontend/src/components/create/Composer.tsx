import { modelLabel } from "./modelLabel";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import QuickSettings from "./form/QuickSettings";
import { ChevronDown, ChevronUp, Loader2, Sparkles, WandSparkles, X } from "lucide-react";
import type { ModelCard } from "../../lib/art";
import { assistantApi, useAssistantStore } from "../../lib/assistant";
import { Tip } from "../Hint";
import { EXTEND_ASPECTS, type Mode } from "./createLogic";
import { useCreate, type TaskView } from "./createStore";
import { useCanvas } from "../canvas/canvasStore";
import { neuralizeCanvas } from "./neuralize";
import { useFeed } from "./feedStore";
import { LaunchRouteLine, MainButton, ProblemList } from "./LaunchButton";
import { useLaunchEstimate } from "./launchEstimate";
import { useLaunch, useLaunchCommands } from "./useLaunch";
import { LaunchModeRow } from "./LaunchParts";
import { takePromptFocus } from "./promptFocus";
import { heard, isPaletteOpen } from "../../lib/keyStore";
import { modalOpen } from "../../lib/modal";
import PromptBlock from "./prompt/PromptBlock";
import { sceneEdit } from "./prompt/sceneEdit";
import ReferencesHost, { ReferenceButton } from "./sections/references/Host";
import VoiceMicButton from "./VoiceMicButton";
import UpscalePopover from "../upscale/UpscalePopover";
import { currentProjectId, currentProjectVersion } from "../projects/current";
import { shownOf } from "./taskViews";
import "./canvasComposer.css";

const PLACEHOLDER_KEYS = {
  upscale: "create.placeholderUpscale", extend: "create.placeholderExtend", vary: "create.launch.placeholderVary", refine: "create.launch.placeholderRefine",
} as const satisfies Record<NonNullable<Mode>, string>;

function revealIn(scrollport: HTMLElement, item: DOMRect) {
  const viewport = scrollport.getBoundingClientRect();
  const top = item.top - viewport.top - scrollport.clientTop - 4;
  const bottom = item.bottom - viewport.top - scrollport.clientTop - scrollport.clientHeight + 4;
  if (top < 0 || (bottom > 0 && item.height > scrollport.clientHeight - 8)) scrollport.scrollTop += top;
  else if (bottom > 0) scrollport.scrollTop += bottom;
}

function revealPrompt(scrollport: HTMLElement, field: HTMLTextAreaElement) {
  if (scrollport.scrollHeight <= scrollport.clientHeight) return;
  const box = field.getBoundingClientRect();
  if (box.height <= scrollport.clientHeight - 8 || field.value === "") {
    revealIn(scrollport, box);
    return;
  }

  const mirror = field.parentElement?.querySelector<HTMLElement>(".pf-back > div");
  if (!mirror) return;
  const text = document.createTreeWalker(mirror, NodeFilter.SHOW_TEXT);
  let offset = field.selectionDirection === "backward" ? field.selectionStart : field.selectionEnd;
  let node = text.nextNode() as Text | null;
  while (node && offset >= node.length) {
    const next = text.nextNode() as Text | null;
    if (!next) break;
    offset -= node.length;
    node = next;
  }
  if (!node || offset > node.length) return;
  const range = document.createRange();
  range.setStart(node, offset === node.length ? Math.max(0, offset - 1) : offset);
  range.setEnd(node, Math.min(offset + 1, node.length));
  const line = range.getBoundingClientRect();
  const lineTop = line.top - mirror.getBoundingClientRect().top;
  if (lineTop < field.scrollTop) field.scrollTop = lineTop;
  else if (lineTop + line.height > field.scrollTop + field.clientHeight) {
    field.scrollTop = lineTop + line.height - field.clientHeight;
  }
  revealIn(scrollport, new DOMRect(box.x, box.top + lineTop - field.scrollTop, box.width, line.height));
}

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
  const shortcutAhead = useRef(false);
  return (
    <div data-key-area="feed" onKeyDown={(event) => {
      if (event.defaultPrevented || event.repeat) return;
      const ahead = heard(event, "create-first");
      if (!ahead && !heard(event, "create-go")) return;
      const form = event.currentTarget.querySelector("form");
      if (!form) return;
      event.preventDefault();
      shortcutAhead.current = ahead;
      try {
        form.requestSubmit();
      } finally {
        shortcutAhead.current = false;
      }
    }}>
      <UpscalePopover {...props}
        onSubmit={(request, size, ahead) => useCreate.getState().queueUpscale(request, size, project, ahead || shortcutAhead.current)} />
    </div>
  );
}

export default function Composer({ model, task, busy, canvasEditing }: {
  model: ModelCard | undefined; task: TaskView | null; busy: boolean; busyPct?: number | null; canvasEditing?: boolean;
}) {
  const { t } = useTranslation();
  const prompt = useCreate((s) => s.prompt);
  const modePrompt = useCreate((s) => s.modePrompt);
  const mode = useCreate((s) => s.mode);
  const factor = useCreate((s) => s.factor);
  const upscaleRestore = useCreate((s) => s.upscaleRestore);
  const submitError = useCreate((s) => s.submitError);
  const panelOpen = useCreate((s) => s.panelOpen);
  const set = useCreate((s) => s.set);
  const setMode = useCreate((s) => s.setMode);
  const box = useRef<HTMLTextAreaElement>(null);
  const [field, setField] = useState<HTMLTextAreaElement | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const returnExtendFocus = useRef(false);
  const feedback = useRef<HTMLDivElement>(null);
  const launchRow = useRef<HTMLDivElement>(null);
  const [shaking, setShaking] = useState(false);
  const [improving, setImproving] = useState(false);
  const editRevision = useRef(0);
  useLayoutEffect(() => () => { editRevision.current++; }, [prompt, modePrompt, mode, model?.id]);
  const [neuralizing, setNeuralizing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const promptId = useId();
  const optionsId = useId();
  const compactEditor = canvasEditing && !mode;
  const toggleLabel = t(expanded ? "canvas.neuralize.collapsePrompt" : "canvas.neuralize.expandPrompt");
  const sending = useCreate((s) => s.submitting || s.preparingCanvas);
  const canvasKey = useCanvas((s) => ((canvasEditing !== false || neuralizing) && s.active && s.tabs[s.active] ? s.active : null));
  const editingCanvas = useCanvas((s) => !!s.active && !!s.tabs[s.active]?.busy);
  const [improveError, setImproveError] = useState<string | null>(null);
  const upscaleButton = useRef<HTMLButtonElement>(null);
  const shown = useCreate((s) => {
    const { unit } = shownOf(s);
    return unit?.status === "done" ? s.gallerySource?.source.work ?? unit.work : null;
  });
  const [toolSlot, setToolSlot] = useState<HTMLDivElement | null>(null);
  const models = useCreate((s) => s.models);
  const refiners = models.filter((card) =>
    card.place === "local" && !card.unavailable && card.caps.refine && !card.caps.required_mask &&
    !card.caps.required_reference && (card.caps.max_refine_strength ?? 1) > 0,
  ).map((card) => ({ id: card.id, name: modelLabel(card, models), maxStrength: card.caps.max_refine_strength ?? 1 }));
  useEffect(() => {
    if (takePromptFocus()) box.current?.focus();
  }, []);
  useEffect(() => {
    if (mode && mode !== "upscale") box.current?.focus();
  }, [mode]);
  useLayoutEffect(() => {
    if (!returnExtendFocus.current) return;
    returnExtendFocus.current = false;
    if (mode !== null || modalOpen() || isPaletteOpen() || useFeed.getState().context || document.querySelector('[role="menu"]')) return;
    const active = document.activeElement;
    if (active?.isConnected && active !== document.body && active !== document.documentElement && !active.closest("[hidden], [inert]")) {
      const { display, visibility } = getComputedStyle(active);
      if (display !== "none" && visibility !== "hidden" && visibility !== "collapse") return;
    }
    // PromptBlock has restored the selection before focus reveals its caret row.
    box.current?.focus({ preventScroll: true });
  }, [mode]);
  const launch = useLaunch({ model, task, busy, canvas: canvasEditing !== false || !!mode || !!upscaleRestore, focusPrompt: () => {
    const field = box.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    if (body.current) revealPrompt(body.current, field);
  }, shake: () => setShaking(true) });
  const { listOpen } = launch;
  const emptyPromptAt = launch.problems.findIndex((problem) => problem.id === "empty-prompt");
  const announced = listOpen ? launch.stops.find((problem) => problem.id === "empty-prompt") ?? launch.stops[0] : undefined;
  const showingUpscale = mode === "upscale" && shown !== null;
  useLayoutEffect(() => {
    const promptBody = body.current;
    const details = feedback.current;
    if (!promptBody || !details || !field?.isConnected) return;

    const revealFeedback = () => {
      if (details.scrollHeight <= details.clientHeight) return;
      const active = document.activeElement;
      const activeChoice = details.querySelector<HTMLElement>('.cr-ref-mention [aria-selected="true"]');
      const problems = details.querySelector<HTMLElement>(".cr-problems");
      const correction = listOpen && emptyPromptAt >= 0
        ? problems?.querySelectorAll("li")[emptyPromptAt]?.querySelector("button")
        : undefined;
      const target = active === field && activeChoice ? activeChoice
        : active instanceof HTMLElement && details.contains(active) ? active
          : correction ?? details.querySelector<HTMLElement>(".cr-failure") ?? problems;
      if (target) revealIn(details, target.getBoundingClientRect());
    };
    const revealFocusedPrompt = () => { if (field === document.activeElement) revealPrompt(promptBody, field); };
    const resize = new ResizeObserver(() => {
      revealFocusedPrompt();
      revealFeedback();
    });
    resize.observe(promptBody);
    resize.observe(details);
    resize.observe(field);
    field.addEventListener("selectionchange", revealFocusedPrompt);
    const choices = new MutationObserver(revealFeedback);
    choices.observe(details, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-selected"] });
    revealFeedback();
    return () => {
      resize.disconnect();
      choices.disconnect();
      field.removeEventListener("selectionchange", revealFocusedPrompt);
    };
  }, [emptyPromptAt, field, listOpen, submitError]);
  const estimate = useLaunchEstimate(model);
  const formulaId = useId();
  useLaunchCommands(launch);
  const goRef = useRef(launch.go);
  useEffect(() => { goRef.current = launch.go; });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || modalOpen()) return;
      const inMode = useCreate.getState().mode;
      if (event.key === "Escape" && inMode) {
        if (isPaletteOpen() || launchRow.current?.querySelector('.cr-caret[aria-expanded="true"]')) return;
        event.preventDefault();
        const active = document.activeElement;
        returnExtendFocus.current = inMode === "extend" && event.target === active && body.current?.contains(active) === true;
        setMode(null);
        return;
      }
      const ahead = heard(event, "create-first");
      if (ahead || heard(event, "create-go") || heard(event, "prompt-create")) {
        event.preventDefault();
        if (!event.repeat) goRef.current({ ahead });
        return;
      }
      if (event.key !== "Enter" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const onControl = event.target instanceof HTMLButtonElement || event.target instanceof HTMLAnchorElement;
      if (inMode && !onControl) {
        event.preventDefault();
        if (!event.repeat) goRef.current({ ahead: false });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setMode]);
  if (showingUpscale) {
    const restore = upscaleRestore?.workId === shown ? upscaleRestore : undefined;
    const dialogKey = restore ? JSON.stringify(restore) : shown;
    const refiner = refiners.find((one) => one.id === model?.id) ?? refiners[0];
    return <ResultUpscale key={dialogKey} workId={shown} models={refiners} initialModel={refiner?.id} initialFactor={factor} restore={restore}
      onClose={() => {
        setMode(null);
        requestAnimationFrame(() => (upscaleButton.current ?? box.current)?.focus());
      }} />;
  }
  const activePrompt = mode ? modePrompt : prompt;
  const runImprove = async () => {
    const scene = sceneEdit(activePrompt);
    if (improving) return;
    if (scene.invalidDocument || !scene.source.trim()) {
      setImproveError(t("assistant.checkScene"));
      return;
    }
    const revision = editRevision.current;
    const projectVersion = currentProjectVersion();
    const fresh = () => {
      const current = useCreate.getState();
      return projectVersion === currentProjectVersion() && revision === editRevision.current && current.mode === mode &&
        (mode ? current.modePrompt : current.prompt) === activePrompt;
    };
    setImproveError(null);
    setImproving(true);
    try {
      const res = await assistantApi.action({ action: "improve", text: scene.source });
      if (fresh() && (!res.text.trim() || !scene.preservesReferences(res.text))) {
        setImproveError(t("assistant.unsafeEdit"));
      } else if (fresh()) {
        const next = scene.replace(res.text);
        set(mode ? { modePrompt: next } : { prompt: next });
      }
    } catch (err) {
      if (fresh()) setImproveError(err instanceof Error ? err.message : String(err));
    } finally {
      setImproving(false);
    }
  };
  const placeholder = t(mode ? PLACEHOLDER_KEYS[mode] : "create.placeholder");
  return (
    <div data-canvas-editor={compactEditor ? (expanded ? "expanded" : "compact") : undefined} className={`cr-composer${shaking ? " shake" : ""}${mode ? " editing" : ""}`} onAnimationEnd={(event) => { if (event.target === event.currentTarget) setShaking(false); }}>
      {compactEditor && (
        <button type="button" className="cr-icon cr-prompt-toggle" aria-expanded={expanded} aria-controls={promptId + " " + optionsId}
          title={toggleLabel} aria-label={toggleLabel} onClick={() => {
            if (expanded && body.current) body.current.scrollTop = 0;
            setExpanded(value => !value);
          }}>
          {expanded ? <ChevronDown size={18} aria-hidden /> : <ChevronUp size={18} aria-hidden />}
        </button>
      )}
      <div id={promptId} ref={body} className="cr-composer-body" onFocusCapture={(event) => {
        const target = event.target;
        if (target instanceof HTMLTextAreaElement && target === box.current) {
          revealPrompt(event.currentTarget, target);
        }
      }}>
        <ModeRow />
        <PromptBlock
          boxRef={box}
          onFieldChange={setField}
          model={model}
          mode={!!mode}
          showImprove={false} toolSlot={toolSlot}
          value={activePrompt}
          placeholder={placeholder}
          onChange={(text) => set(mode ? { modePrompt: text } : { prompt: text })}
        />
      </div>
      <div ref={feedback} className="cr-composer-feedback">
        <ReferencesHost field={field} model={model} />
        {improveError && (
          <div className="cr-failure" role="alert">
            <span>{improveError}</span>{" "}
            <button type="button" className="cr-chip cr-small" onClick={() => { setImproveError(null); useAssistantStore.getState().setOpen(true); }}>{t("assistant.title")}</button>
          </div>
        )}
        {submitError && <div className="cr-failure" role="alert">{submitError}</div>}
        <ProblemList launch={{ ...launch, closeList: () => {
          if (feedback.current?.querySelector(".cr-problems")?.contains(document.activeElement)) {
            launchRow.current?.querySelector<HTMLButtonElement>(".cr-main")?.focus({ preventScroll: true });
          }
          launch.closeList();
        } }} />
      </div>
      <div className="sr-only" role="status">{announced && t(announced.words.key, announced.words.values ?? {})}</div>
      <div ref={launchRow} className="cr-row cr-launch-row">
        <div id={optionsId} className="cr-launch-options">
          <div className="cr-prompt-actions">
            <ReferenceButton />
            <Tip text={t("assistant.improvePrompt")}>
              <button type="button" className="cr-icon" aria-label={t("create.improve")} disabled={improving || !activePrompt.trim()} onClick={() => void runImprove()}>
                {improving ? <Loader2 size={16} className="animate-spin" /> : <WandSparkles size={16} />}
              </button>
            </Tip>
            <VoiceMicButton onText={(spoken) => {
              const current = useCreate.getState();
              if (current.mode !== mode) return;
              const scene = sceneEdit(mode ? current.modePrompt : current.prompt);
              if (scene.invalidDocument) {
                setImproveError(t("assistant.checkScene"));
                return;
              }
              const joined = scene.append(spoken);
              set(mode ? { modePrompt: joined } : { prompt: joined });
            }} />
            <div className="cr-tool-slot" ref={setToolSlot} />
          </div>
          <QuickSettings model={model} hidden={panelOpen || !!mode} />
        </div>
        {canvasKey && (!mode || neuralizing) && (
          <button type="button" className="cr-chip cr-neuralize" aria-busy={neuralizing} aria-disabled={sending || neuralizing || editingCanvas}
            onKeyDown={event => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); }}
            title={t(editingCanvas ? "batching.canvasBusy" : "canvas.neuralize.tip")} onClick={(event) => {
            if (sending || neuralizing || editingCanvas || event.detail > 1) return;
            setNeuralizing(true);
            void neuralizeCanvas(canvasKey).catch((error: unknown) => {
              useCreate.setState({ submitError: error instanceof Error ? error.message : String(error) });
            }).finally(() => setNeuralizing(false));
          }}>
            {neuralizing ? <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden /> : <Sparkles size={16} aria-hidden />}
            <span>{t("canvas.neuralize.action")}</span>
          </button>
        )}
        <MainButton launch={launch} formula={{ text: estimate.formula, id: formulaId }} />
      </div>
      <LaunchRouteLine current={estimate} busy={busy} formulaId={formulaId} />
    </div>
  );
}
