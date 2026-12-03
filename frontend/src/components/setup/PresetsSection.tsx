import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, SELECTION_CHANGED } from "../../lib/api";
import { SETTINGS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { shown, type Shown } from "../../lib/errorText";
import { openSettings } from "../../lib/settingsNav";
import Hint from "../Hint";
import { Problem } from "../shell/Problem";

// The hardware preset: GPU / VRAM detection gives the recommended quants, but the person may apply any preset. The cloud preset turns OpenRouter on for all stages, so it works on a weak PC without its own GPU.
export default function PresetsSection({ onApplied }: { onApplied?: () => void }) {
  const { t } = useTranslation();
  const presetId = useId();
  const [data, setData] = useState<Awaited<ReturnType<typeof api.hwPresets>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [readError, setReadError] = useState<Shown | null>(null);
  const [applyError, setApplyError] = useState<{ problem: Shown; id: string } | null>(null);
  // «custom» writes nothing, so the settings still hold the preset they were on
  const [custom, setCustom] = useState(false);
  const load = () => {
    api.hwPresets().then((presets) => {
      setData(presets);
      setReadError(null);
    }, (error: unknown) => setReadError(shown(error)));
  };
  useEffect(() => { load(); }, []);
  useChanged(SETTINGS_CHANGED, load);
  useChanged(SELECTION_CHANGED, load);
  const apply = async (id: string) => {
    setBusy(true);
    setApplyError(null);
    try {
      await api.applyPreset(id);
      setCustom(id === "custom");
      onApplied?.();
    } catch (error) {
      setApplyError({ problem: shown(error), id });
    } finally {
      setBusy(false);
    }
  };
  const hw = data?.hardware;
  const cur = custom ? "custom" : data?.current ?? "";
  const curP = data?.presets.find((p) => p.id === cur);
  return (
    <div className="mb-4 pb-3 border-b border-[var(--color-border)]">
      <div className="text-[11px] uppercase tracking-[0.16em] text-[var(--color-muted)] mb-1.5"><label htmlFor={presetId}>{t("hwPreset.title")}</label> <Hint text={t("frame.tips.preset")} /></div>
      <div className="px-2.5 py-2 rounded-lg bg-[var(--color-surface-2)] border border-[var(--color-border)]">
        <div className="flex items-center gap-2.5">
          <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[var(--color-accent)]" />
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-medium truncate">{hw ? (hw.hasGpu ? t("hwPreset.gpu", { name: hw.gpuName, gb: hw.totalVramGb.toFixed(0) }) : t("hwPreset.noGpu")) : "…"}</div>
            <div className="mono text-[10px] text-[var(--color-muted)] break-words">{curP?.subtitle ?? t("hwPreset.ram", { gb: hw?.totalRamGb.toFixed(0) ?? "?" })}</div>
          </div>
          <select id={presetId} value={cur} onChange={(e) => apply(e.target.value)} disabled={!data || busy}
            className="shrink-0 bg-[var(--color-surface)] border border-[var(--color-border)] rounded-md px-2 py-1 text-[11px] mono focus:border-[var(--color-accent)] focus:outline-none disabled:opacity-50">
            {(data?.presets ?? []).map((p) => <option key={p.id} value={p.id}>{p.title}{p.id === hw?.recommended ? " ★" : ""}</option>)}
          </select>
        </div>
      </div>
      {applyError && <Problem problem={applyError.problem} actions={applyError.problem.code === "http_400"
        ? [{ label: t("shell.crash.details"), run: () => openSettings("quality:diagnostics") }]
        : [{ label: t("shell.problem.retry"), run: () => void apply(applyError.id) }]} />}
      {!applyError && readError && <Problem problem={readError} actions={[{ label: t("shell.problem.retry"), run: load }]} />}
    </div>
  );
}
