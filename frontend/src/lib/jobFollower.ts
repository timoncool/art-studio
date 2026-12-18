import type { ArtJobEvent, QueueTask, Size } from "./art";

type Listener = (event: ArtJobEvent) => void;
type Receipt = { task: string; size: Size };
type Watch = {
  id: string;
  listeners: Set<Listener>;
  receipt?: Receipt;
  stream?: EventSource;
  last?: ArtJobEvent;
  disconnected?: boolean;
  removed?: boolean;
};
type Done = Extract<ArtJobEvent, { type: "done" }>;
type Failed = Extract<ArtJobEvent, { type: "error" }>;
export type JobRow = {
  id: string;
  status: Exclude<ArtJobEvent["type"], "progress"> | "removed";
  position?: number;
  result?: Done["result"];
  error?: string;
  error_details?: Failed["details"];
};

// The window bridge already keeps one connection open. Leave room on the same
// HTTP/1.1 origin for previews, cancel, health and the rest of the application.
const STREAM_LIMIT = 2;

export function jobFollower(
  open: (id: string) => EventSource,
  jobs: (signal: AbortSignal) => Promise<JobRow[]>,
  task: (id: string, signal: AbortSignal) => Promise<QueueTask | null>,
) {
  const watches = new Map<string, Watch>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling: AbortController | undefined;
  const current = (watch: Watch) => watches.get(watch.id) === watch;
  const running = (watch: Watch) => watch.last?.type === "running" || watch.last?.type === "progress";

  function close(watch: Watch) {
    const stream = watch.stream;
    watch.stream = undefined;
    stream?.close();
  }

  function publish(watch: Watch, event: ArtJobEvent) {
    if (!current(watch)) return;
    if (event.type === "queued" && (running(watch) ||
      (watch.last?.type === "queued" && watch.last.position === event.position))) return;
    if (event.type === "running" && running(watch)) return;
    if (event.type === "progress" && watch.last?.type === "progress") {
      watch.last = { ...watch.last, ...event };
    } else {
      watch.last = event;
    }
    if (event.type === "done" || event.type === "error" || event.type === "cancelled") {
      watches.delete(watch.id);
      close(watch);
    }
    for (const listener of watch.listeners) listener(event);
  }

  function connect(watch: Watch) {
    const stream = open(watch.id);
    watch.stream = stream;
    stream.onmessage = (message) => {
      if (watch.stream !== stream) return;
      publish(watch, JSON.parse(message.data) as ArtJobEvent);
      if (!current(watch)) balance();
    };
    stream.onerror = () => {
      if (watch.stream !== stream) return;
      close(watch);
      watch.disconnected = true;
      balance();
    };
  }

  function balance() {
    if (!watches.size) {
      clearTimeout(timer);
      timer = undefined;
      polling?.abort();
      return;
    }
    const candidates = [...watches.values()].filter(w => !w.disconnected && !w.removed);
    const rank = (w: Watch) => running(w) ? -1 : w.last?.type === "queued" ? w.last.position : Number.MAX_SAFE_INTEGER;
    const wanted = new Set(candidates.sort((a, b) => rank(a) - rank(b)).slice(0, STREAM_LIMIT));
    for (const watch of watches.values()) if (!wanted.has(watch)) close(watch);
    for (const watch of wanted) if (!watch.stream) connect(watch);
    if (!polling && timer === undefined && wanted.size < watches.size) timer = setTimeout(refresh, 750);
  }

  // /jobs retains only the most recent 50 terminal rows. A bulk cancellation
  // or a sleeping tab can exceed that, so use the durable task record as well.
  async function recover(missing: Watch[], signal: AbortSignal) {
    const groups = new Map<string, Watch[]>();
    for (const watch of missing) {
      if (!watch.receipt) continue;
      const id = watch.receipt.task;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id)!.push(watch);
    }
    for (const [id, group] of groups) {
      if (!group.some(current)) continue;
      const saved = await task(id, signal);
      const units = new Map(saved?.units.map(unit => [unit.job_id, unit]));
      for (const watch of group) {
        const unit = units.get(watch.id);
        if (unit?.status === "done" && unit.work) {
          publish(watch, { type: "done", result: {
            ...watch.receipt!.size, work: unit.work, works: unit.works, seed: unit.seed, seeds: unit.seeds,
          } });
        } else if (unit?.status === "error") {
          publish(watch, { type: "error", error: unit.error_text ?? unit.error ?? "", details: unit.error ? { code: unit.error } : undefined });
        } else if (!unit || unit.status === "cancelled" || unit.status === "interrupted") {
          publish(watch, { type: "cancelled" });
        }
      }
    }
  }

  async function refresh() {
    timer = undefined;
    const pending = [...watches.values()];
    if (!pending.length || pending.every(w => w.stream)) return;
    const controller = new AbortController();
    polling = controller;
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const rows = new Map((await jobs(controller.signal)).map(row => [row.id, row]));
      const missing: Watch[] = [];
      for (const watch of pending) {
        if (!current(watch)) continue;
        const row = rows.get(watch.id);
        if (!row) {
          if (watch.receipt) {
            watch.disconnected = true;
            missing.push(watch);
          } else publish(watch, { type: "cancelled" });
          continue;
        }
        watch.disconnected = false;
        watch.removed = row.status === "removed";
        switch (row.status) {
          case "queued": if (row.position != null) publish(watch, { type: "queued", position: row.position }); break;
          case "running": publish(watch, { type: "running" }); break;
          case "done": if (row.result) publish(watch, { type: "done", result: row.result }); break;
          case "cancelled": publish(watch, { type: "cancelled" }); break;
          case "error": publish(watch, { type: "error", error: row.error ?? "", details: row.error_details }); break;
        }
      }
      balance();
      await recover(missing, controller.signal);
    } catch {
      // Network outage: keep subscriptions and retry the snapshot, never infer cancellation from a failed fetch.
    } finally {
      clearTimeout(timeout);
      polling = undefined;
      balance();
    }
  }

  return function followJob(id: string, listener: Listener, receipt?: Receipt) {
    const watch: Watch = watches.get(id) ?? { id, listeners: new Set() };
    watches.set(id, watch);
    if (receipt) watch.receipt = receipt;
    watch.listeners.add(listener);
    if (watch.last) listener(watch.last);
    if (watches.size <= STREAM_LIMIT + 1 || !polling && timer === undefined) balance();
    return () => {
      watch.listeners.delete(listener);
      if (watch.listeners.size || !current(watch)) return;
      watches.delete(id);
      close(watch);
      balance();
    };
  };
}
