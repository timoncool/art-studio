import { useTranslation } from "react-i18next";
import { CircleHelp } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useFrame } from "../../lib/frame";
import type { HelpTopicId } from "../../lib/helpTopics";
import { heard, isPaletteOpen, isRecording, useKeymap, withKey } from "../../lib/keyStore";
import { modalOpen } from "../../lib/modal";

/** Opens the help at the topic of the panel it stands on. Hidden with the other "?" marks when help mode is off. */
export default function PanelHelp({ topic }: { topic: HelpTopicId }) {
  const { t } = useTranslation();
  const { overrides } = useKeymap();
  const label = t("frame.hints.panel");
  const open = () => useFrame.getState().openHelp(topic);
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (topic !== "settings" || event.defaultPrevented || isRecording() || isPaletteOpen() || modalOpen() || !heard(event, "help")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) open();
  };
  return (
    <button type="button" title={topic === "settings" ? withKey(label, "help", overrides) : label} aria-label={label} onClick={open} onKeyDown={onKeyDown}
      className="hint-mark grid h-7 w-7 place-items-center rounded-md text-[var(--color-muted)] transition-colors hover:text-[var(--color-accent-2)]">
      <CircleHelp size={15} />
    </button>
  );
}
