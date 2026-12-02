import { useTranslation } from "react-i18next";
import { Undo2, X } from "lucide-react";
import { useCommands } from "../../lib/commands";
import { useUndo } from "../../lib/undo";

/** The notices of actions that were done at once and can be taken back: each stays at least six seconds, waits while
 * the pointer or the focus is on it, and leaves by "Undo", by its cross or by its time. */
export default function UndoHost() {
  const { t } = useTranslation();
  const items = useUndo((s) => s.items);
  const { takeBack, takeBackLast, dismiss, hold, release } = useUndo.getState();
  useCommands("undo", [{ id: "frame.undo", label: t("frame.undo.command"), group: t("palette.groups.window"), run: () => { takeBackLast(); }, disabled: items.length === 0 }]);
  if (items.length === 0) return null;
  return (
    <div role="region" aria-label={t("frame.undo.label")} className="pointer-events-none fixed inset-x-4 bottom-10 z-[85] flex flex-col items-center gap-2">
      {items.map((item) => (
        <div key={item.id} role="status" data-undo-notice={item.id}
          onMouseEnter={() => hold(item.id)} onMouseLeave={() => release(item.id)} onFocus={() => hold(item.id)} onBlur={() => release(item.id)}
          className="anim-pop pointer-events-auto flex max-w-[min(100%,560px)] items-center gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-overlay)] py-1.5 pl-3.5 pr-1.5 text-[13px] text-[var(--color-text)] shadow-xl">
          <span className="min-w-0 break-words">{t(item.words.key, item.words.values ?? {})}</span>
          <button type="button" onClick={() => takeBack(item.id)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2.5 py-1 text-[12px] font-semibold text-[var(--color-accent)] transition-colors hover:border-[var(--color-accent)]">
            <Undo2 size={14} />{t("frame.undo.undo")}
          </button>
          <button type="button" onClick={() => dismiss(item.id)} title={t("frame.undo.close")} aria-label={t("frame.undo.close")}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--color-muted)] transition-colors hover:text-[var(--color-text)]">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
