import type { WorksQuery } from "../../lib/art";
import { BASE, WINDOW_ID } from "../../lib/api";

export type PromptGroup = { prompt: string; count: number };
type PromptGroupsPage = { prompts: PromptGroup[]; next?: PromptGroup };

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

export async function fetchPromptGroups(
  filter: string,
  after: PromptGroup | undefined,
  signal: AbortSignal,
): Promise<PromptGroupsPage> {
  const params = new URLSearchParams(filter);
  if (after) {
    params.set("after_count", String(after.count));
    params.set("after_prompt", after.prompt);
  }
  const query = params.toString();
  const response = await fetch(`${BASE}/works/prompts${query ? `?${query}` : ""}`, {
    headers: { "x-art-window": WINDOW_ID },
    signal,
  });
  if (!response.ok) throw new Error(`Prompt groups request failed (${response.status})`);
  return response.json() as Promise<PromptGroupsPage>;
}
