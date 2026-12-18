import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PlugZap, RefreshCw } from "lucide-react";
import { api } from "../lib/api";
import { lostAfter, overdue, watchVisibility, WATCH_EVERY_MS } from "../lib/serviceWatch";

const RETRY_MS = 2000;

export default function ServerOffline({ onReconnect }: { onReconnect?: () => void }) {
  const { t } = useTranslation();
  const [rechecking, setRechecking] = useState(() => Boolean(onReconnect && document.hidden));
  const [seconds, setSeconds] = useState(0);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = useRef<(() => void) | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();

  useLayoutEffect(() => {
    const banner = dialog.current;
    if (!banner) return;
    const previousFocus = document.activeElement;
    banner.showModal();
    retryButton.current?.focus();
    return () => {
      banner.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [rechecking]);

  useEffect(() => {
    let suspended = Boolean(onReconnect && document.hidden);
    let resumeMisses: number | null = suspended ? 0 : null;
    let pending: { controller: AbortController; timeout: number | undefined } | null = null;
    const probe = () => {
      if (pending || suspended || (onReconnect && document.hidden)) return;
      const controller = new AbortController();
      const deadline = Date.now() + WATCH_EVERY_MS;
      const settle = (reachable: boolean, problem: string | null = null) => {
        if (pending?.controller !== controller) return;
        window.clearTimeout(pending.timeout);
        pending = null;
        setChecking(false);
        setError(problem);
        if (!reachable) {
          if (resumeMisses !== null && !document.hidden) {
            const next = lostAfter(resumeMisses, false);
            if (overdue(deadline)) resumeMisses = 0;
            else if (!next.lost) resumeMisses = next.misses;
            else {
              resumeMisses = null;
              setRechecking(false);
            }
          }
          return;
        }
        if (onReconnect) onReconnect();
        else window.location.reload();
      };
      const timeout = onReconnect ? window.setTimeout(() => {
        controller.abort();
        settle(false);
      }, WATCH_EVERY_MS) : undefined;
      pending = { controller, timeout };
      setChecking(true);
      api.serverReachable(onReconnect ? controller.signal : undefined).then(settle, (problem: unknown) => {
        settle(false, problem instanceof Error ? problem.message : String(problem));
      });
    };
    check.current = probe;
    const started = Date.now();
    const tick = window.setInterval(() => setSeconds(Math.round((Date.now() - started) / 1000)), 1000);
    const retry = window.setInterval(probe, RETRY_MS);
    const cancel = () => {
      if (!pending) return;
      const previous = pending;
      pending = null;
      window.clearTimeout(previous.timeout);
      previous.controller.abort();
    };
    // A banner from the previous foreground session must not steal focus
    // on return unless a fresh request confirms the outage is still active.
    const unsubscribe = onReconnect ? watchVisibility((visible) => {
      suspended = !visible;
      resumeMisses = 0;
      cancel();
      setRechecking(true);
      if (visible) probe();
    }) : undefined;
    return () => {
      unsubscribe?.();
      check.current = null;
      window.clearInterval(tick);
      window.clearInterval(retry);
      cancel();
    };
  }, [onReconnect]);

  if (rechecking) return null;

  const content = (
    <>
      <div className="mx-auto grid place-items-center w-12 h-12 rounded-full bg-[color-mix(in_oklab,var(--color-warn)_14%,transparent)] text-[var(--color-warn)]">
        <PlugZap size={22} />
      </div>
      <h2 id={titleId} className={onReconnect ? "mt-2 text-lg font-bold" : "mt-4 text-2xl font-extrabold tracking-tight"}>{t("offline.title")}</h2>
      <p id={bodyId} className="mt-3 text-[14px] leading-relaxed text-[var(--color-muted)]">{t("offline.body")}</p>
      <p className="mt-2 mono tabnum text-[12px] text-[var(--color-muted)]">{t("offline.retrying", { seconds })}</p>
      {error && <p className="mt-2 mono text-[11px] text-[var(--color-warn)] break-words">{error}</p>}
      <button ref={retryButton} type="button" onClick={() => check.current?.()} aria-disabled={onReconnect ? checking : undefined} disabled={!onReconnect && checking}
        className={`${onReconnect ? "mt-3" : "mt-5"} inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[13px] font-semibold hover:border-[var(--color-accent)] hover:text-[var(--color-accent)] disabled:opacity-60 aria-disabled:opacity-60 transition-colors`}>
        <RefreshCw size={14} className={checking ? "animate-spin" : undefined} />{t("offline.retry")}
      </button>
    </>
  );

  return onReconnect ? (
    <dialog ref={dialog} data-service-offline role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId}
      onCancel={(event) => event.preventDefault()}
      className="fixed inset-x-0 top-4 bottom-auto mx-auto w-[min(92vw,36rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-xl border border-[var(--color-warn)] bg-[var(--color-overlay)] px-4 py-3 text-center text-[var(--color-text)] shadow-xl backdrop:bg-transparent">
      {content}
    </dialog>
  ) : (
    <div className="flex-1 grid place-items-center px-6 py-10">
      <div role="alert" className="w-full max-w-md text-center">{content}</div>
    </div>
  );
}
