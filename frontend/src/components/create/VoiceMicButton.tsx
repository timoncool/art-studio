import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Download, Loader2, Mic, Square, X } from "lucide-react";
import { codedText } from "../../lib/errorText";
import { useEscapeLayer } from "../../lib/escape";
import { useVoiceStore, voiceApi } from "../../lib/voiceApi";
import { Tip } from "../Hint";

const MIC_KEY = "art-studio.voice.device";
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function formatMb(bytes: number): string {
  const mb = Math.max(1, Math.round(bytes / (1024 * 1024)));
  return `${mb} MB`;
}

function loadSavedDevice(): string {
  try {
    return window.localStorage.getItem(MIC_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Voice prompt dictation button: records via native cpal microphone and transcribes locally with transcribe.cpp. */
export default function VoiceMicButton({ onText }: { onText: (text: string) => void }) {
  const { t } = useTranslation();
  const status = useVoiceStore((s) => s.status);
  const transcribing = useVoiceStore((s) => s.transcribing);
  const error = useVoiceStore((s) => s.error);
  const refresh = useVoiceStore((s) => s.refresh);
  const setTranscribing = useVoiceStore((s) => s.setTranscribing);
  const setError = useVoiceStore((s) => s.setError);
  const [setupOpen, setSetupOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [device, setDevice] = useState<string>(loadSavedDevice);
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const pollRef = useRef<number | null>(null);

  const recording = status?.recording ?? false;
  const installing = status?.installing ?? false;
  const devices = status?.devices ?? [];
  const activeDevice = devices.includes(device) ? device : (devices[0] ?? "");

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
        setError(codedText(e));
      } finally {
        setTranscribing(false);
        void refresh();
      }
      return;
    }

    const cur = await refresh();
    if (!cur) return;
    if (!cur.asr_installed) {
      setSetupOpen(true);
      return;
    }
    if (cur.devices.length === 0) {
      setError(t("voice.noMic"));
      return;
    }
    const picked = cur.devices.includes(device) ? device : cur.devices[0];
    try {
      await voiceApi.start(picked);
      void refresh();
    } catch (e) {
      setError(codedText(e));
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

  const handleInstall = async () => {
    setError(null);
    try {
      await voiceApi.install();
      void refresh();
    } catch (e) {
      setError(codedText(e));
    }
  };

  const openPicker = async () => {
    if (pickerOpen) {
      setPickerOpen(false);
      return;
    }
    await refresh();
    setPickerOpen(true);
  };

  const showSetup = setupOpen && !(status?.asr_installed && !status.installing);

  useEscapeLayer(() => {
    setSetupOpen(false);
    setPickerOpen(false);
  }, showSetup || pickerOpen);

  useEffect(() => {
    if (!showSetup && !pickerOpen) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) {
        setSetupOpen(false);
        setPickerOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [showSetup, pickerOpen]);

  const levelPct = Math.min(100, Math.round((status?.level ?? 0) * 180));
  const modelSuffix = status?.asr_model
    ? ` (${status.asr_model}${status.shared_from ? ` · ${status.shared_from}` : ""})`
    : "";
  const dictateTip = transcribing ? t("voice.transcribing") : `${t("voice.dictateHint")}${modelSuffix}`;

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

      {showSetup && (
        <div
          role="dialog"
          aria-label={t("voice.installTitle")}
          style={{
            position: "absolute",
            bottom: "calc(100% + 8px)",
            left: 0,
            zIndex: 40,
            width: 280,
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
            <button type="button" className="cr-icon" onClick={() => setSetupOpen(false)} aria-label={t("voice.cancel")}>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <p style={{ margin: 0, fontSize: 12, color: "var(--color-muted)", lineHeight: 1.4 }}>
            {t("voice.installBody", { size: formatMb(status?.download_bytes ?? 744 * 1024 * 1024) })}
          </p>
          {installing ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              <span>{t("voice.installing", { pct: status?.install_pct ?? 0 })}</span>
            </div>
          ) : (
            <button
              type="button"
              className="cr-chip"
              style={{ background: "var(--color-accent-fill)", color: "#fff", borderColor: "transparent", justifyContent: "center" }}
              onClick={() => void handleInstall()}
            >
              <Download size={14} aria-hidden="true" />
              <span>{t("voice.installAction")}</span>
            </button>
          )}
          {(status?.install_error || error) && (
            <p role="alert" style={{ margin: 0, fontSize: 11, color: "var(--color-bad)" }}>
              {status?.install_error ?? error}
            </p>
          )}
        </div>
      )}

      {!showSetup && error && (
        <span role="alert" style={{ fontSize: 11, color: "var(--color-bad)", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {error}
        </span>
      )}
    </span>
  );
}
