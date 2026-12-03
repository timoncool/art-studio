export type SketchRevision = Readonly<{
  key: string;
  incarnation: string;
  revision: number;
}>;

export type LiveSketchState<Result> =
  | { kind: "debouncing" | "running"; stamp: SketchRevision }
  | { kind: "ready"; stamp: SketchRevision; result: Result }
  | { kind: "stopped"; reason: "manual" | "document-changed" | "unsupported" }
  | { kind: "error"; stamp: SketchRevision; error: unknown }
  | { kind: "cancel-error"; stamp: SketchRevision; jobId: string; error: unknown };

type JobPort<Result> = {
  // Once queued, submission must return the ID even if the signal was aborted.
  submit(stamp: SketchRevision, seed: number, signal: AbortSignal): Promise<string>;
  complete(jobId: string, signal: AbortSignal): Promise<Result>;
  cancel(jobId: string): Promise<unknown>;
};

type Attempt = {
  stamp: SketchRevision;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  jobId?: string;
};

export function createLiveSketch<Result>(options: {
  debounceMs: number;
  isFastSupported(): boolean;
  captureSeed(): number;
  jobs: JobPort<Result>;
  report(state: LiveSketchState<Result>): void;
}) {
  const { jobs, report } = options;
  let session: { stamp: SketchRevision; seed: number } | undefined;
  let current: Attempt | undefined;

  async function cancel(stamp: SketchRevision, jobId: string) {
    try {
      await jobs.cancel(jobId);
    } catch (error) {
      report({ kind: "cancel-error", stamp, jobId, error });
    }
  }

  function invalidate() {
    const attempt = current;
    current = undefined;
    if (!attempt) return;
    clearTimeout(attempt.timer);
    attempt.controller.abort();
    if (attempt.jobId !== undefined) void cancel(attempt.stamp, attempt.jobId);
  }

  function stop(reason: "manual" | "document-changed" | "unsupported") {
    session = undefined;
    invalidate();
    report({ kind: "stopped", reason });
  }

  async function submit(attempt: Attempt, seed: number) {
    const { stamp, controller: { signal } } = attempt;
    if (current !== attempt) return;
    if (!options.isFastSupported()) {
      stop("unsupported");
      return;
    }
    report({ kind: "running", stamp });
    if (current !== attempt) return;
    let result: Result;
    try {
      const jobId = await jobs.submit(stamp, seed, signal);
      if (current !== attempt) {
        void cancel(stamp, jobId);
        return;
      }
      attempt.jobId = jobId;
      result = await jobs.complete(jobId, signal);
    } catch (error) {
      if (current !== attempt) return;
      session = undefined;
      invalidate();
      report({ kind: "error", stamp, error });
      return;
    }
    if (current !== attempt) return;
    current = undefined;
    if (!options.isFastSupported()) {
      stop("unsupported");
      return;
    }
    report({ kind: "ready", stamp, result });
  }

  function schedule(stamp: SketchRevision, seed: number) {
    const attempt: Attempt = { stamp, controller: new AbortController() };
    current = attempt;
    attempt.timer = setTimeout(() => void submit(attempt, seed), options.debounceMs);
    report({ kind: "debouncing", stamp });
  }

  return {
    start(stamp: SketchRevision) {
      if (!options.isFastSupported()) {
        stop("unsupported");
        return;
      }
      invalidate();
      const snapshot = { ...stamp };
      session = { stamp: snapshot, seed: options.captureSeed() };
      schedule(snapshot, session.seed);
    },
    update(stamp: SketchRevision | null) {
      if (!session) return;
      if (!stamp || stamp.key !== session.stamp.key || stamp.incarnation !== session.stamp.incarnation) {
        stop("document-changed");
        return;
      }
      if (!options.isFastSupported()) {
        stop("unsupported");
        return;
      }
      if (stamp.revision <= session.stamp.revision) return;
      const snapshot = { ...stamp };
      session.stamp = snapshot;
      invalidate();
      schedule(snapshot, session.seed);
    },
    stop: () => stop("manual"),
  };
}
