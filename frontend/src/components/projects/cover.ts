import { useEffect, useState } from "react";
import { art, ArtError } from "../../lib/art";

/** The cover of a project: the picture, none while it has no pictures, or why the newest picture could not be read. */
export type Cover = { url: string | null; error: string | null };

/** The newest picture of a project as its cover. `stamp` reads it again when it changes. */
export function useCover(pid: string, usable: boolean, stamp: number): Cover {
  const [cover, setCover] = useState<Cover>({ url: null, error: null });
  useEffect(() => {
    if (!usable) return;
    let live = true;
    art.works({ project: pid, limit: 1 })
      .then((page) => { if (live) setCover({ url: page.works[0] ? art.thumbUrl(page.works[0].id, 384) : null, error: null }); })
      .catch((problem: unknown) => {
        if (!live) return;
        const detail = problem instanceof ArtError ? `${problem.message} (${problem.code})` : problem instanceof Error ? problem.message : String(problem);
        setCover({ url: null, error: detail });
      });
    return () => { live = false; };
  }, [pid, usable, stamp]);
  return cover;
}

/** A day as the window's language writes it, from Unix seconds. */
export const dayOf = (seconds: number, language: string): string => new Date(seconds * 1000).toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });
