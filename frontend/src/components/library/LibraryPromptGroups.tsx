import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WorksQuery } from "../../lib/art";
import { fetchPromptGroups, serializePromptGroupsQuery, type PromptGroup } from "./promptGroupsClient";

type Props = {
  query: WorksQuery;
  onSelect: (prompt: string) => void;
};

type PageState = {
  prompts: PromptGroup[];
  next?: PromptGroup;
  phase: "loading" | "retrying" | "ready" | "failed";
};

export default function LibraryPromptGroups({ query, onSelect }: Props) {
  const filter = serializePromptGroupsQuery(query);
  return <PromptGroupsPage key={filter} filter={filter} onSelect={onSelect} />;
}

function PromptGroupsPage({ filter, onSelect }: Omit<Props, "query"> & { filter: string }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const number = useMemo(() => new Intl.NumberFormat(language), [language]);
  const [page, setPage] = useState<PageState>({ prompts: [], phase: "loading" });
  const request = useRef<AbortController | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const empty = useRef<HTMLParagraphElement>(null);
  const focusAfterLoad = useRef<number | null>(null);

  const load = useCallback(async (prompts: PromptGroup[], after?: PromptGroup, trigger?: HTMLButtonElement) => {
    if (request.current) return;
    const active = new AbortController();
    request.current = active;
    if (trigger) setPage({ prompts, next: after, phase: "retrying" });
    try {
      const result = await fetchPromptGroups(filter, after, active.signal);
      if (active.signal.aborted) return;

      const seen = new Set(prompts.map(({ prompt }) => prompt));
      const merged = [...prompts];
      for (const group of result.prompts) {
        if (seen.has(group.prompt)) continue;
        seen.add(group.prompt);
        merged.push(group);
      }
      const next = after && result.next?.count === after.count && result.next.prompt === after.prompt
        ? undefined : result.next;
      if (trigger === document.activeElement && (merged.length > prompts.length || !next)) {
        focusAfterLoad.current = Math.min(prompts.length, merged.length - 1);
      }
      setPage({ prompts: merged, next, phase: "ready" });
    } catch {
      if (!active.signal.aborted) setPage({ prompts, next: after, phase: "failed" });
    } finally {
      if (request.current === active) request.current = null;
    }
  }, [filter]);

  useEffect(() => {
    let mounted = true;
    // StrictMode can discard this effect before it starts the first network request.
    queueMicrotask(() => {
      if (mounted) void load([]);
    });
    return () => {
      mounted = false;
      request.current?.abort();
      request.current = null;
    };
  }, [load]);

  useLayoutEffect(() => {
    const index = focusAfterLoad.current;
    if (index === null) return;
    focusAfterLoad.current = null;
    const target = index < 0 ? empty.current : list.current?.querySelectorAll("button")[index];
    target?.focus();
  }, [page]);

  const pending = page.phase === "loading" || page.phase === "retrying";
  const failed = page.phase === "failed";
  const showAction = page.next !== undefined || failed || page.phase === "retrying";

  return <div className="lb-prompt-groups grid min-w-0 gap-3">
    {page.prompts.length > 0 && <ul ref={list} className="grid min-w-0 gap-1" aria-busy={pending}>
      {page.prompts.map(({ prompt, count }) => (
        <li className="min-w-0" key={prompt}>
          <button
            className="cr-chip min-h-11! w-full min-w-0 justify-between text-start! focus-visible:outline-2"
            type="button"
            onClick={() => onSelect(prompt)}
          >
            <bdi className="min-w-0 whitespace-break-spaces wrap-anywhere">{prompt}</bdi>
            <span className="max-w-[45%] shrink-0 wrap-anywhere text-end tabular-nums">
              {t("library.promptGroups.uses", { count, formatted: number.format(count) })}
            </span>
          </button>
        </li>
      ))}
    </ul>}
    {pending && !page.next && <p className="cr-note" role="status">{t("library.promptGroups.loading")}</p>}
    {failed && <p className="cr-note warn" role="alert">
      {t(page.next ? "library.promptGroups.moreFailed" : "library.promptGroups.failed")}
    </p>}
    {page.phase === "ready" && page.prompts.length === 0 && <p className="cr-note" role="status" ref={empty} tabIndex={-1}>
      {t("library.promptGroups.empty")}
    </p>}
    {showAction && <button
      type="button"
      className="cr-chip min-h-11! justify-self-start"
      aria-disabled={pending}
      onClick={(event) => {
        if (!pending) void load(page.prompts, page.next, event.currentTarget);
      }}
    >
      {pending ? (page.next ? <span role="status">{t("create.search.loadingMore")}</span> : t("create.search.retry"))
        : t(failed ? "create.search.retry" : "create.search.showMore")}
    </button>}
  </div>;
}
