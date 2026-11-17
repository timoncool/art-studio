import { useEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { CircleHelp, Dices, Eraser, History, Palette, ScanSearch, Shuffle, Tag } from "lucide-react";
import { art, type ModelCard } from "../../../lib/art";
import { useCommands } from "../../../lib/commands";
import AvoidRow from "./AvoidRow";
import { avoidState } from "./avoid";
import { EmptyPromptError, bundledSource, rollWithBundled, serviceSource } from "./dice";
import { useWildcardNames } from "./wildcardNames";
import { replaceWith as replace, takeBack } from "./replace";
import FrameCard from "./FrameCard";
import GuidePanel from "./GuidePanel";
import PromptField from "./PromptField";
import { usePromptUi } from "./promptUi";

const EXAMPLES = ["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8"] as const;
const LATER = [
  { id: "styles", Icon: Palette },
  { id: "variants", Icon: Shuffle },
  { id: "triggers", Icon: Tag },
  { id: "describe", Icon: ScanSearch },
  { id: "history", Icon: History },
] as const;

/** The prompt of the Create screen: its toolbar, the box with the syntax and the suggestions, the camera card, "Avoid" and the guide. */
export default function PromptBlock({ boxRef, model, mode, value, onChange, placeholder }: {
  boxRef: RefObject<HTMLTextAreaElement | null>;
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
  const wildcards = useWildcardNames();
  const editRefused = usePromptUi((s) => s.editRefused);
  const undo = usePromptUi((s) => s.undo);
  const { setView, toggleAvoid, toggleGuide, closeGuide, setDiceError } = usePromptUi.getState();
  const guideButton = useRef<HTMLButtonElement>(null);
  const avoid = avoidState(model);

  const replaceAll = (text: string) => replace(boxRef.current, text, { show: true, undoable: true });
  const fromCard = (text: string) => void replace(boxRef.current, text, { show: false, undoable: false });
  const back = () => takeBack(boxRef.current);
  const clear = () => {
    setDiceError(null);
    replaceAll("");
    boxRef.current?.focus();
  };
  const roll = async () => {
    setDiceError(null);
    const examples = EXAMPLES.map((id) => t(`create.examples.${id}`));
    const current = () => boxRef.current?.value ?? "";
    const words = (problem: unknown) => (problem instanceof EmptyPromptError ? t("create.prompt.diceEmpty") : problem instanceof Error ? problem.message : String(problem));
    try {
      const rolled = await rollWithBundled(serviceSource(art.randomPrompts, i18n.language.split("-")[0], current), bundledSource(examples, current));
      replaceAll(rolled.text);
      if (rolled.serviceFailure !== null) setDiceError(words(rolled.serviceFailure), true);
    } catch (problem) {
      setDiceError(words(problem));
    }
  };

  useEffect(() => {
    if (mode) closeGuide();
  }, [mode, closeGuide]);

  const group = t("create.prompt.group");
  useCommands("prompt", mode ? [] : [
    { id: "prompt.clear", label: t("create.prompt.clear"), group, run: clear },
    { id: "prompt.dice", label: t("create.prompt.dice"), group, run: () => void roll() },
    { id: "prompt.guide", label: t("create.prompt.guide"), group, run: toggleGuide },
    {
      id: "prompt.avoid", group, run: toggleAvoid, disabled: !avoid.usable,
      label: avoid.usable ? t("create.prompt.avoid") : `${t("create.prompt.avoid")}: ${t(avoid.reason === "noModel" ? "create.prompt.avoidNoModel" : "create.prompt.avoidUnused")}`,
    },
    { id: "prompt.view.text", label: t("create.prompt.viewText"), group, run: () => setView("text") },
    { id: "prompt.view.frame", label: t("create.prompt.viewFrame"), group, run: () => setView("frame") },
  ]);

  if (mode) return <PromptField boxRef={boxRef} value={value} onChange={onChange} placeholder={placeholder} wildcards={wildcards.names} />;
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
        {LATER.map(({ id, Icon }) => {
          const name = t(`create.prompt.${id}`);
          return (
            <button key={id} type="button" className="cr-icon" disabled title={t("create.prompt.soonFor", { name })} aria-label={name}><Icon size={16} /></button>
          );
        })}
        <button type="button" className="cr-icon" title={t("create.prompt.dice")} aria-label={t("create.prompt.dice")} onClick={() => void roll()}><Dices size={16} /></button>
        <button ref={guideButton} type="button" className={`cr-icon${guideOpen ? " on" : ""}`} title={t("create.prompt.guide")} aria-label={t("create.prompt.guide")} aria-expanded={guideOpen} onClick={toggleGuide}><CircleHelp size={16} /></button>
        <button type="button" className="cr-icon" title={t("create.prompt.clear")} aria-label={t("create.prompt.clear")} disabled={value === ""} onClick={clear}><Eraser size={16} /></button>
      </div>
      {view === "frame" && <FrameCard value={value} onChange={fromCard} />}
      <PromptField boxRef={boxRef} value={value} onChange={onChange} placeholder={placeholder} wildcards={wildcards.names} />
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
      <AvoidRow model={model} />
      {guideOpen && <GuidePanel anchor={guideButton} model={model} onClose={closeGuide} onUse={replaceAll} />}
    </>
  );
}
