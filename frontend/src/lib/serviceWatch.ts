/** How often the window asks the service whether it is there, and how many misses in a row mean it is lost. */
export const WATCH_EVERY_MS = 4000;
export const MISSES_TO_LOSE = 2;

/** Counts the answers: a service that misses `MISSES_TO_LOSE` times in a row is lost; one that answers resets it. */
export function lostAfter(misses: number, answered: boolean): { misses: number; lost: boolean } {
  const next = answered ? 0 : misses + 1;
  return { misses: next, lost: next >= MISSES_TO_LOSE };
}
