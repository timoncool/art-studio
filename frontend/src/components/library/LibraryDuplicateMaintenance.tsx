import { useEffect, useId, useRef, useState } from "react";

type Readiness = { remaining: number; has_more: boolean };
type Page = { examined: number; updated: number; skipped: number; next: string | null };

type Props = {
  project: string | null;
  readiness: (request: { project: string | null; limit: number }, signal: AbortSignal) => Promise<Readiness>;
  backfill: (request: { project: string | null; limit: number; after: string | null }, signal: AbortSignal) => Promise<Page>;
  labels: {
    pending: (readiness: Readiness) => string;
    result: (page: Page) => string;
    loading: string;
    readinessFailed: string;
    retryReadiness: string;
    run: string;
    disclosure: string;
    confirm: string;
    decline: string;
    running: string;
    runFailed: string;
    retryRun: string;
    continue: string;
  };
};

const pageLimit = 32;

export default function LibraryDuplicateMaintenance(props: Props) {
  return <ProjectMaintenance key={JSON.stringify(props.project)} {...props} />;
}

function ProjectMaintenance({ project, readiness, backfill, labels }: Props) {
  const [count, setCount] = useState<Readiness | null>(null);
  const [revision, setRevision] = useState(0);
  const [readFailed, setReadFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [runFailed, setRunFailed] = useState(false);
  const [page, setPage] = useState<Page | null>(null);
  const activeRun = useRef<AbortController | null>(null);
  const action = useRef<HTMLButtonElement>(null);
  const result = useRef<HTMLParagraphElement>(null);
  const recoverFocus = useRef(false);
  const disclosureId = useId();

  useEffect(() => {
    const request = new AbortController();
    queueMicrotask(async () => {
      if (request.signal.aborted) return;
      try {
        const current = await readiness({ project, limit: pageLimit }, request.signal);
        if (!request.signal.aborted) setCount(current);
      } catch {
        if (!request.signal.aborted) setReadFailed(true);
      }
    });
    return () => request.abort();
  }, [project, readiness, revision]);

  useEffect(() => () => activeRun.current?.abort(), []);

  function refreshReadiness() {
    setCount(null);
    setReadFailed(false);
    setRevision((current) => current + 1);
  }

  async function run(after: string | null) {
    if (activeRun.current) return;
    const request = new AbortController();
    activeRun.current = request;
    setConfirming(false);
    setRunning(true);
    setRunFailed(false);
    try {
      const current = await backfill({ project, limit: pageLimit, after }, request.signal);
      if (request.signal.aborted) return;
      setPage(current);
      refreshReadiness();
    } catch {
      if (!request.signal.aborted) setRunFailed(true);
    } finally {
      if (activeRun.current === request) activeRun.current = null;
      if (!request.signal.aborted) setRunning(false);
    }
  }

  const continuation = page?.next ?? null;

  useEffect(() => {
    if (!recoverFocus.current || running || confirming) return;
    recoverFocus.current = false;
    (action.current ?? result.current)?.focus();
  }, [running, confirming, page, runFailed]);

  return <div className="grid min-w-0 gap-2">
    <p className="cr-note" role="status">
      {count !== null ? labels.pending(count) : readFailed ? labels.readinessFailed : labels.loading}
    </p>
    {readFailed && <button type="button" className="lb-act justify-self-start" onClick={refreshReadiness}>
      {labels.retryReadiness}
    </button>}
    {page && <p ref={result} tabIndex={-1} className="cr-note" role="status">{labels.result(page)}</p>}
    {runFailed && <p className="cr-note warn" role="alert">{labels.runFailed}</p>}
    {running && <p className="cr-note" role="status">{labels.running}</p>}
    {confirming && <div className="grid gap-2">
      <p id={disclosureId} className="cr-note">{labels.disclosure}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="lb-act" autoFocus onClick={() => {
          recoverFocus.current = true;
          setConfirming(false);
        }}>
          {labels.decline}
        </button>
        <button type="button" className="lb-act" aria-describedby={disclosureId} onClick={() => {
          recoverFocus.current = true;
          void run(null);
        }}>
          {labels.confirm}
        </button>
      </div>
    </div>}
    {!confirming && !running && (runFailed || continuation !== null || (count?.remaining ?? 0) > 0) &&
      <button type="button" className="lb-act justify-self-start" ref={action} onClick={() => {
        if (!runFailed && continuation === null) {
          setConfirming(true);
          return;
        }
        recoverFocus.current = true;
        void run(continuation);
      }}>
        {runFailed ? labels.retryRun : continuation !== null ? labels.continue : labels.run}
      </button>}
  </div>;
}
