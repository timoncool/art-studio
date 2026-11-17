import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Undo2, X } from "lucide-react";
import { useSwitchNotice } from "./modelSwitch";

const NOTICE_MS = 8000;

/** What a model switch changed, one line each, with one Undo that takes all of it back. */
export default function ModelSwitchNotice() {
  const { t } = useTranslation();
  const notice = useSwitchNotice((s) => s.notice);
  const undo = useSwitchNotice((s) => s.undo);
  const dismiss = useSwitchNotice((s) => s.dismiss);
  const id = notice?.id;
  useEffect(() => {
    if (id === undefined) return;
    const timer = window.setTimeout(dismiss, NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [id, dismiss]);
  if (!notice) return null;
  return (
    <div className="cr-switch-notice" role="status" aria-live="polite">
      <ul>
        {notice.lines.map((line, at) => {
          const named = line.fields ? { names: line.fields.map((field) => ("key" in field ? t(field.key) : field.text)).join(", ") } : {};
          return <li key={at}>{t(line.key, { ...(line.values ?? {}), ...named })}</li>;
        })}
      </ul>
      <button type="button" className="cr-chip" onClick={undo}><Undo2 size={14} />{t("create.form.undo")}</button>
      <button type="button" className="cr-icon" title={t("a11y.close")} aria-label={t("a11y.close")} onClick={dismiss}><X size={14} /></button>
    </div>
  );
}
