import { useCallback, useEffect, useState } from "react";
import { useChanged, WORKS_CHANGED } from "../../lib/mcpBridge";
import { art, type Work } from "../../lib/art";

export type WorkState = { work: Work | null; error: unknown; reload: () => void };

/** The whole work behind a picture of the library; a remote picture has none. */
export function useWork(id: string, remote: boolean): WorkState {
  const [state, setState] = useState<{ id: string; remote: boolean; pending: boolean } & Omit<WorkState, "reload">>(
    { id, remote, work: null, error: null, pending: !remote },
  );
  if (state.id !== id || state.remote !== remote) {
    setState({ id, remote, work: null, error: null, pending: !remote });
  }
  // A local vision review can finish after the sidecar request, even while it is in flight.
  useChanged(WORKS_CHANGED, (notice) => {
    if (!notice?.reviewed || !notice.work) return;
    setState((previous) => previous.remote || previous.id !== notice.work || previous.work?.metrics?.semantic
      ? previous
      : { ...previous, pending: true, error: null });
  });
  useEffect(() => {
    if (!state.pending) return;
    let current = true;
    art.work(state.id)
      .then((work) => {
        if (current) setState((previous) => previous === state ? { ...state, work, pending: false } : previous);
      })
      .catch((error: unknown) => {
        if (current) setState((previous) => previous === state ? { ...state, error, pending: false } : previous);
      });
    return () => { current = false; };
  }, [state]);
  const reload = useCallback(() => {
    setState((previous) => previous === state && state.error !== null
      ? { ...state, error: null, pending: true }
      : previous);
  }, [state]);
  return { work: state.work, error: state.error, reload };
}
