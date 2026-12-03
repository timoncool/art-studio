import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { art, type WorksQuery } from "../../lib/art";
import { serializePromptGroupsQuery } from "./promptGroupsClient";

type DuplicateGroup = { project: string | null; digest: string; work_ids: string[] };
type DuplicatePage = { groups: DuplicateGroup[]; next_cursor: string | null };

type Props = {
  query: WorksQuery;
  onOpen: (workId: string) => void;
  load: (query: WorksQuery, cursor: string | null, signal: AbortSignal) => Promise<DuplicatePage>;
  labels: {
    heading: string;
    loading: string;
    empty: string;
    failed: string;
    retry: string;
    loadMore: string;
    thumbnail: (index: number, count: number) => string;
  };
};

type Results = {
  groups: DuplicateGroup[];
  cursor: string | null;
  phase: "loading" | "ready" | "failed";
  triggered: boolean;
};

const initialResults: Results = { groups: [], cursor: null, phase: "loading", triggered: false };
const groupKey = ({ project, digest }: DuplicateGroup) => JSON.stringify([project, digest]);
const tileStyle = { "--lb-tile-size": "96px" } as CSSProperties;

export default function LibraryDuplicates(props: Props) {
  const headingId = useId();

  return <section aria-labelledby={headingId} className="grid min-w-0 gap-3">
    <h2 id={headingId} className="font-semibold">{props.labels.heading}</h2>
    <DuplicateResults key={serializePromptGroupsQuery(props.query)} {...props} />
  </section>;
}

function DuplicateResults({ query, onOpen, load, labels }: Props) {
  const [initialQuery] = useState(query);
  const [results, setResults] = useState(initialResults);
  const request = useRef<AbortController | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const empty = useRef<HTMLParagraphElement>(null);
  const focusIndex = useRef<number | null>(null);

  const readPage = useCallback(async (
    requestedQuery: WorksQuery, groups: DuplicateGroup[], cursor: string | null, trigger?: HTMLButtonElement,
  ) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    if (trigger) setResults({ groups, cursor, phase: "loading", triggered: true });
    try {
      const page = await load(requestedQuery, cursor, controller.signal);
      if (controller.signal.aborted) return;
      const merged = new Map(groups.map((group) => [groupKey(group), group]));
      for (const group of page.groups) {
        const key = groupKey(group);
        if (!merged.has(key)) merged.set(key, group);
      }

      const nextCursor = page.next_cursor === cursor ? null : page.next_cursor;
      if (trigger && trigger.ownerDocument.activeElement === trigger) {
        if (merged.size > groups.length) focusIndex.current = groups.length;
        else if (nextCursor === null) focusIndex.current = merged.size - 1;
      }
      setResults({ groups: [...merged.values()], cursor: nextCursor, phase: "ready", triggered: false });
    } catch {
      if (controller.signal.aborted) return;
      setResults({ groups, cursor, phase: "failed", triggered: false });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [load]);

  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) void readPage(initialQuery, [], null);
    });
    return () => {
      mounted = false;
      request.current?.abort();
      request.current = null;
    };
  }, [readPage, initialQuery]);

  useLayoutEffect(() => {
    const index = focusIndex.current;
    if (index === null) return;
    focusIndex.current = null;
    const target = index < 0 ? empty.current : list.current?.children[index]?.querySelector("button");
    target?.focus();
  }, [results]);

  const pending = results.phase === "loading";
  const failed = results.phase === "failed";

  return <div className="grid min-w-0 gap-3">
    {results.groups.length > 0 && <ul ref={list} className="grid min-w-0 gap-3" aria-busy={pending}>
      {results.groups.map((group) => (
        <DuplicateGroupRow key={groupKey(group)} group={group} onOpen={onOpen} labels={labels} />
      ))}
    </ul>}
    {pending && <p className="cr-note" role="status">{labels.loading}</p>}
    {failed && <p className="cr-note warn" role="alert">{labels.failed}</p>}
    {results.phase === "ready" && results.groups.length === 0 && results.cursor === null
      && <p className="cr-note" ref={empty} tabIndex={-1} role="status">{labels.empty}</p>}
    {(results.cursor !== null || failed || results.triggered) && <button
      type="button" className="lb-act justify-self-start" aria-disabled={pending}
      onClick={(event) => {
        if (!pending) void readPage(query, results.groups, results.cursor, event.currentTarget);
      }}>
      {failed || results.cursor === null ? labels.retry : labels.loadMore}
    </button>}
  </div>;
}

const thumbnailsPerReveal = 12;

function DuplicateGroupRow({ group, onOpen, labels }: Pick<Props, "onOpen" | "labels"> & { group: DuplicateGroup }) {
  const { work_ids: ids } = group;
  const [visible, setVisible] = useState(thumbnailsPerReveal);
  const gridId = useId();
  const grid = useRef<HTMLUListElement>(null);
  const focus = useRef<{ index: number; trigger: HTMLButtonElement } | null>(null);

  useLayoutEffect(() => {
    const target = focus.current;
    if (!target) return;
    focus.current = null;
    const { activeElement, body } = target.trigger.ownerDocument;
    if (activeElement !== target.trigger && activeElement !== body) return;
    grid.current?.children[target.index]?.querySelector("button")?.focus();
  }, [visible]);

  return <li className="border-b border-border pb-3">
    <ul id={gridId} ref={grid} className="lb-grid" style={tileStyle}>
      {ids.slice(0, visible).map((id, index) => (
        <li className="lb-cell" key={id}>
          <button type="button" className="lb-tile" data-work-id={id} aria-label={labels.thumbnail(index + 1, ids.length)}
            onClick={() => onOpen(id)}>
            <img src={art.thumbUrl(id, 192)} alt="" loading="lazy" width={96} height={96} />
          </button>
        </li>
      ))}
    </ul>
    {visible < ids.length && <button type="button" className="lb-act mt-2" aria-controls={gridId}
      onClick={({ currentTarget }) => {
        if (currentTarget.ownerDocument.activeElement === currentTarget) {
          focus.current = { index: visible, trigger: currentTarget };
        }
        setVisible(visible + thumbnailsPerReveal);
      }}>
      {labels.loadMore}
    </button>}
  </li>;
}
