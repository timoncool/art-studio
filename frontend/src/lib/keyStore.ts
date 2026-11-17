import { useEffect, useRef, useSyncExternalStore } from "react";
import { actionOf, keysIn, parseOverrides, showKey, type Overrides } from "./keymap";
import { comboOf } from "./shortcuts";

const STORAGE_KEY = "art-studio:keys";

type Snapshot = { overrides: Overrides; problem: "storage" | "unreadable" | "unsaved" | null };

function load(): Snapshot {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch (error) {
    console.error("[ERROR] the keys could not be read:", error);
    return { overrides: {}, problem: "storage" };
  }
  if (raw === null) return { overrides: {}, problem: null };
  try {
    return { overrides: parseOverrides(raw), problem: null };
  } catch (error) {
    console.error("[ERROR] the kept keys are unreadable:", error);
    return { overrides: {}, problem: "unreadable" };
  }
}

let snapshot: Snapshot = load();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function commit(overrides: Overrides): void {
  snapshot = { overrides, problem: null };
  try {
    if (Object.keys(overrides).length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
  } catch (error) {
    console.error("[ERROR] the keys could not be kept:", error);
    snapshot = { overrides, problem: "unsaved" };
  }
  listeners.forEach((listener) => listener());
}

/** The keys now: the defaults of the table with what the person changed. Rerenders on every change. */
export function useKeymap(): Snapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}

export const currentOverrides = (): Overrides => snapshot.overrides;

/** The keys of an action now. */
export function keysOf(id: string): readonly string[] {
  const def = actionOf(id);
  return def ? keysIn(def, snapshot.overrides) : [];
}

/** Whether the key event is one of the action's keys now. */
export function pressed(event: KeyboardEvent, id: string): boolean {
  const combo = comboOf(event);
  return combo !== null && keysOf(id).includes(combo);
}

/** The first key of an action as it is printed, or an empty text when it has none. */
export function keyLabel(id: string): string {
  const first = keysOf(id)[0];
  return first ? showKey(first) : "";
}

/** A name with its key for a tooltip: "Settings (Ctrl+,)". */
export function withKey(label: string, id: string): string {
  const key = keyLabel(id);
  return key ? `${label} (${key})` : label;
}

export function setKeys(id: string, keys: readonly string[]): void {
  const def = actionOf(id);
  if (!def) throw new Error(`unknown action ${id}`);
  const next = { ...snapshot.overrides };
  if (keys.length === def.keys.length && keys.every((key, at) => key === def.keys[at])) delete next[id];
  else next[id] = keys;
  commit(next);
}

export function resetKeys(id: string): void {
  const next = { ...snapshot.overrides };
  delete next[id];
  commit(next);
}

export function resetAllKeys(): void {
  commit({});
}

/** A key press is being recorded in the key editor: the window's shortcuts stand down. */
let recording = false;
export const setRecording = (on: boolean): void => { recording = on; };
export const isRecording = (): boolean => recording;

/** The palette is open: it takes the keys itself. */
let paletteOpen = false;
export const setPaletteOpen = (on: boolean): void => { paletteOpen = on; };
export const isPaletteOpen = (): boolean => paletteOpen;

const handlers = new Map<string, () => void>();

/** Runs `handler` when the keys of the action are pressed in its area, while the caller is mounted; null leaves the action unbound. */
export function useKeyAction(id: string, handler: (() => void) | null): void {
  const latest = useRef(handler);
  useEffect(() => { latest.current = handler; });
  const bound = handler !== null;
  useEffect(() => {
    if (!bound) return;
    const run = () => latest.current?.();
    handlers.set(id, run);
    return () => { if (handlers.get(id) === run) handlers.delete(id); };
  }, [id, bound]);
}

export const hasHandler = (id: string): boolean => handlers.has(id);
export const runHandler = (id: string): void => { handlers.get(id)?.(); };
