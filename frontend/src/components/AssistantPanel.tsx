import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bot, Check, CircleAlert, Download, ImagePlus, Loader2, PowerOff, Send, Square, Trash2, Wrench, X } from "lucide-react";
import {
  discussWork, leaveDiscussion,
  assistantApi,
  sendAssistantChat,
  stopAssistantChat,
  useAssistantStore,
  type AssistantProvider,
  type ChatEntry,
} from "../lib/assistant";
import { useEscapeLayer } from "../lib/escape";
import { art } from "../lib/art";
import { Tip } from "./Hint";

function formatGiB(bytes: number): string {
  const gib = bytes / (1024 * 1024 * 1024);
  if (gib >= 1) return `${gib.toFixed(2)} GiB`;
  return `${Math.round(bytes / (1024 * 1024))} MiB`;
}

function ToolChip({ tool }: { tool: ChatEntry["tools"][number] }) {
  return (
    <li className="flex min-w-0 items-center gap-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2 py-1 text-[11px]" title={tool.summary || undefined}>
      {tool.state === "running" ? <Loader2 size={12} className="shrink-0 animate-spin text-[var(--color-accent)]" />
        : tool.state === "ok" ? <Check size={12} className="shrink-0 text-[var(--color-accent)]" />
        : <CircleAlert size={12} className="shrink-0 text-[var(--color-warn)]" />}
      <Wrench size={12} className="shrink-0 text-[var(--color-muted)]" aria-hidden />
      <span className="mono truncate">{tool.name}</span>
    </li>
  );
}

