import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api";
import SettingSwitch from "../settings/SettingSwitch";
import { Globe } from "lucide-react";

const key = "huggingface_mirror";

export default function HfMirror({ disabled = false }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const [on, setOn] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let stopped = false;
    void api.engineSettings().then(({ selection }) => {
      if (!stopped) setOn(selection[key] === "on");
    }, () => { if (!stopped) setError(true); });
    return () => { stopped = true; };
  }, [attempt]);
  async function change() {
    if (saving || on === undefined || disabled) return;
    setSaving(true);
    setError(false);
    try {
      const saved = await api.setSelection(key, on ? "off" : "on");
      setOn(saved[key] === "on");
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }
  return <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)]/40">
    <SettingSwitch icon={Globe} label={t("partsBrowser.mirror")} hint={t("partsBrowser.mirrorHint")} tip={t("partsBrowser.mirrorHint")}
      disabled={disabled || on === undefined || saving} on={!!on} busy={saving} onToggle={() => void change()} />
    {error && <p role="alert" className="px-3 pb-2 text-xs text-[var(--color-warn)]">{t("partsBrowser.mirrorError")}{" "}
      <button type="button" className="underline" onClick={() => { setError(false); setAttempt(v => v + 1); }}>{t("shell.problem.retry")}</button></p>}
  </div>;
}
