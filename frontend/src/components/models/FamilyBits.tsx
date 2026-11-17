import { useTranslation } from "react-i18next";
import { Check, CircleAlert, Download, Loader2 } from "lucide-react";
import { named } from "../../lib/a11y";
import { fmtBytes } from "../../lib/format";
import type { Fit, CompatState, PartFile } from "../../lib/families";
import ConfirmDialog from "../ConfirmDialog";
import { compatMark, fitMark, partLines, type Consent } from "./familiesLogic";
import { useFamilies } from "./familiesStore";
import "./families.css";

/** How a model stands against this card's memory: a mark with its words. */
export function FitBadge({ fit, title }: { fit: Fit; title?: string }) {
  const { t } = useTranslation();
  const mark = fitMark(fit);
  return <span className={`fm-badge ${mark.tone}`} title={title}>{t(mark.key)}</span>;
}

/** The plate of the three honest states of a model on this build; the reason is its hover. */
export function CompatPlate({ state, text }: { state: CompatState; text: string }) {
  const { t } = useTranslation();
  const mark = compatMark(state);
  return <span className={`fm-plate ${mark.tone}`} title={text}>{state !== "works" && <CircleAlert size={12} />}{t(mark.key)}</span>;
}

/** The files of a model as lines: what, how big, whether on disk. */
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

/** The question before a model's files are downloaded: what, how much, how much room there is. */
export function ConsentDialog({ onStarted }: { onStarted: () => void }) {
  const asking = useFamilies((s) => s.asking);
  const starting = useFamilies((s) => s.starting);
  if (!asking) return null;
  return <Question consent={asking} busy={starting} onStarted={onStarted} />;
}

function Question({ consent, busy, onStarted }: { consent: Consent; busy: boolean; onStarted: () => void }) {
  const { t } = useTranslation();
  const message = [
    t("models.families.consentSize", { size: fmtBytes(consent.bytes), files: consent.files.length }),
    consent.free !== null ? t(consent.fits ? "models.families.consentFree" : "models.families.consentNoSpace", { free: fmtBytes(consent.free), missing: fmtBytes(Math.max(0, consent.bytes - consent.free)) }) : "",
    consent.files.join(", "),
  ].filter(Boolean).join(" ");
  return (
    <ConfirmDialog title={t("models.families.consentTitle", { name: consent.name })} message={message} confirmLabel={t("setup.downloadOne")} disabled={!consent.fits || busy}
      onConfirm={async () => { if (await useFamilies.getState().start()) onStarted(); }} onCancel={() => useFamilies.getState().ask(null)} />
  );
}

/** The refusal of the last install in the service's words: what happened, what to do. */
export function InstallTrouble() {
  const { t } = useTranslation();
  const problem = useFamilies((s) => s.installProblem);
  const starting = useFamilies((s) => s.starting);
  if (starting) return <p className="md-quiet" role="status"><Loader2 size={14} className="animate-spin" /> {t("models.families.starting")}</p>;
  if (!problem) return null;
  return (
    <p className="md-note bad" role="alert">
      {problem.detail} <span className="mono">({problem.code})</span>
      <button type="button" className="md-btn" onClick={() => useFamilies.getState().clearInstallProblem()}>{t("models.families.dismiss")}</button>
    </p>
  );
}
