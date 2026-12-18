import i18n from "./i18n";
import type en from "../locales/en.json";
import type { ModelTerms } from "./families";
// Art Studio API client. dev: Vite (5173) -> art-server (8798, ART_STUDIO_PORT). desktop/portable: the
// server serves the SPA itself, so calls are same-origin (""). VITE_API overrides both.
export const BASE = (import.meta.env.VITE_API as string | undefined) ?? (import.meta.env.DEV ? "http://127.0.0.1:8798" : "");

/** This window's mark: the studio tells the changes the window made itself apart from an agent's or another window's. */
export const WINDOW_ID = crypto.randomUUID();

function fetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("x-art-window", WINDOW_ID);
  return globalThis.fetch(input, { ...init, headers });
}

export type JobKind = keyof typeof en.jobs.kind;
export type JobSnapshot = {
  id: string; kind: JobKind; pid: string | null;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  stage: string | null; msg: string | null; pct: number | null; position?: number | null;
  result?: unknown; error?: string;
};
/** A job cancelled by the person is an outcome of its own, not an error (watchJob rejects with this class). */
export class JobCancelledError extends Error {
  constructor() { super("job cancelled"); this.name = "JobCancelledError"; }
}
/** The connected agent: its last call and how many seconds ago. */
export type McpStatus = { agent_connected: boolean; agent_last_call: string | null; agent_seconds_ago: number | null; agent_calls: number; agent_name?: string | null; window_open?: boolean };
/** The slots of active.json plus the flags of secrets; the OpenRouter key and the proxy password are never sent. */
export type Selection = { [slot: string]: string | boolean | undefined; or_key_set?: boolean; proxy_password_set?: boolean };
/** A text slot of the selection (flags and absent slots give undefined). */
export const slot = (sel: Selection | undefined, key: string): string | undefined => {
  const v = sel?.[key];
  return typeof v === "string" ? v : undefined;
};
export type EngineSettings = { selection: Selection; choices: { local_backend: string[]; run_mode: string[]; storage_format?: string[]; preview_mode?: string[]; preview_interval?: string[]; preview_source?: string[]; image_metrics?: string[]; save_preview_gif?: string[] }; version: string };
export type JobEvent = { type: "queued" | "running" | "progress" | "done" | "error" | "cancelled"; stage?: string; pct?: number; msg?: string; result?: unknown; error?: string; component?: string; downloaded?: number; total?: number; parts?: { component: string; pct: number }[]; position?: number; resumed?: boolean };

/** The status of the external components (models, engines, system libraries) and the background download. */
export type SetupComponent = {
  id: string; name: string; purpose: string;
  requirement: "required" | "recommended" | "optional";
  delivery: "download" | "bundled" | "external";
  size: number; installed: boolean; bytesOnDisk: number;
  spaceNeeded: number;
  missing: string[]; detail?: string | null; externalUrl?: string | null; vram?: number; fitsVram?: boolean | null; takenFrom?: string | null;
};
export type DownloadStatus = "downloading" | "completed" | "paused" | "interrupted" | "failed";
export type DownloadPhase = "" | "waiting" | "verify" | "download" | "extract" | "metadata";
export type DownloadJob = {
  id: string; ids: string[];
  /** What a download of files of the sites fetches; absent for the program's components. */
  label?: string | null;
  status: DownloadStatus; phase: DownloadPhase;
  downloaded: number; total: number; speedBps: number; waitingS: number;
  parts: { id: string; done: number; total: number }[];
  errorCode?: string | null; error?: string | null; startedAt: number; updatedAt: number;
};
/** The graphics card against the CUDA 13 requirements (driver 580+, compute capability 7.5+). */
export type GpuReason = "no_nvidia" | "no_device" | "cuda_init" | "driver_old" | "gpu_old" | "gpu_missing";
export type GpuCard = { index: number; name: string; memoryMb: number };
export type GpuReport = {
  nvidia: boolean; name?: string | null; driverVersion?: string | null; cudaDriver?: string | null;
  compute?: string | null; cuda13Ok: boolean; cudaBuild?: "cuda13" | "cuda12" | null; reason?: GpuReason | null; minDriver: number; minCompute: string;
  pciBusId?: string | null; cards: GpuCard[]; chosen?: number | null;
};
export type SetupStatus = {
  components: SetupComponent[]; ready: boolean;
  /** The required components this release replaces on a computer that has their earlier version, with the reason. */
  updates: { id: string; name: string; reason: string }[];
  downloadPending: number; driverOk: boolean; llamaBuild: string; llamaNote: string | null;
  modelsDir: string; freeBytes: number | null; gpu: GpuReport; active: DownloadJob | null;
  /** How the first run stands: passed once the person left it, and how. */
  /** `error`: the first run's record cannot be read; the other fields then say nothing and `ready` is false. */
  firstRun: { passed: boolean; how: FirstRunHow | null; lowMemory: boolean; waitsForExit: boolean; error?: { code: string; detail: string } };
};
export type FirstRunHow = "installed" | "look_around" | "cloud" | "mixed" | "own_models";
export type RunMode = "local" | "cloud" | "mixed";
export type FirstRunExit = "cloud" | "look_around" | "check_again";
export type FirstRunFile = { id: string; name: string; role: string; bytes: number; presence: "installed" | "outdated" | "missing" | "unrecognised"; required: boolean };
export type FirstRunSet = {
  id: string; name: string; role: string; role_text: string; families: string[]; for_gb: { from: number; with_swap_from: number };
  compat: { state: "works" | "installs_wont_run" | "not_supported"; text: string }; recommended: boolean; missing_bytes: number; complete: boolean;
};
/** The first run's account of this computer (`GET /first-run`). */
export type FirstRunReport = {
  passed: boolean; how: FirstRunHow | null; low_memory: boolean; mode: RunMode;
  gpu: { name: string | null; vram_bytes: number }; ram_bytes: number;
  verdict: "ready" | "slow" | "cannot"; reason: string; exits: FirstRunExit[];
  recommended_set: string | null; free_bytes: number | null;
  minimum: null | {
    set: string; family: string; name: string; quant: string; fit: string; files: FirstRunFile[];
    model_terms?: ModelTerms | null;
    builds: { id: string; name: string; bytes: number; installed: boolean }[]; missing_bytes: number; gated: boolean;
    models_ready: boolean; picture_family: string; picture_name: string;
  };
  sets: FirstRunSet[];
};
export type PrivacyRow = { id: string; what: string; to: string; on: boolean; how_off: string };
export type ConsentId = "download" | "memory_weights_to_ram";
/** `hub`: why the studios' hub cannot be reached now (code `offline` or `statistics_off`), null when it can. */
export type Privacy = { rows: PrivacyRow[]; consents: { id: ConsentId; given: boolean; text: string }[]; hub: { code: string; detail: string } | null };
export type ImportResult = { imported: string[]; files: number; errors: string[]; status: SetupStatus };

