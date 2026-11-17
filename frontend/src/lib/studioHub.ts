// Studio Hub in the window: anonymous statistics (the choice and what is sent) and the hub's news on top of the bundled ones.
import { useEffect, useState } from "react";
import { BASE } from "./api";
import { openSettings } from "./settingsNav";

/** Where an `open` button leads: the studio's news, settings, models or update screen. */
export type HubTarget = "news" | "settings" | "models" | "update";
export interface HubButton { label: string; action: "url" | "dismiss" | "open"; url?: string; target?: HubTarget; style: "primary" | "secondary" }
export interface HubContent { title: string; body: string; buttons: HubButton[] }
/** The sections a notice may show in; every studio maps its own screens to them. */
export type HubView = "create" | "library" | "news" | "tools" | "settings";
export interface HubItem {
  id: string;
  kind: "news" | "bar" | "popup";
  priority: number;
  date: string | null;
  content: Record<string, HubContent>;
  eligible: boolean;
  dismissible: boolean;
  theme: HubTheme | null;
  image: string | null;
  ad: { label: boolean; erid?: string } | null;
  rules: { delay_s: number; views: HubView[] | null };
}
export type HubTheme = "sunset" | "orchid" | "lime" | "graphite";
export interface HubState {
  telemetry: { enabled: boolean; acknowledged: boolean; disabledByEnv: boolean; install: string | null };
  source: string | null;
  fetchedAt: number | null;
  lastError: string | null;
  items: HubItem[];
}

const CHANGED = "art:hub-changed";

