import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { getCoded, postCoded } from "../../lib/api";

const devices = ["auto", "cuda", "cpu"] as const;
type Device = typeof devices[number];
type DeviceState = {
  requested: Device;
  active: Exclude<Device, "auto">;
  cuda_available: boolean;
  restart_required: boolean;
};

function deviceOf(response: { device?: DeviceState }): DeviceState {
  const value = response?.device;
  if (!value || !devices.includes(value.requested) || !["cuda", "cpu"].includes(value.active) ||
      typeof value.cuda_available !== "boolean" || typeof value.restart_required !== "boolean") {
    throw new Error("vision_device_invalid");
  }
  return value;
}

function readDevice() {
  return getCoded<{ device: DeviceState }>("/vision/status").then(deviceOf);
}

export default function VisionDevice() {
  const { t } = useTranslation();
  const name = useId();
  const [device, setDevice] = useState<DeviceState>();
  const [pending, setPending] = useState<Device>();
  const [error, setFailurePhase] = useState<"read" | "write">();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    void readDevice().then(
      (value) => { if (alive) setDevice(value); },
      () => { if (alive) setFailurePhase("read"); },
    );
    return () => { alive = false; };
  }, [attempt]);

  const select = async (choice: Device) => {
    if (!device || pending || choice === device.requested || (choice === "cuda" && !device.cuda_available)) return;
    setFailurePhase(undefined);
    setPending(choice);
    try {
      const result = await postCoded<{ device: DeviceState }>("/vision/device", { device: choice });
      const confirmed = deviceOf(result);
      setDevice(confirmed);
      if (confirmed.requested !== choice) setFailurePhase("write");
    } catch {
      // Automatic mode may have lost CUDA since the settings panel opened.
      try {
        const current = await readDevice();
        setDevice(current);
        if (current.requested !== choice) setFailurePhase("write");
      } catch {
        setDevice(undefined);
        setFailurePhase("read");
      }
    } finally {
      setPending(undefined);
    }
  };
  const selected = device?.requested;
  return (
    <fieldset data-settings-part="vision-device" className="min-w-0 space-y-1.5" aria-busy={!!pending || (!device && !error)}>
      <legend className="text-[11px] uppercase tracking-[0.14em] text-[var(--color-muted)]">{t("settings.vision.title")}</legend>
      <div className="flex flex-wrap gap-1">
        {devices.map((choice) => {
          const unavailable = !device || (choice === "cuda" && !device.cuda_available);
          return (
            <label key={choice} className="min-w-16 flex-1">
              <input className="peer sr-only" type="radio" name={name} value={choice}
                disabled={unavailable || !!pending}
                checked={selected === choice} onChange={() => void select(choice)} />
              <span className="flex min-h-8 cursor-pointer items-center justify-center gap-1 rounded-md border border-[var(--color-border)] px-2 py-1.5 text-[12px] font-medium text-[var(--color-muted)] hover:text-[var(--color-text)] peer-checked:border-[var(--color-accent)] peer-checked:bg-[color-mix(in_oklab,var(--color-accent)_14%,transparent)] peer-checked:text-[var(--color-text)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-accent)] peer-disabled:cursor-not-allowed peer-disabled:opacity-40">
                {pending === choice && <Loader2 size={12} aria-hidden="true" className="motion-safe:animate-spin" />}
                {choice === "auto" ? t("settings.auto") : choice.toUpperCase()}
              </span>
            </label>
          );
        })}
      </div>
      <div role="status" className="flex flex-wrap gap-x-2 text-xs text-[var(--color-muted)]">
        {device ? <>
          <span>{t("settings.vision.active", { device: device.active.toUpperCase() })}</span>
          {!device.cuda_available && <span>{t("settings.vision.unavailable")}</span>}
          {device.restart_required && <span className="text-[var(--color-warn)]">{t("settings.vision.restart")}</span>}
        </> : !error && <Loader2 size={14} className="motion-safe:animate-spin" />}
      </div>
      {error && <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-warn)]" role="alert">
        <span>{t(error === "read" ? "settings.vision.read" : "settings.vision.write")}</span>
        {error === "read" && <button type="button" className="cr-chip cr-small"
          onClick={() => { setFailurePhase(undefined); setAttempt((n) => n + 1); }}>{t("shell.problem.retry")}</button>}
      </div>}
    </fieldset>
  );
}
