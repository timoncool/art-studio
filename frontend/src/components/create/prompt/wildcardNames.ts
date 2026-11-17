import { useCallback, useEffect, useState } from "react";
import { art } from "../../../lib/art";
import { useChanged, WILDCARDS_CHANGED } from "../../../lib/mcpBridge";

/** The most names one read asks for: the service's own ceiling. */
export const NAMES_LIMIT = 2000;

export type WildcardNames = { names: string[]; failure: string | null; retry: () => void };

const NO_NAMES: string[] = [];

/** The names of the wildcard lists the studio has, read again when they change; a failed read is kept with its words, not turned into "none". */
export function useWildcardNames(): WildcardNames {
  const [names, setNames] = useState<string[]>(NO_NAMES);
  const [failure, setFailure] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let alive = true;
    art.wildcards({ limit: NAMES_LIMIT }).then(
      (listing) => { if (alive) { setNames(listing.wildcards.map((one) => one.name)); setFailure(null); } },
      (problem: unknown) => { if (alive) setFailure(problem instanceof Error ? problem.message : String(problem)); },
    );
    return () => { alive = false; };
  }, [round]);
  const retry = useCallback(() => setRound((now) => now + 1), []);
  useChanged(WILDCARDS_CHANGED, retry);
  return { names, failure, retry };
}
