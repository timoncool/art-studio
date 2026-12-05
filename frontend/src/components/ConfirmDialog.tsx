import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, TriangleAlert } from "lucide-react";
import { useEscapeLayer } from "../lib/escape";
import { captureModalReturn, confirmationReturns, isLiveLayerFocus, MODAL, topModal, type ModalReturnIntent } from "../lib/modal";
import { useModalTab } from "../lib/modalTab";

export default function ConfirmDialog({ title, message, extra, confirmLabel, danger = false, disabled = false, onConfirm, onCancel }: {
  title: string;
  message: string;
  /** A control under the message, such as "do not ask again". */
  extra?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  /** The action cannot go ahead now (the message says why): only Cancel. */
  disabled?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnRef = useRef<{ initial: ModalReturnIntent; intent: ModalReturnIntent } | null>(null);
  const preferCancel = danger || disabled;
  const titleId = useId();
  const messageId = useId();
  useModalTab(dialogRef);

  const runConfirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    // A replayed layout effect sees the confirmation's focused button, not its opener.
    if (!returnRef.current) {
      const intent = captureModalReturn(document.activeElement);
      returnRef.current = { initial: intent, intent };
    }
    const focusReturn = returnRef.current;
    confirmationReturns.set(dialog, focusReturn);
    const top = topModal(document);
    if (top === dialog || (top && dialog.contains(top) && !top.contains(document.activeElement))) {
      dialog.querySelector<HTMLElement>("[data-modal-focus-entry]")?.focus({ preventScroll: true });
    }
    return () => {
      confirmationReturns.delete(dialog);
      const { opener, loadingTarget, commandFocus } = focusReturn.intent;
      const restore = (remaining: HTMLElement | null) => {
        const active = document.activeElement;
        if (isLiveLayerFocus(active) && !dialog.contains(active)) {
          const owner = active.closest(MODAL);
          if (!remaining || owner === remaining || (!owner && active === commandFocus)) return;
        }

        const target = isLiveLayerFocus(opener) && opener.closest(MODAL) === remaining
          ? opener : loadingTarget?.(remaining) ?? null;
        if (isLiveLayerFocus(target)) target.focus({ preventScroll: true });
      };
      if (focusReturn.intent !== focusReturn.initial || loadingTarget) {
        queueMicrotask(() => {
          if (!dialog.isConnected) restore(topModal(document));
        });
      } else {
        restore(topModal(document, dialog));
      }
    };
  }, []);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const active = document.activeElement;
    if (dialog && busy && topModal(document) === dialog && (active === document.body ||
      (dialog.contains(active) && active?.matches(":disabled")))) {
      dialog.focus({ preventScroll: true });
    }
  }, [busy]);
  useEscapeLayer(() => { if (!busy) onCancel(); }, true, true, dialogRef);

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center glass-scrim anim-fade" onClick={() => { if (!busy) onCancel(); }}>
      <div ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={messageId}
        tabIndex={-1} data-modal-focus-entry={busy || undefined}
        className="w-[min(92vw,420px)] rounded-xl glass-panel anim-pop p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          {danger && <TriangleAlert size={18} className="shrink-0 mt-0.5 text-[var(--color-warn)]" />}
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="font-semibold text-[15px]">{title}</h2>
            <p id={messageId} className="mt-1.5 text-[13px] leading-relaxed text-[var(--color-muted)] break-words">{message}</p>
          </div>
        </div>
        {extra && <div className="mt-3">{extra}</div>}
        {error && <p role="alert" className="mt-3 mono text-[11px] text-[var(--color-warn)] break-words">{error}</p>}
        <div data-resource-monitor-slot className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={busy}
            data-modal-focus-entry={(!busy && preferCancel) || undefined}
            className="px-3.5 py-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[13px] text-[var(--color-text)] hover:border-[#3a414c] disabled:opacity-40 transition-colors">
            {t("common.cancel")}
          </button>
          <button type="button" onClick={() => { void runConfirm(); }} disabled={busy || disabled}
            data-modal-focus-entry={(!busy && !preferCancel) || undefined}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[13px] font-semibold disabled:opacity-60 transition ${danger ? "bg-[#ef4444] text-white hover:brightness-110" : "bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] hover:brightness-105"}`}>
            {busy && <Loader2 size={13} className="animate-spin" />}{confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
