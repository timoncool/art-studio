import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { BASE, coded, getCoded, postCoded } from "../../lib/api";

const devices = ["auto", "cuda", "vulkan", "cpu"] as const;
type Device = typeof devices[number];
type DeviceState = {
  requested: Device;
  active: Exclude<Device, "auto">;
  cuda_available: boolean;
  cuda_assignment?: "cpu" | "cuda" | "mixed" | "unknown" | null;
  models?: string[];
  vulkan_available?: boolean;
  restart_required: boolean;
};

function deviceOf(response: { device?: DeviceState }): DeviceState {
  const value = response?.device;
  if (!value || !devices.includes(value.requested) || !["cuda", "vulkan", "cpu"].includes(value.active) ||
      (value.cuda_assignment != null && !["cpu", "cuda", "mixed", "unknown"].includes(value.cuda_assignment)) ||
      (value.models !== undefined && (!Array.isArray(value.models) || value.models.some(model => typeof model !== "string"))) ||
      (value.vulkan_available !== undefined && typeof value.vulkan_available !== "boolean") ||
      typeof value.cuda_available !== "boolean" || typeof value.restart_required !== "boolean") {
    throw new Error("vision_device_invalid");
  }
  return value;
}

function supports(device: DeviceState, choice: Device) {
  if (choice === "cuda") return device.cuda_available;
  if (choice === "vulkan") return device.vulkan_available === true;
  return true;
}

function readDevice() {
  return getCoded<{ device: DeviceState }>("/vision/status").then(deviceOf);
}

