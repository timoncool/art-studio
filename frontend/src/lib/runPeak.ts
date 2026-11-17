/** A finished picture as `GET /timings` keeps it: when it ended (unix seconds) and the card memory its engine took at
 * most, measured by the service with other programs' memory taken out; null when it did not run on the card. */
export type TimingStep = { at: number; peak_vram_bytes?: number | null };

/** The studio's own card memory peak of a run: of the run going now, or of the last one once it ended. A run is one
 * stretch while the engines are busy, a whole batch included; `bytes` is null until one of its pictures on the card
 * has ended; `idleReads` counts the readings since the run ended. */
export type RunPeak = { running: boolean; since: number; bytes: number | null; idleReads: number } | null;

/** The engines report idle a moment before the service keeps the run's last picture, so an ended run is read this many
 * more times; after that its peak is settled and the service is no longer asked. */
export const SETTLE_READS = 3;

/** The highest peak among the pictures that ended since `since`; older pictures belong to an earlier run. */
export function peakSince(steps: TimingStep[], since: number): number | null {
  let top: number | null = null;
  for (const step of steps) {
    if (step.at < since || step.peak_vram_bytes == null) continue;
    top = top == null ? step.peak_vram_bytes : Math.max(top, step.peak_vram_bytes);
  }
  return top;
}

/** Whether the monitor needs the service's timings for this reading: while a run goes on and for `SETTLE_READS`
 * readings after it ended. */
export function wantsTimings(peak: RunPeak, busy: boolean): boolean {
  return busy || (peak != null && peak.idleReads < SETTLE_READS);
}

/** Folds one reading of the monitor into the peak: a run that starts (at `now`, unix seconds) begins a new peak; the
 * run going on, and the last one once it ended, take the highest peak of their finished pictures. The engines are
 * idle for a moment between the pictures of a batch (saving one, preparing the next), so busy again within
 * `SETTLE_READS` readings goes on with the same run. `steps` is null
 * when the timings were not read for this reading: the peak stays as it was. */
export function nextPeak(peak: RunPeak, busy: boolean, now: number, steps: TimingStep[] | null): RunPeak {
  if (busy && (!peak || (!peak.running && peak.idleReads >= SETTLE_READS))) {
    const since = Math.floor(now);
    return { running: true, since, bytes: steps ? peakSince(steps, since) : null, idleReads: 0 };
  }
  if (!peak) return null;
  return {
    running: busy,
    since: peak.since,
    bytes: steps ? peakSince(steps, peak.since) : peak.bytes,
    idleReads: busy ? 0 : peak.idleReads + 1,
  };
}
