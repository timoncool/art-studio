import { ApiError, SetupError } from "./api";
import { ArtError } from "./art";

export const errorText = (e: unknown) => (e instanceof ApiError ? e.detail || e.code : e instanceof Error ? e.message : String(e));

/** A refusal as the window shows it: the service's detail with its stable code in brackets. */
export function codedText(problem: unknown): string {
  if (problem instanceof ArtError) return `${problem.message} (${problem.code})`;
  if (problem instanceof ApiError || problem instanceof SetupError) return problem.detail ? `${problem.detail} (${problem.code})` : `(${problem.code})`;
  return problem instanceof Error ? problem.message : String(problem);
}
