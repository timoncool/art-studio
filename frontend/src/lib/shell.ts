import type { TFunction } from "i18next";
import { useCallback, useEffect, useState } from "react";
import { BASE, coded, postCoded, sendCoded } from "./api";
import { shown, type Shown } from "./errorText";

/** A read the window makes by itself to keep a screen current: the hub counts it as no feature. */
const polled = <T>(path: string): Promise<T> => fetch(`${BASE}${path}`, { headers: { "x-hub-skip": "1" } }).then(coded<T>);

/** The window's own event: the settings that the shell's sections read were changed here or by an agent. */
export const SHELL_CHANGED = "art:shell-changed";
export const shellChanged = (): void => { window.dispatchEvent(new Event(SHELL_CHANGED)); };

export type MissingFile = { component: string; name: string; requirement: string; files: string[]; bytes: number };
export type NetworkReport = { offline: boolean; limit_kbps: number; missing: MissingFile[]; total_bytes: number; optional_absent: number };
export const networkReport = () => polled<NetworkReport>("/network");

export type LaunchVerdict = { place: "normal" | "temp" | "archive"; path: string };
export const launchPlace = () => polled<LaunchVerdict>("/launch");

export type UpdateProgress = { state: "idle" } | { state: "downloading"; done: number; total: number | null } | { state: "failed"; code: string; detail: string } | { state: "check_failed"; detail: string };
export type ProgramOffer = { version: string; notes: string | null; in_place: boolean; postponed: boolean };
export type EngineOffer = { id: string; name: string; reason: string; bytes: number; postponed: boolean };
export type UpdateCheck = { round: number; state: "idle" | "checking" | "done" | "failed" };
export type UpdatesView = { current: string; checked: boolean; check: UpdateCheck; program: ProgramOffer | null; engines: EngineOffer[]; whats_new: string | null; progress: UpdateProgress };
export const updatesView = () => polled<UpdatesView>("/updates");
export const checkUpdates = () => postCoded<{ checking: boolean; round: number }>("/updates/check", {});

/** What the window says about a check for updates: `asked` is the round this window asked, `null` when none. A check
 * an agent asked shows as running too; the window's own round or a later one ends in "latest" or "found", never an
 * older one. */
export function checkOutcome(asked: number | null, view: UpdatesView | null): "checking" | "latest" | "found" | "failed" | null {
  if (view === null) return asked === null ? null : "checking";
  if (view.check.state === "checking") return "checking";
  if (asked === null) return null;
  if (view.check.round < asked) return "checking";
  if (view.check.state === "failed") return "failed";
  if (view.check.state === "done") return view.program ? "found" : "latest";
  return null;
}
export const installUpdate = () => postCoded<{ installing: boolean }>("/updates/install", {});
export const postponeUpdate = (id: string) => postCoded<unknown>("/updates/postpone", { id });
export const seenNews = () => postCoded<unknown>("/updates/seen", {});

export type Crash = { kind: "crash" | "panic"; when: string; code: string | null; module: string | null; detail: string };
export type CrashAnswer = {
  last: { crash: Crash; explained: { cause: string; text: string } | null } | null;
  table: { code: string; cause: string; text: string }[];
};
export const crashAnswer = () => polled<CrashAnswer>("/diagnostics/crash");

export type BackendView = {
  id: string; supported: boolean; reason: { code: string; detail: string; text: string } | null;
  component: { id: string; sha256: string | null; url: string | null; size: number; listed_commit: string | null; installed: boolean; held: boolean; update: boolean; update_bytes: number } | null;
  installed_commit: string | null; previous_commit: string | null; rollback_staged: boolean;
};
export type EngineView = {
  id: string; name: string; version: string; pin: string | null;
  about: { author: string; publisher: string; license: string; url: string };
  place: string; backends: BackendView[]; own_folder: { backend: string; dir: string } | null;
};
export type CompatRow = { engine: string; commit: string; role: "shipped" | "upstream"; program: string; installed: boolean };
export type EnginesView = {
  engines: EngineView[]; cpu: { ok: boolean; missing: string[]; required: string[] }; compat: CompatRow[]; program: string; restart_needed: boolean;
};
export const enginesView = () => polled<EnginesView>("/engines/components");
export const holdEngine = (id: string, held: boolean) => postCoded<unknown>("/engines/pin", { id, held });
export const updateEngine = (id: string) => postCoded<unknown>("/engines/components/update", { id });
export const rollbackEngine = (id: string) => postCoded<{ restart_needed: boolean }>("/engines/rollback", { id });
export const setEngineFolder = (engine: string, backend: string | null, folder: string | null) =>
  sendCoded<{ restart_needed: boolean }>("PUT", "/engines/folder", { engine, backend, folder });

export type CheckRun = { path: string | null; width: number; height: number; steps: number; load_ms: number; steps_ms: number; decode_ms: number; ms_per_step: number; peak_vram_bytes: number | null };
export type CheckResult = { model: string; family: string; engine: string; runs: CheckRun[]; switched_off: Record<string, unknown>; failure: { code: string; text: string } | null };
export type CheckReport = { at: number; program: string; results: CheckResult[]; text: string };
export const machineReport = () => polled<{ report: CheckReport | null; running: boolean }>("/machine/check");
export const startMachineCheck = () => postCoded<{ job_id: string }>("/machine/check", {});

export type Outgoing = { report: unknown; new_fields: boolean; started: boolean };
export const hubOutgoing = () => polled<Outgoing>("/hub/outgoing");

/** A value read from the service that is read again when the shell's settings change; `error` is its words and code. */
export function useShell<T>(read: () => Promise<T>, everyMs: number | null = null): { value: T | null; error: Shown | null; reload: () => void } {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<Shown | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const again = () => setTick((n) => n + 1);
    window.addEventListener(SHELL_CHANGED, again);
    const timer = everyMs === null ? null : window.setInterval(again, everyMs);
    return () => {
      window.removeEventListener(SHELL_CHANGED, again);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [everyMs]);
  useEffect(() => {
    let live = true;
    read().then((v) => { if (live) { setValue(v); setError(null); } }, (e: unknown) => { if (live) setError(shown(e)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { value, error, reload };
}


const BACKEND_LABEL = {
  cuda13: "shell.engines.backend.cuda13", cuda12: "shell.engines.backend.cuda12", vulkan: "shell.engines.backend.vulkan", metal: "shell.engines.backend.metal",
  cpu: "shell.engines.backend.cpu", remote: "shell.engines.backend.remote", synthetic: "shell.engines.backend.synthetic",
} as const;

/** A build's name in the window's language; an id the window does not know is shown as the engine names it. */
export const backendName = (t: TFunction, id: string): string =>
  id in BACKEND_LABEL ? t(BACKEND_LABEL[id as keyof typeof BACKEND_LABEL]) : id;
