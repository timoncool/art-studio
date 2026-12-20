import RichText from "./RichText";
import AccessoryDownloads from "./models/AccessoryDownloads";
import PromptVoice from "./voice/PromptVoice";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bot, Check, ChevronDown, CircleAlert, Download, ImagePlus, Loader2, PowerOff, Send, Square, Trash2, Wrench, X } from "lucide-react";
import {
  discussWork, leaveDiscussion,
  assistantApi,
  publishAssistantStatus,
  type AssistantConfig,
  sendAssistantChat,
  stopAssistantChat,
  useAssistantStore,
  type AssistantProvider,
  type ChatEntry,
} from "../lib/assistant";
import { useAssistantImageDrop } from "./assistant/assistantImage";
import { useEscapeLayer } from "../lib/escape";
import { art } from "../lib/art";
import { Tip } from "./Hint";
import { useEncoderLinks } from "./assistantEncoderLinks";
import { AssistantModels } from "./AssistantModels";
import { recommendModel, useRouterCatalogue } from "./assistantCatalogue";
import { dropdownStyle, useAssistantDropdown } from "./useAssistantDropdown";
import { useCreate } from "./create/createStore";

function formatGiB(bytes: number): string {
  const gib = bytes / (1024 * 1024 * 1024);
  if (gib >= 1) return `${gib.toFixed(2)} GiB`;
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MiB`;
}

function sharedName(id: string) {
  const lower = id.toLowerCase();
  const base = lower.includes("3.5-9b") ? "Qwen 3.5 9B"
    : lower.includes("8b") ? "Qwen 3 VL 8B"
    : lower.includes("4b-z") ? "Qwen 3 4B Z" : "Qwen 3 VL 4B";
  const quant = lower.match(/(?:^|[-.])((?:i?q\d[\da-z_]*|bf16|f16))(?=\.|$)/)?.[1];
  return [base, lower.includes("abliterated") ? "Abliterated" : "", quant?.toUpperCase()].filter(Boolean).join(" · ");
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
  const offerRouter = useAssistantStore(s => s.offerRouter);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const keyVersion = useRef(0);
  const [version, setVersion] = useState(0);
  const [ready, setReady] = useState(false);
  const router = status?.config.provider === "openrouter";
  const keyed = ready && Boolean(status?.has_openrouter_key);
  const [localOpen, setLocalOpen] = useState(false);
  const save = async (patch: Partial<AssistantConfig>) => {
    if (busy || saving) return;
    const versionAtSave = keyVersion.current;
    setSaving(true);
    setNote(null);
    try {
      const saved = await assistantApi.updateSettings(patch);
      if (keyVersion.current !== versionAtSave) {
        await refresh();
        return;
      }
      publishAssistantStatus(saved);
      setPicking(false);
      setLocalOpen(false);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  // Only an explicit switch may choose a default. A key save or poll never
  // authorizes a provider change, and cannot overwrite a saved model.
  const autoPick = useRef(false);
  const catalogue = useRouterCatalogue(keyed && (router || picking), version, models => {
    if (!autoPick.current || !picking || !keyed || router || status?.config.openrouter_model?.trim()) return;
    autoPick.current = false;
    const suggested = recommendModel(models, Boolean(attachedImage || attachedWork));
    if (suggested) void save({ provider: "openrouter", openrouter_model: suggested.id });
  });
  const selected = catalogue.data?.models.find(row => row.id === status?.config.openrouter_model);
  const image = Boolean(attachedImage || attachedWork);
  const incompatible = image && (router ? selected?.vision === false
    : status?.config.provider === "local" && status.resolved_model?.vision === false);
  const imageDrop = useAssistantImageDrop();
  const agentFile = !!attachedImage && status?.config.provider === "agent";
  const fileRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    let initialized = false;
    const check = async () => {
      const st = await refresh();
      if (!alive || !st) return;
      setReady(true);
      if (!initialized) {
        initialized = true;
        setExtUrl(st.config.external_url);
        setExtModel(st.config.external_model);
      }
    };
    const changed = () => {
      autoPick.current = false;
      setVersion(++keyVersion.current);
      setReady(false);
      setPicking(false);
      setNote(null);
      void check();
    };
    void check();
    const timer = window.setInterval(check, 2500);
    window.addEventListener("art:openrouter-changed", changed);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("art:openrouter-changed", changed);
    };
  }, [refresh]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [entries]);

  const provider = status?.config.provider ?? "local";
  const modelId = status?.config.model_id ?? "auto";
  const cards = useCreate(s => s.models);
  const { root: localRoot, trigger: localTrigger, list: localList, id: localId, navigate: localNavigate } = useAssistantDropdown(localOpen && provider === "local" && !picking, setLocalOpen);
  const installed = new Set(cards.filter(card => card.place === "local" && !card.unavailable)
    .flatMap(card => card.components.map(id => card.family + "/" + id)));
  const encoders = useEncoderLinks(status?.shared_encoders).map(encoder => ({
    ...encoder,
    label: encoder.component ? encoder.name : sharedName(encoder.id),
    sources: (encoder.families ?? []).map(family => ({
      ...family,
      installed: installed.has(family.id + "/" + encoder.component),
    })).sort((a, b) => Number(b.installed) - Number(a.installed)),
  }));
  const effectiveId = modelId === "auto" ? status?.resolved_model?.id : modelId;
  const shared = encoders.find(s => s.id === effectiveId);
  const chosen = shared ?? status?.models.find(m => m.id === effectiveId);
  const localOption = (id: string, label: string, subtitle?: React.ReactNode) => (
    <button key={id} data-local-model={id} type="button" aria-pressed={modelId === id} disabled={busy || saving}
      onClick={() => void save({ model_id: id })}
      className="flex w-full items-start gap-2 rounded-md border border-transparent p-2 text-left hover:bg-[var(--color-surface-2)] focus-visible:border-[var(--color-accent)] aria-pressed:border-[var(--color-accent)]">
      <span className="min-w-0 flex-1 break-words">
        <span className="block text-xs font-medium">{label}</span>
        {subtitle && <span className="mt-1 block text-[11px] leading-relaxed text-[var(--color-muted)]">{subtitle}</span>}
      </span>
      {modelId === id && <Check size={16} aria-hidden className="shrink-0 text-[var(--color-accent)]" />}
    </button>
  );
  const downloading = Boolean(status?.download.active);
  const runtimeMissing = provider === "local" && !status?.runtime_installed;
  const localModelMissing = provider === "local" && !status?.resolved_model;
  const needsSetup = provider === "local" && (runtimeMissing || localModelMissing);

  const offer = !router && keyed && (offerRouter || needsSetup || picking);
  const blocked = imageDrop.reading || agentFile || !ready || busy || saving || loading || historyError || needsSetup || incompatible || (router && (!keyed || !selected));
  const setProvider = (next: AssistantProvider) => {
    if (next === "openrouter") {
      if (keyed) {
        setNote(null);
        autoPick.current = !status?.config.openrouter_model?.trim();
        setPicking(true);
      } else setNote(t("assistant.router.missing"));
    } else void save({ provider: next });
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

  const submit = (text: string, textOnly = false) => {
    if (!text.trim() || blocked) return;
    setDraft("");
    void sendAssistantChat(text, i18n.language.split("-")[0] || "en", textOnly);
  };

  const box = "bg-[var(--color-surface-2)] border border-[var(--color-border)] rounded-md px-2 py-1 text-[12px] focus:border-[var(--color-accent)] focus:outline-none";

  return (
    <aside {...imageDrop.events} aria-label={t("assistant.title")} className="relative w-[360px] max-w-[92vw] shrink-0 border-l border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col min-h-0">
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
        <label className="flex flex-1 items-center gap-1"><input type="checkbox" checked={attachedWork === discussion.id}
          disabled={busy || loading} onChange={event => setAttachedImage(null, event.target.checked ? discussion.id : null)} />
          {t("studioTools.sendPicture")}</label>
        <button type="button" className="cr-chip cr-small" disabled={loading || busy}
          onClick={leaveDiscussion}>{t("studioTools.detach")}</button>
        {historyError && <div role="alert">{t("studioTools.historyError")} <button type="button" className="cr-chip"
          onClick={() => void discussWork(discussion.id)}>{t("create.prompt.retry")}</button></div>}
      </div>}
      <div className="border-b border-[var(--color-border)] px-3 py-2 space-y-2 bg-[var(--color-surface-2)]/40 text-[11px]">
        <div className="flex items-center gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-[var(--color-muted)]">{t("assistant.provider")}</span>
          <select value={provider} disabled={busy || saving || !ready} onChange={(e) => setProvider(e.target.value as AssistantProvider)} aria-label={t("assistant.provider")} className={`${box} w-full`}>
            <option value="local">{t("assistant.providers.local")}</option>
            <option value="agent">{t("assistant.providers.agent")}</option>
            <option value="openrouter">{t("assistant.providers.openrouter")}</option>
            <option value="external">{t("assistant.providers.external")}</option>
          </select>
          </label>
        </div>

        {offer && !picking && <button type="button" className="cr-chip" disabled={busy || saving} onClick={() => setProvider("openrouter")}>
          {t("assistant.router.use")}
        </button>}
        {router && ready && !keyed && <p role="alert">{t("assistant.router.missing")}</p>}
        {keyed && (router || picking) && <AssistantModels model={router ? selected : undefined} data={catalogue.data}
          disabled={busy || saving} open={picking} setOpen={open => { autoPick.current = false; setPicking(open); }} attached={image} reload={catalogue.reload}
          choose={model => void save({ provider: "openrouter", openrouter_model: model.id })} note={note} />}
        {incompatible && <p role="alert" className="text-[var(--color-warn)]">{t("assistant.router.needsVision")}</p>}

        {provider === "local" && status && !picking && (
          <div className="space-y-1.5">
            <div ref={localRoot} className="relative min-w-0">
            <button ref={localTrigger} type="button" aria-label={t("assistant.model")} data-local-picker
              aria-expanded={localOpen} aria-controls={localOpen ? localId : undefined}
              disabled={busy || saving || !ready} onClick={() => { setNote(null); setLocalOpen(!localOpen); }}
              onKeyDown={e => { if (e.key === "ArrowDown") { e.preventDefault(); setLocalOpen(true); } }}
              className={`${box} flex w-full items-center gap-1 text-left hover:border-[var(--color-accent)]`}>
              <span className="min-w-0 flex-1 break-words">
                {modelId === "auto" && <span className="block">{t("assistant.autoModel")}</span>}
                {chosen && <span className="block">
                  {shared?.label ?? chosen.name} · {t(chosen.vision ? "assistant.sharedVisionBadge" : "assistant.sharedTextBadge")}
                  {chosen.bytes > 0 && " · " + formatGiB(chosen.bytes)}
                </span>}
                {!chosen && modelId !== "auto" && t("assistant.model")}
                {shared && shared.sources.length > 0 && <span className="block text-[11px] text-[var(--color-muted)]">
                  {shared.sources[0].name}{shared.sources.length > 1 ? ` +${shared.sources.length - 1}` : ""}
                </span>}
              </span>
              <ChevronDown size={14} className={localOpen ? "rotate-180" : ""} aria-hidden />
            </button>
              {localOpen && <div ref={localList} id={localId} className={dropdownStyle} data-local-list role="group"
                aria-label={t("assistant.model")} onKeyDown={localNavigate}>
                {note && <p role="alert" className="text-xs text-[var(--color-warn)]">{note}</p>}
                <div>
                  {localOption("auto", t("assistant.autoModel"))}
                  {encoders.length > 0 && <h3 className="px-2 py-2 text-xs font-semibold">{t("assistant.router.installed")}</h3>}
                  {encoders.map(s => localOption(s.id,
                    [s.label, t(s.vision ? "assistant.sharedVisionBadge" : "assistant.sharedTextBadge"), s.bytes > 0 && formatGiB(s.bytes)].filter(Boolean).join(" · "),
                    s.sources.length > 0 && <>
                      {t("assistant.router.bundles")}: {s.sources.map((item, index) => <span key={item.id}>
                        {index > 0 && " · "}
                        {item.installed ? <strong className="text-[var(--color-text)]"><Check size={12} className="inline text-[var(--color-accent)]" aria-label={t("assistant.router.onDisk")} /> {item.name}</strong> : item.name}
                      </span>)}
                    </>))}
                  {status.models.length > 0 && <h3 className="px-2 py-2 text-xs font-semibold">{t("assistant.router.dedicated")}</h3>}
                  {status.models.map(m => localOption(m.id, m.name, [m.installed && t("assistant.router.onDisk"), t(m.vision ? "assistant.sharedVisionBadge" : "assistant.sharedTextBadge"), formatGiB(m.bytes)].filter(Boolean).join(" · ")))}
                </div>
              </div>}
            </div>

            {shared && !shared.vision && shared.projector_download && (
              <AccessoryDownloads owner={shared.id} target="assistant" offers={[shared.projector_download]}
                disabled={busy || saving || downloading || !ready} />
            )}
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

          </div>
        )}

        {provider === "agent" && (
          <div className="flex items-center gap-2 text-[var(--color-muted)]">
            <span className={`w-1.5 h-1.5 rounded-full ${status?.agent_connected ? "bg-[var(--color-accent)]" : "bg-[var(--color-warn)]"}`} />
            <span>{status?.agent_connected ? t("assistant.agentReady") : t("assistant.agentWaiting")}</span>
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
        {entries.length === 0 && !image && (
          <div className="space-y-2 pt-1">
            <p className="text-[12px] leading-relaxed text-[var(--color-muted)]">{t("assistant.intro")}</p>
            <div className="flex flex-col gap-1.5">
              {(["improve", "models", "create"] as const).map((k) => (
                <button key={k} type="button" disabled={blocked} onClick={() => submit(t(`assistant.suggestions.${k}`), k === "improve")}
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
            {entry.text && <RichText className="text-[12px] leading-relaxed" text={entry.text} />}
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
        {agentFile && <p role="alert" className="text-xs text-[var(--color-warn)]">{t("assistant.router.needsVision")}</p>}
        {imageDrop.error && <p role="alert" className="text-xs text-[var(--color-warn)]">{t("assistantDrop.invalid")}</p>}
        {imageDrop.reading && <p role="status" className="text-xs text-[var(--color-muted)]">{t("assistantDrop.reading")}</p>}
        {image && (
          <div className="flex items-center gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2 py-1">
            <img src={attachedImage ?? art.thumbUrl(attachedWork!, 128)} draggable={false} alt="" className="h-12 w-12 rounded object-contain" />
            <span className="text-[11px] text-[var(--color-muted)] flex-1 truncate">{t("assistant.imageAttached")}</span>
            <button type="button" onClick={imageDrop.remove} aria-label={t("assistantDrop.remove")} title={t("assistantDrop.remove")}
              className="grid size-8 place-items-center rounded text-[var(--color-muted)] hover:text-[var(--color-text)]"><X size={15} /></button>
          </div>
        )}
        <div className="flex items-end gap-1.5">
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { imageDrop.pick(e.target.files?.[0]); e.target.value = ""; }} />
          <Tip text={t("assistant.attachImage")}>
            <button type="button" onClick={() => fileRef.current?.click()} aria-label={t("assistant.attachImage")}
              className="h-9 w-9 shrink-0 grid place-items-center rounded-md border border-[var(--color-border)] text-[var(--color-muted)] hover:border-[var(--color-accent)] hover:text-[var(--color-text)]">
              <ImagePlus size={15} />
            </button>
          </Tip>
          <span className="assistant-mic inline-flex shrink-0">
            <PromptVoice label={t("assistant.title")} value={draft} onChange={setDraft}
              disabled={busy || loading} fieldKey={discussion?.id ?? "general"} />
          </span>
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(draft); } }}
            placeholder={t("assistant.placeholder")} aria-label={t("assistant.placeholder")}
            className={`${box} max-h-36 min-h-[48px] min-w-0 flex-1 resize-none`} />
          {busy
            ? <Tip text={t("assistant.stop")}>
                <button type="button" onClick={stopAssistantChat} aria-label={t("assistant.stop")}
                  className="h-9 w-9 shrink-0 grid place-items-center rounded-md border border-[var(--color-border)] hover:border-[var(--color-warn)]"><Square size={14} /></button>
              </Tip>
            : <Tip text={t("assistant.send")}>
                <button type="submit" disabled={blocked || !draft.trim()} aria-label={t("assistant.send")}
                  className="h-9 w-9 shrink-0 grid place-items-center rounded-md bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] hover:brightness-105 transition disabled:opacity-40"><Send size={14} /></button>
              </Tip>}
        </div>
      </form>
      {imageDrop.over && (
        <div role="status" className="pointer-events-none absolute inset-1 z-50 grid place-items-center rounded-xl border-2 border-dashed border-[var(--color-accent)] bg-[var(--color-surface)]/90 p-5 text-center text-sm backdrop-blur-sm">
          <div><ImagePlus aria-hidden className="mx-auto mb-2 text-[var(--color-accent)]" />
            {t(`assistantDrop.${imageDrop.over}` as const)}
          </div>
        </div>
      )}
    </aside>
  );
}
