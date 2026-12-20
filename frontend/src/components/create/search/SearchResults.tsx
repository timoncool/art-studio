import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useCommands } from "../../../lib/commands";
import PageBoundary from "./PageBoundary";
import { searchChipLabel } from "./searchLabels";
import type { WorksSearch } from "./searchStore";
import { chipsOf, isFiltered } from "./worksQuery";

function SearchPending() {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return visible && <p role="status" className="cr-note inline-flex items-center gap-2">
    <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden="true" />
    {t("create.search.searching")}
  </p>;
}

export function SearchFeedback({ store, projectName, modelName, hiddenCount = 0 }: {
  store: WorksSearch; projectName: string | null; modelName: (id: string) => string;
  hiddenCount?: number;
}) {
  const { t, i18n } = useTranslation();
  const state = store((current) => current.state);
  const phase = store((current) => current.phase);
  const error = store((current) => current.error);
  const total = store((current) => current.facets?.total);
  const ranked = store((current) => current.facets?.semantic_results);
  const order = store((current) => current.chipOrder);
  const { resetFilters, setFilters, search } = store.getState();

  if (phase === "loading") return <SearchPending />;
  if (error && error.kind !== "moreFailed") {
    if (error.code === "semantic_unavailable" || error.code === "semantic_failed") {
      return <div className="cr-note warn">
        <p role="alert">{t("library.semantic.unavailable")}</p>
        <button className="cr-chip cr-small" type="button" onClick={() => setFilters({ semantic: false })}>
          {t("library.semantic.literal")}
        </button>
        <button className="cr-chip cr-small" type="button" onClick={() => void search()}>{t("create.search.retry")}</button>
      </div>;
    }
    const badQuery = error.kind === "badQuery";
    return <div className="cr-note warn">
      <p role="alert">{error.code === "color_index_pending" ? t("studioTools.pending")
        : error.code === "color_index_failed" ? t("studioTools.failed") : t(`create.search.${error.kind}`)}{error.code && <small className="mono"> ({error.code})</small>}</p>
      <button className="cr-chip cr-small" type="button" onClick={badQuery ? resetFilters : () => void search()}>
        {t(badQuery ? "create.search.reset" : "create.search.retry")}
      </button>
    </div>;
  }
  if (total === undefined) return null;
  if (total > 0) {
    const count = Math.max(0, total - hiddenCount);
    const formatted = new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language).format(count);
    return <p role="status" className="cr-note">
      {ranked ? t("library.semantic.matches", { formatted }) : t("create.search.found", { count, formatted })}
      {state.scope === "project" && projectName && t("create.search.inProject", { name: projectName })}
    </p>;
  }
  if (!isFiltered(state)) return null;
  const chips = chipsOf(state);
  const newest = chips.find(({ id }) => id === order.at(-1));
  const words = state.words.trim();
  return <div className="grid gap-1">
    <p role="status" className="cr-note">{words ? t("create.search.none", { words }) : t("create.search.noneFiltered")}</p>
    {chips.length > 0 && <div className="flex flex-wrap gap-1">
      {newest && <button className="cr-chip cr-small" type="button" onClick={() => setFilters(newest.remove)}>
        {t("create.search.drop", { name: searchChipLabel(t, newest, modelName) })}
      </button>}
      <button className="cr-chip cr-small gh" type="button" onClick={resetFilters}>{t("create.search.reset")}</button>
    </div>}
  </div>;
}

export function SearchMore({ store, onAdded, command, automatic = false, drain = false }: {
  drain?: boolean;
  automatic?: boolean;
  store: WorksSearch; onAdded?: (firstId: string) => void; command?: { id: string; group: string };
}) {
  const { t } = useTranslation();
  const phase = store((current) => current.phase);
  const next = store((current) => current.next);
  const failed = store((current) => current.error?.kind === "moreFailed" ? current.error : null);
  const hasResults = store((current) => current.found.length > 0);
  const pending = useRef(false);
  const mounted = useRef(false);
  const loading = phase === "more";
  const label = t(failed ? "create.search.retry" : "create.search.showMore");

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // A folder can span any number of pages. Its last tile need not be near
  // the scroll viewport, so waiting for an intersection would miss works.
  useEffect(() => {
    if (!drain || phase !== "ready" || next === null) return;
    const timer = window.setTimeout(() => {
      const state = store.getState();
      if (state.phase === "ready" && state.next === next) void state.more();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [drain, store, phase, next]);

  const loadMore = async () => {
    const { found, state, projectId, more, next, phase, error } = store.getState();
    if (!mounted.current || pending.current || next === null || (phase !== "ready" && error?.kind !== "moreFailed")) return;
    const existing = new Set(found.map(({ id }) => id));
    pending.current = true;
    try {
      await more();
      const after = store.getState();
      if (!mounted.current || after.phase !== "ready" || after.state !== state || after.projectId !== projectId) return;
      const first = after.found.find(({ id }) => !existing.has(id));
      if (first) onAdded?.(first.id);
    } finally {
      pending.current = false;
    }
  };

  useCommands(command?.id ?? "search-more", command && next !== null && (phase === "ready" || failed)
    ? [{ ...command, label, run: () => void loadMore() }]
    : []);

  if (phase === "loading" || phase === "failed" && !failed) return null;
  if (next === null && !failed && !loading) {
    return phase === "ready" && hasResults ? <p role="status" className="cr-note">{t("create.search.end")}</p> : null;
  }
  // Keep the explicit palette action for keyboard navigation. An automatic
  // continuation must not move focus or reveal a tile while the user scrolls.
  const observe = automatic && typeof IntersectionObserver !== "undefined";
  return <div className="grid justify-items-start gap-1">
    {observe && !drain && !failed && phase === "ready" && next !== null && <PageBoundary key={next} load={() => {
      const state = store.getState();
      if (state.phase === "ready" && state.next === next) void state.more();
    }} />}
    {failed && <p className="cr-note warn" role="alert">{t("create.search.moreFailed")}
      {failed.code && <small className="mono"> ({failed.code})</small>}
    </p>}
    <button type="button" className="cr-chip cr-small" data-auto-page={(observe || drain) && !failed || undefined} aria-disabled={loading} onClick={() => void loadMore()}>
      {loading ? <span role="status" className="inline-flex items-center gap-2">
        <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden="true" />{t("create.search.loadingMore")}
      </span> : label}
    </button>
  </div>;
}