/** A refusal of a hub route: the service's text (what happened, what to do) with its code in brackets. */
export class HubError extends Error {
  code: string;
  detail: string;
  constructor(code: string, detail: string) {
    super(`${detail} (${code})`);
    this.code = code;
    this.detail = detail;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${BASE}${path}`, init);
  if (r.ok) return (await r.json()) as T;
  const text = await r.text();
  let body: { code?: unknown; error?: unknown; detail?: unknown } | null;
  try { body = JSON.parse(text) as { code?: unknown; error?: unknown; detail?: unknown }; } catch { body = null; }
  const code = typeof body?.code === "string" ? body.code : typeof body?.error === "string" ? body.error : `http_${r.status}`;
  const detail = typeof body?.detail === "string" ? body.detail : body ? "" : text;
  throw new HubError(code, detail || path);
}

export const HUB_CHANGED = CHANGED;
export const hubChanged = (): void => { window.dispatchEvent(new Event(CHANGED)); };

/** The statistics box of the first run: what the person did to it, else what is already recorded (ticked only after an answer). */
export const statsBoxValue = (telemetry: HubState["telemetry"] | undefined, touched: boolean | null): boolean =>
  touched ?? (telemetry ? telemetry.acknowledged && telemetry.enabled : false);

/** What leaving the first run records: the box when the person changed it, "off" when nothing was ever answered, nothing otherwise (and nothing until the state is known, nothing while the environment turns statistics off). */
export const statsToRecord = (telemetry: HubState["telemetry"] | undefined, touched: boolean | null): boolean | null => {
  if (!telemetry || telemetry.disabledByEnv) return null;
  if (touched !== null) return touched;
  return telemetry.acknowledged ? null : false;
};

export const setTelemetry = (enabled: boolean, acknowledge = false) =>
  call<HubState["telemetry"]>("/v1/hub/telemetry", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled, acknowledge }) });
export const telemetryPreview = () => call<{ enabled: boolean; report: unknown }>("/v1/hub/telemetry/preview");
export const resetInstall = () => call<unknown>("/v1/hub/telemetry/reset", { method: "POST" });
export const refreshHub = () => call<unknown>("/v1/hub/refresh", { method: "POST" });
/** `button` names a click: `b0`, `b1`... the notice's buttons in order, `link` a link in its text. */
export const reportNotice = (id: string, event: "shown" | "clicked" | "dismissed", button?: string) =>
  call<{ ok: true }>(`/v1/hub/notices/${encodeURIComponent(id)}/${event}${button ? `?button=${encodeURIComponent(button)}` : ""}`, { method: "POST" });

/** The hub state for the window's language: one poll per window a minute and after any change of the choice. */
const listeners = new Set<(state: HubState) => void>();
let shared: { lang: string; state: HubState | null; timer: number } | null = null;

function load(lang: string): void {
  call<HubState>(`/v1/hub/state?lang=${encodeURIComponent(lang)}`)
    .then((state) => {
      if (shared?.lang !== lang) return;
      shared.state = state;
      listeners.forEach((listener) => listener(state));
    })
    .catch((e: Error) => console.warn("[hub]", e.message));
}

if (typeof window !== "undefined") window.addEventListener(CHANGED, () => { if (shared) load(shared.lang); });

export function useHubState(lang: string): HubState | null {
  const [state, setState] = useState<HubState | null>(shared?.lang === lang ? shared.state : null);
  useEffect(() => {
    if (shared?.lang !== lang) {
      if (shared) window.clearInterval(shared.timer);
      shared = { lang, state: null, timer: window.setInterval(() => load(lang), 60_000) };
      load(lang);
    } else if (shared.state) {
      const current = shared.state;
      void Promise.resolve().then(() => setState(current));
    }
    listeners.add(setState);
    return () => { listeners.delete(setState); };
  }, [lang]);
  return state;
}

/** A strip or a popup shows now: the hub allows it in this launch, its delay from the window being ready has passed and
 * the window is in one of its sections (none named: anywhere). */
export function showsNow(item: HubItem, elapsed: number, view: HubView): boolean {
  return item.eligible && elapsed >= (item.rules?.delay_s ?? 0) && (!item.rules?.views || item.rules.views.includes(view));
}

/** A notice's picture: a hub media key, served by the studio, or a full address. */
export function hubMediaUrl(image: string): string {
  return /^https?:\/\//.test(image) ? image : `${BASE}/v1/hub/media/${encodeURIComponent(image)}`;
}

const OPEN_NEWS = "art:open-news";
/** Opens the news list from anywhere in the window (a hub button's `open: news`). */
export const openNews = (): void => { window.dispatchEvent(new Event(OPEN_NEWS)); };
export const onOpenNews = (open: () => void): (() => void) => {
  window.addEventListener(OPEN_NEWS, open);
  return () => window.removeEventListener(OPEN_NEWS, open);
};

/** An `open` button's screen: the news list, the settings (their first section, as the gear opens them), the models,
 * or «About», where the version and its releases are. */
export function openHubTarget(target: HubTarget): void {
  if (target === "news") openNews();
  else openSettings(target === "update" ? "about" : "models");
}

export function hubText(item: HubItem, lang: string): HubContent | undefined {
  return item.content[lang] ?? item.content.en ?? Object.values(item.content)[0];
}

/** The strip gradients and text colours, the hub's own (studio-hub src/shared/themes.ts), copied by value. */
export const HUB_GRADIENTS: Record<HubTheme, string> = {
  sunset: "linear-gradient(90deg, #f97316 0%, #db2777 100%)",
  orchid: "linear-gradient(90deg, #ec4899 0%, #9333ea 100%)",
  lime: "linear-gradient(90deg, #c6f24e 0%, #5be0c8 100%)",
  graphite: "linear-gradient(90deg, #27272a 0%, #3f3f46 100%)",
};
export const HUB_TEXT: Record<HubTheme, string> = { sunset: "#ffffff", orchid: "#ffffff", lime: "#0b0c0e", graphite: "#ffffff" };
const THEMES: HubTheme[] = ["sunset", "orchid", "lime", "graphite"];
/** A strip's colour: its own theme, or the next one by its place in the stack. */
export const stackTheme = (theme: HubTheme | null, index: number): HubTheme => theme ?? THEMES[index % THEMES.length];
