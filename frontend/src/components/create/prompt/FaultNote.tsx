import { useTranslation } from "react-i18next";
import { fixOf, type Fault } from "./faults";

/** An error in the order of section 15: what happened (the service's words, or `what`), the code in brackets, what to do, and the button that does it. */
export default function FaultNote({ fault, what, why, action }: {
  fault: Fault;
  what?: string;
  why?: string;
  action?: { label: string; run: () => void; disabled?: boolean };
}) {
  const { t } = useTranslation();
  return (
    <div className="pf-fail pf-fault" role="alert">
      <span>{what ?? fault.detail} <span className="mono">[{fault.code}]</span></span>
      {fault.line !== null && fault.column !== null && <span className="mono">{t("prompts.fault.at", { line: fault.line, column: fault.column })}</span>}
      <span className="pf-why">{why ?? (fault.field === "prompt" ? t(`prompts.fix.${fixOf(fault.code)}`) : t(`prompts.fault.in_${fault.field}`))}</span>
      {action && <button type="button" className="cr-chip cr-small" disabled={action.disabled} onClick={action.run}>{action.label}</button>}
    </div>
  );
}
