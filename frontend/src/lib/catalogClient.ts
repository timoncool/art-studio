import { BASE, WINDOW_ID } from "./api";
import { CatalogFailure, type Entry, type KeyState, type Page, type SourceInfo } from "./catalog";

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("x-art-window", WINDOW_ID);
  if (init.body) headers.set("Content-Type", "application/json");
  const response = await fetch(BASE + path, { ...init, headers });
  const text = await response.text();
  if (!response.ok) {
    let body: { error?: string; detail?: string; details?: Record<string, unknown> };
    try { body = JSON.parse(text) as typeof body; } catch { body = { detail: text }; }
    throw new CatalogFailure(body.error ?? `http_${response.status}`, body.detail ?? text, body.details ?? {});
  }
  return JSON.parse(text) as T;
}

export const catalog = {
  sources: () => call<{ sources: SourceInfo[] }>("/catalog/sources").then((answer) => answer.sources),
  /** `query` is the query string `searchQuery` builds. */
  search: (query: string) => call<Page>(`/catalog/search?${query}`),
  entry: (source: string, id: string, adult: boolean) =>
    call<Entry>(`/catalog/entry?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}${adult ? "&adult=1" : ""}`),
  setKey: (source: string, key: string) =>
    call<{ keys: KeyState[] }>(`/catalog/keys/${encodeURIComponent(source)}`, { method: "PUT", body: JSON.stringify({ key }) }).then((answer) => answer.keys),
  deleteKey: (source: string) => call<{ keys: KeyState[] }>(`/catalog/keys/${encodeURIComponent(source)}`, { method: "DELETE" }).then((answer) => answer.keys),
};
