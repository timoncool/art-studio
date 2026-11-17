import { useTranslation } from "react-i18next";
import { fixOf, type Fault } from "./faults";

/** A refusal of the text in two lines: what happened in the service's words, then what to do. */
export default function FaultNote({ fault }: { fault: Fault }) {
  const { t } = useTranslation();
  return (
    <div className="pf-fail pf-fault" role="alert">
      <span>{fault.detail} <span className="mono">[{fault.code}]</span></span>
      {fault.line !== null && fault.column !== null && <span className="mono">{t("prompts.fault.at", { line: fault.line, column: fault.column })}</span>}
      <span className="pf-why">{fault.field === "prompt" ? t(`prompts.fix.${fixOf(fault.code)}`) : t(`prompts.fault.in_${fault.field}`)}</span>
    </div>
  );
}
