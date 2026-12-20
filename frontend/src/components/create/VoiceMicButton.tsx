import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Download, Loader2, Mic, X } from "lucide-react";
import { fmtBytes } from "../../lib/format";
import { useEscapeLayer } from "../../lib/escape";
import { openSettings } from "../../lib/settingsNav";
import { packLabel, selectedPack, voiceProblemText } from "../../lib/voicePacks";
import { useVoiceStore, voiceApi, VoiceError } from "../../lib/voiceApi";
import ConfirmDialog from "../ConfirmDialog";
import { currentProjectVersion } from "../projects/current";
import { Tip } from "../Hint";
import VoiceDownloadProgress from "../voice/VoiceDownloadProgress";

const MIC_KEY = "art-studio.voice.device";
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function loadSavedDevice(): string {
  try {
    return window.localStorage.getItem(MIC_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Voice prompt dictation button: records via native cpal microphone and transcribes locally with TinyASR. */
type VoiceMicProps = {
  onText: (text: string) => void;
  compact?: boolean;
  label?: string;
  disabled?: boolean;
};

export default function VoiceMicButton({ onText, compact = false, label, disabled }: VoiceMicProps) {
  const id = useId();
  const owner = useVoiceStore(s => s.owner);
  const owns = owner === id;
  const receive = useRef(onText);
  const mounted = useRef(false);
  const [used, setUsed] = useState(false);
  useLayoutEffect(() => { receive.current = onText; }, [onText]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const state = useVoiceStore.getState();
      if (state.owner !== id) return;
      // Never move speech to another target when a dialog or conversation closes.
      if (state.status?.recording && !state.transcribing) {
        void voiceApi.cancel().catch(state.setError).finally(() => void state.refresh());
      }
      useVoiceStore.setState({ owner: null });
    };
  }, [id]);
  const { t } = useTranslation();
  const status = useVoiceStore((s) => s.status);
  const transcribing = useVoiceStore((s) => s.transcribing);
  const error = useVoiceStore((s) => s.error);
  const refresh = useVoiceStore((s) => s.refresh);
  const setTranscribing = useVoiceStore((s) => s.setTranscribing);
  const setError = useVoiceStore((s) => s.setError);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [device, setDevice] = useState<string>(loadSavedDevice);
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const pollRef = useRef<number | null>(null);

  const recording = Boolean(status?.recording && (owns || (!owner && !compact)));
  const other = !owns && (owner !== null || Boolean(compact && status?.recording));
  const installing = status?.installing ?? false;
  const devices = status?.devices ?? [];
  const activeDevice = devices.includes(device) ? device : (devices[0] ?? "");

  // Inline prompts share status with the main composer; a closed field does not poll.
  useEffect(() => { if (!compact) void refresh(); }, [compact, refresh]);
  useEffect(() => {
    if (owns && !busy && !transcribing && status?.recording === false) {
      useVoiceStore.setState({ owner: null });
    }
  }, [owns, busy, transcribing, status?.recording]);

  useEffect(() => {
    if ((!recording || transcribing) && !(installing && (downloadOpen || !compact))) {
      if (pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
      return;
    }
    const intervalMs = recording ? 140 : 600;
    pollRef.current = window.setInterval(() => {
      void refresh();
    }, intervalMs);
    return () => {
      if (pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [recording, installing, refresh, downloadOpen, compact, transcribing]);

  const chooseDevice = (next: string) => {
    setDevice(next);
    try {
      window.localStorage.setItem(MIC_KEY, next);
    } catch (error) {
      setError(error);
    }
  };

  const handleClick = async () => {
    const current = useVoiceStore.getState();
    if (current.transcribing || (current.owner && current.owner !== id) || (!recording && disabled)) return;
    setUsed(true);
    useVoiceStore.setState({ owner: id });
    setError(null);
    const project = currentProjectVersion();
    if (recording) {
      const origin = useVoiceStore.getState().recordingProject ?? project;
      setTranscribing(true);
      try {
        const res = await voiceApi.stop();
        if (!mounted.current || useVoiceStore.getState().owner !== id) return;
        if (origin !== currentProjectVersion()) {
          setError(new VoiceError("project_changed", ""));
        } else if (res.text.trim()) {
          receive.current(res.text.trim());
        }
      } catch (e) {
        setError(e);
      } finally {
        setTranscribing(false);
        await refresh();
      }
      return;
    }

    const cur = await refresh();
    if (!cur || !mounted.current || cur.recording || project !== currentProjectVersion()) {
      if (useVoiceStore.getState().owner === id) useVoiceStore.setState({ owner: null });
      return;
    }
    if (!cur.asr_installed) {
      if (cur.download && !cur.download.error) {
        setDownloadOpen(true);
      } else {
        setConfirmOpen(true);
      }
      return;
    }
    if (cur.devices.length === 0) {
      setError(new VoiceError("no_mic", ""));
      return;
    }
    const preferred = loadSavedDevice();
    const picked = cur.devices.includes(preferred) ? preferred : cur.devices[0];
    try {
      await voiceApi.start(picked);
      if (!mounted.current || project !== currentProjectVersion()) {
        await voiceApi.cancel();
        await refresh();
        return;
      }
      useVoiceStore.setState({ recordingProject: project });
      await refresh();
    } catch (e) {
      setError(e);
    }
  };

  const handleCancel = async () => {
    setError(null);
    try {
      await voiceApi.cancel();
    } catch (e) {
      setError(e);
    } finally {
      await refresh();
    }
  };

  const startDownload = async (pack: string) => {
    setError(null);
    try {
      await voiceApi.install(pack);
      setConfirmOpen(false);
      setDownloadOpen(true);
      await refresh();
    } catch (e) {
      setError(e);
      setConfirmOpen(false);
    }
  };

  const pauseDownload = async () => {
    setError(null);
    try {
      await voiceApi.pause();
    } catch (e) {
      setError(e);
    } finally {
      await refresh();
    }
  };

  const closeDownload = () => {
    setDownloadOpen(false);
    void refresh();
  };

  const run = async (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await action();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  useEscapeLayer(() => setDownloadOpen(false), downloadOpen);

  useEffect(() => {
    if (!downloadOpen) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) {
        setDownloadOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [downloadOpen]);

  const levelPct = Math.min(100, Math.round((status?.level ?? 0) * 180));
  const currentPack = selectedPack(status ?? null);
  const modelSuffix = status?.asr_model
    ? ` (${status.asr_model}${status.shared_from ? ` · ${status.shared_from}` : ""})`
    : "";
  const actionName = label ? t("voice.dictate") + " · " + label : t("voice.dictate");
  const dictateTip = transcribing ? t("voice.transcribing") : label ? actionName + modelSuffix : t("voice.dictateHint") + modelSuffix;
  const download = status?.download ?? null;
  const fits = !status || status.free_bytes == null || status.download_bytes <= status.free_bytes;

  return (
    <span ref={rootRef} className="relative inline-flex shrink-0 items-center gap-1" data-voice-inline={compact || undefined}>
      {recording && !transcribing ? (
        <span className="cr-mic-live" role="group" aria-label={t("voice.stopHint")}>
          <Tip text={t("voice.stopHint")}>
            <button
              type="button"
              className="cr-mic-stop" disabled={busy || transcribing}
              onClick={() => void run(handleClick)}
              aria-label={t("voice.stop")}
            >
              <span className="cr-mic-dot" aria-hidden="true" />
              <span className="cr-mic-bars" aria-hidden="true">
                {[0.5, 0.85, 1, 0.7, 0.45].map((weight, index) => (
                  <i key={index} style={{ transform: `scaleY(${Math.max(0.18, Math.min(1, levelPct / 100 * weight * 1.5))})` }} />
                ))}
              </span>
              {!compact && <span className="mono tabnum">{clock(status?.seconds ?? 0)}</span>}
            </button>
          </Tip>
          <Tip text={t("voice.cancel")}>
            <button
              type="button"
              className="cr-icon"
              disabled={busy || transcribing}
              onClick={() => void run(handleCancel)}
              aria-label={t("voice.cancel")}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </Tip>
        </span>
      ) : (
        <>
          <Tip text={dictateTip}>
            <button
              type="button"
              className="cr-icon"
              disabled={busy || transcribing || other || disabled}
              onClick={() => void run(handleClick)}
              aria-label={actionName}
            >
              {(transcribing && owns) || busy ? <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
            </button>
          </Tip>
          {!compact && devices.length > 1 && (
            <label className="cr-icon relative focus-within:outline-2 focus-within:outline-[var(--color-accent)]" title={activeDevice}>
              <ChevronDown size={14} aria-hidden="true" />
              <select className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                disabled={busy || transcribing}
                aria-label={t("voice.dictateHint")}
                value={activeDevice}
                onChange={(event) => chooseDevice(event.currentTarget.value)}>
                {devices.map((name, index) => <option key={index} value={name}>{name}</option>)}
              </select>
            </label>
          )}
        </>
      )}

      {downloadOpen && (
        <div
          role="dialog"
          aria-label={t("voice.installTitle")}
          className="absolute bottom-[calc(100%+8px)] left-0 z-40 flex max-h-[70vh] w-80 max-w-[calc(100vw-6rem)] flex-col gap-2 overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-overlay)] px-3 py-2.5 shadow-[var(--panel-shadow)] [overflow-wrap:anywhere]"
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <strong style={{ fontSize: 12 }}>{t("voice.installTitle")}</strong>
            <button type="button" className="cr-icon" onClick={closeDownload} aria-label={t("voice.close")}>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          {download ? (
            <VoiceDownloadProgress
              download={download}
              busy={busy}
              onPause={download.error ? undefined : () => void run(pauseDownload)}
              onResume={() => void run(() => startDownload(download.pack))}
            />
          ) : status?.asr_installed ? (
            <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
              <Check size={15} aria-hidden="true" style={{ color: "var(--color-good)", flexShrink: 0, marginTop: 1 }} />
              <div style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 12, lineHeight: 1.4 }}>
                  {t("voice.downloadedLine", {
                    pack: packLabel(currentPack?.id ?? status.selected_pack),
                    size: fmtBytes(currentPack?.installed_bytes ?? 0),
                    path: currentPack?.file ?? status.models_dir,
                  })}
                </span>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="cr-chip"
                    style={{ justifyContent: "center" }}
                    onClick={() => { setDownloadOpen(false); openSettings("voice"); }}
                  >
                    {t("voice.openSettings")}
                  </button>
                </div>
              </div>
            </div>
          ) : installing ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
              <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden="true" />
              <span>{t("voice.installing", { pct: status?.install_pct ?? 0 })}</span>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <p style={{ margin: 0, fontSize: 12, color: "var(--color-muted)", lineHeight: 1.4 }}>
                {t("voice.confirmBody", {
                  pack: packLabel(status?.selected_pack ?? ""),
                  size: fmtBytes(status?.download_bytes ?? 0),
                  free: status?.free_bytes != null ? fmtBytes(status.free_bytes) : t("voice.freeUnknown"),
                  path: status?.models_dir ?? "",
                })}
              </p>
              <button
                type="button"
                className="cr-chip"
                style={{ background: "var(--color-accent-fill)", color: "var(--color-on-accent)", borderColor: "transparent", justifyContent: "center" }}
                disabled={busy || !fits}
                onClick={() => void run(() => startDownload(status?.selected_pack ?? ""))}
              >
                <Download size={14} aria-hidden="true" />
                <span>{t("voice.installAction")}</span>
              </button>
            </div>
          )}
          {error && !download?.error && (
            <p role="alert" style={{ margin: 0, fontSize: 11, color: "var(--color-bad)" }}>
              {voiceProblemText(t, error)}
            </p>
          )}
        </div>
      )}

      {confirmOpen && status && (
        <ConfirmDialog
          title={t("voice.installTitle")}
          message={`${t("voice.confirmBody", {
            pack: packLabel(status.selected_pack),
            size: fmtBytes(status.download_bytes),
            free: status.free_bytes != null ? fmtBytes(status.free_bytes) : t("voice.freeUnknown"),
            path: status.models_dir,
          })}${fits ? "" : ` ${t("voice.noSpace")}`}`}
          confirmLabel={t("voice.installAction")}
          disabled={!fits || busy}
          onConfirm={() => run(() => startDownload(status.selected_pack))}
          onCancel={() => setConfirmOpen(false)}
        />
      )}

      {!downloadOpen && used && error && (
        <span role="alert" title={voiceProblemText(t, error)} className={compact ? "absolute bottom-full right-0 z-40 rounded-md bg-[var(--color-overlay)] px-2 py-1 shadow-lg" : undefined} style={{ fontSize: 11, color: "var(--color-bad)", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {voiceProblemText(t, error)}
        </span>
      )}
    </span>
  );
}
