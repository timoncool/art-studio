import { useEffect } from "react";

/** The edits of the settings that are not saved yet, by the part of the settings that holds them: closing the
 * settings asks first while any is. */
const dirty = new Set<string>();
const listeners = new Set<() => void>();

export const hasUnsaved = (): boolean => dirty.size > 0;

/** A part of the settings reports whether it holds an edit not saved yet; it is forgotten when the part goes. */
export function useUnsaved(part: string, isDirty: boolean): void {
  useEffect(() => {
    if (isDirty) dirty.add(part); else dirty.delete(part);
    listeners.forEach((listener) => listener());
    return () => {
      dirty.delete(part);
      listeners.forEach((listener) => listener());
    };
  }, [part, isDirty]);
}

/** Forgets every edit: the settings were closed on purpose. */
export function dropUnsaved(): void {
  dirty.clear();
}

export const onUnsavedChange = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
