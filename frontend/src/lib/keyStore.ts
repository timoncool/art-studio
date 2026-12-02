import { useEffect, useRef, useSyncExternalStore } from "react";
import { actionOf, areasOf, isPlainKey, keysIn, mustAction, parseOverrides, showKey, type Overrides } from "./keymap";
import { areaAt } from "./keyArea";
import { comboOf, typingIn, type KeyLike } from "./shortcuts";
import { useStore } from "../store";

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
  return keysIn(mustAction(id), snapshot.overrides);
}

/** Whether the key event is one of the action's keys now. The caller owns the place: an element's own handler. */
export function pressed(event: KeyLike, id: string): boolean {
  const combo = comboOf(event);
  return combo !== null && keysOf(id).includes(combo);
}

const withoutShift = (event: KeyLike): KeyLike => ({ key: event.key, code: event.code, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: false });

/** Which of a handler's actions the press is: an exact key of any of them wins, then, for the actions Shift extends (a walk over tiles, a range of ticks), the press with Shift taken off (`extend` true). One action per press. */
export function pickKey(event: KeyLike, ids: readonly string[], loose: readonly string[]): { id: string; extend: boolean } | null {
  const exact = ids.find((id) => pressed(event, id));
  if (exact !== undefined) return { id: exact, extend: false };
  if (!event.shiftKey) return null;
  const plain = withoutShift(event);
  const found = ids.find((id) => loose.includes(id) && pressed(plain, id));
  return found === undefined ? null : { id: found, extend: true };
}

/** `pressed`, and the press is in the action's area and is not a plain key typed into a field. For a handler on the window. */
export function heard(event: KeyLike & { target?: EventTarget | null }, id: string): boolean {
  const def = mustAction(id);
  const combo = comboOf(event);
  if (combo === null || !keysOf(id).includes(combo)) return false;
  const target = event.target instanceof Element ? event.target : null;
  if (!areasOf(def).includes(areaAt(target, useStore.getState().section))) return false;
  return !(isPlainKey(combo) && (typingIn(event.target ?? null) || event.target instanceof HTMLSelectElement));
}

/** Which of four actions of one set of arrows the press is, by the key each holds now: the arrow it stands for, or null. */
export function arrowOf<E extends KeyLike>(event: E, ids: { up: string; down: string; left: string; right: string }, test: (event: E, id: string) => boolean = pressed): "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | null {
  if (test(event, ids.up)) return "ArrowUp";
  if (test(event, ids.down)) return "ArrowDown";
  if (test(event, ids.left)) return "ArrowLeft";
  if (test(event, ids.right)) return "ArrowRight";
  return null;
}

export const MODELS_ARROWS = { up: "models-up", down: "models-down", left: "models-left", right: "models-right" } as const;

/** The first key of an action as it is printed, or an empty text when it has none. */
export function keyLabel(id: string): string {
  return keyLabels(id)[0] ?? "";
}

export function keyLabels(id: string, overrides: Overrides = snapshot.overrides): string[] {
  return keysIn(mustAction(id), overrides).map(showKey);
}

/** A name with its key for a tooltip: "Settings (Ctrl+,)". */
export function withKey(label: string, id: string, overrides: Overrides = snapshot.overrides): string {
  const key = keyLabels(id, overrides)[0];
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

/** Restores overrides without normalizing explicit empty or default-valued bindings. */
export function restoreKeyOverrides(overrides: Overrides): void {
  commit(overrides);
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

/** Binds `handler` to the action until the returned function is called. One handler per action. */
export function bindKeyAction(id: string, handler: () => void): () => void {
  handlers.set(id, handler);
  return () => { if (handlers.get(id) === handler) handlers.delete(id); };
}

/** Runs `handler` when the keys of the action are pressed in its area, while the caller is mounted; null leaves the action unbound. */
export function useKeyAction(id: string, handler: (() => void) | null): void {
  const latest = useRef(handler);
  useEffect(() => { latest.current = handler; });
  const bound = handler !== null;
  useEffect(() => {
    if (!bound) return;
    return bindKeyAction(id, () => latest.current?.());
  }, [id, bound]);
}

export const hasHandler = (id: string): boolean => handlers.has(id);
export const runHandler = (id: string): void => { handlers.get(id)?.(); };

/** Reads the kept keys again, or tries once more to keep the ones in use. */
export function retryKeys(): void {
  if (snapshot.problem === "unsaved") {
    commit(snapshot.overrides);
    return;
  }
  snapshot = load();
  listeners.forEach((listener) => listener());
}
