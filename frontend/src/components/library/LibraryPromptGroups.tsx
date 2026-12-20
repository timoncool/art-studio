import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import PageBoundary from "../create/search/PageBoundary";
import { useTranslation } from "react-i18next";
import type { WorksQuery } from "../../lib/art";
import {
  fetchPromptGroups, fetchSimilarPromptGroups, PromptGroupsError, serializePromptGroupsQuery,
  serializeSimilarPromptGroupsQuery, type PromptGroup, type PromptGroupsPage,
} from "./promptGroupsClient";

type Props = {
  query: WorksQuery;
  onSelect: (prompt: string) => void;
};

type PageState<Cursor> = {
  prompts: PromptGroup[];
  next?: Cursor;
  phase: "loading" | "retrying" | "ready" | "failed";
  failure?: "retry" | "stale" | "tooBroad";
};

const SIMILAR_DEBOUNCE_MS = 250;
const sameGroupCursor = (a: PromptGroup, b: PromptGroup) => a.count === b.count && a.prompt === b.prompt;
const sameOpaqueCursor = (a: string, b: string) => a === b;

export default function LibraryPromptGroups({ query, onSelect }: Props) {
  const { t } = useTranslation();
  const [view, setView] = useState<{ anchor: string; exactFilter: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const exactFilter = view?.exactFilter ?? serializePromptGroupsQuery(query);
  const readExact = useCallback((after: PromptGroup | undefined, signal: AbortSignal) =>
    fetchPromptGroups(exactFilter, after, signal), [exactFilter]);

  useLayoutEffect(() => {
    if (view || !returnFocus.current) return;
    const target = returnFocus.current;
    returnFocus.current = null;
    const { activeElement, body } = target.ownerDocument;
    if (activeElement?.isConnected && activeElement !== body) return;
    (target.isConnected ? target : heading.current)?.focus();
  }, [view]);

  return <>
    <section hidden={view !== null} aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1} className="sr-only focus:not-sr-only">
        {t("library.promptGroups.prompts")}
      </h2>
      <PromptGroupsResults key={exactFilter} readPage={readExact} sameCursor={sameGroupCursor} onSelect={onSelect}
        onSimilar={(anchor, trigger) => {
          returnFocus.current = trigger;
          setView({ anchor, exactFilter });
        }} />
    </section>
    {view && <SimilarPrompts key={view.anchor} anchor={view.anchor} filter={serializeSimilarPromptGroupsQuery(query)}
      onBack={() => setView(null)} onSelect={onSelect} />}
  </>;
}

