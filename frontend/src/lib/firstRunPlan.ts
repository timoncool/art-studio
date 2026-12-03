import type { FirstRunHow, FirstRunReport } from "./api";
import type { ModelTerms } from "./families";

export type DownloadRow = { id: string; name: string; bytes: number; done: boolean; takenFrom: string | null };

export type DownloadPlan = {
  rows: DownloadRow[];
  /** Bytes still to fetch: the engine build and what the model of the first picture lacks. */
  missing: number;
  /** The model the first picture is made with: the one on disk, else the least model. */
  family: string | null;
  /** Name of a model on disk that is not the least one and takes its place; null otherwise. */
  found: string | null;
};

/** What the Download screen lists and counts, from the service's account of the least model; `components` say which row a neighbouring program gave. */
export function downloadPlan(report: FirstRunReport, engineLabel: string, components: { id: string; takenFrom?: string | null }[]): DownloadPlan {
  const least = report.minimum;
  if (!least) return { rows: [], missing: 0, family: null, found: null };
  const from = (id: string) => components.find((component) => component.id === id)?.takenFrom ?? null;
  const builds = least.builds.map((build) => ({ id: build.id, name: `${engineLabel}: ${build.name}`, bytes: build.bytes, done: build.installed, takenFrom: from(build.id) }));
  const files = least.files.map((file) => ({ id: file.id, name: file.name, bytes: file.bytes, done: file.presence !== "missing", takenFrom: from(file.id) }));
  const other = least.models_ready && least.picture_family !== least.family;
  return { rows: [...builds, ...files], missing: least.missing_bytes, family: least.picture_family, found: other ? least.picture_name : null };
}

/** Terms for the model the first-run download will actually fetch. An existing local model can still have missing default parts. */
export function firstRunModelTerms(minimum: FirstRunReport["minimum"]): ModelTerms | undefined {
  if (!minimum?.model_terms || minimum.model_terms.id !== minimum.picture_family || !minimum.files.some((file) => file.presence === "missing")) return undefined;
  return minimum.model_terms;
}

/** How the first run is recorded when the person leaves it with a picture screen behind them. */
export function howInstalled(ownAtStart: boolean, imported: boolean): FirstRunHow {
  return ownAtStart || imported ? "own_models" : "installed";
}
