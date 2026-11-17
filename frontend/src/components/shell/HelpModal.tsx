import { useTranslation } from "react-i18next";
import { HelpCircle, X } from "lucide-react";
import AboutBlocks from "./AboutBlocks";
import { named } from "../../lib/a11y";
import { useEscapeLayer } from "../../lib/escape";

export default function HelpModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  useEscapeLayer(onClose);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center glass-scrim anim-fade" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="help-title" className="w-[min(92vw,560px)] max-h-[86vh] overflow-y-auto rounded-xl glass-panel anim-pop p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <span id="help-title" className="flex items-center gap-2 font-semibold"><HelpCircle size={17} className="text-[var(--color-accent)]" />{t("help.title")}</span>
          <button onClick={onClose} {...named(t("a11y.close"))} className="text-[var(--color-muted)] hover:text-[var(--color-text)]"><X size={16} /></button>
        </div>
        <AboutBlocks />
        <section className="mt-4" data-help-part="rollback">
          <h4 className="text-[11px] uppercase tracking-[0.14em] text-[var(--color-muted)] mb-1.5">{t("shell.help.rollbackTitle")}</h4>
          <p className="text-[12px] leading-relaxed text-[var(--color-muted)]">{t("shell.help.rollbackBody")}</p>
        </section>
      </div>
    </div>
  );
}
