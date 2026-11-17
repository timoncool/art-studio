import type { TaskView } from "./createStore";

/** The distinct prompts of the feed, newest first. */
export function promptsOf(tasks: TaskView[]): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const task of tasks) {
    const text = task.prompt.trim();
    if (text && !seen.has(text)) {
      seen.add(text);
      list.push(text);
    }
  }
  return list;
}

/** The prompt a prompt was branched from: the prompt of the task that made the source picture of the newest task with this prompt. */
export function branchedFrom(tasks: TaskView[], prompt: string): string | null {
  const text = prompt.trim();
  const task = tasks.find((one) => one.prompt.trim() === text);
  if (!task?.source) return null;
  const origin = tasks.find((one) => one.units.some((unit) => unit.work === task.source));
  const from = origin?.prompt.trim();
  return from && from !== text ? from : null;
}

/** The prompts that were branched from this one, newest first. */
export function branchesOf(tasks: TaskView[], prompt: string): string[] {
  const text = prompt.trim();
  return promptsOf(tasks).filter((one) => one !== text && branchedFrom(tasks, one) === text);
}

export type HistoryState = { cursor: number; draft: string };
export const LIVE: HistoryState = { cursor: -1, draft: "" };

/**
 * One step through the history with Alt+Up (older) or Alt+Down (newer). The text typed before the first step is kept as the draft and comes back
 * after the newest entry. A text that was edited after a step is a new draft: the entry it came from stays in the history as it was.
 */
export function stepHistory(entries: string[], state: HistoryState, current: string, dir: "older" | "newer"): { state: HistoryState; text: string } | null {
  const onEntry = state.cursor >= 0 && entries[state.cursor] === current.trim();
  const base: HistoryState = onEntry ? state : { cursor: -1, draft: current };
  if (dir === "older") {
    const cursor = base.cursor + 1;
    return cursor < entries.length ? { state: { cursor, draft: base.draft }, text: entries[cursor] } : null;
  }
  if (base.cursor < 0) return null;
  const cursor = base.cursor - 1;
  return { state: { cursor, draft: base.draft }, text: cursor < 0 ? base.draft : entries[cursor] };
}
