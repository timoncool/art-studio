import { ApiError, SetupError } from "./api";
import { ArtError } from "./art";

export const errorText = (e: unknown) => (e instanceof ApiError ? e.detail || e.code : e instanceof Error ? e.message : String(e));

/** A refusal as the window shows it: the service's detail with its stable code in brackets. */
export function codedText(problem: unknown): string {
  if (problem instanceof ArtError) return `${problem.message} (${problem.code})`;
  if (problem instanceof ApiError || problem instanceof SetupError) return problem.detail ? `${problem.detail} (${problem.code})` : `(${problem.code})`;
  return problem instanceof Error ? problem.message : String(problem);
}

/** An error as the window shows it: the words of the service (what happened, what to do) and its stable code. */
export type Shown = { text: string; code: string | null };

export function shown(e: unknown): Shown {
  if (e instanceof ApiError || e instanceof SetupError) return { text: e.detail || e.code, code: e.code };
  if (e instanceof ArtError) return { text: e.message || e.code, code: e.code };
  return { text: errorText(e), code: null };
}
