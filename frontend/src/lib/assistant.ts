import { create } from "zustand";
import i18n from "./i18n";

export type AssistantProvider = "local" | "agent" | "openrouter" | "external";

export type RouterChatModel = {
  id: string;
  name: string;
  context_length: number;
  vision: boolean;
  tools: boolean;
  rank: number | null;
  input_per_million: number | null;
  output_per_million: number | null;
};

export type AssistantConfig = {
  provider: AssistantProvider;
  semantic_review: boolean;
  model_id: string;
  runtime_backend: string;
  external_url: string;
  external_model: string;
  openrouter_model: string;
};

export type DedicatedModelInfo = {
  id: string;
  name: string;
  vram_gb: number;
  uncensored: boolean;
  vision: boolean;
  default: boolean;
  bytes: number;
  installed: boolean;
};

export type SharedEncoderInfo = {
  id: string;
  name: string;
  vision: boolean;
  bytes: number;
  projector_download?: import("./families").AccessoryDownload;
  component?: string | null;
  families?: { id: string; name: string }[];
};

export type RuntimeBundleInfo = {
  backend: string;
  label: string;
  bytes: number;
  installed: boolean;
  preferred: boolean;
};

export type AssistantDownloadStatus = {
  active: boolean;
  label: string;
  done_bytes: number;
  total_bytes: number;
  percent: number;
  error: string | null;
};

export type AssistantStatus = {
  config: AssistantConfig;
  semantic_review_ready: boolean;
  runtime_installed: string | null;
  preferred_backend: string;
  resolved_model: { id: string; label: string; vision: boolean } | null;
  running: { model_id: string; backend: string; vision: boolean } | null;
  download: AssistantDownloadStatus;
  models: DedicatedModelInfo[];
  shared_encoders: SharedEncoderInfo[];
  runtimes: RuntimeBundleInfo[];
  agent_connected: boolean;
  has_openrouter_key: boolean;
};

export type ToolStep = {
  id: string;
  name: string;
  state: "running" | "ok" | "error";
  summary?: string;
};

export type ChatEntry = {
  id: string;
  role: "user" | "assistant";
  text: string;
  imagePreview?: string;
  incomplete?: boolean;
  tools: ToolStep[];
  error?: string;
};

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* plain text */ }
  if (url === "/assistant/openrouter/models" && (res.status === 404 || /^\s*</.test(text))) {
    throw Object.assign(new Error("assistant_catalogue_unavailable"), { code: "assistant_restart" });
  }
  if (!res.ok) {
    const msg = (data && typeof data === "object" && "detail" in data && typeof (data as { detail: unknown }).detail === "string")
      ? (data as { detail: string }).detail
      : text || `HTTP ${res.status}`;
    throw Object.assign(new Error(msg), { code: data && typeof data === "object" && "error" in data ? data.error : undefined });
  }
  return data as T;
}

export const assistantApi = {
  status: () => jsonReq<AssistantStatus>("/assistant/status", { cache: "no-store" }),
  routerModels: (signal: AbortSignal) =>
    jsonReq<{ models: RouterChatModel[]; rankings_as_of?: string | null }>("/assistant/openrouter/models", { cache: "no-store", signal }),
  updateSettings: (patch: Partial<AssistantConfig>) =>
    jsonReq<AssistantStatus>("/assistant/settings", { method: "PUT", body: JSON.stringify(patch) }),
  download: (body: { backend?: string; model_id?: string }) =>
    jsonReq<{ started: boolean; download: AssistantDownloadStatus }>("/assistant/download", { method: "POST", body: JSON.stringify(body) }),
  stop: () => jsonReq<{ stopped: boolean }>("/assistant/stop", { method: "POST", body: "{}" }),
  action: (body: { action: "improve" | "translate" | "describe" | "tags"; text?: string; work_id?: string; image_data_url?: string; style_hint?: string }) =>
    jsonReq<{ text: string; provider: string }>("/assistant/action", { method: "POST", body: JSON.stringify(body) }),
};

type AssistantStore = {
  open: boolean;
  offerRouter: boolean;
  busy: boolean;
  status: AssistantStatus | null;
  discussion: { id: string; revision: number } | null;
  historyError: boolean;
  loadingHistory: boolean;
  entries: ChatEntry[];
  draft: string;
  setDraft: (draft: string) => void;
  attachedImage: string | null;
  attachedWorkId: string | null;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  setAttachedImage: (dataUrl: string | null, workId?: string | null) => void;
  refresh: () => Promise<AssistantStatus | null>;
  clear: () => void;
};

