import { create } from "zustand";
import { codedText } from "./errorText";

export type VoicePack = {
  id: string;
  languages: string[];
  download_bytes: number;
  installed: boolean;
  installed_bytes: number;
  file: string;
};

export type VoiceDownload = {
  pack: string;
  phase: string;
  downloaded: number;
  total: number;
  speed_bps: number;
  paused: boolean;
  error: string | null;
};

export type VoiceStatus = {
  devices: string[];
  recording: boolean;
  seconds: number;
  level: number;
  asr_installed: boolean;
  asr_model: string | null;
  shared_from: string | null;
  download_bytes: number;
  installing: boolean;
  install_pct: number;
  install_error: string | null;
  selected_pack: string;
  packs: VoicePack[];
  vad_installed: boolean;
  models_dir: string;
  free_bytes: number | null;
  download: VoiceDownload | null;
};

export type VoiceErrorInfo = { code: string; detail: string };

export class VoiceError extends Error {
  code: string;
  detail: string;
  constructor(code: string, detail: string) {
    super(detail || code);
    this.name = "VoiceError";
    this.code = code;
    this.detail = detail;
  }
}

const errorInfo = (e: unknown): VoiceErrorInfo => {
  if (e instanceof VoiceError) return { code: e.code, detail: e.detail };
  if (e && typeof e === "object" && "code" in e && "detail" in e) {
    return { code: String((e as { code: unknown }).code), detail: String((e as { detail: unknown }).detail) };
  }
  return { code: "", detail: codedText(e) };
};

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* plain text */ }
  if (!res.ok) {
    const obj = (data && typeof data === "object" ? data : {}) as { code?: unknown; error?: unknown; detail?: unknown };
    const code = typeof obj.code === "string" ? obj.code : typeof obj.error === "string" ? obj.error : `http_${res.status}`;
    const detail = typeof obj.detail === "string" ? obj.detail : text || `HTTP ${res.status}`;
    throw new VoiceError(code, detail);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new VoiceError("voice_status_serialize", "");
  }
  return data as T;
}

const isString = (value: unknown): value is string => typeof value === "string";

export const voiceApi = {
  status: async () => {
    const s = await jsonReq<VoiceStatus>("/voice/status");
    const d = s.download;
    if (!Array.isArray(s.packs) || !s.packs.every(p =>
        typeof p?.id === "string" && Array.isArray(p.languages) && p.languages.every(isString)
        && typeof p.file === "string" && typeof p.installed === "boolean"
        && Number.isFinite(p.download_bytes) && Number.isFinite(p.installed_bytes))
      || !s.packs.some(p => p.id === s.selected_pack)
      || !Array.isArray(s.devices) || !s.devices.every(isString)
      || typeof s.models_dir !== "string" || !Number.isFinite(s.download_bytes)
      || !Number.isFinite(s.level) || !Number.isFinite(s.seconds) || !Number.isFinite(s.install_pct)
      || (s.free_bytes != null && !Number.isFinite(s.free_bytes))
      || [s.recording, s.asr_installed, s.installing, s.vad_installed].some(v => typeof v !== "boolean")
      || (d != null && (!s.packs.some(p => p.id === d.pack) || typeof d.phase !== "string"
        || typeof d.paused !== "boolean" || (d.error != null && !isString(d.error))
        || ![d.downloaded, d.total, d.speed_bps].every(Number.isFinite)))) {
      throw new VoiceError("voice_status_serialize", "");
    }
    return s;
  },
  start: (device?: string) => jsonReq<{ recording: boolean }>("/voice/start", { method: "POST", body: JSON.stringify(device ? { device } : {}) }),
  stop: () => jsonReq<{ text: string; seconds: number }>("/voice/stop", { method: "POST", body: "{}" }),
  cancel: () => jsonReq<{ recording: boolean }>("/voice/cancel", { method: "POST", body: "{}" }),
  install: (pack?: string) => jsonReq<{ installing: boolean }>("/voice/install", { method: "POST", body: JSON.stringify(pack ? { pack } : {}) }),
  pause: () => jsonReq<{ paused: boolean }>("/voice/pause", { method: "POST", body: "{}" }),
  select: (pack: string) => jsonReq<{ selected: string }>("/voice/select", { method: "POST", body: JSON.stringify({ pack }) }),
  remove: (pack: string) => jsonReq<{ removed: boolean }>("/voice/remove", { method: "POST", body: JSON.stringify({ pack }) }),
};

type VoiceStore = {
  status: VoiceStatus | null;
  recordingProject: number | null;
  owner: string | null;
  transcribing: boolean;
  error: VoiceErrorInfo | null;
  refresh: () => Promise<VoiceStatus | null>;
  clearError: () => void;
  setTranscribing: (v: boolean) => void;
  setError: (err: unknown) => void;
};

// Recording and download controls share the same status. A slow poll must not
// overwrite a newer response, and a successful poll must not hide action failures.
let requested = 0;
let applied = 0;
let pollError: VoiceErrorInfo | null = null;

export const useVoiceStore = create<VoiceStore>((set, get) => ({
  status: null,
  recordingProject: null,
  owner: null,
  transcribing: false,
  error: null,
  refresh: async () => {
    const seq = ++requested;
    try {
      const s = await voiceApi.status();
      if (seq < applied) return null;
      applied = seq;
      const recovered = pollError && get().error === pollError;
      pollError = null;
      set({ status: s, ...(!s.recording && { recordingProject: null }), ...(recovered && { error: null }) });
      return s;
    } catch (e) {
      if (seq < applied) return null;
      applied = seq;
      if (!get().error || get().error === pollError) {
        pollError = errorInfo(e);
        set({ error: pollError });
      }
      return null;
    }
  },
  clearError: () => set({ error: null }),
  setTranscribing: (transcribing) => set({ transcribing }),
  setError: (error) => set({ error: error ? errorInfo(error) : null }),
}));
