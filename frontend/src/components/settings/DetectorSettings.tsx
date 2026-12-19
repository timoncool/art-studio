import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, ScanEye, Trash2 } from "lucide-react";
import SettingSwitch from "./SettingSwitch";

async function readSettings<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(String(response.status));
  const result: unknown = await response.json();
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("detector_response_invalid");
  return result as T;
}

function nextId(prefix: string, items: { id: string }[]): string {
  const used = new Set(items.map((item) => item.id));
  let candidate = prefix;
  for (let n = 2; used.has(candidate); n++) candidate = prefix + "-" + n;
  return candidate;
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

// Local draft provenance: symbols survive object spreads but are never sent in preset JSON.
const manualAlternatives = Symbol("manualAlternatives");
type CustomLabelData = { [manualAlternatives]?: true; id: string; title?: string; prompt: string; alternatives?: string[]; threshold?: number | "" };
type LabelSetData = { id: string; title?: string; multi?: boolean; labels: CustomLabelData[] };

function invalidId(id: string, items: { id: string }[]) {
  return !/^[a-zA-Z0-9_.-]{1,64}$/.test(id) || items.filter((item) => item.id === id).length !== 1;
}

function invalidPrompt(prompt: string) {
  return !prompt.trim() || prompt.includes("\0") || new TextEncoder().encode(prompt.trim()).length > 240;
}

type DetectorStatus = {
  active_preset?: string;
  effective_checks?: DetectorConfig["checks"] | null;
  effective_limits?: DetectorConfig["limits"] | null;
  effective_tag_threshold_scale?: number | null;
  preset_error?: string | null;
  labels_version?: string | null;
  models?: Record<string, { present?: boolean }>;
  presets?: { id: string; title?: string; builtin?: boolean; custom?: boolean; version?: number; label_sets?: LabelSetData[] }[];
  rollback_available?: boolean;
  extra_presets?: string[];
  scan?: { queued?: number; active?: number; done?: number; failed?: number; workers?: number };
};

export default function DetectorSettings() {
  const { t, i18n } = useTranslation();
  const [config, setConfig] = useState<DetectorConfig | null>(null);
  const [status, setStatus] = useState<DetectorStatus | null>(null);
  const [customName, setCustomName] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [scanActive, setScanActive] = useState(false);
  const [detectNote, setDetectNote] = useState<string | null>(null);
  const [builtinClones, setBuiltinClones] = useState<ReadonlySet<string>>(() => new Set());
  const [drafts, setDrafts] = useState(() => new Map<string, LabelSetData[]>());
  const [labelNote, setLabelNote] = useState<string | null>(null);
  const load = (signal?: AbortSignal) => Promise.all([
    readSettings<DetectorConfig>("/detector/settings"),
    readSettings<DetectorStatus>("/detector/status"),
  ]).then(([value, info]) => {
    if (signal?.aborted) return;
    setConfig(value);
    setStatus(info);
    setScanActive((info.scan?.queued ?? 0) + (info.scan?.active ?? 0) > 0);
    setFailed(false);
  }).catch(() => {
    if (!signal?.aborted) setFailed(true);
  });
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!scanActive || failed) return;
    let alive = true;
    const poll = async () => {
      try {
        const { scan } = await readSettings<DetectorStatus>("/detector/status?scan=true");
        if (!alive) return;
        if (!scan) throw new Error("detector_scan_missing");
        const { queued = 0, active = 0, done = 0, failed = 0 } = scan;
        if (queued + active === 0) {
          setScanActive(false);
          setDetectNote(t("detector.scanDone", { done, failed }));
        } else {
          setDetectNote(t("detector.scanProgress", { queued, active, done, failed }));
          timer = window.setTimeout(poll, 1000);
        }
      } catch {
        if (!alive) return;
        setFailed(true);
        setDetectNote(null);
      }
    };
    let timer = window.setTimeout(poll, 1000);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [scanActive, t, failed]);
  const save = async (patch: DetectorConfig) => {
    if (saving) return;
    setSaving(true); setFailed(false);
    try {
      const r = await fetch("/detector/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
      if (!r.ok) throw new Error("failed");
      const next = await r.json() as DetectorConfig;
      setConfig(next);
      if (patch.preset) {
        setLabelNote(null);
        await load();
      }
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
      const clone = body.preset?.id;
      if (!clone) throw new Error("failed");
      if (activePreset?.builtin) setBuiltinClones(current => new Set(current).add(clone));
      const selected = await fetch("/detector/settings", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ preset: clone }),
      });
      if (!selected.ok) throw new Error("failed");
      setConfig(await selected.json() as DetectorConfig);
      setCustomName("");
      setLabelNote(null);
      await load();
    } catch { setFailed(true); } finally { setSaving(false); }
  };
  const rollbackPresets = async () => {
    if (saving) return;
    setSaving(true); setFailed(false);
    try {
      const response = await fetch("/detector/presets/rollback", { method: "POST" });
      if (!response.ok) throw new Error("failed");
      setDrafts(new Map());
      setBuiltinClones(new Set());
      setLabelNote(null);
      await load();
    } catch { setFailed(true); } finally { setSaving(false); }
  };
  const limitOf = (key: "max_tags" | "max_boxes") => config?.limits?.[key] ?? status?.effective_limits?.[key] ?? (key === "max_tags" ? 24 : 32);
  const commitLimit = (key: "max_tags" | "max_boxes", raw: string, input: HTMLInputElement) => {
    const fallback = limitOf(key);
    const value = /^\d+$/.test(raw.trim()) && Number(raw) <= 1000 ? Number(raw) : null;
    if (value === null || value === fallback) {
      input.value = String(fallback);
      return;
    }
    input.value = String(fallback);
    void save({ limits: { [key]: value } });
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
  const extraOptions = status?.presets?.filter((preset) => preset.id !== (status.active_preset ?? "library"));
  const activePreset = status?.presets?.find((preset) => preset.id === (status.active_preset ?? "library"));
  const activeCustom = activePreset?.custom === true;
  const inherited = (label: CustomLabelData) => activePreset && builtinClones.has(activePreset.id) && !label[manualAlternatives] && !!label.alternatives?.length;
  const labelDraft = activePreset && drafts.get(activePreset.id);
  const labelSets = labelDraft ?? activePreset?.label_sets ?? [];
  const resetLabels = () => {
    if (!activePreset) return;
    setDrafts((current) => {
      const next = new Map(current);
      next.delete(activePreset.id);
      return next;
    });
    setLabelNote(null);
  };
  const changeLabelSets = (sets: LabelSetData[]) => {
    if (!activePreset) return;
    setDrafts((current) => new Map(current).set(activePreset.id, sets));
    setLabelNote(null);
  };
  const addSet = () => changeLabelSets([...labelSets, {
    id: nextId("labels", labelSets),
    title: "", multi: true, labels: [{ id: "label", prompt: "", threshold: 0.1 }],
  }]);
  const patchSet = (index: number, patch: Partial<LabelSetData>) => changeLabelSets(labelSets.map((set, at) => at === index ? { ...set, ...patch } : set));
  const patchLabel = (setIndex: number, labelIndex: number, patch: Partial<CustomLabelData>) => changeLabelSets(labelSets.map((set, at) => at === setIndex
    ? { ...set, labels: set.labels.map((label, li) => {
      if (li !== labelIndex) return label;
      // Alternatives are embedded together with the prompt, not just suggestions.
      const changed = patch.prompt !== undefined && patch.prompt !== label.prompt;
      if (patch.alternatives !== undefined) return { ...label, ...patch, [manualAlternatives]: true as const };
      return changed && inherited(label)
        ? { ...label, ...patch, alternatives: [] }
        : { ...label, ...patch };
    }) } : set));
  const removeSet = (index: number) => changeLabelSets(labelSets.filter((_, at) => at !== index));
  const addLabel = (setIndex: number) => changeLabelSets(labelSets.map((set, at) => at === setIndex
    ? { ...set, labels: [...set.labels, { id: nextId("label", set.labels), prompt: "", threshold: 0.1 }] } : set));
  const removeLabel = (setIndex: number, labelIndex: number) => changeLabelSets(labelSets.map((set, at) => at === setIndex
    ? { ...set, labels: set.labels.filter((_, li) => li !== labelIndex) } : set));
  const invalidLabels = labelSets.some((set) =>
    invalidId(set.id, labelSets) || set.labels.length === 0 || set.labels.some((label) =>
      invalidId(label.id, set.labels) || invalidPrompt(label.prompt) ||
      (label.alternatives?.length ?? 0) > 8 || label.alternatives?.some(invalidPrompt) || label.threshold === "" ||
      (label.threshold !== undefined && !(label.threshold >= 0 && label.threshold <= 1))));
  const saveLabels = async () => {
    if (!activePreset || invalidLabels || saving) return;
    setSaving(true); setFailed(false); setLabelNote(null);
    try {
      const response = await fetch("/detector/presets", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: activePreset.id, update: true, title: activePreset.title ?? activePreset.id, label_sets: labelSets }),
      });
      if (!response.ok) throw new Error("failed");
      setBuiltinClones(current => {
        const next = new Set(current);
        next.delete(activePreset.id);
        return next;
      });
      resetLabels();
      setLabelNote(t("detector.labelsSaved"));
      await load();
    } catch { setFailed(true); } finally { setSaving(false); }
  };
  const enabled = config?.enabled === true;
  const threshold = config?.tag_threshold_scale ?? status?.effective_tag_threshold_scale ?? 1;
  return <>
    <SettingSwitch icon={ScanEye} label={t("detector.title")} hint={t("detector.hint")} on={enabled}
      busy={saving} disabled={config === null || saving} onToggle={() => void save({ enabled: !enabled })} />
    {(failed || status?.preset_error) && <div role="alert" className="flex flex-wrap items-center gap-2 px-3 text-xs">
      {t("detector.settingsFailed")}
      <button type="button" className="cr-chip cr-small" disabled={saving} onClick={() => void load()}>{t("create.prompt.retry")}</button>
    </div>}
    {enabled && <fieldset className="min-w-0 max-w-2xl rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)]/40">
      <legend className="mx-2 px-1 text-[13px] font-medium">{t("detector.checksTitle")}</legend>
        {status?.presets && status.presets.length > 0 && <label className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px] font-medium">
          <span>{t("detector.statusPreset")}</span>
          <select className="min-w-0 max-w-full flex-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1"
            aria-label={t("detector.statusPreset")} disabled={saving || scanActive} value={status.active_preset ?? "library"}
            onChange={(event) => {
              const preset = event.currentTarget.value;
              void save({ preset, extra_presets: config?.extra_presets?.filter((id) => id !== preset) });
            }}>
            {status.presets.map((preset) => <option key={preset.id} value={preset.id}>{preset.title ?? preset.id}</option>)}
          </select>
        </label>}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-x-3 gap-y-1 px-3 py-2 text-[13px]">
        {DETECTOR_CHECKS.map((check) => (
          <label key={check} className="flex min-h-7 cursor-pointer items-center gap-2">
            <input type="checkbox" checked={config?.checks?.[check] ?? status?.effective_checks?.[check] ?? false} disabled={saving}
              onChange={(event) => void save({ checks: { [check]: event.currentTarget.checked } })} />
            {t((`detector.checks.${check}`) as "detector.title")}
          </label>
        ))}
      </div>
      <label className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
        {t("detector.threshold")}
        <select className="max-w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5"
          disabled={saving} value={String(threshold)}
          onChange={(event) => void save({ tag_threshold_scale: Number(event.currentTarget.value) })}>
          {Array.from(new Set([...TAG_THRESHOLDS, threshold])).sort((a, b) => a - b).map((value) => <option key={value} value={String(value)}>{value.toLocaleString(i18n.language)}</option>)}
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
      </div>}
      {extraOptions && extraOptions.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[13px]">
          <span>{t("detector.extraPresets")}</span>
          {extraOptions.map((preset) => {
            const active = (config?.extra_presets ?? []).includes(preset.id);
            return <label key={preset.id} className="flex min-h-7 cursor-pointer items-center gap-1.5">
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
            <button type="button" className="cr-chip cr-small" disabled={saving || labelSets.length >= 32} onClick={addSet}>
              <Plus size={14} aria-hidden="true" />{t("detector.addLabelSet")}
            </button>
          </div>
          <p className="mt-1 text-xs text-[var(--color-muted)]">{t("detector.labelsHint")}</p>
          {labelSets.map((set, setIndex) => (
            <div key={setIndex} className="mt-2 space-y-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)]/40 p-2">
              <div className="flex flex-wrap items-center gap-2">
                <input className="w-32 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1" placeholder={t("detector.labelSetId")} aria-label={t("detector.labelSetId")}
                  aria-invalid={invalidId(set.id, labelSets)} value={set.id} disabled={saving} onChange={(event) => patchSet(setIndex, { id: event.currentTarget.value })} />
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
                    aria-invalid={invalidId(label.id, set.labels)} value={label.id} disabled={saving} onChange={(event) => patchLabel(setIndex, labelIndex, { id: event.currentTarget.value })} />
                  <input className="min-w-40 flex-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1" placeholder={t("detector.labelPrompt")} aria-label={t("detector.labelPrompt")}
                    aria-invalid={invalidPrompt(label.prompt)} value={label.prompt} disabled={saving} onChange={(event) => patchLabel(setIndex, labelIndex, { prompt: event.currentTarget.value })} />
                  <input type="number" step="0.01" min="0" max="1" className="w-20 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1"
                    aria-label={t("detector.thresholdShort")} title={t("detector.thresholdShort")} value={label.threshold ?? 0.1} disabled={saving}
                    aria-invalid={label.threshold === "" || (label.threshold !== undefined && (label.threshold < 0 || label.threshold > 1))}
                    onChange={(event) => patchLabel(setIndex, labelIndex, { threshold: event.currentTarget.value === "" ? "" : event.currentTarget.valueAsNumber })} />
                  <button type="button" className="cr-chip cr-small" disabled={saving || set.labels.length === 1} aria-label={t("detector.removeLabel")} title={t("detector.removeLabel")}
                    onClick={() => removeLabel(setIndex, labelIndex)}><Trash2 size={13} aria-hidden="true" /></button>
                  {label.alternatives !== undefined && <label className="grid w-full gap-1 text-xs text-[var(--color-muted)]">
                    {t(inherited(label) ? "detector.alternativePrompts" : "detector.manualAlternatives")}
                    <textarea rows={Math.max(1, Math.min(4, label.alternatives.length))} disabled={saving}
                      className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[var(--color-text)]"
                      aria-invalid={label.alternatives.length > 8 || label.alternatives.some(invalidPrompt)}
                      value={label.alternatives.join("\n")} onChange={(event) => {
                        const text = event.currentTarget.value;
                        patchLabel(setIndex, labelIndex, { alternatives: text ? text.split("\n") : [] });
                      }} />
                  </label>}
                </div>
              ))}
              <button type="button" className="cr-chip cr-small" disabled={saving || set.labels.length >= 256} onClick={() => addLabel(setIndex)}>
                <Plus size={13} aria-hidden="true" />{t("detector.addLabel")}
              </button>
            </div>
          ))}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className="cr-chip cr-small" disabled={saving || invalidLabels || !labelDraft} onClick={() => void saveLabels()}>{t("detector.saveLabels")}</button>
            {labelDraft && <button type="button" className="cr-chip cr-small" disabled={saving} onClick={resetLabels}>{t("detector.resetLabels")}</button>}
            {invalidLabels && <span role="status" className="text-xs text-[var(--color-warn)]">{t("detector.labelsInvalid")}</span>}
            {labelNote && !labelDraft && <span role="status" className="text-xs text-[var(--color-muted)]">{labelNote}</span>}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
        <input className="min-w-40 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5"
          maxLength={80} value={customName} disabled={saving}
          aria-label={t("detector.customPresetName")} placeholder={t("detector.customPresetName")}
          onChange={(event) => setCustomName(event.currentTarget.value)} />
        <button type="button" className="cr-chip cr-small" disabled={saving || scanActive || !customName.trim()}
          onClick={() => void createPreset()}>{t("detector.createPreset")}</button>
        {status?.rollback_available && <button type="button" className="cr-chip cr-small" disabled={saving || scanActive}
          onClick={() => void rollbackPresets()}>{t("detector.rollbackPresets")}</button>}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--color-border)] px-3 py-2 text-[13px]">
        <button type="button" className="cr-chip cr-small" disabled={saving || detecting || scanActive}
          onClick={() => void startScan(false)}>{t("detector.detectMissing")}</button>
        <button type="button" className="cr-chip cr-small" disabled={saving || detecting || scanActive}
          onClick={() => void startScan(true)}>{t("detector.rescanAll")}</button>
        {detectNote && <span role="status" className="text-xs text-[var(--color-muted)]">{detectNote}</span>}
      </div>
    </fieldset>}
  </>;
}