let activeAbort: AbortController | null = null;
let statusRevision = 0;
let seq = 1;

export const useAssistantStore = create<AssistantStore>((set) => ({
  open: false,
  offerRouter: false,
  busy: false,
  status: null,
  discussion: null,
  historyError: false,
  loadingHistory: false,
  entries: [],
  draft: "",
  setDraft: (draft) => set({ draft }),
  attachedImage: null,
  attachedWorkId: null,
  setOpen: (open) => set({ open, offerRouter: false }),
  toggle: () => set((s) => ({ open: !s.open, offerRouter: false })),
  setAttachedImage: (dataUrl, workId = null) => set({ attachedImage: dataUrl, attachedWorkId: workId }),
  refresh: async () => {
    const request = ++statusRevision;
    try {
      const st = await assistantApi.status();
      if (request !== statusRevision) return null;
      set({ status: st });
      return st;
    } catch {
      return null;
    }
  },
  clear: () => {
    activeAbort?.abort();
    activeAbort = null;
    set({ entries: [], busy: false });
  },
}));

/** Settings may suggest a cloud provider, never activate it or send history. */
export function openOpenRouterAssistant() {
  useAssistantStore.setState({ open: true, offerRouter: true });
}

export function publishAssistantStatus(status: AssistantStatus) {
  ++statusRevision;
  useAssistantStore.setState({ status, offerRouter: false });
}

type History = { revision: number; pairs: { question: string; answer: string }[] };
let detached: Pick<AssistantStore, "entries" | "draft" | "attachedImage" | "attachedWorkId"> | undefined;

// Switching between two library pictures should not throw away a pending question.
const workDrafts = new Map<string, string>();
function rememberDraft(state: AssistantStore) {
  if (!state.discussion) return;
  if (state.draft) workDrafts.set(state.discussion.id, state.draft);
  else workDrafts.delete(state.discussion.id);
}

function historyRequest(id: string, action: string, extra: Record<string, unknown> = {}) {
  return jsonReq<History>("/assistant/history", {
    method: "POST", body: JSON.stringify({ work_id: id, action, ...extra }),
  });
}

export async function discussWork(id: string, clear = false) {
  const state = useAssistantStore.getState();
  if (state.busy || state.loadingHistory) return;
  if (clear && state.discussion?.id !== id) return;
  rememberDraft(state);
  if (!state.discussion) detached = {
    entries: state.entries, draft: state.draft, attachedImage: state.attachedImage, attachedWorkId: state.attachedWorkId,
  };
  useAssistantStore.setState({
    open: true, loadingHistory: true, historyError: false,
    discussion: { id, revision: state.discussion?.id === id ? state.discussion.revision : 0 },
    entries: state.discussion?.id === id ? state.entries : [],
    draft: workDrafts.get(id) ?? "",
    attachedImage: null, attachedWorkId: state.discussion?.id === id ? state.attachedWorkId : id,
  });
  try {
    const result = await historyRequest(id, clear ? "clear" : "read",
      clear ? { revision: state.discussion?.revision } : {});
    const entries = result.pairs.flatMap(({ question, answer }): ChatEntry[] => [
      { id: "q-" + seq++, role: "user", text: question, tools: [] },
      { id: "r-" + seq++, role: "assistant", text: answer, tools: [] },
    ]);
    useAssistantStore.setState({ discussion: { id, revision: result.revision }, entries });
  } catch {
    useAssistantStore.setState({ historyError: true });
  } finally {
    useAssistantStore.setState({ loadingHistory: false });
  }
}

export function leaveDiscussion() {
  const state = useAssistantStore.getState();
  if (state.busy || state.loadingHistory || !state.discussion) return;
  rememberDraft(state);
  useAssistantStore.setState({ ...detached, discussion: null, historyError: false });
  detached = undefined;
}

export function stopAssistantChat() {
  activeAbort?.abort();
  activeAbort = null;
  useAssistantStore.setState({ busy: false });
}