/** A refusal of the download and removal routes: a code for the window's text and a detail for the journal. */
export class SetupError extends Error {
  code: string;
  detail: string;
  constructor(code: string, detail: string) {
    super(detail || code);
    this.code = code;
    this.detail = detail;
  }
}

export type HwSnapshot = {
  gpuName: string; totalVram: number; usedVram: number; freeVram: number;
  gpuUtilization: number; temperature: number; powerDraw: number; powerLimit: number;
  processRam: number; totalRam: number; usedRam: number; message: string;
};

async function j<T>(r: Response): Promise<T> {
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json() as Promise<T>;
}

const JSON_HEADERS = { "Content-Type": "application/json" };

const getJson = <T>(path: string): Promise<T> => fetch(`${BASE}${path}`).then(j<T>);
/** A read the window makes by itself to keep a screen current (statuses, levels, hardware): the hub counts it
 * as no feature, so a feature count means a person or an agent asked for it. */
const POLLED = { "x-hub-skip": "1" };
const getPolled = <T>(path: string): Promise<T> => fetch(`${BASE}${path}`, { headers: POLLED }).then(j<T>);
const postJson = <T>(path: string, body: unknown): Promise<T> =>
  fetch(`${BASE}${path}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) }).then(j<T>);
// POST of /setup/*: a refusal comes as {code, detail} -> SetupError (a body that is not JSON: the code is the HTTP status).
async function setupPost<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`${BASE}${path}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });
  if (r.ok) return r.json() as Promise<T>;
  const text = await r.text();
  const parsed = ((): { code?: string; detail?: string } => { try { return JSON.parse(text); } catch { return {}; } })();
  throw new SetupError(parsed.code ?? `http_${r.status}`, parsed.detail ?? text);
}

/** A refusal of a route with a code ({error, detail}): the window picks its text by the code through t(). */
export class ApiError extends Error {
  code: string;
  detail: string;
  args: Record<string, unknown>;
  constructor(code: string, detail: string, args: Record<string, unknown> = {}) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
    this.detail = detail;
    this.args = args;
  }
}
export async function coded<T>(r: Response): Promise<T> {
  if (r.ok) return r.json() as Promise<T>;
  const text = await r.text();
  let body: { error?: unknown; detail?: unknown; args?: unknown } | null;
  try { body = JSON.parse(text) as { error?: unknown; detail?: unknown; args?: unknown }; } catch { body = null; }
  if (body && typeof body.error === "string") {
    const args = body.args && typeof body.args === "object" && !Array.isArray(body.args) ? (body.args as Record<string, unknown>) : {};
    throw new ApiError(body.error, typeof body.detail === "string" ? body.detail : "", args);
  }
  throw new ApiError(`http_${r.status}`, text);
}
export const sendCoded = <T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> =>
  fetch(`${BASE}${path}`, body === undefined ? { method } : { method, headers: JSON_HEADERS, body: JSON.stringify(body) }).then(coded<T>);
