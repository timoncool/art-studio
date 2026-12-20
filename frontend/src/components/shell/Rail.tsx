import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Bot, Box, GraduationCap, House, Images, ListOrdered, Puzzle, Sparkles, Workflow } from "lucide-react";
import { useAssistantStore } from "../../lib/assistant";
import { useCommands } from "../../lib/commands";
import { useFrame } from "../../lib/frame";
import { RAIL_ICONS_BELOW, railShowsWords } from "../../lib/headerLevels";
import { actionOf } from "../../lib/keymap";
import { useKeymap, withKey } from "../../lib/keyStore";
import { useStore, type Section } from "../../store";
import { Tip } from "../Hint";
import { useQueueCounts } from "../queue/useQueueCounts";
import "../queue/queue.css";

const ICONS: Record<Section, ComponentType<{ size?: number; strokeWidth?: number }>> = {
  home: House, create: Sparkles, library: Images, models: Box, training: GraduationCap, scenarios: Workflow, plugins: Puzzle, queue: ListOrdered,
};
const GROUPS: Section[][] = [["create", "library"], ["models", "scenarios", "plugins"]];

/** The sections of the studio, down the left edge. */
export default function Rail() {
  const { t } = useTranslation();
  const section = useStore((s) => s.section);
  const setSection = useStore((s) => s.setSection);
  const assistantOpen = useAssistantStore((s) => s.open);
  const words = useFrame((s) => railShowsWords(s.width ?? RAIL_ICONS_BELOW, s.rail));
  useKeymap();
  const queued = useQueueCounts();
  const badge = queued.active + queued.interrupted;
  const item = (name: Section) => {
    const Icon = ICONS[name];
    const on = name === section;
    const label = t(`rail.${name}`);
    const shortcut = actionOf(`section-${name}`) ? withKey(label, `section-${name}`) : label;
    const counts = name === "queue" && badge ? [
      queued.active > 0 && t("queue.status.busy", { running: queued.running, waiting: queued.waiting }),
      queued.interrupted > 0 && t("queue.status.interrupted", { n: queued.interrupted }),
    ].filter(Boolean).join(" · ") : "";
    const tip = [(!words || shortcut !== label) && shortcut, counts].filter(Boolean).join(" · ");
    const button = (
      <button
        key={name}
        type="button"
        aria-current={on ? "page" : undefined}
        aria-label={words ? undefined : label}
        aria-description={counts || undefined}
        onClick={() => setSection(name)}
        className={`relative rounded-lg flex flex-col items-center gap-1 text-[10.5px] leading-tight transition-colors ${words ? "w-[76px] pt-2 pb-1.5" : "w-10 h-10 justify-center"} ${on ? "bg-[var(--color-surface-2)] text-[var(--color-text)] shadow-[inset_0_1px_0_var(--color-hairline)]" : "text-[var(--color-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface)]"}`}
      >
        {on && <span className="absolute -left-1 top-2.5 bottom-2.5 w-[3px] rounded-sm bg-[var(--color-accent)]" />}
        <Icon size={18} strokeWidth={1.75} />
        {words && <span className="whitespace-nowrap">{t(`rail.${name}`)}</span>}
        {counts && <span className={`rail-count tabnum${queued.active ? "" : " interrupted"}`} aria-hidden="true">{badge > 99 ? "99+" : badge}</span>}
      </button>
    );
    return <Tip key={name} text={tip}>{button}</Tip>;
  };
  const assistant = (
    <button
      type="button"
      data-rail-item="assistant"
      aria-pressed={assistantOpen}
      aria-label={words ? undefined : t("rail.assistant")}
      onClick={() => useAssistantStore.getState().toggle()}
      className={`relative rounded-lg flex flex-col items-center gap-1 text-[10.5px] leading-tight transition-colors ${words ? "w-[76px] pt-2 pb-1.5" : "w-10 h-10 justify-center"} ${assistantOpen ? "bg-[var(--color-surface-2)] text-[var(--color-text)] shadow-[inset_0_1px_0_var(--color-hairline)]" : "text-[var(--color-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface)]"}`}
    >
      {assistantOpen && <span className="absolute -left-1 top-2.5 bottom-2.5 w-[3px] rounded-sm bg-[var(--color-accent)]" />}
      <Bot size={18} strokeWidth={1.75} />
      {words && <span className="whitespace-nowrap">{t("rail.assistant")}</span>}
    </button>
  );
  const toggle = t(words ? "frame.rail.icons" : "frame.rail.words");
  useCommands("rail", [{ id: "frame.rail.toggle", label: toggle, group: t("palette.groups.window"), run: () => useFrame.getState().setRail(words ? "icons" : "words") }]);
  return (
    <nav aria-label={t("rail.label")} data-rail={words ? "words" : "icons"} className={`shrink-0 flex flex-col items-center gap-1 py-3 border-r border-[var(--color-border)] ${words ? "w-[84px]" : "w-14"}`}>
      {GROUPS[0].map(item)}
      <hr className="w-8 border-0 border-t border-[var(--color-border)] my-2" />
      {GROUPS[1].map(item)}
      <span className="flex-1" />
      {item("queue")}
      <Tip text={t("assistant.title")}>{assistant}</Tip>
    </nav>
  );
}
