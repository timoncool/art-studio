import { createPortal } from "react-dom";
import { lazy, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Undo2, PanelsTopLeft, CircleHelp, Dices, Eraser, Eye, History, Library, Loader2, MoreHorizontal, Palette, ScanSearch, Shuffle, Wand2 } from "lucide-react";
import { art, type ModelCard } from "../../../lib/art";
import { assistantApi, useAssistantStore } from "../../../lib/assistant";
import { useCommands } from "../../../lib/commands";
import { modalOpen } from "../../../lib/modal";
import { Tip } from "../../Hint";
import LazyPart from "../../LazyPart";
import { useCreate } from "../createStore";
import { useStyle } from "../sections/style/store";
import AvoidRow from "./AvoidRow";
import { avoidReasonKey } from "./avoid";
import { EmptyPromptError, pickExample } from "./dice";
import { currentProjectVersion } from "../../projects/current";
import FaultNote from "./FaultNote";
import { countBadge, errorRange } from "./faults";
import { syntaxFix } from "../sections/style";
import { replaceWith as replace, takeBack } from "./replace";
import FrameCard from "./FrameCard";
import GuidePanel from "./GuidePanel";
import HistoryPanel from "./HistoryPanel";
import Popover from "./Popover";
import Zones from "./IdeogramZones";
import StructuredPrompt from "./StructuredPrompt";
import { captionToText, cleanCaption, structuredCaption } from "./zones";
import { isIdeogramFamily, useZonesTrigger } from "./zonesStore";
import PromptField, { PromptBudget } from "./PromptField";
import { usePromptUi } from "./promptUi";
import { usePromptHistory } from "../../projects/historyStore";
import { usePromptTools } from "./usePromptTools";
import { useVariants } from "./variantsStore";
import CompareWords from "../sections/grid/CompareWords";
import { useWildcards } from "./wildcards";

const Picker = lazy(() => import("../sections/style/Picker"));
const EyePanel = lazy(() => import("./EyePanel"));
const VariantsPanel = lazy(() => import("./VariantsPanel"));
const WildcardsPanel = lazy(() => import("./WildcardsPanel"));

const EXAMPLES = ["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8"] as const;