export default function VisionDevice() {
  const { t } = useTranslation();
  const name = useId();
  const vulkanHint = useId();
  const group = useRef<HTMLFieldSetElement>(null);
  const returnFocus = useRef(false);
  const poll = useRef<AbortController | null>(null);
  const [device, setDevice] = useState<DeviceState>();
  const [pending, setPending] = useState<Device>();
  const [error, setFailurePhase] = useState<"read" | "write">();
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    let alive = true;
    void readDevice().then(
      (value) => {
        if (!alive) return;
        const root = group.current;
        returnFocus.current = attempt > 0 && !!root && root.ownerDocument.activeElement === root.querySelector("button");
        setDevice(value);
        setFailurePhase(undefined);
        setRetrying(false);
      },
      () => {
        if (!alive) return;
        setFailurePhase("read");
        setRetrying(false);
      },
    );
    return () => { alive = false; };
  }, [attempt]);

  // Auto can fall back when a model starts, not just when settings are saved.
  // A pending restart can mean Auto is still active under a new saved choice.
  const watchCuda = !pending && device?.active === "cuda" &&
    (device.requested === "auto" || device.restart_required || "cuda_assignment" in device);
  useEffect(() => {
    if (!watchCuda) return;
    const refresh = async () => {
      if (document.hidden || poll.current) return;
      const request = new AbortController();
      poll.current = request;
      try {
        const response = await fetch(BASE + "/vision/status", {
          signal: request.signal, headers: { "x-hub-skip": "1" }, cache: "no-store",
        });
        const status = deviceOf(await coded<{ device: DeviceState }>(response));
        if (!request.signal.aborted) setDevice(status);
      } catch {
        // Keep the last confirmed status and any write error. Retry on the next tick.
      } finally {
        if (poll.current === request) poll.current = null;
      }
    };
    const timer = window.setInterval(refresh, 2000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      poll.current?.abort();
      poll.current = null;
    };
  }, [watchCuda]);

  useLayoutEffect(() => {
    if (pending || !returnFocus.current) return;
    returnFocus.current = false;
    const root = group.current;
    if (!root) return;
    const active = root.ownerDocument.activeElement;
    if (active !== root.ownerDocument.body && !root.contains(active)) return;
    const available = Array.from(root.querySelectorAll("input")).filter((radio) => !radio.disabled);
    const target = available.find((radio) => radio.checked) ?? available[0] ?? root.querySelector("button");
    target?.focus();
  }, [pending, retrying]);

  const select = async (choice: Device) => {
    if (!device || pending || choice === device.requested || !supports(device, choice)) return;
    setFailurePhase(undefined);
    poll.current?.abort();
    poll.current = null;
    setPending(choice);
    try {
      const result = await postCoded<{ device: DeviceState }>("/vision/device", { device: choice });
      const confirmed = deviceOf(result);
      setDevice(confirmed);
      if (confirmed.requested !== choice) setFailurePhase("write");
    } catch {
      // A provider may have become unavailable since the settings panel opened.
      try {
        const current = await readDevice();
        setDevice(current);
        if (current.requested !== choice) setFailurePhase("write");
      } catch {
        setDevice(undefined);
        setFailurePhase("read");
      }
    } finally {
      // Follow confirmation/refusal only while the user is still in this group.
      const root = group.current;
      returnFocus.current = !!root && root.contains(root.ownerDocument.activeElement);
      setPending(undefined);
    }
  };
  const selected = device?.requested;
  const cudaPlan = device?.active === "cuda";
  const assignment = cudaPlan ? device.cuda_assignment : undefined;
  const effective = assignment === "mixed" ? "CUDA + CPU" : assignment === "cpu" ? "CPU" : undefined;
  const showVulkan = device?.vulkan_available === true || selected === "vulkan";
  const deviceLabel = (choice: Device) => choice === "auto" ? t("settings.auto")
    : choice === "vulkan" ? "Vulkan + CPU" : choice.toUpperCase();
  return (
    <fieldset ref={group} data-settings-part="vision-device" className="@container min-w-0 space-y-1.5" aria-busy={!!pending || retrying || (!device && !error)}>
      <legend className="text-[11px] uppercase tracking-[0.14em] text-[var(--color-muted)]">{t("settings.vision.title")}</legend>
      <div className={showVulkan ? "grid grid-cols-2 gap-1 @lg:grid-cols-4" : "grid grid-cols-3 gap-1"}>
        {devices.map((choice) => {
          if (choice === "vulkan" && !showVulkan) return null;
          const unavailable = !device || !supports(device, choice);
          return (
            <label key={choice} className="min-w-0">
              <input className="peer sr-only" type="radio" name={name} value={choice}
                aria-describedby={choice === "vulkan" ? vulkanHint : undefined}
                disabled={unavailable || (!!pending && choice !== pending)}
                aria-disabled={pending === choice || undefined}
                onClick={(event) => { if (pending) event.preventDefault(); }}
                checked={selected === choice} onChange={() => void select(choice)} />
              <span className="flex h-full min-h-8 text-center [overflow-wrap:anywhere] cursor-pointer items-center justify-center gap-1 rounded-md border border-[var(--color-border)] px-2 py-1.5 text-[12px] font-medium text-[var(--color-muted)] hover:text-[var(--color-text)] peer-checked:border-[var(--color-accent)] peer-checked:bg-[color-mix(in_oklab,var(--color-accent)_14%,transparent)] peer-checked:text-[var(--color-text)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-accent)] peer-disabled:cursor-not-allowed peer-disabled:opacity-40">
                {pending === choice && <Loader2 size={12} aria-hidden="true" className="motion-safe:animate-spin" />}
                {deviceLabel(choice)}
              </span>
            </label>
          );
        })}
      </div>
      {showVulkan && <p id={vulkanHint} className="text-xs text-[var(--color-muted)]">
        {t(device?.vulkan_available ? "settings.vision.vulkanHint" : "settings.vision.vulkanUnavailable")}
      </p>}
      <div role="status" className="flex flex-wrap gap-x-2 text-xs text-[var(--color-muted)]">
        {device ? <>
          {device.models?.length === 0
            ? <span>{t("settings.vision.noModels")}</span>
            : <span>{assignment === null || assignment === "unknown"
              ? t("settings.vision.planned", { device: deviceLabel(device.active) })
              : t("settings.vision.active", { device: effective ?? deviceLabel(device.active) })}</span>}
          {!!device.models?.length && <span>{device.models.join(" · ")}</span>}
          {!device.cuda_available && <span>{t("settings.vision.unavailable")}</span>}
          {device.restart_required && <span className="text-[var(--color-warn)]">{t("settings.vision.restart")}</span>}
        </> : (!error || retrying) && <Loader2 size={14} className="motion-safe:animate-spin" />}
      </div>
      {error && <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-warn)]" role="alert">
        <span>{t(error === "read" ? "settings.vision.read" : "settings.vision.write")}</span>
        {error === "read" && <button type="button" className="cr-chip cr-small"
          aria-disabled={retrying || undefined}
          onClick={retrying ? undefined : () => { setRetrying(true); setAttempt((n) => n + 1); }}>{t("shell.problem.retry")}</button>}
      </div>}
    </fieldset>
  );
}
