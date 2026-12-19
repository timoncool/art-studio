import { createWorksSearch } from "../create/search/searchStore";
import { worksQuery, type SearchState } from "../create/search/worksQuery";
import { extensionOf } from "../create/feedLogic";
import { art, ArtError, type WorksQuery } from "../../lib/art";
import { createLibraryBatch } from "./libraryBatch";
import { createLibraryTrash } from "./libraryTrash";
import { originalSpan, parseLibraryDateQueryWithSourceMap } from "./libraryDateQuery";

export function libraryQuery(state: SearchState, projectId: string | null) {
  const now = new Date();
  const parsed = parseLibraryDateQueryWithSourceMap(state.words, now);
  if ("error" in parsed) return { issue: { reason: parsed.error, span: { start: parsed.start, end: parsed.end } } };
  const query = worksQuery({ ...state, words: parsed.q }, projectId, { now });
  if (/[,|()"]/u.test(parsed.q)) query.syntax = "expression";
  if (state.promptExact !== undefined) query.prompt_exact = state.promptExact;
  if (state.color) {
    query.color = state.color.hex;
    query.color_distance = state.color.distance;
  }
  if (parsed.seed !== undefined) query.seed = parsed.seed;
  if (parsed.size !== undefined) query.size = parsed.size;
  if (parsed.steps !== undefined) query.steps = parsed.steps;
  if (parsed.sampler !== undefined) query.sampler = parsed.sampler;
  if (parsed.cfg !== undefined) query.cfg = parsed.cfg;
  if (parsed.since !== undefined) query.since = Math.max(query.since ?? parsed.since, parsed.since);
  if (parsed.until !== undefined) query.until = parsed.until;
  if (query.since !== undefined && query.until !== undefined && query.since > query.until) {
    return { issue: { reason: "range" as const } };
  }
  return query;
}

function explainLibraryQueryError(state: SearchState, query: WorksQuery) {
  if (query.syntax !== "expression") return;
  const parsed = parseLibraryDateQueryWithSourceMap(state.words, new Date());
  return (problem: unknown) => {
    if (!(problem instanceof ArtError) || problem.status !== 400 || problem.code !== "works_expression_invalid") return null;
    const { reason, start_utf16, end_utf16 } = problem.details;
    const span = "error" in parsed || parsed.q.trim() !== query.q
      ? null
      : originalSpan(parsed, { start: start_utf16, end: end_utf16 });
    return { reason: "expression" as const, parserReason: reason ?? null, ...(span ? { span } : {}) };
  };
}

export const useLibrarySearch = createWorksSearch({
  alwaysOpen: true,
  buildQuery: (state, projectId) => {
    const query = libraryQuery(state, projectId);
    if ("issue" in query || state.sort === "recent") return query;
    if (state.sort === "detail" || state.sort === "score" || state.sort === "visual_score" || state.sort === "detector_level") return { ...query, sort: state.sort };
    return { ...query, sort: "random", random_seed: state.randomSeed };
  },
  explainQueryError: explainLibraryQueryError,
});

async function saveWork(id: string) {
  const response = await fetch(art.fileUrl(id));
  if (!response.ok) throw new ArtError("library_download_http", "", {}, {}, response.status);
  const file = await response.blob();
  const extension = extensionOf(file.type);
  if (!extension || !file.size) throw new ArtError("library_download_image", "", {});

  const link = document.createElement("a");
  const url = URL.createObjectURL(file);
  try {
    link.href = url;
    link.download = `${id}.${extension}`;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

export const useLibraryBatch = createLibraryBatch({
  markWork: (id, patch) => art.markWork(id, patch),
  saveWork,
  onMarked: (id, { favorite, disliked, kept }) => useLibrarySearch.getState().patchMarks(id, { favorite, disliked, kept }),
  onMarksSettled: () => useLibrarySearch.getState().reread(),
});

const trashListeners = new Set<(ids: string[]) => void>();

export const useLibraryTrash = createLibraryTrash({
  deleteWork: (id, keepalive) => art.deleteWork(id, keepalive),
  onDeleted: (ids) => {
    useLibrarySearch.getState().forget(ids);
    for (const listener of trashListeners) listener(ids);
  },
});

export function subscribeLibraryTrash(listener: (ids: string[]) => void) {
  trashListeners.add(listener);
  return () => { trashListeners.delete(listener); };
}
