import { useTranslation } from "react-i18next";
import { Check, CircleAlert, Download, Loader2, RotateCw } from "lucide-react";
import { named } from "../../lib/a11y";
import { fmtBytes } from "../../lib/format";
import type { Fit, CompatState, PartFile } from "../../lib/families";
import ConfirmDialog from "../ConfirmDialog";
import Failure from "./Failure";
import { compatMark, fitMark, isEmpty, partLines, withCode, type Consent } from "./familiesLogic";
import { useFamilies } from "./familiesStore";
import "./models.css";
import "./families.css";

export function FitBadge({ fit, title }: { fit: Fit; title?: string }) {
  const { t } = useTranslation();
  const mark = fitMark(fit);
  return <span className={`fm-badge ${mark.tone}`} title={title}>{t(mark.key)}</span>;
}

export function CompatPlate({ state, text }: { state: CompatState; text: string }) {
  const { t } = useTranslation();
  const mark = compatMark(state);
  return <span className={`fm-plate ${mark.tone}`} title={text}>{state !== "works" && <CircleAlert size={12} />}{t(mark.key)}</span>;
}

export function PartsList({ files }: { files: PartFile[] }) {
  const { t } = useTranslation();
  return (
    <ul className="fm-parts">
      {partLines(files).map((line) => (
        <li key={line.id} className={line.present ? "present" : "absent"}>
          {line.present ? <Check size={13} {...named(t("models.families.onDisk"))} /> : <Download size={13} {...named(t("models.families.notOnDisk"))} />}
          <span className="fm-part-name">{line.name}</span>
          <span className="mono fm-part-size">{fmtBytes(line.bytes)}</span>
        </li>
      ))}
    </ul>
  );
}

export function ConsentDialog({ onStarted }: { onStarted: () => void }) {
  const asking = useFamilies((s) => s.asking);
  const starting = useFamilies((s) => s.starting);
  if (!asking) return null;
  return <Question consent={asking} busy={starting} onStarted={onStarted} />;
}

function Question({ consent, busy, onStarted }: { consent: Consent; busy: boolean; onStarted: () => void }) {
  const { t } = useTranslation();
  const none = isEmpty(consent);
  const message = none ? t("models.families.consentEmpty") : [
    t(consent.exact ? "models.families.consentSize" : "models.families.consentAtLeast", { size: fmtBytes(consent.bytes), count: consent.files.length }),
    consent.free === null ? t("models.families.consentFreeUnknown") : t(consent.fits ? "models.families.consentFree" : "models.families.consentNoSpace", { free: fmtBytes(consent.free), missing: fmtBytes(Math.max(0, consent.bytes - consent.free)) }),
    consent.files.join(", "),
  ].filter(Boolean).join(" ");
  return (
    <ConfirmDialog title={t("models.families.consentTitle", { name: consent.name })} message={message} confirmLabel={t("setup.downloadOne")} disabled={none || consent.fits === false || busy}
      onConfirm={async () => { if (await useFamilies.getState().start()) onStarted(); }} onCancel={() => useFamilies.getState().ask(null)} />
  );
}

export function InstallTrouble() {
  const { t } = useTranslation();
  const problem = useFamilies((s) => s.installProblem);
  const starting = useFamilies((s) => s.starting);
  if (starting) return <p className="md-quiet" role="status"><Loader2 size={14} className="animate-spin" /> {t("models.families.starting")}</p>;
  if (!problem) return <InstallNotes />;
  return (
    <div className="md-note bad" role="alert">
      <p>{problem.text ?? t(problem.code ? "models.error.noReason" : "models.error.offline")}{problem.code && <> <span className="mono">({problem.code})</span></>}</p>
      {problem.text && <p>{t("models.error.next")}</p>}
      <p>
        <button type="button" className="md-btn" onClick={() => useFamilies.getState().retryInstall()}><RotateCw size={14} />{t("models.error.retry")}</button>
        <button type="button" className="md-btn" onClick={() => useFamilies.getState().clearInstallProblem()}>{t("models.families.dismiss")}</button>
      </p>
    </div>
  );
}

export function InstallNotes() {
  const { t } = useTranslation();
  const last = useFamilies((s) => s.last);
  if (!last) return null;
  const { answer, consent } = last;
  const started = "download" in answer;
  const unrecognised = "unrecognised" in answer ? answer.unrecognised.text : null;
  const lines = [...answer.wont_run.map((one) => one.text), answer.outdated.text, unrecognised].filter((line): line is string => !!line);
  return (
    <div className="md-note" role="status">
      <p>{t(started ? "models.families.started" : "models.families.alreadyWhole", { name: consent.name })}</p>
      {lines.map((line) => <p key={line} className={line === unrecognised || answer.wont_run.some((one) => one.text === line) ? "bad" : undefined}>{line}</p>)}
      {answer.outdated.files.length > 0 && !consent.ask.update && (
        <button type="button" className="md-btn" onClick={() => useFamilies.getState().askUpdate()}>{t("models.families.update")}</button>
      )}
      <button type="button" className="md-btn" onClick={() => useFamilies.getState().clearLast()}>{t("models.families.dismiss")}</button>
    </div>
  );
}

export function CatalogueState() {
  const { t } = useTranslation();
  const phase = useFamilies((s) => s.phase);
  const problem = useFamilies((s) => s.problem);
  if (phase === "failed" && problem) return <Failure row view={withCode(problem)} onRetry={() => { void useFamilies.getState().load(); }} />;
  if (phase === "idle" || phase === "loading") return <p className="md-quiet" role="status"><Loader2 size={14} className="animate-spin" /> {t("create.parts.loading")}</p>;
  return null;
}
