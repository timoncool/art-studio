import { Component, Suspense, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, TriangleAlert, X } from "lucide-react";

/** The code a part of the window that could not be loaded or shown is named by. */
export const PART_FAILED = "window.part_failed";

const reloadWindow = () => window.location.reload();

/** Section 15: a load under this long shows nothing, so a part served from disk does not flash a line. */
export const LOADING_QUIET_MS = 1000;

function Loading({ floating }: { floating: boolean }) {
  const { t } = useTranslation();
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), LOADING_QUIET_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!late) return null;
  return <p role="status" className={`text-[12px] text-[var(--color-muted)] ${floating ? "fixed bottom-4 right-4 z-[90] rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2" : "px-3 py-2"}`}>{t("lazy.loading")}</p>;
}

function Failed({ detail, floating, onReload, onClose }: { detail: string; floating: boolean; onReload: () => void; onClose?: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className={`flex items-start gap-2 rounded-lg border border-[var(--color-warn)] bg-[var(--color-surface)] px-3 py-2 text-[12px] ${floating ? "fixed bottom-4 right-4 z-[90] max-w-sm" : ""}`}>
      <TriangleAlert size={14} className="mt-0.5 shrink-0 text-[var(--color-warn)]" />
      <div className="min-w-0 flex-1 space-y-1">
        <p>{t("lazy.failed", { code: PART_FAILED })}</p>
        <p className="mono break-words text-[11px] text-[var(--color-muted)]">{detail}</p>
        <button type="button" onClick={onReload} className="inline-flex items-center gap-1.5 rounded-md border border-[var(--color-border)] px-2.5 py-1 hover:bg-[var(--color-surface-2)]">
          <RefreshCw size={12} />{t("lazy.reload")}
        </button>
      </div>
      {onClose && <button type="button" onClick={onClose} aria-label={t("lazy.close")} title={t("lazy.close")} className="shrink-0 text-[var(--color-muted)] hover:text-[var(--color-text)]"><X size={13} /></button>}
    </div>
  );
}

type Props = {
  children: ReactNode;
  /** Shown over the page (a part that is itself a window over the page) instead of in place. */
  floating?: boolean;
  onClose?: () => void;
  onReload?: () => void;
};

/** A part of the window loaded on demand: while it loads it shows nothing for a second, then says it is loading; if its file cannot be loaded or it fails to draw, it names the failure and offers to reload the window, and the rest of the window stays. */
export default class LazyPart extends Component<Props, { error: string | null }> {
  state = { error: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`[ERROR] ${PART_FAILED}:`, error, info.componentStack);
  }

  render() {
    const floating = this.props.floating === true;
    if (this.state.error !== null) {
      return <Failed detail={this.state.error} floating={floating} onReload={this.props.onReload ?? reloadWindow} onClose={this.props.onClose} />;
    }
    return <Suspense fallback={<Loading floating={floating} />}>{this.props.children}</Suspense>;
  }
}
