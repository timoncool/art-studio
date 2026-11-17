import { useEffect, useState } from "react";
import { art } from "../../lib/art";

/** The newest picture of a project as its cover; null while it has none. `stamp` reads it again when it changes. */
export function useCover(pid: string, usable: boolean, stamp: number): string | null {
  const [cover, setCover] = useState<string | null>(null);
  useEffect(() => {
    if (!usable) return;
    let live = true;
    art.works({ project: pid, limit: 1 })
      .then((page) => { if (live) setCover(page.works[0] ? art.thumbUrl(page.works[0].id, 384) : null); })
      .catch((problem: unknown) => console.error("[ERROR] the cover of project", pid, "was not read:", problem));
    return () => { live = false; };
  }, [pid, usable, stamp]);
  return cover;
}

/** A day as the window's language writes it, from Unix seconds. */
export const dayOf = (seconds: number, language: string): string => new Date(seconds * 1000).toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });
