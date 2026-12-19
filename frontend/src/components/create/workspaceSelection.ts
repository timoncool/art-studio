import { art, type WorkSummary } from "../../lib/art";
import { summaryOf } from "./feedLogic";

// A work id is stable across paging, deletion of a sibling and GPU batch expansion.
// Never persist a queue, a file handle, a transient task or an array offset.
const key = (project: string | null) => "art-studio:create:work:v1:" + JSON.stringify(project);

export function rememberWork(project: string | null, work: string) {
  try { sessionStorage.setItem(key(project), work); } catch { /* storage may be unavailable */ }
}

export function rememberedWork(project: string | null): string | null {
  try { return sessionStorage.getItem(key(project)) || null; } catch { return null; }
}

export async function seriesByTask(task: string, current: () => boolean) {
  const series = new Map<string, WorkSummary>();
  const cursors = new Set<number>();
  let before: number | undefined;
  for (;;) {
    const page = await art.works({ task, limit: 120, before });
    if (!current()) return null;
    for (const row of page.works) if (row.task === task) series.set(row.id, row);
    if (page.next == null || cursors.has(page.next)) return series;
    cursors.add(page.next);
    before = page.next;
  }
}

/** The selection can be much older than the first page. Keep the form the person
 * typed; restoring a result is not the gallery action that applies its recipe. */
export async function restoreWork(id: string, project: string | null, page: WorkSummary[], current: () => boolean) {
  let work = page.find(w => w.id === id);
  if (!work) {
    const read = await art.work(id);
    if (!current() || read.id !== id) return [];
    work = { ...summaryOf(read), project: read.project ?? null };
  }
  if (project && work.project !== project) return [];
  if (!work.task) return [work];
  const series = await seriesByTask(work.task, current);
  if (!series || !series.has(id)) return [];
  return [...series.values()].filter(w => (w.project ?? null) === (work.project ?? null));
}
