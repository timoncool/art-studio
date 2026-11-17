/** The card memory a run took at its highest: of the run going now, or of the last one once it ended. */
export type RunPeak = { running: boolean; bytes: number } | null;

/** Folds one reading of the monitor into the peak: a run that starts begins a new peak, a run that goes on keeps the
 * highest reading, and an ended run keeps its peak until the next one starts. */
export function nextPeak(peak: RunPeak, busy: boolean, usedBytes: number): RunPeak {
  if (busy) return peak?.running ? { running: true, bytes: Math.max(peak.bytes, usedBytes) } : { running: true, bytes: usedBytes };
  return peak?.running ? { running: false, bytes: peak.bytes } : peak;
}
