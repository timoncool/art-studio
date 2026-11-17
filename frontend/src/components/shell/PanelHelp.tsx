import { useTranslation } from "react-i18next";
import { CircleHelp } from "lucide-react";
import { useFrame } from "../../lib/frame";
import type { HelpTopicId } from "../../lib/helpTopics";

/** Opens the help at the topic of the panel it stands on. Hidden with the other "?" marks when help mode is off. */
export default function PanelHelp({ topic }: { topic: HelpTopicId }) {
  const { t } = useTranslation();
  return (
    <button type="button" title={t("frame.hints.panel")} aria-label={t("frame.hints.panel")} onClick={() => useFrame.getState().openHelp(topic)}
      className="hint-mark grid h-7 w-7 place-items-center rounded-md text-[var(--color-muted)] transition-colors hover:text-[var(--color-accent-2)]">
      <CircleHelp size={15} />
    </button>
  );
}
