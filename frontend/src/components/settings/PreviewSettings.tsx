import { formatNames } from "../../lib/workExport";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { assistantApi, useAssistantStore } from "../../lib/assistant";
import { Film, Activity, ScanEye } from "lucide-react";
import { api, slot, SELECTION_CHANGED, type EngineSettings } from "../../lib/api";
import SettingSwitch from "./SettingSwitch";

const defaults = { preview_mode: "proj", preview_interval: "auto", preview_source: "denoised" };
type Field = keyof typeof defaults;

function SemanticReview({ metrics, disabled }: { metrics: boolean; disabled: boolean }) {
  const { t } = useTranslation();
  const status = useAssistantStore(state => state.status);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const request = String(metrics) + ":" + retry;
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const reading = confirmed !== request;
  useEffect(() => {
    let current = true;
    const before = useAssistantStore.getState().status;
    void assistantApi.status().then(next => {
      if (!current || useAssistantStore.getState().status !== before) return;
      useAssistantStore.setState({ status: next });
      setFailed(typeof next.config.semantic_review !== "boolean");
    }).catch(() => { if (current) setFailed(true); }).finally(() => { if (current) setConfirmed(request); });
    return () => { current = false; };
  }, [request]);
  const on = status?.config.semantic_review;
  const change = async () => {
    if (reading || saving || typeof on !== "boolean") return;
    setSaving(true);
    setFailed(false);
    try {
      const next = await assistantApi.updateSettings({ semantic_review: !on });
      useAssistantStore.setState({ status: next });
      setFailed(next.config.semantic_review !== !on);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  const hint = !metrics || !status?.semantic_review_ready
    ? t("semanticReview.hint") + " " + t("semanticReview.inactive")
    : t("semanticReview.hint");
  return <>
    <SettingSwitch icon={ScanEye} label={t("semanticReview.title")} hint={hint} on={on === true}
      busy={saving} disabled={disabled || reading || saving || typeof on !== "boolean"} onToggle={() => void change()} />
    {failed && <p role="alert" className="px-3 text-xs">{t("semanticReview.error")}{" "}
      <button type="button" disabled={reading || saving} className="cr-link" onClick={() => setRetry(n => n + 1)}>{t("create.prompt.retry")}</button>
    </p>}
  </>;
}

function DetectorSettings() {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = () => fetch("/detector/settings").then(r => r.json()).then(v => { setEnabled(v.enabled === true); setFailed(false); }).catch(() => setFailed(true));
  useEffect(() => { void load(); }, []);
  const toggle = async () => {
    if (enabled === null || saving) return;
    setSaving(true); setFailed(false);
    try {
      const r = await fetch("/detector/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: !enabled }) });
      if (!r.ok) throw new Error("failed");
      const next = await r.json();
      setEnabled(next.enabled === true);
    } catch { setFailed(true); } finally { setSaving(false); }
  };
  return <>
    <SettingSwitch icon={ScanEye} label={t("detector.title")} hint={t("detector.hint")} on={enabled === true}
      busy={saving} disabled={enabled === null || saving} onToggle={() => void toggle()} />
    {failed && <p role="alert" className="px-3 text-xs">{t("create.prompt.retry")}</p>}
  </>;
}

export default function PreviewSettings() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<EngineSettings>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let revision = 0;
    const load = () => {
      const current = ++revision;
      void api.engineSettings().then((value) => {
        if (current === revision) setSettings(value);
      }).catch(() => { if (current === revision) setFailed(true); });
    };
    load();
    window.addEventListener(SELECTION_CHANGED, load);
    return () => { revision++; window.removeEventListener(SELECTION_CHANGED, load); };
  }, []);
  const error = failed && <p role="alert" className="px-3 py-2 text-xs">{t("prefs.preview.error")}</p>;
  if (!settings?.choices.preview_mode) return error || null;
  const { selection, choices } = settings;
  const change = async (key: "storage_format" | Field | "save_preview_gif" | "image_metrics", value: string) => {
    setBusy(true);
    setFailed(false);
    try {
      const next = await api.setSelection(key, value);
      setSettings({ ...settings, selection: next });
    } catch { setFailed(true); }
    finally { setBusy(false); }
  };
  const enabled = slot(selection, "preview_mode") !== "off";
  const save = slot(selection, "save_preview_gif") !== "off";
  return (
    <>
    {choices.storage_format && <label className="flex max-w-2xl flex-wrap items-center justify-between gap-3 px-3 py-2 text-[13px]">
      <span>{t("media.storage")}<span className="block text-xs text-[var(--color-muted)]">{t("media.future")}</span></span>
      <select className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5"
        disabled={busy} value={slot(selection,"storage_format") ?? "jph"} onChange={e=>void change("storage_format",e.currentTarget.value)}>
        <option value="jph">{formatNames.jph} · {t("media.fast")}</option>
        <option value="jxl">{formatNames.jxl} · {t("media.lossless")}</option>
        <option value="webp">{formatNames.webp} · {t("media.compat")}</option>
      </select>
    </label>}
    {choices.image_metrics && <SettingSwitch icon={Activity} label={t("media.metrics")} hint={t("media.metricsHint")}
      on={slot(selection,"image_metrics")==="on"} disabled={busy}
      onToggle={() => void change("image_metrics",slot(selection,"image_metrics")==="on" ? "off" : "on")} />}
    {choices.image_metrics && <SemanticReview metrics={slot(selection, "image_metrics") === "on"} disabled={busy} />}
    <DetectorSettings />
    <fieldset className="max-w-2xl rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)]/40">
      <legend className="mx-2 px-1 text-[13px] font-medium">{t("prefs.preview.title")}</legend>
      <div className="flex flex-wrap gap-3 px-3 py-2">
        {(Object.keys(defaults) as Field[]).map((key) => choices[key]?.length ? (
          <label key={key} className="flex min-w-0 flex-1 basis-36 flex-col gap-1 text-xs">
            {t(("prefs.preview." + key) as "prefs.preview.preview_mode")}
            <select className="min-w-0 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 disabled:opacity-50"
              disabled={busy || (!enabled && key !== "preview_mode")} value={slot(selection, key) ?? defaults[key]}
              onChange={(e) => void change(key, e.target.value)}>
              {choices[key]?.map((v) => <option key={v} value={v}>{t(("prefs.preview.value_" + v) as "prefs.preview.value_auto")}</option>)}
            </select>
          </label>
        ) : null)}
      </div>
      <p className="px-3 pb-2 text-[11px] leading-snug text-[var(--color-muted)]">{t("prefs.preview.hint")}</p>
      {choices.save_preview_gif && <SettingSwitch icon={Film} label={t("prefs.preview.gif")}
        hint={t("prefs.preview.gifHint")} on={save} disabled={!enabled || busy}
        onToggle={() => void change("save_preview_gif", save ? "off" : "on")} />}
      {error}
    </fieldset></>
  );
}