/** The prompt of the Create screen: its toolbar, the box with the syntax and the suggestions, the camera card, "Avoid" and the guide. */
export default function PromptBlock({ boxRef, onFieldChange, model, mode, value, onChange, placeholder, showImprove = true, toolSlot, collapseTools = false }: {
  boxRef: RefObject<HTMLTextAreaElement | null>;
  onFieldChange?: (field: HTMLTextAreaElement | null) => void;
  model: ModelCard | undefined;
  mode: boolean;
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  showImprove?: boolean;
  toolSlot?: HTMLElement | null;
  collapseTools?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const view = usePromptUi((s) => s.view);
  const guideOpen = usePromptUi((s) => s.guideOpen);
  const diceError = usePromptUi((s) => s.diceError);
  const diceBundled = usePromptUi((s) => s.diceBundled);
  const editRefused = usePromptUi((s) => s.editRefused);
  const undo = usePromptUi((s) => s.undo);
  const historyError = usePromptHistory((s) => s.error);
  const unrecorded = usePromptHistory((s) => s.unrecorded);
  const { setView, toggleAvoid, toggleGuide, closeGuide, setDiceError } = usePromptUi.getState();
  const guideButton = useRef<HTMLButtonElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { wildcards, avoid } = usePromptTools(model, mode, value);
  const stylesOpen = useStyle((s) => s.picker);
  const chosenCount = useStyle((s) => s.chosen.length);
  const queuing = useStyle((s) => s.queuing);
  const variantsOpen = useVariants((s) => s.open);
  const badge = useVariants((s) => countBadge(s.total, s.capped, (n) => n.toLocaleString(i18n.language)));
  const fault = useVariants((s) => (s.asked?.prompt === value ? s.fault : null));
  const failure = useVariants((s) => (s.asked?.prompt === value ? s.failure : null));
  const wildcardsOpen = useWildcards((s) => s.open);
  const [eyeOpen, setEyeOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [aiBusy, setAiBusy] = useState<"improve" | "describe" | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const describeFile = useRef<HTMLInputElement>(null);
  const stylesButton = useRef<HTMLButtonElement>(null);
  const variantsButton = useRef<HTMLButtonElement>(null);
  const eyeButton = useRef<HTMLButtonElement>(null);
  const wildcardsButton = useRef<HTMLButtonElement>(null);
  const moreBox = useRef<HTMLSpanElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const hasSyntax = /\{[^}]*\||__[a-zA-Z0-9/_-]+__/.test(value);
  const showEye = !collapseTools && (chosenCount > 0 || eyeOpen || hasSyntax);
  const showVariants = !collapseTools && (variantsOpen || !!fault || Boolean(badge) || hasSyntax);
  useEffect(() => {
    if (!moreOpen) return;
    const away = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!moreBox.current?.contains(target) && !target?.closest(".pf-more-pop")) setMoreOpen(false);
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented && !modalOpen()) {
        event.preventDefault();
        setMoreOpen(false);
        moreButton.current?.focus();
      }
    };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [moreOpen]);
  const closeStyles = () => useStyle.getState().close();
  const closeVariants = () => useVariants.getState().setOpen(false);
  const closeEye = () => setEyeOpen(false);
  const closeWildcards = () => useWildcards.getState().setOpen(false);

  const promptRevision = useRef(0);
  const rolling = useRef(false);
  const [diceBusy, setDiceBusy] = useState(false);
  const lastExample = useRef<string | null>(null);
  const modelId = model?.id;
  const draftSelection = useRef<{
    text: string;
    start: number;
    end: number;
    direction: HTMLTextAreaElement["selectionDirection"];
  } | null>(null);
  const structured = model && isIdeogramFamily(model.family) ? structuredCaption(value) : null;
  const structuredActive = structured !== null;
  useLayoutEffect(() => {
    const field = boxRef.current;
    if (!field) return;
    const saved = draftSelection.current;
    if (!mode && saved?.text === field.value) field.setSelectionRange(saved.start, saved.end, saved.direction);
    onFieldChange?.(field);
    return () => {
      if (!mode) {
        draftSelection.current = {
          text: field.value, start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection,
        };
      }
      onFieldChange?.(null);
    };
  }, [boxRef, mode, onFieldChange, structuredActive]);
  useLayoutEffect(() => () => {
    promptRevision.current += 1;
  }, [value, modelId, mode, boxRef]);
  const changePrompt = (text: string) => {
    promptRevision.current += 1;
    onChange(text);
  };
  const replaceAll = (text: string) => {
    const box = boxRef.current;
    if (box?.isConnected) return replace(box, text, { show: true, undoable: true });
    const before = value;
    changePrompt(text);
    const ui = usePromptUi.getState();
    ui.setEditRefused(false);
    if (before.trim() !== "" && before !== text) ui.offerUndo(before);
    return true;
  };
  const fromCard = (text: string) => {
    const box = boxRef.current;
    if (box?.isConnected) void replace(box, text, { show: false, undoable: false });
    else changePrompt(text);
  };
  const back = () => {
    const box = boxRef.current;
    if (box?.isConnected) { takeBack(box); return; }
    const { undo, dropUndo } = usePromptUi.getState();
    if (!undo) return;
    changePrompt(undo.text);
    dropUndo();
  };
  const clear = () => {
    setDiceError(null);
    replaceAll("");
    boxRef.current?.focus();
  };
  const roll = async () => {
    if (rolling.current) return;
    if (isIdeogramFamily(model?.family) && !structured && /^\s*\{\s*"/.test(value)) {
      setDiceError(t("assistant.checkScene"));
      return;
    }
    rolling.current = true;
    setDiceBusy(true);
    const revision = ++promptRevision.current;
    const project = currentProjectVersion();
    const fresh = () => revision === promptRevision.current && project === currentProjectVersion();
    setDiceError(null);
    const current = structured ? structured.high_level_description ?? "" : value;
    const apply = (example: string | null) => {
      if (!example) return;
      const next = structured ? JSON.stringify({ ...structured, high_level_description: example }) : example;
      if (replaceAll(next)) lastExample.current = example;
    };
    const words = (problem: unknown) => (problem instanceof EmptyPromptError ? t("create.prompt.diceEmpty") : problem instanceof Error ? problem.message : String(problem));
    try {
      let choice: string | null;
      try {
        const { prompts } = await art.promptExamples();
        if (!fresh()) return;
        choice = pickExample(prompts, current, lastExample.current);
      } catch (problem) {
        if (!fresh()) return;
        const examples = EXAMPLES.map(id => t(`create.examples.${id}`));
        choice = pickExample(examples, current, lastExample.current);
        apply(choice);
        setDiceError(words(problem), true);
        return;
      }
      apply(choice);
    } finally {
      rolling.current = false;
      setDiceBusy(false);
    }
  };

  useEffect(() => {
    if (mode) closeGuide();
  }, [mode, closeGuide]);

  const faultAsk = usePromptUi((s) => s.faultAsk);
  const seenAsk = useRef(faultAsk);
  useEffect(() => {
    if (faultAsk === seenAsk.current) return;
    seenAsk.current = faultAsk;
    const box = boxRef.current;
    if (!box) return;
    box.focus();
    const range = fault?.field === "prompt" ? errorRange(box.value, fault.position) : null;
    if (range) box.setSelectionRange(range[0], range[1]);
  }, [faultAsk, fault, boxRef]);

  const group = t("create.prompt.group");
  useCommands("prompt", mode ? [] : [
    { id: "prompt.clear", label: t("create.prompt.clear"), group, run: clear },
    { id: "prompt.dice", label: t("create.prompt.dice"), group, disabled: diceBusy, run: () => void roll() },
    { id: "prompt.guide", label: t("create.prompt.guide"), group, run: toggleGuide },
    { id: "prompt.history", label: t("create.history.title"), group, run: () => setHistoryOpen(true) },
    {
      id: "prompt.avoid", group, run: toggleAvoid, disabled: !avoid.usable,
      label: avoid.usable ? t("create.prompt.avoid") : `${t("create.prompt.avoid")}: ${t(avoidReasonKey[avoid.reason])}`,
    },
    { id: "prompt.view.text", label: t("create.prompt.viewText"), group, run: () => setView("text") },
    { id: "prompt.view.frame", label: t("create.prompt.viewFrame"), group, run: () => setView("frame") },
    { id: "prompt.styles", label: t("prompts.cmd.styles"), group, run: () => useStyle.getState().open() },
    { id: "prompt.styles.clear", label: t("prompts.cmd.stylesClear"), group, disabled: chosenCount === 0, run: () => useStyle.getState().clear() },
    {
      id: "prompt.styles.render", label: t("prompts.cmd.stylesRender"), group, disabled: !model || queuing,
      run: () => {
        if (model) void useStyle.getState().render(model.id, false, () => useCreate.getState().modelId);
      },
    },
    { id: "prompt.variants", label: t("prompts.cmd.variants"), group, run: () => useVariants.getState().setOpen(true) },
    { id: "prompt.eye", label: t("prompts.cmd.eye"), group, run: () => setEyeOpen(true) },
    { id: "prompt.wildcards", label: t("prompts.cmd.wildcards"), group, run: () => useWildcards.getState().setOpen(true) },
    { id: "prompt.wildcards.new", label: t("prompts.cmd.wildcardsNew"), group, run: () => { useWildcards.getState().setOpen(true); useWildcards.getState().create(); } },
  ]);

  const runAiAction = async (kind: "improve" | "describe", imageDataUrl?: string) => {
    if (aiBusy) return;
    const source = kind === "describe" ? value : structured ? (structured.high_level_description?.trim() || captionToText(structured)) : value;
    if (kind !== "describe" && !source.trim()) return;
    setAiError(null);
    const revision = ++promptRevision.current;
    setAiBusy(kind);
    try {
      const res = await assistantApi.action({ action: kind, text: source, image_data_url: imageDataUrl });
      if (revision !== promptRevision.current) return;
      if (res.text.trim()) {
        if (structured) replaceAll(JSON.stringify(cleanCaption({ ...structured, high_level_description: res.text.trim() })));
        else replaceAll(res.text.trim());
      }
    } catch (err) {
      if (revision === promptRevision.current) setAiError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiBusy(null);
    }
  };
  const onDescribeFile = (file: File | undefined) => {
    if (!file) return;
    const revision = promptRevision.current;
    const reader = new FileReader();
    reader.onload = () => {
      if (revision !== promptRevision.current) return;
      if (typeof reader.result === "string") void runAiAction("describe", reader.result);
    };
    reader.readAsDataURL(file);
  };

  if (mode) return <PromptField boxRef={boxRef} value={value} onChange={changePrompt} placeholder={placeholder} wildcards={wildcards.names} />;
  const tools = (
      <div className="pf-bar">
        {model && isIdeogramFamily(model.family) &&
          <Zones model={model} value={value} apply={replaceAll} showTrigger={!structuredActive} />}
        {!collapseTools && !structuredActive && (toolSlot ? (
          <Tip text={t(view === "text" ? "create.prompt.viewFrame" : "create.prompt.viewText")}>
            <button type="button" className={`cr-icon${view === "frame" ? " on" : ""}`} aria-pressed={view === "frame"}
              aria-label={t(view === "text" ? "create.prompt.viewFrame" : "create.prompt.viewText")}
              onClick={() => setView(view === "frame" ? "text" : "frame")}><PanelsTopLeft size={16} /></button>
          </Tip>
        ) : <span className="cr-seg" role="group" aria-label={t("create.prompt.view")}>
          {(["text", "frame"] as const).map((id) => (
            <button key={id} type="button" className={view === id ? "on" : ""} aria-pressed={view === id} onClick={() => setView(id)}>
              {t(id === "text" ? "create.prompt.viewText" : "create.prompt.viewFrame")}
            </button>
          ))}
        </span>)}
        {!collapseTools && <Tip text={t("create.prompt.styles")}>
          <button ref={stylesButton} type="button" className={`cr-icon pf-icon-count${stylesOpen || chosenCount > 0 ? " on" : ""}`} aria-label={t("create.prompt.styles")} aria-expanded={stylesOpen}
            onClick={() => (stylesOpen ? closeStyles() : useStyle.getState().open())}>
            <Palette size={16} />{chosenCount > 0 && <span className="pf-count mono">{chosenCount}</span>}
          </button>
        </Tip>}
        {showVariants && (
          <Tip text={fault ? t("prompts.variants.faulty") : t("create.prompt.variants")}>
            <button ref={variantsButton} type="button" className={`cr-icon pf-icon-count${variantsOpen || fault ? " on" : ""}`} aria-label={badge ? t("prompts.variants.labelled", { total: badge }) : t("create.prompt.variants")} aria-expanded={variantsOpen}
              onClick={() => useVariants.getState().setOpen(!variantsOpen)}>
              <Shuffle size={16} />{badge && <span className="pf-count mono">{badge}</span>}
            </button>
          </Tip>
        )}
        {showEye && (
          <Tip text={t("prompts.eye.title")}>
            <button ref={eyeButton} type="button" className={`cr-icon${eyeOpen ? " on" : ""}`} aria-label={t("prompts.eye.title")} aria-expanded={eyeOpen} onClick={() => setEyeOpen(!eyeOpen)}><Eye size={16} /></button>
          </Tip>
        )}
        <input ref={describeFile} type="file" accept="image/*" className="hidden" onChange={(e) => { onDescribeFile(e.target.files?.[0]); e.target.value = ""; }} />
        {showImprove && (
          <Tip text={t("assistant.improvePrompt")}>
            <button type="button" className={`cr-icon${aiBusy === "improve" ? " on" : ""}`} disabled={aiBusy !== null || !value.trim()}
              aria-label={t("assistant.improvePrompt")} onClick={() => void runAiAction("improve")}>
              {aiBusy === "improve" ? <Loader2 size={16} className="animate-spin" /> : <Wand2 size={16} />}
            </button>
          </Tip>
        )}
        {!collapseTools && <><Tip text={t("create.prompt.undo")}>
          <button type="button" className={`cr-icon${undo ? " on" : ""}`} disabled={!undo} aria-label={t("create.prompt.undo")} onClick={back}><Undo2 size={16} /></button>
        </Tip>
        <Tip text={t("create.history.title")}>
          <button ref={historyButton} type="button" className={`cr-icon${historyOpen ? " on" : ""}`} aria-label={t("create.history.title")} aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}><History size={16} /></button>
        </Tip></>}
        <span className="cr-more" ref={moreBox}>
          <Tip text={t("create.prompt.moreTools")}>
            <button ref={moreButton} type="button" className={`cr-icon${moreOpen || wildcardsOpen || guideOpen ? " on" : ""}`} aria-label={t("create.prompt.moreTools")} aria-haspopup="menu" aria-expanded={moreOpen}
              onClick={() => setMoreOpen((was) => !was)}>
              <MoreHorizontal size={16} />
            </button>
          </Tip>
          {moreOpen && (
            <Popover anchor={moreButton} className="pf-list pf-more-pop" role="menu" label={t("create.prompt.moreTools")} align="right">
              <div className="cr-menu" style={{ position: "static", border: 0, boxShadow: "none", padding: 0, background: "transparent" }}>
                {collapseTools && <>
                  {!structuredActive && <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); setView(view === "frame" ? "text" : "frame"); }}>
                    <PanelsTopLeft size={15} />{t(view === "text" ? "create.prompt.viewFrame" : "create.prompt.viewText")}
                  </button>}
                  <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); useStyle.getState().open(); }}>
                    <Palette size={15} />{t("create.prompt.styles")}
                  </button>
                  <button type="button" role="menuitem" disabled={!undo} onClick={() => { setMoreOpen(false); back(); }}>
                    <Undo2 size={15} />{t("create.prompt.undo")}
                  </button>
                  <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); setHistoryOpen(true); }}>
                    <History size={15} />{t("create.history.title")}
                  </button>
                </>}
                {!showVariants && (
                  <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); useVariants.getState().setOpen(!variantsOpen); }}>
                    <Shuffle size={15} />{t("create.prompt.variants")}
                  </button>
                )}
                {!showEye && (
                  <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); setEyeOpen(!eyeOpen); }}>
                    <Eye size={15} />{t("prompts.eye.title")}
                  </button>
                )}
                <button ref={wildcardsButton} type="button" role="menuitem" onClick={() => { setMoreOpen(false); useWildcards.getState().setOpen(!wildcardsOpen); }}>
                  <Library size={15} />{t("prompts.wildcards.title")}
                </button>
                <button type="button" role="menuitem" disabled={aiBusy !== null} onClick={() => { setMoreOpen(false); describeFile.current?.click(); }}>
                  <ScanSearch size={15} />{t("create.prompt.describe")}
                </button>
                <div className="pf-more-inline">
                  <CompareWords boxRef={boxRef} />
                  <button ref={guideButton} type="button" role="menuitem" onClick={() => { setMoreOpen(false); toggleGuide(); }}>
                    <CircleHelp size={15} />{t("create.prompt.guide")}
                  </button>
                </div>
              </div>
            </Popover>
          )}
        </span>
      </div>
  );
  return (
    <>
      {toolSlot ? createPortal(tools, toolSlot) : tools}
      <div className="pf-rail">
        <Tip text={t("create.prompt.clear")}>
          <button type="button" className="cr-icon" aria-label={t("create.prompt.clear")} disabled={value === ""} onClick={clear}><Eraser size={16} /></button>
        </Tip>
        <Tip text={t("create.prompt.diceHint")}>
          <button type="button" className="cr-icon" aria-label={t("create.prompt.dice")} aria-description={t("create.prompt.diceHint")}
            aria-disabled={diceBusy} aria-busy={diceBusy} onClick={() => void roll()}>
            {diceBusy ? <Loader2 className="motion-safe:animate-spin" size={16} /> : <Dices size={16} />}
          </button>
        </Tip>
      </div>
      {view === "frame" && !structured && <FrameCard value={value} onChange={fromCard} />}
      {structured && model ? (
        <StructuredPrompt
          caption={structured}
          onChange={changePrompt}
          onPlain={() => replaceAll(captionToText(structured))}
          onEdit={(index) => useZonesTrigger.getState().requestOpen(index)}
        />
      ) : (
        <PromptField boxRef={boxRef} value={value} onChange={changePrompt} placeholder={placeholder} wildcards={wildcards.names} fault={fault?.field === "prompt" ? fault : null} />
      )}
      {model && <PromptBudget model={model} value={value} />}
      {fault && <FaultNote fault={fault} action={{ label: t(syntaxFix(fault.field).words.key), run: syntaxFix(fault.field).run }} />}
      {failure && <FaultNote fault={failure} what={t("prompts.problem.unchecked", { detail: failure.detail })} why={t("prompts.fix.other")} action={{ label: t("prompts.fix.recheck"), run: () => useVariants.getState().retry() }} />}
      {wildcards.failure && (
        <div className="pf-fail" role="alert">
          <span>{t("create.prompt.wildcardsFailed", { detail: wildcards.failure })}</span>
          <button type="button" className="cr-chip cr-small" onClick={wildcards.retry}>{t("create.prompt.retry")}</button>
        </div>
      )}
      {aiError && (
        <div className="pf-fail" role="alert">
          <span>{aiError}</span>
          <button type="button" className="cr-chip cr-small" onClick={() => { setAiError(null); useAssistantStore.getState().setOpen(true); }}>{t("assistant.title")}</button>
        </div>
      )}
      {diceError && (
        <div className="pf-fail" role="alert">
          <span>{t(diceBundled ? "create.prompt.diceBundled" : "create.prompt.diceFailed", { detail: diceError })}</span>
          <button type="button" className="cr-chip cr-small" onClick={() => void roll()}>{t("create.prompt.retry")}</button>
        </div>
      )}
      {editRefused && <div className="pf-fail" role="alert"><span>{t("create.prompt.editRefused")}</span></div>}
      {historyError && (
        <div className="pf-fail" role="alert">
          <span>{t("create.history.unread", { detail: historyError })}</span>
          <button type="button" className="cr-chip cr-small" onClick={() => void usePromptHistory.getState().refresh()}>{t("create.prompt.retry")}</button>
        </div>
      )}
      {unrecorded && (
        <div className="pf-fail" role="alert">
          <span>{t("create.history.unrecorded", { detail: unrecorded })}</span>
          <button type="button" className="cr-chip cr-small" onClick={() => usePromptHistory.getState().recorded(undefined)}>{t("projects.dismiss")}</button>
        </div>
      )}
      <AvoidRow state={avoid} />
      {guideOpen && <GuidePanel anchor={moreButton} model={model} onClose={closeGuide} onUse={replaceAll} />}
      {historyOpen && <HistoryPanel anchor={collapseTools ? moreButton : historyButton} onClose={() => setHistoryOpen(false)} onUse={replaceAll} />}
      {stylesOpen && <LazyPart floating onClose={closeStyles}><Picker anchor={collapseTools ? moreButton : stylesButton} onClose={closeStyles} /></LazyPart>}
      {variantsOpen && <LazyPart floating onClose={closeVariants}><VariantsPanel anchor={showVariants ? variantsButton : moreButton} onClose={closeVariants} onUse={replaceAll} /></LazyPart>}
      {eyeOpen && <LazyPart floating onClose={closeEye}><EyePanel anchor={showEye ? eyeButton : moreButton} model={model} onClose={closeEye} /></LazyPart>}
      {wildcardsOpen && <LazyPart floating onClose={closeWildcards}><WildcardsPanel anchor={moreButton} onClose={closeWildcards} /></LazyPart>}
    </>
  );
}