export const getCoded = <T>(path: string): Promise<T> => fetch(`${BASE}${path}`).then(coded<T>);
export const postCoded = <T>(path: string, body: unknown): Promise<T> =>
  fetch(`${BASE}${path}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) }).then(coded<T>);

/** A line of the journal: an agent's change (verb, kind, target) or a message the window showed (text). */
export type JournalLine = { id: number; at: number; source: "agent" | "studio"; tone: "work" | "done" | "error" | "agent"; verb: string; kind: string; target: string; text: string };
const localJournalWrites = new EventTarget();

export function subscribeToLocalJournalWrites(onWrite: () => void): () => void {
  localJournalWrites.addEventListener("write", onWrite);
  return () => localJournalWrites.removeEventListener("write", onWrite);
}

export const journalApi = {
  read: (background = false) => fetch(`${BASE}/journal`, { headers: background ? POLLED : undefined }).then(coded<JournalLine[]>),
  write: async (tone: JournalLine["tone"], text: string) => {
    const line = await postCoded<JournalLine>("/journal", { source: "studio", tone, text });
    // The change bridge ignores broadcasts from this window.
    localJournalWrites.dispatchEvent(new Event("write"));
    return line;
  },
  clear: async (): Promise<void> => {
    const r = await fetch(`${BASE}/journal`, { method: "DELETE" });
    if (!r.ok) throw new ApiError(`http_${r.status}`, await r.text());
  },
};

export type OpenRouterSettings = { configured: boolean; source: "environment" | "local_store" | null; environment_variable: string };
/** The proxy: the mode (as in Windows / its own / none), the kind for an address without a scheme, the address without
 * the password, and the problem that keeps a saved address from being read. */
export type ProxyMode = "system" | "custom" | "off";
export type ProxyKind = "http" | "https" | "socks5" | "socks4";
export type ProxySettings = { mode: ProxyMode; kind: ProxyKind; on: boolean; url: string; password_set: boolean; problem: string | null };
export type ProxyProbe = { ok: boolean; hf?: boolean; openrouter?: boolean; hf_error?: string | null; openrouter_error?: string | null; error?: string };

/** Fired after the server took a new engine, model or device choice. */
export const SELECTION_CHANGED = "art:selection-changed";
const selectionChanged = <T,>(answer: T): T => {
  window.dispatchEvent(new Event(SELECTION_CHANGED));
  return answer;
};

export type AppPaths = { data_dir: string; projects_dir: string; models_dir: string };

export const api = {
  engineSettings: () => getJson<EngineSettings>("/engine/settings"),
  setupStatus: () => getPolled<SetupStatus>("/setup/status"),
  setupDownload: (ids: string[]) => setupPost<{ download: DownloadJob }>("/setup/download", { ids }),
  setupCancel: (expectedJobId?: string) => setupPost<{ paused: boolean }>("/setup/cancel", { expectedJobId }),
  setupRemove: (ids: string[]) => setupPost<{ removed: string[]; freedBytes: number; errors: string[]; status: SetupStatus }>("/setup/remove", { ids }),
  setupOpenModels: () => setupPost<{ path: string }>("/setup/open-models", {}),
  hwSnapshot: () => getPolled<HwSnapshot>("/hw/snapshot"),
  firstRun: () => getPolled<FirstRunReport>("/first-run"),
  firstRunRecheck: () => setupPost<FirstRunReport>("/first-run/recheck", {}),
  firstRunMode: (mode: RunMode) => setupPost<FirstRunReport>("/first-run/mode", { mode }).then(selectionChanged),
  firstRunLowMemory: (on: boolean) => setupPost<FirstRunReport>("/first-run/low-memory", { on }),
  firstRunStart: () => setupPost<{ download?: DownloadJob; installed?: boolean }>("/first-run/start", {}),
  firstRunRecommendedSet: () => setupPost<{ download?: DownloadJob; installed?: boolean }>("/first-run/recommended-set", {}),
  firstRunFinish: (how: FirstRunHow) => setupPost<FirstRunReport>("/first-run/finish", { how }),
  privacy: () => getPolled<Privacy>("/privacy"),
  setConsent: (id: ConsentId, given: boolean) => setupPost<Privacy>(`/consents/${id}`, { given }),
  setupBrowse: (id?: string) => setupPost<ImportResult & { picked: boolean }>("/setup/browse", id ? { id } : {}),
  /** Sets a slot of the selection directly: {key,value} -> active.json. */
  setSelection: (key: string, value: string) => postJson<Selection>("/engine/select", { key, value }).then(selectionChanged),
  openrouterVerify: (key: string) => postJson<{ ok: boolean; data?: { label?: string; limit?: number; usage?: number }; error?: unknown }>("/engine/openrouter/verify", { key }),
  /** The OpenRouter key: the server says only whether it is set and where from; PUT checks the key at OpenRouter first. */
  openrouterSettings: () => getJson<OpenRouterSettings>("/engine/openrouter/settings"),
  saveOpenrouterKey: (apiKey: string) => sendCoded<OpenRouterSettings>("PUT", "/engine/openrouter/settings", { api_key: apiKey }),
  deleteOpenrouterKey: () => sendCoded<OpenRouterSettings>("DELETE", "/engine/openrouter/settings"),
  /** The proxy: the address without the password and a flag. password: absent keeps the saved one, null removes it, a string replaces it. */
  proxySettings: () => getJson<ProxySettings>("/engine/proxy/settings"),
  saveProxy: (form: { mode?: ProxyMode; kind?: ProxyKind; url?: string; password?: string | null }) => sendCoded<ProxySettings>("PUT", "/engine/proxy/settings", form),
  proxyTest: (form: { mode: ProxyMode; kind: ProxyKind; url: string; password?: string }) => postJson<ProxyProbe>("/engine/proxy/test", form),
  /** Hardware presets: the list, the detected card and the recommendation; applying writes the choices to active.json. */
  hwPresets: () => getJson<{ presets: { id: string; title: string; subtitle: string }[]; hardware: { gpuName: string; totalVramGb: number; totalRamGb: number; hasGpu: boolean; recommended: string; reason: string }; current: string }>("/engine/presets"),
  applyPreset: (id: string) => postJson<{ ok: boolean; id: string; applied: { key: string; value: string }[] }>("/engine/preset", { id }).then(selectionChanged),
  appPaths: () => getJson<AppPaths>("/app/paths"),
  /** Whether the service answers at all: any HTTP answer is yes; false is only a network error (nobody on the port). */
  serverReachable: (signal?: AbortSignal) => fetch(`${BASE}/health`, { cache: "no-store", headers: signal ? POLLED : undefined, signal }).then(() => true, (e: unknown) => {
    if (e instanceof TypeError) return false;
    throw e;
  }),
  pickFolder: () => postJson<{ dir: string | null }>("/pick-folder", {}),
  job: (jobId: string) => getJson<JobSnapshot>(`/jobs/${jobId}`),
  cancelJob: (jobId: string) => fetch(`${BASE}/jobs/${jobId}/cancel`, { method: "POST" }).then(j<{ id: string; status: string }>),
  mcpUrl: () => `${BASE || window.location.origin}/mcp`,
  mcpStatus: () => getPolled<McpStatus>("/mcp/status"),
  /** SSE job progress -> onEvent per message; resolves on done, rejects on error.
   * signal: the watcher went away (unmount) - the stream closes, the promise rejects with AbortError. */
  watchJob: (jobId: string, onEvent: (e: JobEvent) => void, signal?: AbortSignal) =>
    new Promise<unknown>((resolve, reject) => {
      if (signal?.aborted) { reject(new DOMException("aborted", "AbortError")); return; }
      const es = new EventSource(`${BASE}/jobs/${jobId}/events`);
      signal?.addEventListener("abort", () => { es.close(); reject(new DOMException("aborted", "AbortError")); }, { once: true });
      es.onmessage = (m) => {
        try {
          const e: JobEvent = JSON.parse(m.data);
          onEvent(e);
          if (e.type === "done") { es.close(); resolve(e.result); }
          else if (e.type === "error") { es.close(); reject(new Error(e.error)); }
          else if (e.type === "cancelled") { es.close(); reject(new JobCancelledError()); }
        } catch (err) { es.close(); reject(err instanceof Error ? err : new Error(String(err))); }
      };
      // EventSource fires onerror on transient drops too (it auto-reconnects); once it is CLOSED the job itself is
      // asked how it ended, since a closed stream says nothing about the job
      es.onerror = () => {
        if (es.readyState !== EventSource.CLOSED) return;
        void (async () => {
          for (;;) {
            if (signal?.aborted) return;
            const snap = await fetch(`${BASE}/jobs/${jobId}?wait=50`).then((r) => (r.status === 404 ? null : j<JobSnapshot>(r)));
            if (!snap) throw new Error(i18n.t("common.streamLost"));
            if (snap.status === "done") { resolve(snap.result); return; }
            if (snap.status === "cancelled") { reject(new JobCancelledError()); return; }
            if (snap.status === "error") { reject(new Error(snap.error ?? i18n.t("common.streamLost"))); return; }
          }
        })().catch((e: unknown) => reject(e instanceof Error ? e : new Error(String(e))));
      };
    }),
};