export async function sendAssistantChat(text: string, language: string, textOnly = false) {
  const trimmed = text.trim();
  const state = useAssistantStore.getState();
  if (!trimmed || state.busy || state.loadingHistory || state.historyError) return;
  const userId = `u-${seq++}`;
  const botId = `a-${seq++}`;
  const img = state.attachedImage;
  const workId = state.attachedWorkId;

  let completed = false;
  const history = [
    // A cancelled/failed pair remains visible but must not become context for a later question.
    ...state.entries.filter((e) => !e.incomplete).map((e) => ({ role: e.role, content: e.text })),
    { role: "user", content: trimmed },
  ];

  useAssistantStore.setState((s) => ({
    busy: true,
    attachedImage: null,
    attachedWorkId: null,
    entries: [
      ...s.entries,
      { id: userId, role: "user", incomplete: true, text: trimmed, imagePreview: img ?? undefined, tools: [] },
      { id: botId, role: "assistant", incomplete: true, text: "", tools: [] },
    ],
  }));

  const abort = new AbortController();
  activeAbort = abort;

  const updateBot = (fn: (entry: ChatEntry) => ChatEntry) => {
    useAssistantStore.setState((s) => ({
      entries: s.entries.map((e) => (e.id === botId ? fn(e) : e)),
    }));
  };

  const reportError = (code: unknown, message: string) => {
    const overflow = code === "assistant_context_limit" || /exceeded_context_size|context_length_exceeded|exceeds (?:the )?available context/i.test(message);
    const vision = code === "assistant_vision_unsupported";
    const error = overflow ? i18n.t("assistant.contextLimit", { lng: language })
      : vision ? i18n.t("assistant.router.needsVision", { lng: language }) : message;
    updateBot((entry) => ({ ...entry, error }));
    if ((overflow || vision) && activeAbort === abort) {
      // Offer a retry without erasing a new draft or silently resending anything.
      const current = useAssistantStore.getState();
      if (!current.draft && !current.attachedImage && !current.attachedWorkId) {
        useAssistantStore.setState({ draft: trimmed, attachedImage: img, attachedWorkId: workId });
      }
    }
  };

  try {
    const res = await fetch("/assistant/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: abort.signal,
      body: JSON.stringify({
        messages: history,
        text_only: textOnly || undefined,
        work_id: workId ?? undefined,
        image_data_url: img ?? undefined,
        language,
      }),
    });
    if (!res.ok || !res.body) {
      const errText = await res.text();
      let code: unknown;
      try { code = JSON.parse(errText)?.error; } catch { /* plain HTTP error */ }
      reportError(code, errText || `HTTP ${res.status}`);
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r/g, "");
      let splitAt = buffer.indexOf("\n\n");
      while (splitAt !== -1) {
        const block = buffer.slice(0, splitAt);
        buffer = buffer.slice(splitAt + 2);
        splitAt = buffer.indexOf("\n\n");
        const dataLines = block
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart());
        if (dataLines.length === 0) continue;
        let ev: Record<string, unknown>;
        try { ev = JSON.parse(dataLines.join("\n")); } catch { continue; }
        if (ev.type === "done") completed = true;
        else if (ev.type === "tool_start") {
          const id = String(ev.id ?? "");
          const name = String(ev.name ?? "");
          updateBot((e) => ({ ...e, tools: [...e.tools, { id, name, state: "running" }] }));
        } else if (ev.type === "tool_end") {
          const id = String(ev.id ?? "");
          const ok = Boolean(ev.ok);
          const summary = typeof ev.summary === "string" ? ev.summary : undefined;
          updateBot((e) => ({
            ...e,
            tools: e.tools.map((t) => (t.id === id ? { ...t, state: ok ? "ok" : "error", summary } : t)),
          }));
        } else if (ev.type === "text") {
          const chunk = String(ev.text ?? "");
          updateBot((e) => ({ ...e, text: e.text ? `${e.text}\n${chunk}` : chunk }));
        } else if (ev.type === "error") {
          reportError(ev.code, String(ev.message ?? "assistant_error"));
        }
      }
    }
    const reply = useAssistantStore.getState().entries.find(e => e.id === botId);
    if (!completed || activeAbort !== abort || !reply?.text.trim() || reply.error) return;
    useAssistantStore.setState((s) => ({
      entries: s.entries.map((e) => e.id === userId || e.id === botId ? { ...e, incomplete: false } : e),
    }));
    if (state.discussion) {
      const { id, revision } = state.discussion;
      useAssistantStore.setState({ loadingHistory: true });
      try {
        const saved = await historyRequest(id, "append", { revision, question: trimmed, answer: reply.text });
        useAssistantStore.setState({ discussion: { id, revision: saved.revision } });
      } catch {
        useAssistantStore.setState({ historyError: true });
      } finally {
        useAssistantStore.setState({ loadingHistory: false });
      }
    }
  } catch (err) {
    if ((err as { name?: string })?.name !== "AbortError") {
      updateBot((e) => ({ ...e, error: err instanceof Error ? err.message : String(err) }));
    }
  } finally {
    if (activeAbort === abort) {
      activeAbort = null;
      useAssistantStore.setState({ busy: false });
    }
    void useAssistantStore.getState().refresh();
  }
}
