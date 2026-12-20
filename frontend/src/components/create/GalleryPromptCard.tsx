import { useState } from "react";
import { Copy, Check, Maximize } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { WorkSummary } from "../../lib/art";

export default function PromptCard({ work, view, shortcut }: { work: WorkSummary; shortcut: string; view: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(work.prompt);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return <>
    <section className="gallery-peek-prompt">
      <p tabIndex={0}>{work.prompt}</p>
      <button type="button" title={t("queue.copyPrompt")} aria-label={t("queue.copyPrompt")}
        onClick={copy} disabled={!work.prompt}>{copied ? <Check size={16} /> : <Copy size={16} />}</button>
    </section>
    <footer>
      <span role="status">{copied === false ? t("viewer.file.copyFailed") : copied ? t("agent.copied") : <kbd>{shortcut}</kbd>}</span>
      <button type="button" title={t("viewer.open")} aria-label={t("viewer.open")} onClick={view}><Maximize size={15} />{t("viewer.open")}</button>
    </footer>
  </>;
}
