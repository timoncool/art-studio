import { useEffect, useMemo, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Dices } from "lucide-react";
import { art, type Composed, type ModelCard, type PromptAsk, type StyleRange } from "../../../lib/art";
import { PROMPTS_CHANGED, useChanged } from "../../../lib/mcpBridge";
import { useStyle } from "../sections/style/store";
import { useCreate } from "../createStore";
import FaultNote from "./FaultNote";
import { faultOf, marked, refusesText, type Fault } from "./faults";
import { locate } from "./variantsStore";
import { syntaxFix } from "../sections/style";
import Popover from "./Popover";
import { useAway } from "./useAway";
import { useEffectivePromptRequest } from "./usePromptTools";

function Words({ text, ranges }: { text: string; ranges?: StyleRange[] }) {
  return (
    <p className="pf-final mono">
      {marked(text, ranges).map((part, at) => (part.style ? <mark key={at} className="pf-styled">{part.text}</mark> : part.text))}
    </p>
  );
}

/** The text as it will run: the prompt expanded for a seed with the styles around it, the words the styles added marked. */
export default function EyePanel({ anchor, model, onClose }: { anchor: RefObject<HTMLElement | null>; model: ModelCard | undefined; onClose: () => void }) {
  const { t } = useTranslation();
  const prompt = useCreate((s) => s.prompt);
  const chosen = useStyle((s) => s.chosen);
  const list = useStyle((s) => s.list);
  const [seed, setSeed] = useState<number | undefined>(undefined);
  const [round, setRound] = useState(0);
  const [revision, setRevision] = useState(0);
  const request = useEffectivePromptRequest(model, prompt, seed);
  const styleInputs = JSON.stringify(chosen.map((id) => {
    const style = list.find((one) => one.id === id);
    if (!style) return null;
    const guidance = style.params?.guidance;
    return [style.prompt, style.negative, typeof guidance === "number" ? Math.fround(guidance) : null];
  }));
  const context = useMemo(() => ({ request, prompt, revision, styleInputs }), [request, prompt, revision, styleInputs]);
  const [result, setResult] = useState<{ context: typeof context; round: number; shown: Composed | null; fault: Fault | null } | null>(null);
  useAway(anchor, ".pf-eye", onClose);
  useChanged(PROMPTS_CHANGED, (notice) => {
    if (notice.preview) return;
    const unchangedStyles = notice.changed === "styles" && "style" in notice && typeof notice.style === "string"
      && (!chosen.includes(notice.style) || (!notice.deleted && "composition" in notice && notice.composition === false));
    if (!unchangedStyles) setRevision((previous) => previous + 1);
    setRound((previous) => previous + 1);
  });
  useEffect(() => {
    let alive = true;
    const { request, prompt } = context;
    const ask = JSON.parse(request) as PromptAsk;
    const refused = async (problem: unknown): Promise<Fault> => {
      const fault = faultOf(problem);
      if (!refusesText(fault)) return fault;
      if (ask.prompt !== prompt && fault.position !== null) {
        // Composition uses the generation text. A position in the editor must come from the draft.
        const draft = { ...ask, prompt };
        try {
          await art.compose(draft, { automatic: true });
        } catch (problem) {
          const original = faultOf(problem);
          return refusesText(original) ? locate(draft, original).catch(faultOf) : original;
        }
        return locate(ask, { ...fault, position: null }).catch(faultOf);
      }
      return locate(ask, fault).catch(faultOf);
    };
    art.compose(ask)
      .then((made) => {
        if (!alive) return;
        setResult((previous) => {
          const prior = previous?.context === context ? previous.shown : null;
          const keepRanges = made.style_ranges === undefined && prior?.style_ranges !== undefined
            && prior.seed === made.seed && prior.prompt === made.prompt
            && (prior.negative ?? null) === (made.negative ?? null)
            && (prior.template ?? null) === (made.template ?? null)
            && JSON.stringify(prior.negative_dropped) === JSON.stringify(made.negative_dropped);
          const shown = keepRanges ? { ...made, style_ranges: prior.style_ranges } : made;
          return { context, round, shown, fault: null };
        });
      }, async (problem: unknown) => {
        const fault = await refused(problem);
        if (alive) setResult((previous) => ({
          context, round, shown: previous?.context === context ? previous.shown : null, fault,
        }));
      });
    return () => { alive = false; };
  }, [context, round]);
  const retry = () => setRound((previous) => previous + 1);
  const current = result?.context === context && result.round === round ? result : null;
  const fault = current?.fault ?? null;
  const shown = fault ? null : current?.shown;
  const ranges = shown?.style_ranges;
  return (
    <Popover anchor={anchor} className="pf-guide pf-eye" role="dialog" label={t("prompts.eye.title")} align="right" focus>
      <div className="pf-head">
        <h3>{t("prompts.eye.title")}</h3>
        <button type="button" className="cr-chip cr-small" onClick={() => setSeed(Math.floor(Math.random() * 2 ** 31))}><Dices size={14} />{t("prompts.eye.another")}</button>
      </div>
      {fault && (refusesText(fault)
        ? <FaultNote fault={fault} action={{ label: t(syntaxFix(fault.field).words.key), run: () => { onClose(); syntaxFix(fault.field).run(); } }} />
        : <FaultNote fault={fault} what={fault.code === "compose_response_invalid" ? t("prompts.eye.invalidResponse") : undefined} why={t("prompts.fix.other")} action={{ label: t("create.prompt.retry"), run: retry }} />)}
      {!fault && !shown && <p>{t("prompts.eye.loading")}</p>}
      {shown && (
        <>
          <div>
            <h4>{t("prompts.eye.prompt")}</h4>
            {shown.prompt === "" ? <p className="pf-why">{t("prompts.eye.empty")}</p> : <Words text={shown.prompt} ranges={ranges?.prompt} />}
          </div>
          {shown.negative && (
            <div>
              <h4>{t("prompts.eye.negative")}</h4>
              <Words text={shown.negative} ranges={ranges?.negative} />
            </div>
          )}
          {shown.negative_dropped && shown.negative_dropped.length > 0 && <p className="pf-why">{t("prompts.eye.dropped", { names: shown.negative_dropped.map((id) => list.find((one) => one.id === id)?.name ?? id).join(", ") })}</p>}
          {ranges && (ranges.prompt.length > 0 || ranges.negative.length > 0) && <p className="pf-why">{t("prompts.eye.marked")}</p>}
        </>
      )}
    </Popover>
  );
}
