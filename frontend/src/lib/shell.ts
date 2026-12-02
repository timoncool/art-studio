import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { ApiError, BASE, coded, postCoded, sendCoded, type DownloadJob, type SetupStatus } from "./api";
import type { EngineRefusal, OfferQueue } from "./engineOffers";
import { shown, type Shown } from "./errorText";

/** A read the window makes by itself to keep a screen current: the hub counts it as no feature. */
const polled = <T>(path: string, decode: (response: Response) => Promise<T> = coded<T>): Promise<T> =>
  fetch(`${BASE}${path}`, { headers: { "x-hub-skip": "1" } }).then(decode);

export const setupStatusView = () => polled<SetupStatus>("/setup/status", async (response) => {
  if (response.ok) return coded<SetupStatus>(response);
  const failure: { code?: unknown; detail?: unknown } | null = await response.json().catch(() => null);
  const code = typeof failure?.code === "string" ? failure.code : `http_${response.status}`;
  const detail = typeof failure?.detail === "string" ? failure.detail : response.statusText;
  throw new ApiError(code, detail);
});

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
let updateReads = 0;
export const updatesView = () => {
  const read = ++updateReads;
  return polled<UpdatesView>("/updates").then((view) => ({ ...view, read }));
};
export const checkUpdates = () => postCoded<{ checking: boolean; round: number }>("/updates/check", {});

export const useUpdateCheck = create<{
  asked: number | null;
  round: number | null;
  checking: boolean;
  problem: Shown | null;
  refusalBaseline: { afterRead: number; round: number | null } | null;
  setAsked: (asked: number | null) => void;
  observeRound: (round: number, read: number) => void;
}>((set) => ({
  asked: null,
  round: null,
  checking: false,
  problem: null,
  refusalBaseline: null,
  setAsked: (asked) => set({ asked }),
  observeRound: (round, read) => set((state) => {
    const baseline = state.refusalBaseline;
    if (baseline && read > baseline.afterRead) {
      // A refused POST does not create a round; only a read begun after it can establish the baseline.
      if (baseline.round === null || round < baseline.round) return { round, refusalBaseline: { ...baseline, round } };
      if (round > baseline.round) return { round, problem: null, refusalBaseline: null };
    }
    return state.round === round ? state : { round };
  }),
}));

let programCheck: Promise<void> | null = null;
export async function checkProgram(): Promise<void> {
  if (programCheck) return programCheck;
  useUpdateCheck.setState({ checking: true, problem: null, refusalBaseline: null });
  programCheck = checkUpdates().then(
    ({ round }) => { useUpdateCheck.getState().setAsked(round); shellChanged(); },
    (error: unknown) => {
      useUpdateCheck.setState({
        asked: null,
        problem: shown(error),
        refusalBaseline: { afterRead: updateReads, round: null },
      });
      shellChanged();
      throw error;
    },
  ).finally(() => {
    programCheck = null;
    useUpdateCheck.setState({ checking: false });
  });
  return programCheck;
}

export const useEngineOffers = create<OfferQueue & {
  waiting: string | null;
  enqueue: (ids: string[]) => void;
  claim: (id: string, name: string, before: OfferQueue, next: OfferQueue) => boolean;
  started: (id: string, downloadId: string) => void;
  wait: (id: string) => void;
  refuse: (id: string, problem: EngineRefusal) => void;
  cancelQueued: (ids: string[]) => void;
  drop: (id: string) => void;
}>((set, get) => ({
  queue: [],
  current: null,
  refused: {},
  waiting: null,
  enqueue: (ids) => set((state) => {
    const refused = { ...state.refused };
    for (const id of ids) delete refused[id];
    const queue = [...new Set([...state.queue, ...ids])].filter((id) => id !== state.current?.id);
    return { queue, refused };
  }),
  claim: (id, name, before, next) => {
    if (get() !== before || next.current?.id !== id) return false;
    set({ ...next, current: { ...next.current, name }, waiting: null });
    return true;
  },
  started: (id, downloadId) => set((state) =>
    state.current?.id === id ? { current: { ...state.current, downloadId } } : state),
  wait: (id) => set((state) =>
    state.current?.id === id ? { current: null, queue: [id, ...state.queue], waiting: id } : state),
  refuse: (id, problem) => set((state) =>
    state.current?.id === id ? { current: null, refused: { ...state.refused, [id]: problem } } : state),
  cancelQueued: (ids) => set(({ queue, waiting }) => ({
    queue: queue.filter((id) => !ids.includes(id)),
    waiting: waiting !== null && ids.includes(waiting) ? null : waiting,
  })),
  drop: (id) => set((state) => {
    const refused = { ...state.refused };
    delete refused[id];
    return { refused, queue: state.queue.filter((queued) => queued !== id), waiting: state.waiting === id ? null : state.waiting };
  }),
}));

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

// Both routes read and replace the same update record.
let latestUpdateWrite: Promise<unknown> | null = null;
function writeUpdate(path: string, body: object): Promise<unknown> {
  const send = () => postCoded<unknown>(path, body);
  const request = latestUpdateWrite ? latestUpdateWrite.then(send, send) : send();
  latestUpdateWrite = request;
  const finished = () => {
    if (latestUpdateWrite === request) latestUpdateWrite = null;
  };
  void request.then(finished, finished);
  return request;
}

export const postponeUpdate = (id: string) => writeUpdate("/updates/postpone", { id });
export const seenNews = () => writeUpdate("/updates/seen", {});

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
export const updateEngine = (id: string) => postCoded<{ download: DownloadJob; kept_previous: boolean }>("/engines/components/update", { id });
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
export function useShell<T>(read: () => Promise<T>, everyMs: number | null = null, enabled = true) {
  const [answer, setAnswer] = useState<{ value: T; revision: number } | null>(null);
  const [error, setError] = useState<Shown | null>(null);
  const [tick, setTick] = useState(0);
  const requested = useRef(0);
  const finished = useRef<number | null>(null);
  const reload = useCallback(() => {
    const revision = ++requested.current;
    setTick(revision);
    return revision;
  }, []);
  const poll = useCallback(() => {
    if (finished.current === requested.current) reload();
  }, [reload]);
  useEffect(() => {
    if (!enabled) return;
    window.addEventListener(SHELL_CHANGED, reload);
    const timer = everyMs === null ? null : window.setInterval(poll, everyMs);
    return () => {
      window.removeEventListener(SHELL_CHANGED, reload);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [enabled, everyMs, poll, reload]);
  useEffect(() => {
    if (!enabled) return;
    finished.current = null;
    let live = true;
    const current = () => live && requested.current === tick;
    read().then(
      (value) => {
        if (!current()) return;
        finished.current = tick;
        setAnswer({ value, revision: tick });
        setError(null);
      },
      (e: unknown) => {
        if (!current()) return;
        finished.current = tick;
        setError(shown(e));
      },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, tick]);
  return { value: answer?.value ?? null, revision: answer?.revision ?? null, error, reload, poll };
}


const BACKEND_LABEL = {
  cuda13: "shell.engines.backend.cuda13", cuda12: "shell.engines.backend.cuda12", vulkan: "shell.engines.backend.vulkan", metal: "shell.engines.backend.metal",
  cpu: "shell.engines.backend.cpu", remote: "shell.engines.backend.remote", synthetic: "shell.engines.backend.synthetic",
} as const;

/** A build's name in the window's language; an id the window does not know is shown as the engine names it. */
export const backendName = (t: TFunction, id: string): string =>
  id in BACKEND_LABEL ? t(BACKEND_LABEL[id as keyof typeof BACKEND_LABEL]) : id;
