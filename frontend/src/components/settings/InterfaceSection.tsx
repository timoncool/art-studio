import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleHelp, Languages, Music, Scaling, SunMoon } from "lucide-react";
import { useFrame } from "../../lib/frame";
import Hint from "../Hint";
import PreviewSettings from "./PreviewSettings";
import DetectorSettings from "./DetectorSettings";
import AccentPicker from "./AccentPicker";
import { LANGS, LANG_NAMES, setLang, type Lang } from "../../lib/i18n";
import { playSfx, setSfxEnabled, sfxEnabled } from "../../lib/sfx";
import SettingSwitch from "./SettingSwitch";
import { THEMES, savedTheme, setTheme, type Theme } from "../../lib/theme";
import { setUiScale, storedUiScale, UI_SCALE_EVENT, UI_SCALE_MAX, UI_SCALE_MIN, UI_SCALE_STEP } from "../../lib/uiScale";

export default function InterfaceSection() {
  const { t, i18n } = useTranslation();
  const [sfx, setSfx] = useState(sfxEnabled());
  const [theme, setThemeState] = useState<Theme>(savedTheme());
  const [scale, setScale] = useState(storedUiScale());
  const hints = useFrame((s) => s.hints);
  const selectId = useId();
  const themeId = useId();
  const scaleId = useId();
  const scaleLabel = new Intl.NumberFormat(i18n.language, { style: "percent" }).format(scale / 100);
  useEffect(() => {
    const onScale = (e: Event) => setScale((e as CustomEvent<number>).detail);
    window.addEventListener(UI_SCALE_EVENT, onScale);
    return () => window.removeEventListener(UI_SCALE_EVENT, onScale);
  }, []);
  return (
    <div className="space-y-3">
    <div className="max-w-2xl rounded-lg border border-[var(--color-border)] divide-y divide-[var(--color-border)] bg-[var(--color-surface-2)]/40">
      <div className="flex flex-wrap items-center gap-3 px-3 py-2.5">
        <div className="flex min-w-0 flex-1 basis-56 items-center gap-3">
          <Languages size={15} className="shrink-0 text-[var(--color-accent-2)]" />
          <div className="min-w-0">
            <span className="block text-[13px] font-medium"><label htmlFor={selectId}>{t("prefs.uiLanguage")}</label> <Hint text={t("frame.tips.language")} /></span>
            <span className="block text-[11px] leading-snug text-[var(--color-muted)]">{t("prefs.uiLanguageHint")}</span>
          </div>
        </div>
        <select id={selectId} value={i18n.language as Lang} onChange={(e) => setLang(e.target.value as Lang)}
          className="ml-auto max-w-full bg-[var(--color-surface)] border border-[var(--color-border)] rounded-md px-2 py-1 text-[12px] focus:border-[var(--color-accent)] focus:outline-none">
          {LANGS.map((l) => <option key={l} value={l}>{LANG_NAMES[l]}</option>)}
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-3 px-3 py-2.5">
        <div className="flex min-w-0 flex-1 basis-56 items-center gap-3">
          <SunMoon size={15} className="shrink-0 text-[var(--color-accent-2)]" />
          <div className="min-w-0">
            <span className="block text-[13px] font-medium"><label htmlFor={themeId}>{t("prefs.theme")}</label> <Hint text={t("frame.tips.theme")} /></span>
            <span className="block text-[11px] leading-snug text-[var(--color-muted)]">{t("prefs.themeHint")}</span>
          </div>
        </div>
        <select id={themeId} value={theme} onChange={(e) => { const v = e.target.value as Theme; setThemeState(v); setTheme(v); }}
          className="ml-auto max-w-full bg-[var(--color-surface)] border border-[var(--color-border)] rounded-md px-2 py-1 text-[12px] focus:border-[var(--color-accent)] focus:outline-none">
          {THEMES.map((v) => <option key={v} value={v}>{t(`prefs.theme_${v}`)}</option>)}
        </select>
      </div>
      <AccentPicker />
      <div className="flex flex-wrap items-center gap-3 px-3 py-2.5">
        <div className="flex min-w-0 flex-1 basis-56 items-center gap-3">
          <Scaling size={15} className="shrink-0 text-[var(--color-accent-2)]" />
          <div className="min-w-0">
            <span className="block text-[13px] font-medium"><label htmlFor={scaleId}>{t("prefs.uiScale")}</label> <Hint text={t("frame.tips.scale", { min: UI_SCALE_MIN, max: UI_SCALE_MAX, step: UI_SCALE_STEP })} /></span>
            <span className="block text-[11px] leading-snug text-[var(--color-muted)]">{t("prefs.uiScaleHint")}</span>
          </div>
        </div>
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-3">
          <input id={scaleId} type="range" min={UI_SCALE_MIN} max={UI_SCALE_MAX} step={UI_SCALE_STEP} value={scale} aria-valuetext={scaleLabel}
            onChange={(e) => { const v = Number(e.target.value); setScale(v); setUiScale(v); }}
            className="w-32 max-w-full accent-[var(--color-accent)]" />
          <span aria-hidden="true" className="whitespace-nowrap text-right mono text-[11px] tabular-nums text-[var(--color-muted)]">{scaleLabel}</span>
        </div>
      </div>
      <SettingSwitch icon={CircleHelp} label={t("frame.hints.label")} hint={t("frame.hints.hint")} tip={t("frame.tips.hintsMode")} on={hints} onToggle={() => useFrame.getState().setHints(!hints)} />
      <SettingSwitch icon={Music} label={t("settings.sounds")} hint={t("prefs.soundsHint")} tip={t("frame.tips.sounds")} on={sfx}
        onToggle={() => { const v = !sfx; setSfx(v); setSfxEnabled(v); if (v) playSfx("notify"); }} />
    </div>
    <PreviewSettings />
    <DetectorSettings />
    </div>
  );
}
