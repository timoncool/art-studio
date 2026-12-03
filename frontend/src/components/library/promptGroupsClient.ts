import type { WorksQuery } from "../../lib/art";
import { BASE, WINDOW_ID } from "../../lib/api";

export type PromptGroup = { prompt: string; count: number };
export type PromptGroupsPage<Cursor, Group extends PromptGroup = PromptGroup> = {
  prompts: Group[];
  next?: Cursor;
};
type SimilarPromptGroup = PromptGroup & { score: number };

export class PromptGroupsError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Prompt groups request failed (${status})`);
    this.status = status;
  }
}

export function serializePromptGroupsQuery(query: WorksQuery): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (key === "before" || key === "facets" || value == null) continue;
    if (Array.isArray(value)) {
      if (value.length) params.set(key, value.join(","));
    } else {
      params.set(key, String(typeof value === "boolean" ? Number(value) : value));
    }
  }
  params.sort();
  return params.toString();
}

export function serializeSimilarPromptGroupsQuery(query: WorksQuery): string {
  return serializePromptGroupsQuery({ ...query, prompt_exact: undefined });
}

async function readPage<Cursor, Group extends PromptGroup>(
  path: string,
  params: URLSearchParams,
  signal: AbortSignal,
): Promise<PromptGroupsPage<Cursor, Group>> {
  const query = params.toString();
  const response = await fetch(`${BASE}${path}${query ? `?${query}` : ""}`, {
    headers: { "x-art-window": WINDOW_ID },
    signal,
  });
  if (!response.ok) throw new PromptGroupsError(response.status);
  return response.json() as Promise<PromptGroupsPage<Cursor, Group>>;
}

export function fetchPromptGroups(filter: string, after: PromptGroup | undefined, signal: AbortSignal) {
  const params = new URLSearchParams(filter);
  if (after) {
    params.set("after_count", String(after.count));
    params.set("after_prompt", after.prompt);
  }
  return readPage<PromptGroup, PromptGroup>("/works/prompts", params, signal);
}

export function fetchSimilarPromptGroups(
  filter: string,
  anchor: string,
  minScore: number,
  cursor: string | undefined,
  signal: AbortSignal,
) {
  const params = new URLSearchParams(filter);
  params.set("anchor", anchor);
  params.set("min_score", String(minScore));
  if (cursor !== undefined) params.set("cursor", cursor);
  return readPage<string, SimilarPromptGroup>("/works/prompts/similar", params, signal);
}
