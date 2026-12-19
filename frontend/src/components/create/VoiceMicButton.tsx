import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Download, Loader2, Mic, Square, X } from "lucide-react";
import { fmtBytes } from "../../lib/format";
import { useEscapeLayer } from "../../lib/escape";
import { openSettings } from "../../lib/settingsNav";
import { packLabel, selectedPack, voiceProblemText } from "../../lib/voicePacks";
import { useVoiceStore, voiceApi, VoiceError } from "../../lib/voiceApi";
import ConfirmDialog from "../ConfirmDialog";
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
export default function VoiceMicButton({ onText }: { onText: (text: string) => void }) {
  const { t } = useTranslation();
  const status = useVoiceStore((s) => s.status);
  const transcribing = useVoiceStore((s) => s.transcribing);
  const error = useVoiceStore((s) => s.error);
  const refresh = useVoiceStore((s) => s.refresh);
  const setTranscribing = useVoiceStore((s) => s.setTranscribing);
  const setError = useVoiceStore((s) => s.setError);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [device, setDevice] = useState<string>(loadSavedDevice);
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const pollRef = useRef<number | null>(null);

  const recording = status?.recording ?? false;
  const installing = status?.installing ?? false;
  const devices = status?.devices ?? [];
  const activeDevice = devices.includes(device) ? device : (devices[0] ?? "");

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!recording && !installing) {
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
  }, [recording, installing, refresh]);

  const chooseDevice = (next: string) => {
    setDevice(next);
    setPickerOpen(false);
    try {
      window.localStorage.setItem(MIC_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  const handleClick = async () => {
    setError(null);
    setPickerOpen(false);
    if (recording) {
      setTranscribing(true);
      try {
        const res = await voiceApi.stop();
        if (res.text.trim()) {
          onText(res.text.trim());
        }
      } catch (e) {
        setError(e);
      } finally {
        setTranscribing(false);
        void refresh();
      }
      return;
    }

    const cur = await refresh();
    if (!cur) return;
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
    const picked = cur.devices.includes(device) ? device : cur.devices[0];
    try {
      await voiceApi.start(picked);
      void refresh();
    } catch (e) {
      setError(e);
    }
  };

  const handleCancel = async () => {
    setError(null);
    try {
      await voiceApi.cancel();
    } finally {
      void refresh();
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
      void refresh();
    }
  };

  const closeDownload = () => {
    setDownloadOpen(false);
    void refresh();
  };

  const openPicker = async () => {
    if (pickerOpen) {
      setPickerOpen(false);
      return;
    }
    await refresh();
    setPickerOpen(true);
  };

  useEscapeLayer(() => {
    setDownloadOpen(false);
    setPickerOpen(false);
  }, downloadOpen || pickerOpen);

  useEffect(() => {
    if (!downloadOpen && !pickerOpen) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) {
        setDownloadOpen(false);
        setPickerOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [downloadOpen, pickerOpen]);

  const levelPct = Math.min(100, Math.round((status?.level ?? 0) * 180));
  const currentPack = selectedPack(status ?? null);
  const modelSuffix = status?.asr_model
    ? ` (${status.asr_model}${status.shared_from ? ` · ${status.shared_from}` : ""})`
    : "";
  const dictateTip = transcribing ? t("voice.transcribing") : `${t("voice.dictateHint")}${modelSuffix}`;
  const download = status?.download ?? null;
  const fits = !status || status.free_bytes == null || status.download_bytes <= status.free_bytes;

  return (
    <span ref={rootRef} className="relative inline-flex items-center gap-1">
      {recording ? (
        <>
          <Tip text={t("voice.stopHint")}>
            <button
              type="button"
              className="cr-chip"
              style={{ borderColor: "var(--color-bad)", color: "var(--color-bad)" }}
              onClick={() => void handleClick()}
              aria-label={t("voice.stop")}
            >
              <Square size={14} aria-hidden="true" />
              <span className="mono tabnum">{clock(status?.seconds ?? 0)}</span>
              <span
                aria-hidden="true"
                style={{
                  width: 24,
                  height: 6,
                  borderRadius: 99,
                  background: "var(--color-surface-2)",
                  overflow: "hidden",
                  display: "inline-block",
                }}
              >
                <span
                  style={{
                    display: "block",
                    height: "100%",
                    width: `${levelPct}%`,
                    background: "var(--color-bad)",
                    transition: "width 100ms linear",
                  }}
                />
              </span>
            </button>
          </Tip>
          <Tip text={t("voice.cancel")}>
            <button
              type="button"
              className="cr-icon"
              onClick={() => void handleCancel()}
              aria-label={t("voice.cancel")}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </Tip>
        </>
      ) : (
        <>
          <Tip text={dictateTip}>
            <button
              type="button"
              className="cr-chip gh"
              disabled={transcribing}
              onClick={() => void handleClick()}
              aria-label={t("voice.dictate")}
            >
              {transcribing ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Mic size={15} aria-hidden="true" />}
              <span>{transcribing ? t("voice.transcribing") : t("voice.dictate")}</span>
            </button>
          </Tip>
          {devices.length > 1 && (
            <Tip text={activeDevice || t("voice.dictate")}>
              <button
                type="button"
                className="cr-icon"
                disabled={transcribing}
                onClick={() => void openPicker()}
                aria-label={activeDevice ? `${t("voice.dictate")}: ${activeDevice}` : t("voice.dictateHint")}
                aria-expanded={pickerOpen}
              >
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            </Tip>
          )}
        </>
      )}

      {pickerOpen && devices.length > 1 && (
        <div
          role="menu"
          style={{
            position: "absolute",
            bottom: "calc(100% + 8px)",
            left: 0,
            zIndex: 40,
            minWidth: 220,
            maxWidth: 300,
            padding: 6,
            borderRadius: 10,
            border: "1px solid var(--color-border)",
            background: "var(--color-overlay)",
            boxShadow: "0 12px 32px rgba(0,0,0,0.45)",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {devices.map((d) => (
            <button
              key={d}
              type="button"
              role="menuitemradio"
              aria-checked={d === activeDevice}
              onClick={() => chooseDevice(d)}
              style={{
                textAlign: "left",
                padding: "6px 8px",
                borderRadius: 6,
                border: "none",
                cursor: "pointer",
                fontSize: 12,
                background: d === activeDevice ? "color-mix(in oklab, var(--color-accent) 16%, transparent)" : "transparent",
                color: d === activeDevice ? "var(--color-accent)" : "var(--color-text)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {d}
            </button>
          ))}
        </div>
      )}

      {downloadOpen && (
        <div
          role="dialog"
          aria-label={t("voice.installTitle")}
          style={{
            position: "absolute",
            bottom: "calc(100% + 8px)",
            left: 0,
            zIndex: 40,
            width: 320,
            padding: "10px 12px",
            borderRadius: 10,
            border: "1px solid var(--color-border)",
            background: "var(--color-overlay)",
            boxShadow: "0 12px 32px rgba(0,0,0,0.45)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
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
              onPause={download.error ? undefined : () => void pauseDownload()}
              onResume={() => void startDownload(download.pack)}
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
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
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
                onClick={() => void startDownload(status?.selected_pack ?? "")}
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
          disabled={!fits}
          onConfirm={() => startDownload(status.selected_pack)}
          onCancel={() => setConfirmOpen(false)}
        />
      )}

      {!downloadOpen && error && (
        <span role="alert" style={{ fontSize: 11, color: "var(--color-bad)", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {voiceProblemText(t, error)}
        </span>
      )}
    </span>
  );
}
