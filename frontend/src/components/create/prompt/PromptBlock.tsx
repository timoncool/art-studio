import { lazy, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { CircleHelp, Dices, Eraser, Eye, History, Library, Palette, ScanSearch, Shuffle, Tag } from "lucide-react";
import { art, type ModelCard } from "../../../lib/art";
import { useCommands } from "../../../lib/commands";
import LazyPart from "../../LazyPart";
import { useCreate } from "../createStore";
import { useStyle } from "../sections/style/store";
import AvoidRow from "./AvoidRow";
import { avoidReasonKey } from "./avoid";
import { EmptyPromptError, bundledSource, rollWithBundled, serviceSource } from "./dice";
import FaultNote from "./FaultNote";
import { countBadge, errorRange } from "./faults";
import { syntaxFix } from "../sections/style";
import { replaceWith as replace, takeBack } from "./replace";
import FrameCard from "./FrameCard";
import GuidePanel from "./GuidePanel";
import HistoryPanel from "./HistoryPanel";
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
const LATER = [
  { id: "triggers", Icon: Tag },
  { id: "describe", Icon: ScanSearch },
] as const;

/** The prompt of the Create screen: its toolbar, the box with the syntax and the suggestions, the camera card, "Avoid" and the guide. */
export default function PromptBlock({ boxRef, onFieldChange, model, mode, value, onChange, placeholder }: {
  boxRef: RefObject<HTMLTextAreaElement | null>;
  onFieldChange?: (field: HTMLTextAreaElement | null) => void;
  model: ModelCard | undefined;
  mode: boolean;
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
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
  const stylesButton = useRef<HTMLButtonElement>(null);
  const variantsButton = useRef<HTMLButtonElement>(null);
  const eyeButton = useRef<HTMLButtonElement>(null);
  const wildcardsButton = useRef<HTMLButtonElement>(null);
  const closeStyles = () => useStyle.getState().close();
  const closeVariants = () => useVariants.getState().setOpen(false);
  const closeEye = () => setEyeOpen(false);
  const closeWildcards = () => useWildcards.getState().setOpen(false);

  const diceRevision = useRef(0);
  const modelId = model?.id;
  const draftSelection = useRef<{
    text: string;
    start: number;
    end: number;
    direction: HTMLTextAreaElement["selectionDirection"];
  } | null>(null);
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
  }, [boxRef, mode, onFieldChange]);
  useLayoutEffect(() => () => {
    diceRevision.current += 1;
  }, [value, modelId, mode, boxRef]);

  const changePrompt = (text: string) => {
    diceRevision.current += 1;
    onChange(text);
  };
  const replaceAll = (text: string) => replace(boxRef.current, text, { show: true, undoable: true });
  const fromCard = (text: string) => void replace(boxRef.current, text, { show: false, undoable: false });
  const back = () => takeBack(boxRef.current);
  const clear = () => {
    setDiceError(null);
    replaceAll("");
    boxRef.current?.focus();
  };
  const roll = async () => {
    const revision = ++diceRevision.current;
    setDiceError(null);
    const examples = EXAMPLES.map((id) => t(`create.examples.${id}`));
    const current = () => boxRef.current?.value ?? "";
    const words = (problem: unknown) => (problem instanceof EmptyPromptError ? t("create.prompt.diceEmpty") : problem instanceof Error ? problem.message : String(problem));
    try {
      const rolled = await rollWithBundled(serviceSource(art.randomPrompts, i18n.language.split("-")[0], current), bundledSource(examples, current));
      if (revision !== diceRevision.current) return;
      replaceAll(rolled.text);
      if (rolled.serviceFailure !== null) setDiceError(words(rolled.serviceFailure), true);
    } catch (problem) {
      if (revision === diceRevision.current) setDiceError(words(problem));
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
    { id: "prompt.dice", label: t("create.prompt.dice"), group, run: () => void roll() },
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

  if (mode) return <PromptField boxRef={boxRef} value={value} onChange={changePrompt} placeholder={placeholder} wildcards={wildcards.names} />;
  return (
    <>
      <div className="pf-bar">
        <span className="cr-seg" role="group" aria-label={t("create.prompt.view")}>
          {(["text", "frame"] as const).map((id) => (
            <button key={id} type="button" className={view === id ? "on" : ""} aria-pressed={view === id} onClick={() => setView(id)}>
              {t(id === "text" ? "create.prompt.viewText" : "create.prompt.viewFrame")}
            </button>
          ))}
        </span>
        <span className="pf-sp" />
        <button ref={stylesButton} type="button" className={`cr-icon pf-icon-count${stylesOpen || chosenCount > 0 ? " on" : ""}`} title={t("create.prompt.styles")} aria-label={t("create.prompt.styles")} aria-expanded={stylesOpen}
          onClick={() => (stylesOpen ? closeStyles() : useStyle.getState().open())}>
          <Palette size={16} />{chosenCount > 0 && <span className="pf-count mono">{chosenCount}</span>}
        </button>
        <button ref={variantsButton} type="button" className={`cr-icon pf-icon-count${variantsOpen || fault ? " on" : ""}`} title={fault ? t("prompts.variants.faulty") : t("create.prompt.variants")} aria-label={badge ? t("prompts.variants.labelled", { total: badge }) : t("create.prompt.variants")} aria-expanded={variantsOpen}
          onClick={() => useVariants.getState().setOpen(!variantsOpen)}>
          <Shuffle size={16} />{badge && <span className="pf-count mono">{badge}</span>}
        </button>
        <CompareWords boxRef={boxRef} />
        <button ref={eyeButton} type="button" className={`cr-icon${eyeOpen ? " on" : ""}`} title={t("prompts.eye.title")} aria-label={t("prompts.eye.title")} aria-expanded={eyeOpen} onClick={() => setEyeOpen(!eyeOpen)}><Eye size={16} /></button>
        <button ref={wildcardsButton} type="button" className={`cr-icon${wildcardsOpen ? " on" : ""}`} title={t("prompts.wildcards.title")} aria-label={t("prompts.wildcards.title")} aria-expanded={wildcardsOpen}
          onClick={() => useWildcards.getState().setOpen(!wildcardsOpen)}><Library size={16} /></button>
        {LATER.map(({ id, Icon }) => {
          const name = t(`create.prompt.${id}`);
          return (
            <button key={id} type="button" className="cr-icon" disabled title={t("create.prompt.soonFor", { name })} aria-label={name}><Icon size={16} /></button>
          );
        })}
        <button ref={historyButton} type="button" className={`cr-icon${historyOpen ? " on" : ""}`} title={t("create.history.title")} aria-label={t("create.history.title")} aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}><History size={16} /></button>
        <button type="button" className="cr-icon" title={t("create.prompt.dice")} aria-label={t("create.prompt.dice")} onClick={() => void roll()}><Dices size={16} /></button>
        <button ref={guideButton} type="button" className={`cr-icon${guideOpen ? " on" : ""}`} title={t("create.prompt.guide")} aria-label={t("create.prompt.guide")} aria-expanded={guideOpen} onClick={toggleGuide}><CircleHelp size={16} /></button>
        <button type="button" className="cr-icon" title={t("create.prompt.clear")} aria-label={t("create.prompt.clear")} disabled={value === ""} onClick={clear}><Eraser size={16} /></button>
      </div>
      {view === "frame" && <FrameCard value={value} onChange={fromCard} />}
      <PromptField boxRef={boxRef} value={value} onChange={changePrompt} placeholder={placeholder} wildcards={wildcards.names} fault={fault?.field === "prompt" ? fault : null} />
      {model && <PromptBudget model={model} value={value} />}
      {fault && <FaultNote fault={fault} action={{ label: t(syntaxFix(fault.field).words.key), run: syntaxFix(fault.field).run }} />}
      {failure && <FaultNote fault={failure} what={t("prompts.problem.unchecked", { detail: failure.detail })} why={t("prompts.fix.other")} action={{ label: t("prompts.fix.recheck"), run: () => useVariants.getState().retry() }} />}
      {wildcards.failure && (
        <div className="pf-fail" role="alert">
          <span>{t("create.prompt.wildcardsFailed", { detail: wildcards.failure })}</span>
          <button type="button" className="cr-chip cr-small" onClick={wildcards.retry}>{t("create.prompt.retry")}</button>
        </div>
      )}
      {undo && (
        <div className="pf-note" role="status">
          <span>{t("create.prompt.replaced")}</span>
          <button type="button" className="cr-chip cr-small" onClick={back}>{t("create.prompt.undo")}</button>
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
      {guideOpen && <GuidePanel anchor={guideButton} model={model} onClose={closeGuide} onUse={replaceAll} />}
      {historyOpen && <HistoryPanel anchor={historyButton} onClose={() => setHistoryOpen(false)} onUse={replaceAll} />}
      {stylesOpen && <LazyPart floating onClose={closeStyles}><Picker anchor={stylesButton} onClose={closeStyles} /></LazyPart>}
      {variantsOpen && <LazyPart floating onClose={closeVariants}><VariantsPanel anchor={variantsButton} onClose={closeVariants} onUse={replaceAll} /></LazyPart>}
      {eyeOpen && <LazyPart floating onClose={closeEye}><EyePanel anchor={eyeButton} model={model} onClose={closeEye} /></LazyPart>}
      {wildcardsOpen && <LazyPart floating onClose={closeWildcards}><WildcardsPanel anchor={wildcardsButton} onClose={closeWildcards} /></LazyPart>}
    </>
  );
}