export default function AssistantPanel({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  useEscapeLayer(onClose, true, false);
  const confirmClear = useRef<HTMLDialogElement>(null);
  const discussion = useAssistantStore(s => s.discussion);
  const loading = useAssistantStore(s => s.loadingHistory);
  const historyError = useAssistantStore(s => s.historyError);
  const attachedWork = useAssistantStore(s => s.attachedWorkId);
  const status = useAssistantStore((s) => s.status);
  const entries = useAssistantStore((s) => s.entries);
  const busy = useAssistantStore((s) => s.busy);
  const attachedImage = useAssistantStore((s) => s.attachedImage);
  const refresh = useAssistantStore((s) => s.refresh);
  const clear = useAssistantStore((s) => s.clear);
  const setAttachedImage = useAssistantStore((s) => s.setAttachedImage);

  const draft = useAssistantStore(s => s.draft);
  const setDraft = useAssistantStore(s => s.setDraft);
  const [note, setNote] = useState<string | null>(null);
  const [extUrl, setExtUrl] = useState("");
  const [extModel, setExtModel] = useState("");
  const [orModel, setOrModel] = useState("");
  const fileReader = useRef<FileReader | null>(null);
  useEffect(() => () => fileReader.current?.abort(), [discussion?.id]);
  const fileRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void refresh().then((st) => {
      if (!st) return;
      setExtUrl(st.config.external_url);
      setExtModel(st.config.external_model);
      setOrModel(st.config.openrouter_model);
    });
    const timer = window.setInterval(() => {
      void refresh();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [entries]);

  const provider = status?.config.provider ?? "local";
  const modelId = status?.config.model_id ?? "auto";
  const downloading = Boolean(status?.download.active);
  const runtimeMissing = provider === "local" && !status?.runtime_installed;
  const localModelMissing = provider === "local" && !status?.resolved_model;
  const needsSetup = provider === "local" && (runtimeMissing || localModelMissing);

  const setProvider = async (next: AssistantProvider) => {
    setNote(null);
    try {
      await assistantApi.updateSettings({ provider: next });
      await refresh();
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };

  const setModel = async (next: string) => {
    setNote(null);
    try {
      await assistantApi.updateSettings({ model_id: next });
      await refresh();
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };

  const triggerDownload = async (onlyRuntime: boolean) => {
    setNote(null);
    try {
      const targetModel = onlyRuntime ? "none" : (modelId === "auto" || modelId.startsWith("shared:") ? "qwen35-4b-uncensored" : modelId);
      await assistantApi.download({ backend: status?.config.runtime_backend ?? "auto", model_id: targetModel });
      await refresh();
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };

  const stopVram = async () => {
    setNote(null);
    try {
      await assistantApi.stop();
      await refresh();
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };

  const pickImage = (file: File | undefined) => {
    if (!file) return;
    fileReader.current?.abort();
    const reader = new FileReader();
    fileReader.current = reader;
    reader.onload = () => {
      if (typeof reader.result === "string" && useAssistantStore.getState().discussion?.id === discussion?.id) {
        setAttachedImage(reader.result, null);
      }
    };
    reader.readAsDataURL(file);
  };

  const submit = (text: string) => {
    if (!text.trim() || busy || loading || historyError) return;
    setDraft("");
    void sendAssistantChat(text, i18n.language.split("-")[0] || "en");
  };

  const box = "bg-[var(--color-surface-2)] border border-[var(--color-border)] rounded-md px-2 py-1 text-[12px] focus:border-[var(--color-accent)] focus:outline-none";

  return (
    <aside aria-label={t("assistant.title")} className="w-[360px] max-w-[92vw] shrink-0 border-l border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col min-h-0">
      <div className="flex items-center gap-2 border-b border-[var(--color-border)] px-3 py-2">
        <Bot size={16} className="shrink-0 text-[var(--color-accent)]" />
        <span className="font-semibold text-[13px] truncate flex-1">{t("assistant.title")}</span>
        {status?.running && (
          <Tip text={t("assistant.unloadVram")}>
            <button type="button" onClick={() => void stopVram()} aria-label={t("assistant.unloadVram")}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] px-1.5 py-0.5 text-[11px] text-[var(--color-muted)] hover:border-[var(--color-warn)] hover:text-[var(--color-warn)]">
              <PowerOff size={12} />VRAM
            </button>
          </Tip>
        )}
        <Tip text={t("assistant.clear")}>
          <button type="button" disabled={busy || loading || historyError || entries.length === 0} onClick={() => {
            if (!discussion) clear();
            else confirmClear.current?.showModal();
          }} aria-label={t("assistant.clear")}
            className="grid h-7 w-7 place-items-center rounded-md text-[var(--color-muted)] hover:text-[var(--color-warn)] disabled:opacity-40"><Trash2 size={14} /></button>
        </Tip>
        <Tip text={t("a11y.close")}>
          <button type="button" onClick={onClose} aria-label={t("a11y.close")}
            className="grid h-7 w-7 place-items-center rounded-md text-[var(--color-muted)] hover:text-[var(--color-text)]"><X size={15} /></button>
        </Tip>
      </div>

      {discussion && <dialog ref={confirmClear} aria-label={t("studioTools.clearChat")}
        className="m-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 text-[var(--color-text)]">
        <p>{t("studioTools.clearChat")}</p>
        <form method="dialog" className="mt-3 flex justify-end gap-2">
          <button className="cr-chip">{t("a11y.close")}</button>
          <button className="cr-chip" onClick={() => void discussWork(discussion.id, true)}>{t("assistant.clear")}</button>
        </form>
      </dialog>}
      {discussion && <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs" aria-busy={loading}>
        <img className="size-10 rounded object-cover" src={art.thumbUrl(discussion.id, 128)} alt="" />
        <label className="flex flex-1 items-center gap-1"><input type="checkbox" checked={!!attachedWork}
          disabled={busy || loading} onChange={event => setAttachedImage(null, event.target.checked ? discussion.id : null)} />
          {t("studioTools.sendPicture")}</label>
        <button type="button" className="cr-chip cr-small" disabled={loading || busy}
          onClick={leaveDiscussion}>{t("studioTools.detach")}</button>
        {historyError && <div role="alert">{t("studioTools.historyError")} <button type="button" className="cr-chip"
          onClick={() => void discussWork(discussion.id)}>{t("create.prompt.retry")}</button></div>}
      </div>}
      <div className="border-b border-[var(--color-border)] px-3 py-2 space-y-2 bg-[var(--color-surface-2)]/40 text-[11px]">
        <div className="flex items-center gap-2">
          <select value={provider} onChange={(e) => void setProvider(e.target.value as AssistantProvider)} aria-label={t("assistant.provider")} className={`${box} flex-1`}>
            <option value="local">{t("assistant.providers.local")}</option>
            <option value="agent">{t("assistant.providers.agent")}</option>
            <option value="openrouter">{t("assistant.providers.openrouter")}</option>
            <option value="external">{t("assistant.providers.external")}</option>
          </select>
        </div>

        {provider === "local" && status && (
          <div className="space-y-1.5">
            <select value={modelId} onChange={(e) => void setModel(e.target.value)} aria-label={t("assistant.model")} className={`${box} w-full`}>
              <option value="auto">{t("assistant.autoModel")}</option>
              {status.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.installed ? "● " : "○ "}{m.name} ({formatGiB(m.bytes)})
                </option>
              ))}
              {status.shared_encoders.map((s) => (
                <option key={s.id} value={s.id}>
                  ● {s.name} ({s.vision ? t("assistant.sharedVisionBadge") : t("assistant.sharedTextBadge")})
                </option>
              ))}
            </select>

            {downloading && (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="truncate text-[var(--color-muted)]">{status.download.label}</span>
                  <span className="mono">{Math.round(status.download.percent)}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-[var(--color-border)] overflow-hidden">
                  <div className="h-full bg-[var(--color-accent)] transition-all" style={{ width: `${Math.min(100, status.download.percent)}%` }} />
                </div>
              </div>
            )}

            {status.download.error && (
              <p className="text-[var(--color-warn)] break-words">{status.download.error}</p>
            )}

            {needsSetup && !downloading && (
              <div className="flex flex-wrap gap-1.5">
                {runtimeMissing && status.shared_encoders.length > 0 && (
                  <button type="button" onClick={() => void triggerDownload(true)}
                    className="inline-flex items-center gap-1 rounded-md bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] px-2.5 py-1 font-medium hover:brightness-105 transition">
                    <Download size={12} />{t("assistant.downloadRuntimeOnly")}
                  </button>
                )}
                <button type="button" onClick={() => void triggerDownload(false)}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 hover:border-[var(--color-accent)]">
                  <Download size={12} />{t("assistant.downloadModel")}
                </button>
              </div>
            )}

            {!needsSetup && status.resolved_model && (
              <div className="flex items-center gap-1.5 text-[var(--color-muted)]">
                <span className={`w-1.5 h-1.5 rounded-full ${status.running ? "bg-[var(--color-accent)]" : "bg-[var(--color-muted)]"}`} />
                <span className="truncate">{status.resolved_model.label}</span>
              </div>
            )}
          </div>
        )}

        {provider === "agent" && (
          <div className="flex items-center gap-2 text-[var(--color-muted)]">
            <span className={`w-1.5 h-1.5 rounded-full ${status?.agent_connected ? "bg-[var(--color-accent)]" : "bg-[var(--color-warn)]"}`} />
            <span>{status?.agent_connected ? t("assistant.agentReady") : t("assistant.agentWaiting")}</span>
          </div>
        )}

        {provider === "openrouter" && (
          <div className="flex items-center gap-1.5">
            <input value={orModel} onChange={(e) => setOrModel(e.target.value)} onBlur={() => void assistantApi.updateSettings({ openrouter_model: orModel })}
              placeholder={t("assistant.openrouterModelPlaceholder")} className={`${box} flex-1`} />
          </div>
        )}

        {provider === "external" && (
          <div className="space-y-1">
            <input value={extUrl} onChange={(e) => setExtUrl(e.target.value)} onBlur={() => void assistantApi.updateSettings({ external_url: extUrl })}
              placeholder={t("assistant.externalUrlPlaceholder")} className={`${box} w-full`} />
            <input value={extModel} onChange={(e) => setExtModel(e.target.value)} onBlur={() => void assistantApi.updateSettings({ external_model: extModel })}
              placeholder={t("assistant.externalModelPlaceholder")} className={`${box} w-full`} />
          </div>
        )}

        {note && <p className="text-[var(--color-warn)] break-words">{note}</p>}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3" aria-live="polite">
        {entries.length === 0 && (
          <div className="space-y-2 pt-1">
            <p className="text-[12px] leading-relaxed text-[var(--color-muted)]">{t("assistant.intro")}</p>
            <div className="flex flex-col gap-1.5">
              {(["improve", "models", "create"] as const).map((k) => (
                <button key={k} type="button" onClick={() => submit(t(`assistant.suggestions.${k}`))}
                  className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2.5 py-1.5 text-left text-[12px] hover:border-[var(--color-accent)]">
                  {t(`assistant.suggestions.${k}`)}
                </button>
              ))}
            </div>
          </div>
        )}
        {entries.map((entry) => entry.role === "user" ? (
          <div key={entry.id} className="ml-6 rounded-lg bg-[color-mix(in_oklab,var(--color-accent)_15%,transparent)] px-3 py-2 text-[12px] leading-relaxed space-y-1.5">
            {entry.imagePreview && <img src={entry.imagePreview} alt="" className="max-h-36 rounded object-contain" />}
            <p className="whitespace-pre-wrap break-words">{entry.text}</p>
          </div>
        ) : (
          <div key={entry.id} className="space-y-1.5">
            {entry.tools.length > 0 && <ul className="space-y-1">{entry.tools.map((tool) => <ToolChip key={tool.id} tool={tool} />)}</ul>}
            {entry.text && <p className="text-[12px] leading-relaxed whitespace-pre-wrap break-words">{entry.text}</p>}
            {!entry.text && !entry.error && busy && entry === entries[entries.length - 1] && entry.tools.every((tool) => tool.state !== "running") && (
              <Loader2 size={14} className="animate-spin text-[var(--color-accent)]" />
            )}
            {entry.error && (
              <p role="alert" className="flex gap-1 break-words text-[11px] text-[var(--color-warn)]">
                <CircleAlert size={12} className="mt-px shrink-0" />{entry.error}
              </p>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <form onSubmit={(e) => { e.preventDefault(); submit(draft); }} className="border-t border-[var(--color-border)] p-2 space-y-1.5">
        {attachedImage && (
          <div className="flex items-center gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2 py-1">
            <img src={attachedImage} alt="" className="h-9 w-9 rounded object-cover" />
            <span className="text-[11px] text-[var(--color-muted)] flex-1 truncate">{t("assistant.imageAttached")}</span>
            <button type="button" onClick={() => setAttachedImage(null, null)} className="p-0.5 text-[var(--color-muted)] hover:text-[var(--color-text)]"><X size={13} /></button>
          </div>
        )}
        <div className="flex items-end gap-1.5">
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { pickImage(e.target.files?.[0]); e.target.value = ""; }} />
          <Tip text={t("assistant.attachImage")}>
            <button type="button" onClick={() => fileRef.current?.click()} aria-label={t("assistant.attachImage")}
              className="h-9 w-9 shrink-0 grid place-items-center rounded-md border border-[var(--color-border)] text-[var(--color-muted)] hover:border-[var(--color-accent)] hover:text-[var(--color-text)]">
              <ImagePlus size={15} />
            </button>
          </Tip>
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(draft); } }}
            placeholder={t("assistant.placeholder")} aria-label={t("assistant.placeholder")}
            className={`${box} max-h-36 min-h-[48px] flex-1 resize-none`} />
          {busy
            ? <Tip text={t("assistant.stop")}>
                <button type="button" onClick={stopAssistantChat} aria-label={t("assistant.stop")}
                  className="h-9 w-9 shrink-0 grid place-items-center rounded-md border border-[var(--color-border)] hover:border-[var(--color-warn)]"><Square size={14} /></button>
              </Tip>
            : <Tip text={t("assistant.send")}>
                <button type="submit" disabled={loading || historyError || !draft.trim()} aria-label={t("assistant.send")}
                  className="h-9 w-9 shrink-0 grid place-items-center rounded-md bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] hover:brightness-105 transition disabled:opacity-40"><Send size={14} /></button>
              </Tip>}
        </div>
      </form>
    </aside>
  );
}
