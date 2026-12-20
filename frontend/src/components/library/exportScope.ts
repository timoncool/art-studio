import { art, ArtError, type WorksQuery } from "../../lib/art";
import { useFeed } from "../create/feedStore";
import { DEFAULTS } from "../create/search/worksQuery";
import { parseLibraryDateQuery } from "./libraryDateQuery";
import { libraryQuery, useLibraryTrash } from "./librarySearch";

export type ExportScope = {
  period: "all" | "today" | "week" | "month" | "custom";
  /** Local inclusive YYYY-MM-DD bounds, required for a custom range. */
  from?: string;
  to?: string;
  /** Exact disk folder name; undefined = all, empty = unfiled. */
  folder?: string;
  query?: string;
};

function periodFilter({ period, from, to }: ExportScope) {
  switch (period) {
    case "all": return "";
    case "today": return "date:today";
    case "week": return "7d";
    case "month": return "1m";
    case "custom": {
      const iso = /^\d{4}-\d{2}-\d{2}$/u;
      if (!from || !to || !iso.test(from) || !iso.test(to)) throw new RangeError("date");
      return `from:${from} to:${to}`;
    }
    default: throw new RangeError("period");
  }
}

/** Collect IDs only. No store pagination/selection mutations or image downloads. */
export async function exportWorkIds(scope: ExportScope, signal?: AbortSignal): Promise<string[]> {
  signal?.throwIfAborted();
  const { folder } = scope;
  // Reuse library syntax and local-day arithmetic, including transitions in/out of DST.
  const dates = parseLibraryDateQuery(periodFilter(scope), new Date());
  if ("error" in dates) throw new RangeError(dates.error);
  const filters = libraryQuery({ ...DEFAULTS, words: scope.query ?? "", scope: "all" }, null);
  if ("issue" in filters) throw new RangeError(filters.issue.reason);
  const query: WorksQuery = { ...filters, limit: 200, disliked: false };
  if (dates.since !== undefined) query.since = Math.max(dates.since, query.since ?? dates.since);
  if (dates.until !== undefined) query.until = Math.min(dates.until, query.until ?? dates.until);
  if (query.since !== undefined && query.until !== undefined && query.since > query.until) return [];

  const ids = new Set<string>();
  const hidden = new Set([...useLibraryTrash.getState().hidden, ...useFeed.getState().hidden]);
  // Keep deletions made during long exports excluded even after their undo window expires.
  const noteHidden = (state: { hidden: string[] }) => {
    for (const id of state.hidden) hidden.add(id);
  };
  const stopTrash = useLibraryTrash.subscribe(noteHidden);
  const stopFeed = useFeed.subscribe(noteHidden);
  try {
    let before: number | undefined;
    for (;;) {
      signal?.throwIfAborted();
      const page = await art.works(before === undefined ? query : { ...query, before }, false, signal);
      signal?.throwIfAborted();
      if (!Array.isArray(page?.works)) throw new ArtError("works_invalid_page", "works", {});
      let previous = before ?? Infinity;
      for (const work of page.works) {
        if (!work || !Number.isSafeInteger(work.n) || work.n < 1 || work.n >= previous ||
            typeof work.id !== "string" || !work.id.trim() || typeof work.disliked !== "boolean") {
          throw new ArtError("works_invalid_page", "work", {});
        }
        previous = work.n;
        if (!work.disliked && (folder === undefined || (work.folder ?? "") === folder)) ids.add(work.id);
      }
      if (page.next === null) break;
      if (!page.works.length || page.next !== previous) throw new ArtError("works_invalid_cursor", "next", {});
      before = page.next;
    }
    return [...ids].filter(id => !hidden.has(id));
  } finally {
    stopTrash();
    stopFeed();
  }
}
