import { useTranslation } from "react-i18next";
import { Eye, Gauge, ImageOff, Inbox, Sparkles } from "lucide-react";
import { QUICK_CLEANUPS, type QuickCleanupId } from "./quickActions";

const ICONS = { lowQuality: ImageOff, lowAiScore: Sparkles, lowTechScore: Gauge, mature: Eye, pending: Inbox } as const;
const HINTS = {
  lowQuality: "library.quickActions.lowQualityHint",
  lowAiScore: "library.quickActions.lowAiScoreHint",
  lowTechScore: "library.quickActions.lowTechScoreHint",
} as const;

type Props = {
  active: QuickCleanupId | null;
  onApply: (id: QuickCleanupId) => void;
};

export default function LibraryQuickActions({ active, onApply }: Props) {
  const { t } = useTranslation();
  return <section className="lb-quick" aria-label={t("library.quickActions.label")}>
    <span className="lb-quick-title">{t("library.quickActions.label")}</span>
    <div className="lb-chip-cloud">
      {QUICK_CLEANUPS.map((preset) => {
        const Icon = ICONS[preset.id];
        const hint = preset.id in HINTS ? HINTS[preset.id as keyof typeof HINTS] : undefined;
        return <button key={preset.id} type="button"
          className="cr-chip cr-small lb-quick-chip aria-pressed:border-[var(--color-accent)]!"
          aria-pressed={active === preset.id}
          title={hint !== undefined && preset.limit !== undefined ? t(hint, { limit: preset.limit }) : undefined}
          onClick={() => onApply(preset.id)}>
          <Icon size={14} aria-hidden="true" />
          {t(`library.quickActions.${preset.id}`)}
          {preset.limit !== undefined && <span className="lb-chip-count">≤ {preset.limit}</span>}
        </button>;
      })}
    </div>
  </section>;
}
