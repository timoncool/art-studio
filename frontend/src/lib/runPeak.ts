/** A finished picture as `GET /timings` keeps it: when it ended (unix seconds) and the card memory its engine took at
 * most, measured by the service with other programs' memory taken out; null when it did not run on the card. */
export type TimingStep = { at: number; peak_vram_bytes?: number | null };

/** The studio's own card memory peak of a run: of the run going now, or of the last one once it ended. A run is one
 * stretch while the engines are busy, a whole batch included; `bytes` is null until one of its pictures on the card
 * has ended. */
export type RunPeak = { running: boolean; since: number; bytes: number | null } | null;

/** The highest peak among the pictures that ended since `since`; older pictures belong to an earlier run. */
export function peakSince(steps: TimingStep[], since: number): number | null {
  let top: number | null = null;
  for (const step of steps) {
    if (step.at < since || step.peak_vram_bytes == null) continue;
    top = top == null ? step.peak_vram_bytes : Math.max(top, step.peak_vram_bytes);
  }
  return top;
}

/** Whether the monitor needs the service's timings for this reading: from the first run on. The engines report idle
 * a moment before the service keeps the run's last picture, so an ended run is read again until that picture is in. */
export function wantsTimings(peak: RunPeak, busy: boolean): boolean {
  return busy || peak != null;
}

/** Folds one reading of the monitor into the peak: a run that starts (at `now`, unix seconds) begins a new peak; the
 * run going on, and the last one once it ended, take the highest peak of their finished pictures. */
export function nextPeak(peak: RunPeak, busy: boolean, now: number, steps: TimingStep[]): RunPeak {
  if (busy && !peak?.running) {
    const since = Math.floor(now);
    return { running: true, since, bytes: peakSince(steps, since) };
  }
  if (!peak) return null;
  return { running: busy, since: peak.since, bytes: peakSince(steps, peak.since) };
}
