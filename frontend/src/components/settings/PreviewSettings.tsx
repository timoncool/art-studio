import { formatNames } from "../../lib/workExport";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { assistantApi, useAssistantStore } from "../../lib/assistant";
import { Film, Activity, Plus, ScanEye, Trash2 } from "lucide-react";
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

const DETECTOR_CHECKS = ["levels", "categories", "tags", "signals", "embedding", "boxes", "quality"] as const;
const TAG_THRESHOLDS = [0.25, 0.5, 0.75, 1] as const;

type DetectorConfig = {
  enabled?: boolean;
  preset?: string;
  tag_threshold_scale?: number;
  checks?: Partial<Record<(typeof DETECTOR_CHECKS)[number], boolean>>;
  limits?: { max_tags?: number; max_boxes?: number };
  extra_presets?: string[];
};

type CustomLabelData = { id: string; title?: string; prompt: string; threshold?: number };
type LabelSetData = { id: string; title?: string; multi?: boolean; labels: CustomLabelData[] };

type DetectorStatus = {
  active_preset?: string;
  labels_version?: string | null;
  models?: Record<string, { present?: boolean }>;
  presets?: { id: string; title?: string; builtin?: boolean; custom?: boolean; version?: number; label_sets?: LabelSetData[] }[];
  rollback_available?: boolean;
  extra_presets?: string[];
  scan?: { queued?: number; active?: number; done?: number; failed?: number; workers?: number };
};

