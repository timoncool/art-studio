import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Box, GraduationCap, House, Images, ListOrdered, Puzzle, Sparkles, Workflow } from "lucide-react";
import { actionOf } from "../../lib/keymap";
import { useKeymap, withKey } from "../../lib/keyStore";
import { useStore, type Section } from "../../store";
import { useQueueCounts } from "../queue/useQueueCounts";
import "../queue/queue.css";

const ICONS: Record<Section, ComponentType<{ size?: number; strokeWidth?: number }>> = {
  home: House, create: Sparkles, library: Images, models: Box, training: GraduationCap, scenarios: Workflow, plugins: Puzzle, queue: ListOrdered,
};
const GROUPS: Section[][] = [["home", "create", "library"], ["models", "training", "scenarios", "plugins"]];

/** The sections of the studio, down the left edge. */
export default function Rail() {
  const { t } = useTranslation();
  const section = useStore((s) => s.section);
  const setSection = useStore((s) => s.setSection);
  useKeymap();
  const queued = useQueueCounts();
  const badge = queued.active + queued.interrupted;
  const item = (name: Section) => {
    const Icon = ICONS[name];
    const on = name === section;
    return (
      <button
        key={name}
        type="button"
        title={actionOf(`section-${name}`) ? withKey(t(`rail.${name}`), `section-${name}`) : t(`rail.${name}`)}
        aria-current={on ? "page" : undefined}
        onClick={() => setSection(name)}
        className={`relative w-[76px] pt-2 pb-1.5 rounded-lg flex flex-col items-center gap-1 text-[10.5px] leading-tight transition-colors ${on ? "bg-[var(--color-surface-2)] text-[var(--color-text)] shadow-[inset_0_1px_0_var(--color-hairline)]" : "text-[var(--color-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface)]"}`}
      >
        {on && <span className="absolute -left-1 top-2.5 bottom-2.5 w-[3px] rounded-sm bg-[var(--color-accent)]" />}
        <Icon size={18} strokeWidth={1.75} />
        <span className="whitespace-nowrap">{t(`rail.${name}`)}</span>
        {name === "queue" && badge > 0 && <span className={`rail-count mono${queued.interrupted > 0 ? " attention" : ""}`} role="img" aria-label={t("queue.rail", { n: badge })}>{badge}</span>}
      </button>
    );
  };
  return (
    <nav aria-label={t("rail.label")} className="w-[84px] shrink-0 flex flex-col items-center gap-1 py-3 border-r border-[var(--color-border)]">
      {GROUPS[0].map(item)}
      <hr className="w-8 border-0 border-t border-[var(--color-border)] my-2" />
      {GROUPS[1].map(item)}
      <span className="flex-1" />
      {item("queue")}
    </nav>
  );
}
