import { useEffect, useMemo } from "react";
import { useChanged, WILDCARDS_CHANGED } from "../../../lib/mcpBridge";
import { useWildcards } from "./wildcards";

export type WildcardNames = { names: string[]; failure: string | null; retry: () => void };

const retry = () => void useWildcards.getState().load();

/** The names of the wildcard lists the studio has, read with the lists editor and again when they change; a failed read is kept with its words, not turned into "none". */
export function useWildcardNames(): WildcardNames {
  const known = useWildcards((s) => s.known);
  const failure = useWildcards((s) => (s.phase === "error" && s.error ? s.error.detail : null));
  const names = useMemo(() => known.map((one) => one.name), [known]);
  useEffect(retry, []);
  useChanged(WILDCARDS_CHANGED, (notice) => {
    if (notice.changed !== "styles") retry();
  });
  return { names, failure, retry };
}