function SimilarPrompts({ anchor, filter, onBack, onSelect }: Omit<Props, "query"> & {
  anchor: string;
  filter: string;
  onBack: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [threshold, setThreshold] = useState(80);
  const back = useRef<HTMLButtonElement>(null);
  const readSimilar = useCallback((cursor: string | undefined, signal: AbortSignal) =>
    fetchSimilarPromptGroups(filter, anchor, threshold * 100, cursor, signal), [anchor, filter, threshold]);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const percent = useMemo(() => new Intl.NumberFormat(language, { style: "percent" }), [language]).format(threshold / 100);
  useLayoutEffect(() => { back.current?.focus(); }, []);

  return <section className="lb-similar-prompts grid min-w-0 gap-3" onKeyDown={(event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    onBack();
  }}>
    <button ref={back} type="button" className="cr-chip min-h-11! justify-self-start" onClick={onBack}>
      {t("library.promptGroups.similarBack")}
    </button>
    <p className="min-w-0"><span className="cr-note">{t("library.promptGroups.similarSource")}</span>{" "}
      <bdi className="whitespace-break-spaces wrap-anywhere">{anchor}</bdi>
    </p>
    <label className="grid min-w-0 max-w-sm gap-1">
      <span className="flex flex-wrap items-center justify-between gap-x-2">
        <span>{t("library.promptGroups.similarThreshold")}</span>
        <span aria-hidden="true" className="tabular-nums">{percent}</span>
      </span>
      <input type="range" min={0} max={100} step={1} value={threshold} aria-valuetext={percent}
        className="min-h-11 w-full min-w-0" onChange={(event) => setThreshold(event.currentTarget.valueAsNumber)} />
    </label>
    <PromptGroupsResults key={JSON.stringify([filter, threshold])} readPage={readSimilar} sameCursor={sameOpaqueCursor}
      onSelect={onSelect} similar />
  </section>;
}

function PromptGroupsResults<Cursor>({
  readPage, sameCursor, onSelect, onSimilar, similar = false,
}: Omit<Props, "query"> & {
  readPage: (cursor: Cursor | undefined, signal: AbortSignal) => Promise<PromptGroupsPage<Cursor>>;
  sameCursor: (a: Cursor, b: Cursor) => boolean;
  onSimilar?: (prompt: string, trigger: HTMLButtonElement) => void;
  similar?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const number = useMemo(() => new Intl.NumberFormat(language), [language]);
  const [page, setPage] = useState<PageState<Cursor>>({ prompts: [], phase: "loading" });
  const request = useRef<AbortController | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const empty = useRef<HTMLParagraphElement>(null);
  const focusAfterLoad = useRef<number | null>(null);
  const rowId = useId();

  const load = useCallback(async (prompts: PromptGroup[], after?: Cursor, trigger?: HTMLButtonElement) => {
    if (request.current) return;
    const active = new AbortController();
    request.current = active;
    if (trigger || after !== undefined) setPage({ prompts, next: after, phase: "retrying" });
    try {
      const result = await readPage(after, active.signal);
      if (active.signal.aborted) return;

      const seen = new Set(prompts.map(({ prompt }) => prompt));
      const merged = [...prompts];
      for (const group of result.prompts) {
        if (seen.has(group.prompt)) continue;
        seen.add(group.prompt);
        merged.push(group);
      }
      const next = after !== undefined && result.next !== undefined && sameCursor(after, result.next)
        ? undefined : result.next;
      if (trigger === document.activeElement && (merged.length > prompts.length || next === undefined)) {
        focusAfterLoad.current = Math.min(prompts.length, merged.length - 1);
      }
      setPage({ prompts: merged, next, phase: "ready" });
    } catch (error) {
      if (active.signal.aborted) return;
      const status = similar && error instanceof PromptGroupsError ? error.status : undefined;
      const failure = status === 409 ? "stale" : status === 422 ? "tooBroad" : "retry";
      setPage({ prompts, next: after, phase: "failed", failure });
    } finally {
      if (request.current === active) request.current = null;
    }
  }, [readPage, sameCursor, similar]);

  useEffect(() => {
    let mounted = true;
    const start = () => { if (mounted) void load([]); };
    // Give the slider a quiet period, and allow StrictMode to discard the first exact effect.
    const timer = similar ? setTimeout(start, SIMILAR_DEBOUNCE_MS) : undefined;
    if (!similar) queueMicrotask(start);
    return () => {
      mounted = false;
      clearTimeout(timer);
      request.current?.abort();
      request.current = null;
    };
  }, [load, similar]);

  useLayoutEffect(() => {
    const index = focusAfterLoad.current;
    if (index === null) return;
    focusAfterLoad.current = null;
    const target = index < 0 ? empty.current : list.current?.querySelectorAll<HTMLButtonElement>("li > button:first-child")[index];
    target?.focus();
  }, [page]);

  const pending = page.phase === "loading" || page.phase === "retrying";
  const failed = page.phase === "failed";
  const stale = page.failure === "stale";
  const tooBroad = page.failure === "tooBroad";
  const showAction = !tooBroad && (page.next !== undefined || failed || page.phase === "retrying");

  return <div className="lb-prompt-groups grid min-w-0 gap-3">
    {page.prompts.length > 0 && <ul ref={list} className="grid min-w-0 gap-1" aria-busy={pending}>
      {page.prompts.map(({ prompt, count }, index) => (
        <li className="flex min-w-0 flex-wrap gap-1" key={prompt}>
          <button
            className="cr-chip min-h-11! min-w-0 grow basis-60 justify-between text-start! focus-visible:outline-2"
            type="button"
            onClick={() => onSelect(prompt)}
          >
            <bdi id={`${rowId}-${index}`} className="min-w-0 whitespace-break-spaces wrap-anywhere">{prompt}</bdi>
            <span className="max-w-[45%] shrink-0 wrap-anywhere text-end tabular-nums">
              {t("library.promptGroups.uses", { count, formatted: number.format(count) })}
            </span>
          </button>
          {onSimilar && <button type="button" className="cr-chip min-h-11! max-w-full wrap-anywhere text-start!"
            aria-describedby={`${rowId}-${index}`} onClick={(event) => onSimilar(prompt, event.currentTarget)}>
            {t("library.promptGroups.similarAction")}
          </button>}
        </li>
      ))}
    </ul>}
    {pending && page.next === undefined && <p className="cr-note" role="status">{t("library.promptGroups.loading")}</p>}
    {failed && <p className="cr-note warn" role="alert">
      {t(stale ? "library.promptGroups.similarStale" : tooBroad ? "library.promptGroups.similarTooBroad"
        : page.next !== undefined ? "library.promptGroups.moreFailed" : "library.promptGroups.failed")}
    </p>}
    {page.phase === "ready" && page.prompts.length === 0 && <p className="cr-note" role="status" ref={empty} tabIndex={-1}>
      {t(similar ? "library.promptGroups.similarEmpty" : "library.promptGroups.empty")}
    </p>}
    {showAction && !failed && !pending && typeof IntersectionObserver !== "undefined" &&
      <PageBoundary key={JSON.stringify(page.next)} load={() => void load(page.prompts, page.next)} />}
    {showAction && <button data-auto-page={!failed && typeof IntersectionObserver !== "undefined" || undefined}
      type="button"
      className="cr-chip min-h-11! justify-self-start"
      aria-disabled={pending}
      onClick={(event) => {
        if (pending) return;
        if (stale) void load([], undefined, event.currentTarget);
        else void load(page.prompts, page.next, event.currentTarget);
      }}
    >
      {pending ? (page.next !== undefined ? <span role="status">{t("create.search.loadingMore")}</span> : t("create.search.retry"))
        : t(stale ? "library.promptGroups.similarRestart" : failed ? "create.search.retry" : "create.search.showMore")}
    </button>}
  </div>;
}
