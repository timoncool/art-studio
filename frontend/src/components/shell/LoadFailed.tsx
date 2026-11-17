import { Component, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { TriangleAlert, X } from "lucide-react";

const LOAD_FAILED = "window.load_failed";

function Said({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="fixed left-1/2 top-16 z-50 flex w-[min(440px,calc(100vw-32px))] -translate-x-1/2 items-start gap-2.5 rounded-xl border border-[var(--color-warn)] bg-[var(--color-surface)] px-3.5 py-3 text-[13px] leading-snug shadow-xl">
      <TriangleAlert size={16} className="mt-0.5 shrink-0 text-[var(--color-warn)]" />
      <div className="min-w-0 flex-1">
        <p>{t("frame.loadFailed")} <span className="mono text-[var(--color-muted)]">({LOAD_FAILED})</span></p>
        <button type="button" onClick={() => window.location.reload()}
          className="mt-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2.5 py-1 text-[12px] transition-colors hover:border-[var(--color-accent)]">{t("frame.loadFailedReload")}</button>
      </div>
      <button type="button" onClick={onClose} title={t("frame.loadFailedClose")} aria-label={t("frame.loadFailedClose")}
        className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--color-muted)] transition-colors hover:text-[var(--color-text)]"><X size={14} /></button>
    </div>
  );
}

/** A part of the window loaded on first use: when its file cannot be loaded, the window says so instead of going blank. */
export default class LoadFailed extends Component<{ children: ReactNode; onClose: () => void }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(problem: unknown): void {
    console.error("[ERROR] a part of the window could not be loaded:", problem);
  }

  render(): ReactNode {
    return this.state.failed ? <Said onClose={this.props.onClose} /> : this.props.children;
  }
}
