import { create } from "zustand";
import { codedText } from "./errorText";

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
    const msg = (data && typeof data === "object" && "detail" in data && typeof (data as { detail: unknown }).detail === "string")
      ? (data as { detail: string }).detail
      : text || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export const voiceApi = {
  status: () => jsonReq<VoiceStatus>("/voice/status"),
  start: (device?: string) => jsonReq<{ recording: boolean }>("/voice/start", { method: "POST", body: JSON.stringify(device ? { device } : {}) }),
  stop: () => jsonReq<{ text: string; seconds: number }>("/voice/stop", { method: "POST", body: "{}" }),
  cancel: () => jsonReq<{ recording: boolean }>("/voice/cancel", { method: "POST", body: "{}" }),
  install: () => jsonReq<{ installing: boolean }>("/voice/install", { method: "POST", body: "{}" }),
};

type VoiceStore = {
  status: VoiceStatus | null;
  transcribing: boolean;
  error: string | null;
  refresh: () => Promise<VoiceStatus | null>;
  clearError: () => void;
  setTranscribing: (v: boolean) => void;
  setError: (err: string | null) => void;
};

export const useVoiceStore = create<VoiceStore>((set) => ({
  status: null,
  transcribing: false,
  error: null,
  refresh: async () => {
    try {
      const s = await voiceApi.status();
      set({ status: s });
      return s;
    } catch (e) {
      set({ error: codedText(e) });
      return null;
    }
  },
  clearError: () => set({ error: null }),
  setTranscribing: (transcribing) => set({ transcribing }),
  setError: (error) => set({ error }),
}));