function DetectorSettings() {
  const { t, i18n } = useTranslation();
  const [config, setConfig] = useState<DetectorConfig | null>(null);
  const [status, setStatus] = useState<DetectorStatus | null>(null);
  const [customName, setCustomName] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [scanActive, setScanActive] = useState(false);
  const [detectNote, setDetectNote] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState<{ id: string; sets: LabelSetData[] } | null>(null);
  const [labelNote, setLabelNote] = useState<string | null>(null);
  const load = () => Promise.all([
    fetch("/detector/settings").then(r => r.json()),
    fetch("/detector/status").then(r => r.json()).catch(() => null),
  ]).then(([value, info]: [unknown, DetectorStatus | null]) => {
    setConfig(value && typeof value === "object" ? value as DetectorConfig : {});
    setStatus(info && typeof info === "object" ? info : null);
    if (info && ((info.scan?.queued ?? 0) + (info.scan?.active ?? 0) > 0)) setScanActive(true);
    setFailed(false);
  }).catch(() => setFailed(true));
  useEffect(() => { void load(); }, []);
  useEffect(() => {
    if (!scanActive) return;
    let alive = true;
    const timer = window.setInterval(() => {
      void fetch("/detector/status").then(response => response.json()).then((info: DetectorStatus) => {
        if (!alive || !info || typeof info !== "object") return;
        setStatus(info);
        const scan = info.scan;
        if (!scan) return;
        const queued = scan.queued ?? 0, active = scan.active ?? 0, done = scan.done ?? 0, failedCount = scan.failed ?? 0;
        if (queued + active === 0) {
          setScanActive(false);
          setDetectNote(t("detector.scanDone", { done, failed: failedCount }));
        } else {
          setDetectNote(t("detector.scanProgress", { queued, active, done, failed: failedCount }));
        }
      }).catch(() => {});
    }, 1000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [scanActive, t]);
  const save = async (patch: DetectorConfig) => {
    if (saving) return;
    setSaving(true); setFailed(false);
    try {
      const r = await fetch("/detector/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
      if (!r.ok) throw new Error("failed");
      const next = await r.json() as DetectorConfig;
      setConfig(next);
      if (patch.preset) setStatus((current) => current ? { ...current, active_preset: patch.preset } : current);
    } catch { setFailed(true); } finally { setSaving(false); }
  };
  const createPreset = async () => {
    const title = customName.trim();
    if (saving || !title) return;
    setSaving(true); setFailed(false);
    try {
      const created = await fetch("/detector/presets", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, base: status?.active_preset ?? "library" }),
      });
      if (!created.ok) throw new Error("failed");
      const body = await created.json() as { preset?: { id?: string } };
      if (!body.preset?.id) throw new Error("failed");
      const selected = await fetch("/detector/settings", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ preset: body.preset.id }),
      });
      if (!selected.ok) throw new Error("failed");
      setConfig(await selected.json() as DetectorConfig);
      setCustomName("");
      await load();
    } catch { setFailed(true); } finally { setSaving(false); }
  };
  const rollbackPresets = async () => {
    if (saving) return;
    setSaving(true); setFailed(false);
    try {
      const response = await fetch("/detector/presets/rollback", { method: "POST" });
      if (!response.ok) throw new Error("failed");
      await load();
    } catch { setFailed(true); } finally { setSaving(false); }
  };
  const limitOf = (key: "max_tags" | "max_boxes") => config?.limits?.[key] ?? (key === "max_tags" ? 24 : 32);
  const commitLimit = (key: "max_tags" | "max_boxes", raw: string, input: HTMLInputElement) => {
    const fallback = limitOf(key);
    const value = /^\d+$/.test(raw.trim()) && Number(raw) <= 1000 ? Number(raw) : null;
    if (value === null || value === fallback) {
      input.value = String(fallback);
      return;
    }
    const otherKey = key === "max_tags" ? "max_boxes" : "max_tags";
    const other = limitOf(otherKey);
    void save({ limits: key === "max_tags" ? { max_tags: value, max_boxes: other } : { max_tags: other, max_boxes: value } });
  };
  const startScan = async (all: boolean) => {
    if (detecting || scanActive) return;
    setDetecting(true); setFailed(false); setDetectNote(null);
    try {
      const response = await fetch("/library/detect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ all }) });
      if (!response.ok) throw new Error("failed");
      const body = await response.json() as { queued?: number; total?: number; workers?: number };
      const queued = body.queued ?? 0;
      if (queued > 0) {
        setScanActive(true);
        setDetectNote(t("detector.scanStarted", { queued, total: body.total ?? queued, workers: body.workers ?? 1 }));
      } else {
        setDetectNote(t("detector.scanNone"));
      }
    } catch { setFailed(true); } finally { setDetecting(false); }
  };
  const activePreset = status?.presets?.find((preset) => preset.id === (status.active_preset ?? "library"));
  const activeCustom = activePreset?.custom === true;
  const labelSets = labelDraft && activePreset && labelDraft.id === activePreset.id ? labelDraft.sets : (activePreset?.label_sets ?? []);
  const changeLabelSets = (sets: LabelSetData[]) => {
    if (!activePreset) return;
    setLabelDraft({ id: activePreset.id, sets });
    setLabelNote(null);
  };
  const addSet = () => changeLabelSets([...labelSets, {
    id: labelSets.some((set) => set.id === "labels") ? `labels-${labelSets.length + 1}` : "labels",
    title: "", multi: true, labels: [{ id: "label", prompt: "a photo of something", threshold: 0.1 }],
  }]);
  const patchSet = (index: number, patch: Partial<LabelSetData>) => changeLabelSets(labelSets.map((set, at) => at === index ? { ...set, ...patch } : set));
  const patchLabel = (setIndex: number, labelIndex: number, patch: Partial<CustomLabelData>) => changeLabelSets(labelSets.map((set, at) => at === setIndex
    ? { ...set, labels: set.labels.map((label, li) => li === labelIndex ? { ...label, ...patch } : label) } : set));
  const removeSet = (index: number) => changeLabelSets(labelSets.filter((_, at) => at !== index));
  const addLabel = (setIndex: number) => changeLabelSets(labelSets.map((set, at) => at === setIndex
    ? { ...set, labels: [...set.labels, { id: `label-${set.labels.length + 1}`, prompt: "a photo of something", threshold: 0.1 }] } : set));
  const removeLabel = (setIndex: number, labelIndex: number) => changeLabelSets(labelSets.map((set, at) => at === setIndex
    ? { ...set, labels: set.labels.filter((_, li) => li !== labelIndex) } : set));
  const saveLabels = async () => {
    if (!activePreset || saving) return;
    setSaving(true); setFailed(false); setLabelNote(null);
    try {
      const response = await fetch("/detector/presets", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: activePreset.id, update: true, title: activePreset.title ?? activePreset.id, label_sets: labelSets }),
      });
      if (!response.ok) throw new Error("failed");
      setLabelDraft(null);
      setLabelNote(t("detector.labelsSaved"));
      await load();
    } catch { setFailed(true); } finally { setSaving(false); }
  };
  const enabled = config?.enabled === true;
  const threshold = config?.tag_threshold_scale ?? 1;
  return <>
    <SettingSwitch icon={ScanEye} label={t("detector.title")} hint={t("detector.hint")} on={enabled}
      busy={saving} disabled={config === null || saving} onToggle={() => void save({ enabled: !enabled })} />
    {failed && <p role="alert" className="px-3 text-xs">{t("create.prompt.retry")}</p>}
    {enabled && <fieldset className="max-w-2xl rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)]/40">
      <legend className="mx-2 px-1 text-[13px] font-medium">{t("detector.checksTitle")}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2 px-3 py-2 text-[13px]">
        {DETECTOR_CHECKS.map((check) => (
          <label key={check} className="flex items-center gap-2">
            <input type="checkbox" checked={config?.checks?.[check] !== false} disabled={saving}
              onChange={(event) => void save({ checks: { ...config?.checks, [check]: event.currentTarget.checked } })} />
            {t((`detector.checks.${check}`) as "detector.title")}
          </label>
        ))}
      </div>
      <label className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
        {t("detector.threshold")}
        <select className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5"
          disabled={saving} value={String(threshold)}
          onChange={(event) => void save({ tag_threshold_scale: Number(event.currentTarget.value) })}>
          {TAG_THRESHOLDS.map((value) => <option key={value} value={String(value)}>{value.toLocaleString(i18n.language)}</option>)}
        </select>
        <span className="text-xs text-[var(--color-muted)]">{t("detector.thresholdHint")}</span>
      </label>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
        <span>{t("detector.limits")}</span>
        <label className="flex items-center gap-1.5">
          {t("detector.maxTags")}
          <input key={`tags-${limitOf("max_tags")}`} inputMode="numeric" className="w-20 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5"
            disabled={saving} defaultValue={String(limitOf("max_tags"))}
            onBlur={(event) => commitLimit("max_tags", event.currentTarget.value, event.currentTarget)}
            onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
        </label>
        <label className="flex items-center gap-1.5">
          {t("detector.maxBoxes")}
          <input key={`boxes-${limitOf("max_boxes")}`} inputMode="numeric" className="w-20 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5"
            disabled={saving} defaultValue={String(limitOf("max_boxes"))}
            onBlur={(event) => commitLimit("max_boxes", event.currentTarget.value, event.currentTarget)}
            onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
        </label>
        <span className="text-xs text-[var(--color-muted)]">{t("detector.limitsHint")}</span>
      </div>
      {status && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-xs text-[var(--color-muted)]">
        <span>{t("detector.statusLabels", { version: status.labels_version ?? "—" })}</span>
        <span>{t("detector.statusModels", {
          s2: status.models?.mobileclip2_s2?.present ? "✓" : "—",
          nsfw: status.models?.freepik_nsfw?.present ? "✓" : "—",
          nudenet: status.models?.nudenet?.present ? "✓" : "—",
        })}</span>
        {status.presets && status.presets.length > 0 && <>
          <span>{t("detector.statusPreset")}</span>
          <select className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1"
            disabled={saving} value={status.active_preset ?? "library"}
            onChange={(event) => void save({ preset: event.currentTarget.value })}>
            {status.presets.map((preset) => <option key={preset.id} value={preset.id}>{preset.title ?? preset.id}</option>)}
          </select>
        </>}
      </div>}
      {status?.presets && status.presets.filter((preset) => preset.id !== (status.active_preset ?? "library")).length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[13px]">
          <span>{t("detector.extraPresets")}</span>
          {status.presets.filter((preset) => preset.id !== (status.active_preset ?? "library")).map((preset) => {
            const active = (config?.extra_presets ?? []).includes(preset.id);
            return <label key={preset.id} className="flex items-center gap-1.5">
              <input type="checkbox" checked={active} disabled={saving || scanActive}
                onChange={(event) => {
                  const current = config?.extra_presets ?? [];
                  const next = event.currentTarget.checked ? [...current, preset.id] : current.filter((id) => id !== preset.id);
                  void save({ extra_presets: next });
                }} />
              {preset.title ?? preset.id}
            </label>;
          })}
        </div>
      )}
      {activeCustom && activePreset && (
        <div className="border-t border-[var(--color-border)] px-3 py-2 text-[13px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{t("detector.labelSets")}</span>
            <button type="button" className="cr-chip cr-small" disabled={saving} onClick={addSet}>
              <Plus size={14} aria-hidden="true" />{t("detector.addLabelSet")}
            </button>
          </div>
          <p className="mt-1 text-xs text-[var(--color-muted)]">{t("detector.labelsHint")}</p>
          {labelSets.map((set, setIndex) => (
            <div key={setIndex} className="mt-2 space-y-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)]/40 p-2">
              <div className="flex flex-wrap items-center gap-2">
                <input className="w-32 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1" placeholder={t("detector.labelSetId")} aria-label={t("detector.labelSetId")}
                  value={set.id} disabled={saving} onChange={(event) => patchSet(setIndex, { id: event.currentTarget.value })} />
                <input className="min-w-32 flex-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1" placeholder={t("detector.labelSetTitle")} aria-label={t("detector.labelSetTitle")}
                  value={set.title ?? ""} disabled={saving} onChange={(event) => patchSet(setIndex, { title: event.currentTarget.value })} />
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={set.multi !== false} disabled={saving} onChange={(event) => patchSet(setIndex, { multi: event.currentTarget.checked })} />
                  {t("detector.multiLabel")}
                </label>
                <button type="button" className="cr-chip cr-small" disabled={saving} aria-label={t("detector.removeLabelSet")} title={t("detector.removeLabelSet")}
                  onClick={() => removeSet(setIndex)}><Trash2 size={13} aria-hidden="true" /></button>
              </div>
              {set.labels.map((label, labelIndex) => (
                <div key={labelIndex} className="flex flex-wrap items-center gap-2">
                  <input className="w-28 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1" placeholder={t("detector.labelId")} aria-label={t("detector.labelId")}
                    value={label.id} disabled={saving} onChange={(event) => patchLabel(setIndex, labelIndex, { id: event.currentTarget.value })} />
                  <input className="min-w-40 flex-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1" placeholder={t("detector.labelPrompt")} aria-label={t("detector.labelPrompt")}
                    value={label.prompt} disabled={saving} onChange={(event) => patchLabel(setIndex, labelIndex, { prompt: event.currentTarget.value })} />
                  <input type="number" step="0.01" min="0" max="1" className="w-20 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1"
                    aria-label={t("detector.thresholdShort")} title={t("detector.thresholdShort")} value={label.threshold ?? 0.1} disabled={saving}
                    onChange={(event) => patchLabel(setIndex, labelIndex, { threshold: Number(event.currentTarget.value) })} />
                  <button type="button" className="cr-chip cr-small" disabled={saving} aria-label={t("detector.removeLabel")} title={t("detector.removeLabel")}
                    onClick={() => removeLabel(setIndex, labelIndex)}><Trash2 size={13} aria-hidden="true" /></button>
                </div>
              ))}
              <button type="button" className="cr-chip cr-small" disabled={saving} onClick={() => addLabel(setIndex)}>
                <Plus size={13} aria-hidden="true" />{t("detector.addLabel")}
              </button>
            </div>
          ))}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className="cr-chip cr-small" disabled={saving || !labelDraft} onClick={() => void saveLabels()}>{t("detector.saveLabels")}</button>
            {labelNote && <span role="status" className="text-xs text-[var(--color-muted)]">{labelNote}</span>}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
        <input className="min-w-40 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5"
          maxLength={80} value={customName} disabled={saving}
          aria-label={t("detector.customPresetName")} placeholder={t("detector.customPresetName")}
          onChange={(event) => setCustomName(event.currentTarget.value)} />
        <button type="button" className="cr-chip cr-small" disabled={saving || !customName.trim()}
          onClick={() => void createPreset()}>{t("detector.createPreset")}</button>
        {status?.rollback_available && <button type="button" className="cr-chip cr-small" disabled={saving}
          onClick={() => void rollbackPresets()}>{t("detector.rollbackPresets")}</button>}
        <button type="button" className="cr-chip cr-small" disabled={saving || detecting || scanActive}
          onClick={() => void startScan(false)}>{t("detector.detectMissing")}</button>
        <button type="button" className="cr-chip cr-small" disabled={saving || detecting || scanActive}
          onClick={() => void startScan(true)}>{t("detector.rescanAll")}</button>
        {detectNote && <span role="status" className="text-xs text-[var(--color-muted)]">{detectNote}</span>}
      </div>
    </fieldset>}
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
