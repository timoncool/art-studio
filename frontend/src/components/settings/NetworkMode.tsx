import HfMirror from "../setup/HfMirror";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Gauge, WifiOff } from "lucide-react";
import { api } from "../../lib/api";
import { shown, type Shown } from "../../lib/errorText";
import { Problem } from "../shell/Problem";
import { fmtBytes } from "../../lib/format";
import { networkReport, shellChanged, useShell } from "../../lib/shell";
import { useUnsaved } from "../../lib/unsaved";
import { Tip } from "../Hint";
import SettingSwitch from "./SettingSwitch";

/** The mode without the network and the speed limit of downloads: in the mode nothing is asked of any address, and
 * the report names every file the program needs that is not on the disk, with the paths to put them at. */
export default function NetworkMode() {
  const { t } = useTranslation();
  const report = useShell(networkReport);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ shown: Shown; again: () => void } | null>(null);
  const [edited, setEdited] = useState<string | null>(null);
  const saved = String(report.value?.limit_kbps ?? 0);
  const limit = edited ?? saved;
  const dirty = edited !== null && edited.trim() !== saved;
  useUnsaved("network-limit", dirty);
  const setLimit = (value: string) => setEdited(value);

  const apply = (key: string, value: string) => {
    setBusy(true);
    setProblem(null);
    api.setSelection(key, value).then(() => {
      if (key === "download_limit_kbps") setEdited(null);
      shellChanged();
    }, (e: unknown) => setProblem({ shown: shown(e), again: () => apply(key, value) })).finally(() => setBusy(false));
  };
  const valid = /^\d+$/.test(limit.trim()) && (Number(limit) === 0 || (Number(limit) >= 256 && Number(limit) <= 10_000_000));
  const data = report.value;
  const input = "w-28 px-2 py-1 rounded-md bg-[var(--color-surface)] border border-[var(--color-border)] text-[12px] mono focus:border-[var(--color-accent)] outline-none";
  return (
    <section data-settings-part="offline" className="max-w-2xl mb-6 space-y-3">
      <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)]/40">
        <SettingSwitch icon={WifiOff} label={t("shell.offline.title")} hint={t("shell.offline.hint")} tip={t("shell.offline.hint")} on={data?.offline ?? false} busy={busy} disabled={!data || busy}
          onToggle={() => apply("offline", data?.offline ? "off" : "on")} />
      </div>
      <HfMirror />
      <div className="flex flex-wrap items-center gap-2">
        <Gauge size={15} className="shrink-0 text-[var(--color-accent-2)]" />
        <label htmlFor="download-limit" className="text-[13px] font-medium">{t("shell.offline.limitTitle")}</label>
        <Tip text={t("shell.offline.limitHint")}>
          <input id="download-limit" aria-describedby="download-limit-hint" inputMode="numeric" className={input} value={limit} onChange={(e) => setLimit(e.target.value)} disabled={!data || busy} />
        </Tip>
        <span className="text-[12px] text-[var(--color-muted)]">{t("shell.offline.limitUnit")}</span>
        <button type="button" disabled={!dirty || !valid || busy} onClick={() => apply("download_limit_kbps", String(Number(limit)))}
          className="px-3 py-1 rounded-md bg-[var(--color-surface)] border border-[var(--color-border)] text-[12px] hover:border-[var(--color-accent)] disabled:opacity-40">{t("shell.offline.limitApply")}</button>
        {!valid && limit.trim() !== "" && <span role="alert" className="text-[11px] text-[var(--color-warn)]">{t("shell.offline.limitBad")}</span>}
      </div>
      <p id="download-limit-hint" className="text-[11px] text-[var(--color-muted)]">{t("shell.offline.limitHint")}</p>
      {problem && <Problem problem={problem.shown} actions={[{ label: t("shell.problem.retry"), run: problem.again }]} />}
      {!problem && report.error && <Problem problem={report.error} actions={[{ label: t("shell.problem.retry"), run: report.reload }]} />}
      {data && (data.offline || data.missing.length > 0) && (
        <div>
          <h4 className="text-[11px] uppercase tracking-[0.14em] text-[var(--color-muted)] mb-2">{t("shell.offline.missingTitle")}</h4>
          {data.missing.length === 0
            ? <p className="text-[12px] text-[var(--color-muted)]">{t("shell.offline.missingNone")}</p>
            : (
              <div className="rounded-lg border border-[var(--color-border)] divide-y divide-[var(--color-border)]">
                {data.missing.map((item) => (
                  <div key={item.component} className="px-3 py-2">
                    <div className="flex items-baseline justify-between gap-3 text-[13px]">
                      <span className="font-medium">{item.name}</span>
                      <span className="mono tabnum text-[11px] text-[var(--color-muted)]">{fmtBytes(item.bytes)}</span>
                    </div>
                    <ul className="mt-1 space-y-0.5">
                      {item.files.map((file) => <li key={file} className="mono text-[11px] text-[var(--color-muted)] break-all">{file}</li>)}
                    </ul>
                  </div>
                ))}
                <p className="px-3 py-2 text-[11px] text-[var(--color-muted)]">{t("shell.offline.missingTotal", { size: fmtBytes(data.total_bytes) })}</p>
              </div>
            )}
        </div>
      )}
    </section>
  );
}
