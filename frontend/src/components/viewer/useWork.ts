import { useCallback, useEffect, useState } from "react";
import { art, type Work } from "../../lib/art";

export type WorkState = { work: Work | null; error: string | null; reload: () => void };

/** The whole work behind a picture of the library; a remote picture has none. */
export function useWork(id: string, remote: boolean): WorkState {
  const [state, setState] = useState<{ id: string; work: Work | null; error: string | null }>({ id, work: null, error: null });
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (remote) return;
    let current = true;
    art.work(id)
      .then((work) => { if (current) setState({ id, work, error: null }); })
      .catch((problem: unknown) => { if (current) setState({ id, work: null, error: problem instanceof Error ? problem.message : String(problem) }); });
    return () => { current = false; };
  }, [id, remote, round]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  return state.id === id ? { work: state.work, error: state.error, reload } : { work: null, error: null, reload };
}
