import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Bot, Box, GraduationCap, House, Images, ListOrdered, PanelLeftClose, PanelLeftOpen, Puzzle, Sparkles, Workflow } from "lucide-react";
import { useCommands } from "../../lib/commands";
import { useFrame } from "../../lib/frame";
import { RAIL_ICONS_BELOW, railShowsWords } from "../../lib/headerLevels";
import { actionOf } from "../../lib/keymap";
import { useKeymap, withKey } from "../../lib/keyStore";
import { openSettings } from "../../lib/settingsNav";
import { useStore, type Section } from "../../store";
import { Tip } from "../Hint";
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
  const words = useFrame((s) => railShowsWords(s.width ?? RAIL_ICONS_BELOW, s.rail));
  useKeymap();
  const queued = useQueueCounts();
  const badge = queued.active + queued.interrupted;
  const item = (name: Section) => {
    const Icon = ICONS[name];
    const on = name === section;
    const button = (
      <button
        key={name}
        type="button"
        title={actionOf(`section-${name}`) ? withKey(t(`rail.${name}`), `section-${name}`) : t(`rail.${name}`)}
        aria-current={on ? "page" : undefined}
        aria-label={words ? undefined : t(`rail.${name}`)}
        onClick={() => setSection(name)}
        className={`relative rounded-lg flex flex-col items-center gap-1 text-[10.5px] leading-tight transition-colors ${words ? "w-[76px] pt-2 pb-1.5" : "w-10 h-10 justify-center"} ${on ? "bg-[var(--color-surface-2)] text-[var(--color-text)] shadow-[inset_0_1px_0_var(--color-hairline)]" : "text-[var(--color-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface)]"}`}
      >
        {on && <span className="absolute -left-1 top-2.5 bottom-2.5 w-[3px] rounded-sm bg-[var(--color-accent)]" />}
        <Icon size={18} strokeWidth={1.75} />
        {words && <span className="whitespace-nowrap">{t(`rail.${name}`)}</span>}
        {name === "queue" && badge > 0 && <span className={`rail-count mono${queued.interrupted > 0 ? " attention" : ""}`} role="img" aria-label={t("queue.rail", { n: badge })}>{badge}</span>}
      </button>
    );
    return words ? button : <Tip key={name} text={t(`rail.${name}`)}>{button}</Tip>;
  };
  const assistant = (
    <button
      type="button"
      data-rail-item="assistant"
      title={words ? t("rail.assistantOpens") : undefined}
      aria-label={words ? undefined : t("rail.assistant")}
      onClick={() => openSettings("agent")}
      className={`relative rounded-lg flex flex-col items-center gap-1 text-[10.5px] leading-tight transition-colors text-[var(--color-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface)] ${words ? "w-[76px] pt-2 pb-1.5" : "w-10 h-10 justify-center"}`}
    >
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
      {words ? assistant : <Tip text={t("rail.assistantOpens")}>{assistant}</Tip>}
      <button type="button" onClick={() => useFrame.getState().setRail(words ? "icons" : "words")} title={toggle} aria-label={toggle} aria-pressed={words}
        className="mt-1 grid h-8 w-10 place-items-center rounded-lg text-[var(--color-muted)] transition-colors hover:bg-[var(--color-surface)] hover:text-[var(--color-text)]">
        {words ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
      </button>
    </nav>
  );
}
