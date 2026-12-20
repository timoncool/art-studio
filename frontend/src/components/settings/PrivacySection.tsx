import { useState } from "react";
import { useTranslation } from "react-i18next";
import { hubChanged, refreshHub, resetInstall, setTelemetry, useHubState } from "../../lib/studioHub";
import HubTelemetryPreview from "../HubTelemetryPreview";
import Hint from "../Hint";
import { MEMORY_CONSENT, setConsent, usePrivacy } from "../../lib/consents";
import type { Privacy } from "../../lib/api";

// What leaves the computer, where to and how to turn it off, and the questions the person stopped being asked.
function LeavingTable({ privacy, error }: { privacy: Privacy | null; error: string | null }) {
  const { t } = useTranslation();
  const [problem, setProblem] = useState<string | null>(null);
  if (error) return <p role="alert" className="text-[12px] text-[var(--color-warn)]">{t("privacy.failed", { error })}</p>;
  if (!privacy) return null;
  return (
    <>
      <section className="space-y-2" aria-label={t("privacy.tableTitle")}>
        <h3 className="font-semibold">{t("privacy.tableTitle")}</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead className="text-[var(--color-muted)]">
              <tr><th className="py-1 pr-3 font-normal">{t("privacy.colWhat")}</th><th className="py-1 pr-3 font-normal">{t("privacy.colTo")}</th><th className="py-1 pr-3 font-normal">{t("privacy.colState")}</th><th className="py-1 font-normal">{t("privacy.colOff")}</th></tr>
            </thead>
            <tbody>
              {privacy.rows.map((row) => (
                <tr key={row.id} className="align-top border-t border-[var(--color-border)]">
                  <td className="py-1.5 pr-3">{row.what}</td>
                  <td className="py-1.5 pr-3">{row.to}</td>
                  <td className={`py-1.5 pr-3 font-semibold ${row.on ? "text-[var(--color-text)]" : "text-[var(--color-muted)]"}`}>{row.on ? t("privacy.on") : t("privacy.off")}</td>
                  <td className="py-1.5 text-[var(--color-muted)]">{row.how_off}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="space-y-2" aria-label={t("privacy.consentsTitle")}>
        <h3 className="font-semibold">{t("privacy.consentsTitle")}</h3>
        <p className="text-[var(--color-muted)]">{t("privacy.consentsLead")}</p>
        {privacy.consents.map((consent) => (
          <label key={consent.id} className="flex items-center gap-2.5 cursor-pointer">
            <input type="checkbox" className="h-4 w-4 accent-[var(--color-accent)]" checked={consent.given}
              disabled={consent.id === MEMORY_CONSENT && !consent.given}
              onChange={(e) => { setProblem(null); setConsent(consent.id, e.target.checked).catch((err: Error) => setProblem(t("privacy.failed", { error: err.message }))); }} />
            <span>{consent.text}</span>
          </label>
        ))}
        {problem && <p role="alert" className="text-[12px] text-[var(--color-warn)]">{problem}</p>}
      </section>
    </>
  );
}

// "Anonymous statistics": the checkbox, what is sent, a new install id and where the news came from.
export default function PrivacySection() {
  const { t, i18n } = useTranslation();
  const hub = useHubState(i18n.language);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tel = hub?.telemetry;
  const { privacy, error: privacyError } = usePrivacy();
  const closed = tel?.disabledByEnv ? t("hub.byEnv") : privacy?.hub ? `${privacy.hub.detail} (${privacy.hub.code})` : null;
  const run = (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    action().catch((e: Error) => setError(e.message)).finally(() => { setBusy(false); hubChanged(); });
  };
  const btn = "px-3 py-1.5 rounded-lg border border-[var(--color-border)] text-[13px] hover:border-[var(--color-accent)] disabled:opacity-40";
  return (
    <div className="space-y-5 text-[13px]">
      <section className="space-y-3">
        <p className="leading-relaxed text-[var(--color-muted)]">{t("hub.why")}</p>
        {tel?.disabledByEnv
          ? <p className="text-[var(--color-warn)]">{t("hub.byEnv")}</p>
          : (
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input type="checkbox" className="h-4 w-4 accent-[var(--color-accent)]" checked={Boolean(tel?.enabled)} disabled={!tel || busy}
                onChange={(e) => run(() => setTelemetry(e.target.checked, true))} />
              <span>{t("hub.checkbox")}</span>
              <Hint text={t("frame.tips.telemetry")} />
            </label>
          )}
        <div className="flex flex-wrap gap-2">
          {tel?.enabled && !tel.acknowledged && !tel.disabledByEnv && (
            <button type="button" className={btn} disabled={busy} onClick={() => run(() => setTelemetry(true, true))}>
              {t("hub.confirmStatistics")}
            </button>
          )}
          <button type="button" className={btn} onClick={() => setPreview(true)}>{t("hub.what")}</button>
          <button type="button" className={btn} onClick={() => window.open("https://timoncool.github.io/art-studio/stats.html", "_blank", "noreferrer")}>{t("hub.stats")}</button>
          {tel?.install && <button type="button" className={btn} disabled={busy} onClick={() => run(resetInstall)}>{t("hub.reset")}</button>}
        </div>
      </section>
      <section className="space-y-2">
        <p className="text-[var(--color-muted)]">
          {hub?.source ? `${t("hub.feedSource")} ${hub.source} · ${new Date((hub.fetchedAt ?? 0) * 1000).toLocaleString(i18n.language)}` : t("hub.feedNever")}
        </p>
        <button type="button" className={btn} disabled={busy || !privacy || closed !== null} onClick={() => run(refreshHub)}>{t("hub.refresh")}</button>
        {closed && <p className="text-[12px] text-[var(--color-muted)]">{closed}</p>}
      </section>
      {error && <p role="alert" className="text-[12px] text-[var(--color-warn)]">{error}</p>}
      <LeavingTable privacy={privacy} error={privacyError} />
      {preview && <HubTelemetryPreview onClose={() => setPreview(false)} />}
    </div>
  );
}
