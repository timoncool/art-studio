import { useTranslation } from "react-i18next";
import { TriangleAlert } from "lucide-react";
import type { Shown } from "../../lib/errorText";

export type ProblemAction = { label: string; run: () => void };

/** What happened and what to do, the code in brackets, and a button that acts on it. */
export function Problem({ problem, actions, className = "", role = "alert" }: {
  problem: Shown; actions: ProblemAction[]; className?: string; role?: "alert" | "status";
}) {
  const { t } = useTranslation();
  return (
    <div role={role} className={`flex flex-wrap items-start gap-2 rounded-lg border border-[var(--color-border)] px-3 py-2 text-[12px] ${className}`}>
      <TriangleAlert aria-hidden="true" size={14} className="mt-0.5 shrink-0 text-[var(--color-warn)]" />
      <span className="min-w-0 flex-1 break-words">
        {problem.text}
        {problem.code && <span className="ml-1 mono text-[11px] text-[var(--color-muted)]">{t("shell.problem.code", { code: problem.code })}</span>}
      </span>
      {actions.map((action) => (
        <button key={action.label} type="button" onClick={action.run}
          className="shrink-0 px-2.5 py-1 rounded-md border border-[var(--color-border)] text-[12px] hover:border-[var(--color-accent)]">
          {action.label}
        </button>
      ))}
    </div>
  );
}
