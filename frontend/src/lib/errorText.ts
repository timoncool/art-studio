import { ApiError } from "./api";

export const errorText = (e: unknown) => (e instanceof ApiError ? e.detail || e.code : e instanceof Error ? e.message : String(e));

/** An error as the window shows it: the words of the service (what happened, what to do) and its stable code. */
export type Shown = { text: string; code: string | null };

export const shown = (e: unknown): Shown => (e instanceof ApiError ? { text: e.detail || e.code, code: e.code } : { text: errorText(e), code: null });
