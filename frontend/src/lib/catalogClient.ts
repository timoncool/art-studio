import { BASE, WINDOW_ID, type DownloadJob } from "./api";
import { CatalogFailure, type Asset, type Deleted, type Entry, type FileAsk, type KeyState, type Page, type Peek, type Scan, type SourceInfo } from "./catalog";

export async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("x-art-window", WINDOW_ID);
  if (init.body) headers.set("Content-Type", "application/json");
  const response = await fetch(BASE + path, { ...init, headers });
  const text = await response.text();
  if (!response.ok) {
    // A refusal of the downloader names its code `code`, every other refusal `error`.
    let body: { error?: string; code?: string; detail?: string; details?: Record<string, unknown> };
    try { body = JSON.parse(text) as typeof body; } catch { body = { detail: text }; }
    throw new CatalogFailure(body.error ?? body.code ?? `http_${response.status}`, body.detail ?? text, body.details ?? {});
  }
  return JSON.parse(text) as T;
}

const part = encodeURIComponent;
const picture = (full: boolean) => (full ? "?size=full" : "");

export const catalog = {
  sources: () => call<{ sources: SourceInfo[] }>("/catalog/sources").then((answer) => answer.sources),
  /** `query` is the query string `searchQuery` builds. */
  search: (query: string) => call<Page>(`/catalog/search?${query}`),
  entry: (source: string, id: string, adult: boolean) =>
    call<Entry>(`/catalog/entry?source=${part(source)}&id=${part(id)}${adult ? "&adult=1" : ""}`),
  setKey: (source: string, key: string) =>
    call<{ keys: KeyState[] }>(`/catalog/keys/${part(source)}`, { method: "PUT", body: JSON.stringify({ key }) }).then((answer) => answer.keys),
  deleteKey: (source: string) => call<{ keys: KeyState[] }>(`/catalog/keys/${part(source)}`, { method: "DELETE" }).then((answer) => answer.keys),
  /** Starts the download of one file of a page; `installed` when the file is an asset already. */
  install: (ask: FileAsk) => call<{ installed: string } | { download: DownloadJob; file: string }>("/catalog/install", { method: "POST", body: JSON.stringify(ask) }),
  peek: (ask: Pick<FileAsk, "source" | "entry" | "version" | "file" | "adult">) =>
    call<Peek>(`/catalog/peek?source=${part(ask.source)}&entry=${part(ask.entry)}&version=${part(ask.version)}&file=${part(ask.file)}${ask.adult ? "&adult=1" : ""}`),
  assets: () => call<{ assets: Asset[] }>("/assets").then((answer) => answer.assets),
  scan: () => call<Scan>("/assets/scan", { method: "POST" }),
  /** `keepalive` lets the request outlive a window that is being closed. */
  deleteAsset: (id: string, keepalive = false) => call<Deleted>(`/assets/${part(id)}`, { method: "DELETE", keepalive }),
  coverUrl: (id: string, full = false) => `${BASE}/assets/${part(id)}/cover${picture(full)}`,
  exampleUrl: (id: string, n: number, full = false) => `${BASE}/assets/${part(id)}/examples/${n}${picture(full)}`,
};
