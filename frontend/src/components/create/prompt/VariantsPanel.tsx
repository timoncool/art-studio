import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Dices } from "lucide-react";
import FaultNote from "./FaultNote";
import Popover from "./Popover";
import { PAGE, MOST, useVariants, type VariantMode } from "./variantsStore";
import { useAway } from "./useAway";

const MODES: VariantMode[] = ["all", "random"];

/** The ways the prompt can be written, numbered; a press on one makes it the prompt. */
export default function VariantsPanel({ anchor, onClose, onUse }: { anchor: RefObject<HTMLElement | null>; onClose: () => void; onUse: (text: string) => void }) {
  const { t, i18n } = useTranslation();
  const { phase, total, capped, list, fault, failure, mode, launch, shown, setMode, setLaunch, retry, more, again } = useVariants();
  useAway(anchor, ".pf-vars", onClose);
  const number = (value: number) => value.toLocaleString(i18n.language);
  const count = capped ? t("prompts.variants.totalCapped", { total: number(total) }) : total === 1 ? t("prompts.variants.one") : t("prompts.variants.total", { count: total, total: number(total) });
  return (
    <Popover anchor={anchor} className="pf-guide pf-vars" role="dialog" label={t("create.prompt.variants")} align="right" focus>
      <div className="pf-head">
        <h3>{t("create.prompt.variants")}</h3>
        <span className="cr-seg" role="group" aria-label={t("prompts.variants.mode")}>
          {MODES.map((id) => (
            <button key={id} type="button" className={mode === id ? "on" : ""} aria-pressed={mode === id} onClick={() => setMode(id)}>{t(`prompts.variants.${id}`)}</button>
          ))}
        </span>
      </div>
      <div className="pf-vtools">
        <span className="pf-why">{t("prompts.variants.launchMode")}</span>
        <span className="cr-seg" role="group" aria-label={t("prompts.variants.launchMode")}>
          {MODES.map((id) => (
            <button key={id} type="button" className={launch === id ? "on" : ""} aria-pressed={launch === id} onClick={() => setLaunch(id)}>{t(id === "all" ? "prompts.variants.launchAll" : "prompts.variants.random")}</button>
          ))}
        </span>
      </div>
      {launch === "all" && total > 1 && !fault && <p className="pf-why">{t("prompts.variants.launchAllHint", { total: number(total) })}</p>}
      {failure ? (
        <div className="pf-fail" role="alert">
          <span>{t("prompts.problem.unchecked", { detail: failure.detail })}</span>
          <button type="button" className="cr-chip cr-small" onClick={retry}>{t("prompts.fix.recheck")}</button>
        </div>
      ) : fault ? (
        <FaultNote fault={fault} />
      ) : (
        <>
          <p aria-live="polite">{phase === "idle" || (phase === "loading" && list.length === 0) ? t("prompts.variants.loading") : count}</p>
          {list.length > 0 && (
            <>
              <ol className="pf-vlist" aria-label={t("create.prompt.variants")}>
                {list.map((variant) => (
                  <li key={variant.n}>
                    <button type="button" title={t("prompts.variants.use")} onClick={() => { onUse(variant.prompt); onClose(); }}>
                      <span className="mono pf-n">{variant.n}</span>
                      <span>{variant.prompt === "" ? t("prompts.variants.empty") : variant.prompt}</span>
                    </button>
                  </li>
                ))}
              </ol>
              <p className="pf-why">{t("prompts.variants.hint")}</p>
              <div className="pf-vtools">
                {mode === "random" && (
                  <button type="button" className="cr-chip cr-small" onClick={again}><Dices size={14} />{t("prompts.variants.again")}</button>
                )}
                {shown < MOST && shown < total && (
                  <button type="button" className="cr-chip cr-small" onClick={more}>{t("prompts.variants.more", { n: PAGE })}</button>
                )}
              </div>
            </>
          )}
        </>
      )}
    </Popover>
  );
}
