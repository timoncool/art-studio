import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderX, RefreshCw } from "lucide-react";
import { launchPlace, type LaunchVerdict } from "../../lib/shell";
import { shown, type Shown } from "../../lib/errorText";
import { Problem } from "./Problem";

/** A program run from a temporary folder or from inside an archive is not installed: its data and its updates would
 * be lost with the folder. The window says so and what to do, over everything. */
export default function LaunchGuard() {
  const { t } = useTranslation();
  const [verdict, setVerdict] = useState<LaunchVerdict | null>(null);
  const [problem, setProblem] = useState<Shown | null>(null);
  const check = () => launchPlace().then((v) => { setVerdict(v); setProblem(null); }, (e: unknown) => { setProblem(shown(e)); });
  useEffect(() => { void check(); }, []);
  if (problem) return <Problem className="mx-4 my-1" problem={problem} actions={[{ label: t("shell.problem.retry"), run: () => { void check(); } }]} />;
  if (!verdict || verdict.place === "normal") return null;
  const archive = verdict.place === "archive";
  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-[var(--color-bg)] px-6">
      <div role="alertdialog" aria-modal="true" aria-labelledby="launch-title" className="w-full max-w-lg text-center">
        <div className="mx-auto grid place-items-center w-12 h-12 rounded-full bg-[color-mix(in_oklab,var(--color-warn)_14%,transparent)] text-[var(--color-warn)]"><FolderX size={22} /></div>
        <h2 id="launch-title" className="mt-4 text-2xl font-extrabold tracking-tight">{archive ? t("shell.launch.archiveTitle") : t("shell.launch.tempTitle")}</h2>
        <p className="mt-3 text-[14px] leading-relaxed text-[var(--color-muted)]">{archive ? t("shell.launch.archiveBody") : t("shell.launch.tempBody")}</p>
        <p className="mt-2 mono text-[11px] text-[var(--color-muted)] break-all">{verdict.path}</p>
        <button type="button" onClick={() => { void check(); }}
          className="mt-5 inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[13px] font-semibold hover:border-[var(--color-accent)]">
          <RefreshCw size={14} />{t("shell.launch.again")}
        </button>
      </div>
    </div>
  );
}
